// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Order} from "../SnapfillTypes.sol";

/// @notice Events and callback entry points of a Snapfill spoke. The Reactive hub subscribes to these events
///         and calls `settle` / `refund` back through the Reactive callback proxy.
interface ISnapfillSpoke {
    /// @notice Origin side: a user locked funds for a cross-chain order.
    event Opened(bytes32 indexed orderId, address indexed user, Order order);
    /// @notice Destination side: a solver delivered the output to the recipient.
    event Filled(bytes32 indexed orderId, address indexed solver, address repayTo);
    /// @notice Origin side: the hub released the escrow to the solver.
    event Settled(bytes32 indexed orderId, address indexed repayTo, uint256 amount);
    /// @notice Origin side: the escrow went back to the user.
    event Refunded(bytes32 indexed orderId, address indexed user, uint256 amount);
    /// @notice Origin side: someone asked the hub to resolve an order (retry a settlement or refund an expired order).
    event ResolutionRequested(bytes32 indexed orderId, address indexed requester);
    /// @notice A callback arrived for an order that was already resolved (callbacks are idempotent).
    event CallbackIgnored(bytes32 indexed orderId, uint8 status);

    /// @dev Callback from the hub. The first argument is overwritten by Reactive Network with the hub address.
    function settle(address hub, bytes32 orderId, address repayTo) external;

    /// @dev Callback from the hub. The first argument is overwritten by Reactive Network with the hub address.
    function refund(address hub, bytes32 orderId) external;
}
