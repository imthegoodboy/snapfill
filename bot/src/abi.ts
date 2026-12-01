import { parseAbi } from "viem";

const ORDER_STRUCT =
  "struct Order { address user; address inputToken; uint256 inputAmount; address outputToken; uint256 outputAmount; address recipient; uint256 originChainId; address originSpoke; uint256 destinationChainId; address destinationSpoke; uint256 fillDeadline; uint256 nonce; }";
const REQUEST_STRUCT =
  "struct OrderRequest { address inputToken; uint256 inputAmount; address outputToken; uint256 outputAmount; address recipient; uint256 destinationChainId; address destinationSpoke; uint256 fillDeadline; }";

export const spokeAbi = parseAbi([
  ORDER_STRUCT,
  REQUEST_STRUCT,
  "event Opened(bytes32 indexed orderId, address indexed user, Order order)",
  "event Filled(bytes32 indexed orderId, address indexed solver, address repayTo)",
  "event Settled(bytes32 indexed orderId, address indexed repayTo, uint256 amount)",
  "event Refunded(bytes32 indexed orderId, address indexed user, uint256 amount)",
  "event ResolutionRequested(bytes32 indexed orderId, address indexed requester)",
  "event CallbackIgnored(bytes32 indexed orderId, uint8 status)",
  "function open(OrderRequest req) returns (bytes32 orderId, Order order)",
  "function fill(Order order, address repayTo)",
  "function requestResolution(bytes32 orderId)",
  "struct Escrow { uint8 status; uint64 closedAt; address paidTo; uint64 openedAt; Order order; }",
  "struct Fill { address solver; uint64 filledAt; address repayTo; }",
  "function escrowOf(bytes32 orderId) view returns (Escrow)",
  "function fills(bytes32 orderId) view returns (address solver, uint64 filledAt, address repayTo)",
  "function openedCount() view returns (uint256)",
  "function filledCount() view returns (uint256)",
  "function recentOrders(uint256 skip, uint256 limit) view returns (bytes32[] ids, Escrow[] escrows)",
  "function userOrders(address user, uint256 skip, uint256 limit) view returns (bytes32[] ids, Escrow[] escrows)",
  "function fillsOf(bytes32[] orderIds) view returns (Fill[])",
]);

export const hubAbi = parseAbi([
  "event OrderTracked(bytes32 indexed orderId, uint256 indexed originChainId, uint256 destinationChainId)",
  "event FillBuffered(bytes32 indexed orderId, address indexed solver)",
  "event SettlementRequested(bytes32 indexed orderId, uint256 indexed originChainId, address solver, address repayTo)",
  "event RefundRequested(bytes32 indexed orderId, uint256 indexed originChainId)",
  "event OrderFinalized(bytes32 indexed orderId, uint8 phase)",
  "function settledCount() view returns (uint256)",
  "function refundedCount() view returns (uint256)",
  "function fillsBySolver(address) view returns (uint256)",
  "function orders(bytes32) view returns (uint8 phase, uint64 fillDeadline, uint64 originChainId, address originSpoke, address solver, address repayTo)",
]);

export const systemAbi = parseAbi([
  "function debt(address) view returns (uint256)",
  "function reserves(address) view returns (uint256)",
]);

export const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
  "function faucet()",
]);
