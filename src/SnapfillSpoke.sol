// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {IPayable} from "@reactive/src/interfaces/IPayable.sol";
import {AbstractCallback} from "@reactive/src/base/AbstractCallback.sol";

import {Order, OrderRequest, OrderLib} from "./SnapfillTypes.sol";
import {ISnapfillSpoke} from "./interfaces/ISnapfillSpoke.sol";
import {SafeTransferLib} from "./libraries/SafeTransferLib.sol";

/// @title SnapfillSpoke
/// @notice One contract per chain (Base Sepolia, Unichain Sepolia). It plays both roles of a cross-chain swap:
///         - origin:      users `open` orders and their input is held in escrow here;
///         - destination: solvers `fill` orders by paying the recipient directly.
///         It never trusts a solver's claim. Escrow is released only by the Snapfill hub, a Reactive contract that
///         watched the `Filled` event on the other chain and calls `settle` here through the callback proxy.
contract SnapfillSpoke is AbstractCallback, ISnapfillSpoke {
    using OrderLib for Order;
    using SafeTransferLib for address;

    enum Status {
        None,
        Open,
        Settled,
        Refunded
    }

    struct Escrow {
        Status status;
        address user;
        address inputToken;
        uint64 fillDeadline;
        uint256 inputAmount;
    }

    error WrongChain();
    error WrongSpoke();
    error SameChain();
    error ZeroAmount();
    error ZeroAddress();
    error BadDeadline();
    error OrderExists();
    error OrderNotOpen();
    error AlreadyFilled();
    error FillExpired();
    error NotUser();
    error TooEarly();

    /// @notice Longest fill window a user may request.
    uint256 public immutable maxFillWindow;
    /// @notice Delay after the deadline before a user may refund without the hub (liveness fallback).
    uint256 public immutable emergencyDelay;

    /// @notice Origin side: escrowed orders.
    mapping(bytes32 orderId => Escrow) public escrows;
    /// @notice Destination side: who filled an order (first fill wins).
    mapping(bytes32 orderId => address solver) public filledBy;
    /// @notice Per-user order counter, part of the order id.
    mapping(address user => uint256) public nonces;

    /// @param callbackProxy_ Reactive callback proxy on this chain.
    /// @param hub_ The Snapfill hub (reactive contract) on Reactive Network; the only allowed callback sender.
    constructor(IPayable callbackProxy_, address hub_, uint256 maxFillWindow_, uint256 emergencyDelay_)
        payable
        AbstractCallback(callbackProxy_, hub_)
    {
        if (hub_ == address(0)) revert ZeroAddress();
        if (maxFillWindow_ == 0 || maxFillWindow_ > 30 days) revert BadDeadline();
        maxFillWindow = maxFillWindow_;
        emergencyDelay = emergencyDelay_;
    }

    // ------------------------------------------------------------------ origin side

    /// @notice Lock `req.inputAmount` of `req.inputToken` and publish the order for solvers.
    function open(OrderRequest calldata req) external returns (bytes32 orderId, Order memory order) {
        if (req.inputAmount == 0 || req.outputAmount == 0) revert ZeroAmount();
        if (req.recipient == address(0) || req.destinationSpoke == address(0)) revert ZeroAddress();
        if (req.destinationChainId == block.chainid) revert SameChain();
        if (req.fillDeadline <= block.timestamp || req.fillDeadline > block.timestamp + maxFillWindow) {
            revert BadDeadline();
        }

        order = Order({
            user: msg.sender,
            inputToken: req.inputToken,
            inputAmount: req.inputAmount,
            outputToken: req.outputToken,
            outputAmount: req.outputAmount,
            recipient: req.recipient,
            originChainId: block.chainid,
            originSpoke: address(this),
            destinationChainId: req.destinationChainId,
            destinationSpoke: req.destinationSpoke,
            fillDeadline: req.fillDeadline,
            nonce: nonces[msg.sender]++
        });
        orderId = order.id();
        if (escrows[orderId].status != Status.None) revert OrderExists();

        escrows[orderId] = Escrow({
            status: Status.Open,
            user: msg.sender,
            inputToken: req.inputToken,
            // forge-lint: disable-next-line(unsafe-typecast) -- bounded above by block.timestamp + 30 days
            fillDeadline: uint64(req.fillDeadline),
            inputAmount: req.inputAmount
        });
        req.inputToken.safeTransferFrom(msg.sender, address(this), req.inputAmount);

        emit Opened(orderId, msg.sender, order);
    }

    /// @notice Ask the hub to resolve an open order: it re-sends a lost settlement, or refunds an expired,
    ///         unfilled order. Anyone may call it; funds only ever go to the solver or back to the user.
    function requestResolution(bytes32 orderId) external {
        if (escrows[orderId].status != Status.Open) revert OrderNotOpen();
        emit ResolutionRequested(orderId, msg.sender);
    }

    /// @notice Liveness fallback if Reactive Network is unavailable for a long time after the deadline.
    function emergencyRefund(bytes32 orderId) external {
        Escrow storage e = escrows[orderId];
        if (e.status != Status.Open) revert OrderNotOpen();
        if (msg.sender != e.user) revert NotUser();
        if (block.timestamp <= uint256(e.fillDeadline) + emergencyDelay) revert TooEarly();
        _refund(orderId, e);
    }

    /// @inheritdoc ISnapfillSpoke
    function settle(address hub, bytes32 orderId, address repayTo)
        external
        onlyServiceProvider
        onlyCallbackSender(hub)
    {
        Escrow storage e = escrows[orderId];
        if (e.status != Status.Open) {
            emit CallbackIgnored(orderId, uint8(e.status));
            return;
        }
        e.status = Status.Settled;
        e.inputToken.safeTransfer(repayTo, e.inputAmount);
        emit Settled(orderId, repayTo, e.inputAmount);
    }

    /// @inheritdoc ISnapfillSpoke
    function refund(address hub, bytes32 orderId) external onlyServiceProvider onlyCallbackSender(hub) {
        Escrow storage e = escrows[orderId];
        if (e.status != Status.Open || block.timestamp <= e.fillDeadline) {
            emit CallbackIgnored(orderId, uint8(e.status));
            return;
        }
        _refund(orderId, e);
    }

    // ------------------------------------------------------------------ destination side

    /// @notice Deliver `order.outputAmount` of `order.outputToken` to the recipient. The solver is repaid the
    ///         escrowed input on the origin chain, to `repayTo`, as soon as the hub sees this fill.
    function fill(Order calldata order, address repayTo) external {
        if (order.destinationChainId != block.chainid) revert WrongChain();
        if (order.destinationSpoke != address(this)) revert WrongSpoke();
        if (block.timestamp > order.fillDeadline) revert FillExpired();
        if (repayTo == address(0)) revert ZeroAddress();

        bytes32 orderId = OrderLib.id(order);
        if (filledBy[orderId] != address(0)) revert AlreadyFilled();
        filledBy[orderId] = msg.sender;

        order.outputToken.safeTransferFrom(msg.sender, order.recipient, order.outputAmount);
        emit Filled(orderId, msg.sender, repayTo);
    }

    // ------------------------------------------------------------------ views & upkeep

    function computeOrderId(Order calldata order) external pure returns (bytes32) {
        return OrderLib.id(order);
    }

    /// @notice Pay any outstanding callback debt to the proxy from this contract's ETH balance.
    function coverDebt() external {
        _coverDebt();
    }

    function _refund(bytes32 orderId_, Escrow storage e) internal {
        e.status = Status.Refunded;
        e.inputToken.safeTransfer(e.user, e.inputAmount);
        emit Refunded(orderId_, e.user, e.inputAmount);
    }
}
