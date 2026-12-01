// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {AbstractReactive} from "@reactive/src/base/AbstractReactive.sol";

import {Order, OrderLib} from "./SnapfillTypes.sol";
import {ISnapfillSpoke} from "./interfaces/ISnapfillSpoke.sol";

/// @title SnapfillHub
/// @notice Reactive contract on Reactive Network (Omni). It is the settlement layer of Snapfill:
///         it follows every spoke's events on every chain and keeps one state machine per order.
///
///         Opened (origin)  ─┐
///                           ├─> both seen ─> settle() callback on the origin chain ─> Settled (origin)
///         Filled (dest)    ─┘
///
///         Events may arrive in either order (a fast solver can fill before the Opened log reaches the hub), so a
///         fill seen first is buffered and settled the moment its order shows up. Expired, unfilled orders are
///         refunded on request after a grace period; lost callbacks are re-sent on request.
contract SnapfillHub is AbstractReactive {
    using OrderLib for Order;

    enum Phase {
        None,
        Open, // Opened seen, waiting for a fill
        FillPending, // Filled seen before Opened
        Settling, // settle() callback requested
        Refunding, // refund() callback requested
        Settled, // origin spoke confirmed the settlement
        Refunded // origin spoke confirmed the refund
    }

    struct Track {
        Phase phase;
        uint64 fillDeadline;
        uint64 originChainId;
        address originSpoke;
        address solver;
        address repayTo;
    }

    error NotOwner();
    error UnknownSpoke();

    // topic0 of the spoke events (asserted equal to ISnapfillSpoke.*.selector in the tests).
    uint256 public constant OPENED_TOPIC = uint256(
        keccak256(
            "Opened(bytes32,address,(address,address,uint256,address,uint256,address,uint256,address,uint256,address,uint256,uint256))"
        )
    );
    uint256 public constant FILLED_TOPIC = uint256(keccak256("Filled(bytes32,address,address)"));
    uint256 public constant SETTLED_TOPIC = uint256(keccak256("Settled(bytes32,address,uint256)"));
    uint256 public constant REFUNDED_TOPIC = uint256(keccak256("Refunded(bytes32,address,uint256)"));
    uint256 public constant RESOLUTION_TOPIC = uint256(keccak256("ResolutionRequested(bytes32,address)"));

    address public immutable owner;
    /// @notice Gas limit of settle/refund callbacks on the origin chain.
    uint64 public immutable callbackGasLimit;
    /// @notice Seconds after the fill deadline before an unfilled order may be refunded. Covers clock skew between
    ///         chains and the time a last-second fill needs to reach the hub.
    uint256 public immutable refundGrace;

    mapping(uint256 chainId => address spoke) public spokes;
    mapping(bytes32 orderId => Track) public orders;

    uint256 public settledCount;
    uint256 public refundedCount;
    mapping(address solver => uint256) public fillsBySolver;

    event SpokeAdded(uint256 indexed chainId, address indexed spoke);
    event SpokeRemoved(uint256 indexed chainId, address indexed spoke);
    event OrderTracked(bytes32 indexed orderId, uint256 indexed originChainId, uint256 destinationChainId);
    event FillBuffered(bytes32 indexed orderId, address indexed solver);
    event SettlementRequested(
        bytes32 indexed orderId, uint256 indexed originChainId, address solver, address repayTo
    );
    event RefundRequested(bytes32 indexed orderId, uint256 indexed originChainId);
    event OrderFinalized(bytes32 indexed orderId, Phase phase);
    event Conflict(bytes32 indexed orderId, Phase phase, uint256 topic0);

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    /// @dev `payable` so the hub can be funded with REACT for its reactions at deployment.
    constructor(uint64 callbackGasLimit_, uint256 refundGrace_) payable {
        owner = msg.sender;
        callbackGasLimit = callbackGasLimit_;
        refundGrace = refundGrace_;
    }

    // ------------------------------------------------------------------ admin

    /// @notice Register the spoke on `chainId` and subscribe to its events.
    function addSpoke(uint256 chainId, address spoke) external onlyOwner {
        if (spoke == address(0)) revert UnknownSpoke();
        address previous = spokes[chainId];
        spokes[chainId] = spoke;
        emit SpokeAdded(chainId, spoke);
        if (previous != address(0)) _setSubscriptions(chainId, previous, false);
        _setSubscriptions(chainId, spoke, true);
    }

    /// @notice Stop following a spoke (and stop paying for its events).
    function removeSpoke(uint256 chainId) external onlyOwner {
        address spoke = spokes[chainId];
        if (spoke == address(0)) revert UnknownSpoke();
        delete spokes[chainId];
        emit SpokeRemoved(chainId, spoke);
        _setSubscriptions(chainId, spoke, false);
    }

    /// @notice Settle outstanding debt to the system contract from this contract's balance.
    function coverDebt() external {
        _coverDebt();
    }

    /// @notice Recover unused REACT.
    function withdraw(address payable to, uint256 amount) external onlyOwner {
        _pay(to, amount);
    }

    // ------------------------------------------------------------------ reactive entry point

    /// @inheritdoc IReactive
    function react(LogRecord calldata log_) external onlySystem {
        // Only logs emitted by a registered spoke count. Anything else is ignored (never revert: reverts are billed).
        if (log_.contractAddress == address(0) || spokes[log_.chainId] != log_.contractAddress) return;

        bytes32 orderId = bytes32(log_.topic1);
        uint256 topic0 = log_.topic0;

        if (topic0 == FILLED_TOPIC) {
            // forge-lint: disable-next-line(unsafe-typecast) -- topic2 is an indexed address (left-padded)
            _onFilled(orderId, address(uint160(log_.topic2)), abi.decode(log_.data, (address)));
        } else if (topic0 == OPENED_TOPIC) {
            _onOpened(orderId, log_);
        } else if (topic0 == SETTLED_TOPIC) {
            _onFinal(orderId, Phase.Settled);
        } else if (topic0 == REFUNDED_TOPIC) {
            _onFinal(orderId, Phase.Refunded);
        } else if (topic0 == RESOLUTION_TOPIC) {
            _onResolutionRequested(orderId);
        }
    }

    // ------------------------------------------------------------------ state machine

    function _onOpened(bytes32 orderId, LogRecord calldata log_) internal {
        Order memory order = abi.decode(log_.data, (Order));
        // The order must really belong to the spoke that emitted it, and its id must match its contents.
        if (
            order.originChainId != log_.chainId || order.originSpoke != log_.contractAddress
                || order.id() != orderId
        ) return;

        Track storage t = orders[orderId];
        if (t.phase != Phase.None && t.phase != Phase.FillPending) return; // duplicate delivery

        // Both values come from a verified order: the spoke bounds fillDeadline to now + maxFillWindow (<= 30 days)
        // and originChainId is that spoke's block.chainid, so neither can exceed uint64.
        // forge-lint: disable-next-line(unsafe-typecast)
        t.fillDeadline = uint64(order.fillDeadline);
        // forge-lint: disable-next-line(unsafe-typecast)
        t.originChainId = uint64(order.originChainId);
        t.originSpoke = order.originSpoke;
        emit OrderTracked(orderId, order.originChainId, order.destinationChainId);

        if (t.phase == Phase.FillPending) {
            _requestSettle(orderId, t);
        } else {
            t.phase = Phase.Open;
        }
    }

    function _onFilled(bytes32 orderId, address solver, address repayTo) internal {
        Track storage t = orders[orderId];
        if (t.phase == Phase.Open) {
            t.solver = solver;
            t.repayTo = repayTo;
            _requestSettle(orderId, t);
        } else if (t.phase == Phase.None) {
            // The fill beat the Opened log to the hub. Remember it; settle when the order arrives.
            t.phase = Phase.FillPending;
            t.solver = solver;
            t.repayTo = repayTo;
            emit FillBuffered(orderId, solver);
        } else if (t.phase == Phase.Refunding || t.phase == Phase.Refunded) {
            emit Conflict(orderId, t.phase, FILLED_TOPIC);
        }
        // FillPending / Settling / Settled: duplicate delivery, nothing to do.
    }

    function _onResolutionRequested(bytes32 orderId) internal {
        Track storage t = orders[orderId];
        if (t.phase == Phase.Settling) {
            _requestSettle(orderId, t); // retry a settlement that did not land
        } else if (t.phase == Phase.Refunding) {
            _requestRefund(orderId, t); // retry a refund that did not land
        } else if (t.phase == Phase.Open && block.timestamp > uint256(t.fillDeadline) + refundGrace) {
            _requestRefund(orderId, t);
        }
    }

    function _onFinal(bytes32 orderId, Phase phase) internal {
        Track storage t = orders[orderId];
        if (t.phase == Phase.Settled || t.phase == Phase.Refunded) return;
        if (phase == Phase.Settled) {
            settledCount++;
            if (t.solver != address(0)) fillsBySolver[t.solver]++;
        } else {
            refundedCount++;
        }
        t.phase = phase;
        emit OrderFinalized(orderId, phase);
    }

    function _requestSettle(bytes32 orderId, Track storage t) internal {
        t.phase = Phase.Settling;
        emit SettlementRequested(orderId, t.originChainId, t.solver, t.repayTo);
        _callback(t, abi.encodeCall(ISnapfillSpoke.settle, (address(0), orderId, t.repayTo)));
    }

    function _requestRefund(bytes32 orderId, Track storage t) internal {
        t.phase = Phase.Refunding;
        emit RefundRequested(orderId, t.originChainId);
        _callback(t, abi.encodeCall(ISnapfillSpoke.refund, (address(0), orderId)));
    }

    /// @dev The first payload argument is `address(0)`: Reactive Network replaces it with this contract's address,
    ///      which the spoke checks with `onlyCallbackSender`.
    function _callback(Track storage t, bytes memory payload) internal {
        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({
                chainId: t.originChainId,
                recipient: t.originSpoke,
                gasLimit: callbackGasLimit,
                payload: payload
            })
        );
    }

    // ------------------------------------------------------------------ subscriptions

    /// @dev subscribe() and unsubscribe() take identical arguments; an unsubscribe that differs does nothing.
    function _setSubscriptions(uint256 chainId, address spoke, bool on) internal {
        uint256[5] memory topics =
            [FILLED_TOPIC, OPENED_TOPIC, SETTLED_TOPIC, REFUNDED_TOPIC, RESOLUTION_TOPIC];
        // forge-lint: disable-next-item(calls-loop) -- 5 calls to the trusted system contract
        for (uint256 i; i < topics.length; ++i) {
            if (on) {
                SYSTEM.subscribe(chainId, spoke, topics[i], REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
            } else {
                SYSTEM.unsubscribe(
                    chainId, spoke, topics[i], REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE
                );
            }
        }
    }
}
