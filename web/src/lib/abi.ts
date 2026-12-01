import { parseAbi } from "viem";

const ORDER =
  "struct Order { address user; address inputToken; uint256 inputAmount; address outputToken; uint256 outputAmount; address recipient; uint256 originChainId; address originSpoke; uint256 destinationChainId; address destinationSpoke; uint256 fillDeadline; uint256 nonce; }";

export const spokeAbi = parseAbi([
  ORDER,
  "struct OrderRequest { address inputToken; uint256 inputAmount; address outputToken; uint256 outputAmount; address recipient; uint256 destinationChainId; address destinationSpoke; uint256 fillDeadline; }",
  "struct Escrow { uint8 status; uint64 closedAt; address paidTo; uint64 openedAt; Order order; }",
  "struct Fill { address solver; uint64 filledAt; address repayTo; }",

  "event Opened(bytes32 indexed orderId, address indexed user, Order order)",
  "event Filled(bytes32 indexed orderId, address indexed solver, address repayTo)",
  "event Settled(bytes32 indexed orderId, address indexed repayTo, uint256 amount)",
  "event Refunded(bytes32 indexed orderId, address indexed user, uint256 amount)",
  "event ResolutionRequested(bytes32 indexed orderId, address indexed requester)",

  "function open(OrderRequest req) returns (bytes32 orderId, Order order)",
  "function fill(Order order, address repayTo)",
  "function requestResolution(bytes32 orderId)",
  "function emergencyRefund(bytes32 orderId)",

  "function escrowOf(bytes32 orderId) view returns (Escrow)",
  "function fills(bytes32 orderId) view returns (address solver, uint64 filledAt, address repayTo)",
  "function fillsOf(bytes32[] orderIds) view returns (Fill[])",
  "function openedCount() view returns (uint256)",
  "function filledCount() view returns (uint256)",
  "function recentOrders(uint256 skip, uint256 limit) view returns (bytes32[] ids, Escrow[] escrows)",
  "function userOrders(address user, uint256 skip, uint256 limit) view returns (bytes32[] ids, Escrow[] escrows)",
  "function maxFillWindow() view returns (uint256)",
  "function emergencyDelay() view returns (uint256)",

  "error WrongChain()",
  "error WrongSpoke()",
  "error SameChain()",
  "error ZeroAmount()",
  "error ZeroAddress()",
  "error BadDeadline()",
  "error OrderExists()",
  "error OrderNotOpen()",
  "error AlreadyFilled()",
  "error FillExpired()",
  "error NotUser()",
  "error TooEarly()",
  "error TransferFailed(address token)",
]);

export const tokenAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function faucet()",
  "function FAUCET_AMOUNT() view returns (uint256)",
]);

export const hubAbi = parseAbi([
  "event SettlementRequested(bytes32 indexed orderId, uint256 indexed originChainId, address solver, address repayTo)",
  "event RefundRequested(bytes32 indexed orderId, uint256 indexed originChainId)",
  "function orders(bytes32) view returns (uint8 phase, uint64 fillDeadline, uint64 originChainId, address originSpoke, address solver, address repayTo)",
  "function settledCount() view returns (uint256)",
  "function refundedCount() view returns (uint256)",
  "function refundGrace() view returns (uint256)",
  "function fillsBySolver(address) view returns (uint256)",
]);

/** SnapfillSpoke.Status */
export const Status = { None: 0, Open: 1, Settled: 2, Refunded: 3 } as const;

/** SnapfillHub.Phase */
export const Phase = { None: 0, Open: 1, FillPending: 2, Settling: 3, Refunding: 4, Settled: 5, Refunded: 6 } as const;
