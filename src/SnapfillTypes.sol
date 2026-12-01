// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @notice A cross-chain swap intent. The user locks `inputAmount` of `inputToken` on the origin chain;
///         any solver may deliver `outputAmount` of `outputToken` to `recipient` on the destination chain
///         before `fillDeadline`. The Reactive hub then releases the locked input to the solver.
/// @dev    The order id is `keccak256(abi.encode(order))`. Both spokes and the hub derive it the same way, so a
///         fill can only ever settle the exact order it was made for (tokens, amounts, recipient, chains, deadline).
struct Order {
    address user; // depositor on the origin chain; refunds go here
    address inputToken; // token locked on the origin chain
    uint256 inputAmount;
    address outputToken; // token delivered on the destination chain
    uint256 outputAmount;
    address recipient; // receives the output on the destination chain
    uint256 originChainId;
    address originSpoke; // SnapfillSpoke holding the escrow
    uint256 destinationChainId;
    address destinationSpoke; // SnapfillSpoke where the fill must happen
    uint256 fillDeadline; // unix seconds; fills after this revert
    uint256 nonce; // per-user counter assigned by the origin spoke
}

/// @notice What a user supplies to open an order; the origin spoke fills in the rest.
struct OrderRequest {
    address inputToken;
    uint256 inputAmount;
    address outputToken;
    uint256 outputAmount;
    address recipient;
    uint256 destinationChainId;
    address destinationSpoke;
    uint256 fillDeadline;
}

library OrderLib {
    function id(Order memory order) internal pure returns (bytes32) {
        return keccak256(abi.encode(order));
    }
}
