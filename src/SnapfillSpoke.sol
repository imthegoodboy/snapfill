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
///
///         The spoke also keeps an on-chain index of its orders and fills (global and per user), so a front end can
///         read the full history with a few view calls instead of scanning event logs.
contract SnapfillSpoke is AbstractCallback, ISnapfillSpoke {
    using OrderLib for Order;
    using SafeTransferLib for address;

    enum Status {
        None,
        Open,
        Settled,
        Refunded
    }

    /// @dev Everything a settle/refund callback writes lives in the first slot (status, closedAt, paidTo), which
    ///      keeps callbacks cheap: the callback proxy itself consumes a large part of the callback gas limit.
    struct Escrow {
        Status status;
        uint64 closedAt; // when it was settled or refunded (unix seconds)
        address paidTo; // solver's repayTo after a settlement, the user after a refund
        uint64 openedAt;
        Order order;
    }

    struct Fill {
        address solver;
        uint64 filledAt;
        address repayTo;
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

    uint256 public constant MAX_PAGE = 100;

    /// @notice Longest fill window a user may request.
    uint256 public immutable maxFillWindow;
    /// @notice Delay after the deadline before a user may refund without the hub (liveness fallback).
    uint256 public immutable emergencyDelay;

    /// @notice Per-user order counter, part of the order id.
    mapping(address user => uint256) public nonces;
    /// @notice Destination side: who filled an order (first fill wins).
    mapping(bytes32 orderId => Fill) public fills;

    mapping(bytes32 orderId => Escrow) internal _escrows;
    bytes32[] internal _openedIds;
    bytes32[] internal _filledIds;
    mapping(address user => bytes32[]) internal _userOrders;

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
        Escrow storage e = _escrows[orderId];
        if (e.status != Status.None) revert OrderExists();

        e.status = Status.Open;
        // forge-lint: disable-next-line(unsafe-typecast) -- unix seconds fit in uint64 for ~585 billion years
        e.openedAt = uint64(block.timestamp);
        e.order = order;
        _openedIds.push(orderId);
        _userOrders[msg.sender].push(orderId);

        req.inputToken.safeTransferFrom(msg.sender, address(this), req.inputAmount);
        emit Opened(orderId, msg.sender, order);
    }

    /// @notice Ask the hub to resolve an open order: it re-sends a lost settlement, or refunds an expired,
    ///         unfilled order. Anyone may call it; funds only ever go to the solver or back to the user.
    function requestResolution(bytes32 orderId) external {
        if (_escrows[orderId].status != Status.Open) revert OrderNotOpen();
        emit ResolutionRequested(orderId, msg.sender);
    }

    /// @notice Liveness fallback if Reactive Network is unavailable for a long time after the deadline.
    function emergencyRefund(bytes32 orderId) external {
        Escrow storage e = _escrows[orderId];
        if (e.status != Status.Open) revert OrderNotOpen();
        if (msg.sender != e.order.user) revert NotUser();
        if (block.timestamp <= e.order.fillDeadline + emergencyDelay) revert TooEarly();
        _close(orderId, e, Status.Refunded, e.order.user);
    }

    /// @inheritdoc ISnapfillSpoke
    function settle(address hub, bytes32 orderId, address repayTo)
        external
        onlyServiceProvider
        onlyCallbackSender(hub)
    {
        Escrow storage e = _escrows[orderId];
        if (e.status != Status.Open) {
            emit CallbackIgnored(orderId, uint8(e.status));
            return;
        }
        _close(orderId, e, Status.Settled, repayTo);
    }

    /// @inheritdoc ISnapfillSpoke
    function refund(address hub, bytes32 orderId) external onlyServiceProvider onlyCallbackSender(hub) {
        Escrow storage e = _escrows[orderId];
        if (e.status != Status.Open || block.timestamp <= e.order.fillDeadline) {
            emit CallbackIgnored(orderId, uint8(e.status));
            return;
        }
        _close(orderId, e, Status.Refunded, e.order.user);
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
        if (fills[orderId].solver != address(0)) revert AlreadyFilled();
        // forge-lint: disable-next-line(unsafe-typecast) -- unix seconds fit in uint64 for ~585 billion years
        fills[orderId] = Fill({solver: msg.sender, filledAt: uint64(block.timestamp), repayTo: repayTo});
        _filledIds.push(orderId);

        order.outputToken.safeTransferFrom(msg.sender, order.recipient, order.outputAmount);
        emit Filled(orderId, msg.sender, repayTo);
    }

    // ------------------------------------------------------------------ views

    function computeOrderId(Order calldata order) external pure returns (bytes32) {
        return OrderLib.id(order);
    }

    function escrowOf(bytes32 orderId) external view returns (Escrow memory) {
        return _escrows[orderId];
    }

    function openedCount() external view returns (uint256) {
        return _openedIds.length;
    }

    function filledCount() external view returns (uint256) {
        return _filledIds.length;
    }

    function userOrderCount(address user) external view returns (uint256) {
        return _userOrders[user].length;
    }

    /// @notice Orders opened on this spoke, newest first. `skip` newest orders are skipped (for paging).
    function recentOrders(uint256 skip, uint256 limit)
        external
        view
        returns (bytes32[] memory ids, Escrow[] memory)
    {
        ids = _newestFirst(_openedIds, skip, limit);
        return (ids, _escrowsOf(ids));
    }

    /// @notice Orders a user opened on this spoke, newest first.
    function userOrders(address user, uint256 skip, uint256 limit)
        external
        view
        returns (bytes32[] memory ids, Escrow[] memory)
    {
        ids = _newestFirst(_userOrders[user], skip, limit);
        return (ids, _escrowsOf(ids));
    }

    /// @notice Fills made on this spoke, newest first.
    function recentFills(uint256 skip, uint256 limit)
        external
        view
        returns (bytes32[] memory ids, Fill[] memory out)
    {
        ids = _newestFirst(_filledIds, skip, limit);
        out = new Fill[](ids.length);
        for (uint256 i; i < ids.length; ++i) {
            out[i] = fills[ids[i]];
        }
    }

    /// @notice Fill records for orders that were opened on another chain (zero solver = not filled).
    function fillsOf(bytes32[] calldata orderIds) external view returns (Fill[] memory out) {
        out = new Fill[](orderIds.length);
        for (uint256 i; i < orderIds.length; ++i) {
            out[i] = fills[orderIds[i]];
        }
    }

    // ------------------------------------------------------------------ upkeep

    /// @notice Pay any outstanding callback debt to the proxy from this contract's ETH balance.
    function coverDebt() external {
        _coverDebt();
    }

    // ------------------------------------------------------------------ internal

    function _close(bytes32 orderId, Escrow storage e, Status status, address to) internal {
        e.status = status;
        // forge-lint: disable-next-line(unsafe-typecast) -- unix seconds fit in uint64 for ~585 billion years
        e.closedAt = uint64(block.timestamp);
        e.paidTo = to;
        uint256 amount = e.order.inputAmount;
        e.order.inputToken.safeTransfer(to, amount);
        if (status == Status.Settled) emit Settled(orderId, to, amount);
        else emit Refunded(orderId, to, amount);
    }

    function _newestFirst(bytes32[] storage list, uint256 skip, uint256 limit)
        internal
        view
        returns (bytes32[] memory ids)
    {
        uint256 len = list.length;
        if (skip >= len) return new bytes32[](0);
        if (limit > MAX_PAGE) limit = MAX_PAGE;
        uint256 n = len - skip < limit ? len - skip : limit;
        ids = new bytes32[](n);
        for (uint256 i; i < n; ++i) {
            ids[i] = list[len - 1 - skip - i];
        }
    }

    function _escrowsOf(bytes32[] memory ids) internal view returns (Escrow[] memory out) {
        out = new Escrow[](ids.length);
        for (uint256 i; i < ids.length; ++i) {
            out[i] = _escrows[ids[i]];
        }
    }
}
