// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test, Vm} from "forge-std/Test.sol";

import {IPayable} from "@reactive/src/interfaces/IPayable.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";
import {AbstractPayer} from "@reactive/src/base/AbstractPayer.sol";
import {AbstractCallback} from "@reactive/src/base/AbstractCallback.sol";

import {SnapfillHub} from "../src/SnapfillHub.sol";
import {SnapfillSpoke} from "../src/SnapfillSpoke.sol";
import {ISnapfillSpoke} from "../src/interfaces/ISnapfillSpoke.sol";
import {Order, OrderRequest, OrderLib} from "../src/SnapfillTypes.sol";
import {TestToken} from "../src/mocks/TestToken.sol";
import {MockSystem} from "./mocks/MockSystem.sol";

/// @notice End-to-end tests of the Snapfill loop on one EVM. Two spokes stand in for Base Sepolia and Unichain
///         Sepolia (switched with vm.chainId), MockSystem stands in for Reactive Network, and callbacks are
///         replayed exactly as the network would: first argument overwritten with the hub address, sent by the proxy.
contract SnapfillTest is Test {
    using OrderLib for Order;

    address constant SYSTEM = 0x8888888888888888888888888888888888888888;
    uint256 constant BASE = 84532;
    uint256 constant UNI = 1301;
    uint64 constant CB_GAS = 300_000;
    uint256 constant GRACE = 60;
    uint256 constant MAX_WINDOW = 1 hours;
    uint256 constant EMERGENCY = 1 days;

    address proxyBase = makeAddr("callbackProxyBase");
    address proxyUni = makeAddr("callbackProxyUni");
    address owner = makeAddr("owner");
    address user = makeAddr("user");
    address recipient = makeAddr("recipient");
    address solver = makeAddr("solver");
    address solverRepay = makeAddr("solverRepay");

    MockSystem sys;
    SnapfillHub hub;
    SnapfillSpoke baseSpoke;
    SnapfillSpoke uniSpoke;
    TestToken usdcBase;
    TestToken usdcUni;

    function setUp() public {
        vm.warp(1_760_000_000);
        vm.etch(SYSTEM, address(new MockSystem()).code);
        sys = MockSystem(payable(SYSTEM));

        vm.prank(owner);
        hub = new SnapfillHub(CB_GAS, GRACE);

        baseSpoke = new SnapfillSpoke(IPayable(payable(proxyBase)), address(hub), MAX_WINDOW, EMERGENCY);
        uniSpoke = new SnapfillSpoke(IPayable(payable(proxyUni)), address(hub), MAX_WINDOW, EMERGENCY);

        vm.startPrank(owner);
        hub.addSpoke(BASE, address(baseSpoke));
        hub.addSpoke(UNI, address(uniSpoke));
        vm.stopPrank();

        usdcBase = new TestToken("Test USDC", "tUSDC", 6);
        usdcUni = new TestToken("Test USDC", "tUSDC", 6);

        usdcBase.mint(user, 1_000e6);
        usdcUni.mint(user, 1_000e6);
        usdcBase.mint(solver, 1_000e6);
        usdcUni.mint(solver, 1_000e6);

        vm.prank(user);
        usdcBase.approve(address(baseSpoke), type(uint256).max);
        vm.prank(user);
        usdcUni.approve(address(uniSpoke), type(uint256).max);
        vm.prank(solver);
        usdcUni.approve(address(uniSpoke), type(uint256).max);
        vm.prank(solver);
        usdcBase.approve(address(baseSpoke), type(uint256).max);
    }

    // ================================================================== helpers

    function _request(SnapfillSpoke dest, uint256 destChain, address outToken, address inToken)
        internal
        view
        returns (OrderRequest memory)
    {
        return OrderRequest({
            inputToken: inToken,
            inputAmount: 100e6,
            outputToken: outToken,
            outputAmount: 99.9e6,
            recipient: recipient,
            destinationChainId: destChain,
            destinationSpoke: address(dest),
            fillDeadline: block.timestamp + 5 minutes
        });
    }

    /// @dev Opens Base -> Unichain and returns the order plus its Opened log as Reactive would see it.
    function _openBaseToUni()
        internal
        returns (bytes32 id, Order memory order, IReactive.LogRecord memory rec)
    {
        return _open(baseSpoke, BASE, _request(uniSpoke, UNI, address(usdcUni), address(usdcBase)));
    }

    function _open(SnapfillSpoke origin, uint256 originChain, OrderRequest memory req)
        internal
        returns (bytes32 id, Order memory order, IReactive.LogRecord memory rec)
    {
        vm.chainId(originChain);
        vm.recordLogs();
        vm.prank(user);
        (id, order) = origin.open(req);
        rec = _find(vm.getRecordedLogs(), address(origin), ISnapfillSpoke.Opened.selector, originChain);
    }

    function _fill(SnapfillSpoke dest, uint256 destChain, Order memory order)
        internal
        returns (IReactive.LogRecord memory rec)
    {
        vm.chainId(destChain);
        vm.recordLogs();
        vm.prank(solver);
        dest.fill(order, solverRepay);
        rec = _find(vm.getRecordedLogs(), address(dest), ISnapfillSpoke.Filled.selector, destChain);
    }

    function _find(Vm.Log[] memory logs, address emitter, bytes32 topic0, uint256 chainId)
        internal
        pure
        returns (IReactive.LogRecord memory rec)
    {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == emitter && logs[i].topics[0] == topic0) {
                return _toRecord(logs[i], chainId);
            }
        }
        revert("log not found");
    }

    function _toRecord(Vm.Log memory l, uint256 chainId)
        internal
        pure
        returns (IReactive.LogRecord memory rec)
    {
        rec.chainId = chainId;
        rec.contractAddress = l.emitter;
        rec.topic0 = uint256(l.topics[0]);
        if (l.topics.length > 1) rec.topic1 = uint256(l.topics[1]);
        if (l.topics.length > 2) rec.topic2 = uint256(l.topics[2]);
        if (l.topics.length > 3) rec.topic3 = uint256(l.topics[3]);
        rec.data = l.data;
        rec.opCode = l.topics.length;
    }

    function _react(IReactive.LogRecord memory rec) internal {
        vm.prank(SYSTEM);
        hub.react(rec);
    }

    /// @dev Gas the callback proxy keeps for itself (measured on Base Sepolia with Reactive MCP trace_origin_event:
    ///      ~130k proxy overhead + ~24.2k intrinsic). Only the rest of the callback gas limit reaches the spoke.
    uint256 constant PROXY_OVERHEAD = 154_200;

    uint256 lastCallbackGas;

    /// @dev Delivers callback #i like Reactive Network: overwrite arg0 with the hub, call from the chain's proxy with
    ///      only the gas that really reaches the target. Returns the logs emitted so they can be fed back to the hub.
    function _deliver(uint256 i) internal returns (Vm.Log[] memory logs) {
        ISystemContract.CallbackConfiguration_V_1_0 memory cb = sys.callbackAt(i);
        bytes memory payload = cb.payload;
        address sender = address(hub);
        assembly {
            mstore(add(payload, 36), sender)
        }
        vm.chainId(cb.chainId);
        address proxy = cb.chainId == BASE ? proxyBase : proxyUni;
        vm.recordLogs();
        vm.prank(proxy);
        uint256 g = gasleft();
        (bool ok, bytes memory ret) = cb.recipient.call{gas: cb.gasLimit - PROXY_OVERHEAD}(payload);
        lastCallbackGas = g - gasleft();
        assertTrue(ok, string(ret));
        logs = vm.getRecordedLogs();
    }

    function _phase(bytes32 id) internal view returns (SnapfillHub.Phase phase) {
        (phase,,,,,) = hub.orders(id);
    }

    function _status(SnapfillSpoke s, bytes32 id) internal view returns (SnapfillSpoke.Status) {
        return s.escrowOf(id).status;
    }

    // ================================================================== wiring

    function test_topicsMatchEventSelectors() public view {
        assertEq(bytes32(hub.OPENED_TOPIC()), ISnapfillSpoke.Opened.selector);
        assertEq(bytes32(hub.FILLED_TOPIC()), ISnapfillSpoke.Filled.selector);
        assertEq(bytes32(hub.SETTLED_TOPIC()), ISnapfillSpoke.Settled.selector);
        assertEq(bytes32(hub.REFUNDED_TOPIC()), ISnapfillSpoke.Refunded.selector);
        assertEq(bytes32(hub.RESOLUTION_TOPIC()), ISnapfillSpoke.ResolutionRequested.selector);
    }

    function test_addSpoke_subscribesToEveryEventOfEachSpoke() public view {
        assertEq(sys.activeSubCount(), 10);
        MockSystem.Sub memory s = sys.sub(0);
        assertEq(s.chainId, BASE);
        assertEq(s.contractAddress, address(baseSpoke));
        assertEq(s.topic0, hub.FILLED_TOPIC());
        assertEq(s.topic1, 0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313ad);
    }

    function test_removeSpoke_unsubscribesExactly() public {
        vm.prank(owner);
        hub.removeSpoke(BASE);
        assertEq(sys.activeSubCount(), 5);
        assertEq(hub.spokes(BASE), address(0));
    }

    function test_adminIsOwnerOnly() public {
        vm.expectRevert(SnapfillHub.NotOwner.selector);
        hub.addSpoke(BASE, address(1));
        vm.expectRevert(SnapfillHub.NotOwner.selector);
        hub.removeSpoke(BASE);
    }

    function test_react_onlySystem() public {
        IReactive.LogRecord memory rec;
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, address(this), SYSTEM));
        hub.react(rec);
    }

    // ================================================================== happy paths

    function test_fullLoop_baseToUnichain() public {
        (bytes32 id, Order memory order, IReactive.LogRecord memory opened) = _openBaseToUni();
        assertEq(usdcBase.balanceOf(address(baseSpoke)), 100e6);

        _react(opened);
        assertEq(uint8(_phase(id)), uint8(SnapfillHub.Phase.Open));
        assertEq(sys.callbackCount(), 0);

        IReactive.LogRecord memory filled = _fill(uniSpoke, UNI, order);
        assertEq(usdcUni.balanceOf(recipient), 99.9e6, "recipient paid on destination");

        _react(filled);
        assertEq(uint8(_phase(id)), uint8(SnapfillHub.Phase.Settling));
        assertEq(sys.callbackCount(), 1);
        ISystemContract.CallbackConfiguration_V_1_0 memory cb = sys.callbackAt(0);
        assertEq(cb.chainId, BASE);
        assertEq(cb.recipient, address(baseSpoke));
        assertEq(cb.gasLimit, CB_GAS);
        assertEq(cb.payload, abi.encodeCall(ISnapfillSpoke.settle, (address(0), id, solverRepay)));

        Vm.Log[] memory logs = _deliver(0);
        assertEq(usdcBase.balanceOf(solverRepay), 100e6, "solver repaid on origin");
        assertEq(uint8(_status(baseSpoke, id)), uint8(SnapfillSpoke.Status.Settled));

        _react(_find(logs, address(baseSpoke), ISnapfillSpoke.Settled.selector, BASE));
        assertEq(uint8(_phase(id)), uint8(SnapfillHub.Phase.Settled));
        assertEq(hub.settledCount(), 1);
        assertEq(hub.fillsBySolver(solver), 1);
    }

    function test_fullLoop_unichainToBase() public {
        (bytes32 id, Order memory order, IReactive.LogRecord memory opened) =
            _open(uniSpoke, UNI, _request(baseSpoke, BASE, address(usdcBase), address(usdcUni)));
        _react(opened);
        _react(_fill(baseSpoke, BASE, order));

        ISystemContract.CallbackConfiguration_V_1_0 memory cb = sys.callbackAt(0);
        assertEq(cb.chainId, UNI);
        assertEq(cb.recipient, address(uniSpoke));

        _deliver(0);
        assertEq(usdcUni.balanceOf(solverRepay), 100e6);
        assertEq(uint8(_status(uniSpoke, id)), uint8(SnapfillSpoke.Status.Settled));
    }

    function test_fillSeenBeforeOpened_isBufferedThenSettled() public {
        (bytes32 id, Order memory order, IReactive.LogRecord memory opened) = _openBaseToUni();
        IReactive.LogRecord memory filled = _fill(uniSpoke, UNI, order);

        _react(filled); // the fast solver's fill reaches the hub first
        assertEq(uint8(_phase(id)), uint8(SnapfillHub.Phase.FillPending));
        assertEq(sys.callbackCount(), 0);

        _react(opened);
        assertEq(uint8(_phase(id)), uint8(SnapfillHub.Phase.Settling));
        assertEq(sys.callbackCount(), 1);
        _deliver(0);
        assertEq(usdcBase.balanceOf(solverRepay), 100e6);
    }

    // ================================================================== idempotency & retries

    function test_duplicateDeliveries_requestOnlyOneSettlement() public {
        (, Order memory order, IReactive.LogRecord memory opened) = _openBaseToUni();
        IReactive.LogRecord memory filled = _fill(uniSpoke, UNI, order);
        _react(opened);
        _react(opened);
        _react(filled);
        _react(filled);
        assertEq(sys.callbackCount(), 1);
    }

    function test_retry_resendsLostSettlement_andNeverPaysTwice() public {
        (bytes32 id, Order memory order, IReactive.LogRecord memory opened) = _openBaseToUni();
        _react(opened);
        _react(_fill(uniSpoke, UNI, order));
        // Callback #0 is "lost". Anyone asks for resolution on the origin chain.
        vm.chainId(BASE);
        vm.recordLogs();
        baseSpoke.requestResolution(id);
        _react(
            _find(vm.getRecordedLogs(), address(baseSpoke), ISnapfillSpoke.ResolutionRequested.selector, BASE)
        );
        assertEq(sys.callbackCount(), 2, "settlement re-sent");

        _deliver(1);
        Vm.Log[] memory again = _deliver(0); // the original arrives late
        assertEq(usdcBase.balanceOf(solverRepay), 100e6, "paid exactly once");
        _find(again, address(baseSpoke), ISnapfillSpoke.CallbackIgnored.selector, BASE);
    }

    // ================================================================== refunds

    function test_refund_afterDeadlineAndGrace() public {
        (bytes32 id, Order memory order, IReactive.LogRecord memory opened) = _openBaseToUni();
        _react(opened);

        vm.warp(order.fillDeadline + GRACE + 1);
        vm.chainId(BASE);
        vm.recordLogs();
        baseSpoke.requestResolution(id);
        _react(
            _find(vm.getRecordedLogs(), address(baseSpoke), ISnapfillSpoke.ResolutionRequested.selector, BASE)
        );
        assertEq(uint8(_phase(id)), uint8(SnapfillHub.Phase.Refunding));
        assertEq(sys.callbackAt(0).payload, abi.encodeCall(ISnapfillSpoke.refund, (address(0), id)));

        uint256 before = usdcBase.balanceOf(user);
        Vm.Log[] memory logs = _deliver(0);
        assertEq(usdcBase.balanceOf(user) - before, 100e6);

        _react(_find(logs, address(baseSpoke), ISnapfillSpoke.Refunded.selector, BASE));
        assertEq(uint8(_phase(id)), uint8(SnapfillHub.Phase.Refunded));
        assertEq(hub.refundedCount(), 1);
    }

    function test_refund_isNotRequestedInsideGrace() public {
        (bytes32 id, Order memory order, IReactive.LogRecord memory opened) = _openBaseToUni();
        _react(opened);

        vm.warp(order.fillDeadline + GRACE); // deadline passed, grace not over
        vm.chainId(BASE);
        vm.recordLogs();
        baseSpoke.requestResolution(id);
        _react(
            _find(vm.getRecordedLogs(), address(baseSpoke), ISnapfillSpoke.ResolutionRequested.selector, BASE)
        );
        assertEq(sys.callbackCount(), 0);
        assertEq(uint8(_phase(id)), uint8(SnapfillHub.Phase.Open));
    }

    function test_refund_neverForAFilledOrder() public {
        (bytes32 id, Order memory order, IReactive.LogRecord memory opened) = _openBaseToUni();
        _react(opened);
        _react(_fill(uniSpoke, UNI, order));

        vm.warp(order.fillDeadline + GRACE + 1);
        vm.chainId(BASE);
        vm.recordLogs();
        baseSpoke.requestResolution(id);
        _react(
            _find(vm.getRecordedLogs(), address(baseSpoke), ISnapfillSpoke.ResolutionRequested.selector, BASE)
        );

        for (uint256 i; i < sys.callbackCount(); ++i) {
            assertEq(bytes4(sys.callbackAt(i).payload), ISnapfillSpoke.settle.selector, "only settlements");
        }
    }

    function test_emergencyRefund_onlyUser_onlyAfterDelay() public {
        (bytes32 id, Order memory order,) = _openBaseToUni();
        vm.chainId(BASE);

        vm.warp(order.fillDeadline + EMERGENCY);
        vm.prank(user);
        vm.expectRevert(SnapfillSpoke.TooEarly.selector);
        baseSpoke.emergencyRefund(id);

        vm.warp(order.fillDeadline + EMERGENCY + 1);
        vm.expectRevert(SnapfillSpoke.NotUser.selector);
        baseSpoke.emergencyRefund(id);

        uint256 before = usdcBase.balanceOf(user);
        vm.prank(user);
        baseSpoke.emergencyRefund(id);
        assertEq(usdcBase.balanceOf(user) - before, 100e6);
    }

    // ================================================================== security

    function test_spoke_rejectsCallbacksNotFromProxy() public {
        (bytes32 id,,) = _openBaseToUni();
        vm.expectRevert(
            abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, address(this), proxyBase)
        );
        baseSpoke.settle(address(hub), id, solverRepay);
    }

    function test_spoke_rejectsCallbacksFromOtherReactiveContracts() public {
        (bytes32 id,,) = _openBaseToUni();
        address impostor = makeAddr("otherReactiveContract");
        vm.prank(proxyBase);
        vm.expectRevert(
            abi.encodeWithSelector(AbstractCallback.CallbackNotAuthorized.selector, impostor, address(hub))
        );
        baseSpoke.settle(impostor, id, solverRepay);
    }

    function test_hub_ignoresLogsFromUnregisteredContracts() public {
        (, Order memory order, IReactive.LogRecord memory opened) = _openBaseToUni();
        _react(opened);
        IReactive.LogRecord memory filled = _fill(uniSpoke, UNI, order);
        filled.contractAddress = makeAddr("fakeSpoke");
        _react(filled);
        filled.contractAddress = address(uniSpoke);
        filled.chainId = BASE; // right address, wrong chain
        _react(filled);
        assertEq(sys.callbackCount(), 0);
    }

    function test_hub_ignoresOpenedWhoseIdDoesNotMatchContents() public {
        (bytes32 id,, IReactive.LogRecord memory opened) = _openBaseToUni();
        opened.topic1 = uint256(keccak256("forged"));
        _react(opened);
        assertEq(uint8(_phase(bytes32(opened.topic1))), uint8(SnapfillHub.Phase.None));
        assertEq(uint8(_phase(id)), uint8(SnapfillHub.Phase.None));
    }

    function test_fill_rules() public {
        (, Order memory order,) = _openBaseToUni();

        vm.chainId(BASE);
        vm.prank(solver);
        vm.expectRevert(SnapfillSpoke.WrongChain.selector);
        uniSpoke.fill(order, solverRepay);

        vm.chainId(UNI);
        vm.prank(solver);
        vm.expectRevert(SnapfillSpoke.WrongSpoke.selector);
        baseSpoke.fill(order, solverRepay);

        Order memory tampered = abi.decode(abi.encode(order), (Order)); // a real copy, not an alias
        tampered.outputAmount = 1; // a different order id: can never settle the real escrow
        vm.prank(solver);
        uniSpoke.fill(tampered, solverRepay);
        assertTrue(tampered.id() != order.id());

        vm.prank(solver);
        uniSpoke.fill(order, solverRepay);
        vm.prank(solver);
        vm.expectRevert(SnapfillSpoke.AlreadyFilled.selector);
        uniSpoke.fill(order, solverRepay);
    }

    function test_fill_revertsAfterDeadline() public {
        (, Order memory order,) = _openBaseToUni();
        vm.warp(order.fillDeadline + 1);
        vm.chainId(UNI);
        vm.prank(solver);
        vm.expectRevert(SnapfillSpoke.FillExpired.selector);
        uniSpoke.fill(order, solverRepay);
    }

    function test_open_validation() public {
        OrderRequest memory req = _request(uniSpoke, UNI, address(usdcUni), address(usdcBase));
        vm.chainId(BASE);
        vm.startPrank(user);

        req.fillDeadline = block.timestamp;
        vm.expectRevert(SnapfillSpoke.BadDeadline.selector);
        baseSpoke.open(req);

        req.fillDeadline = block.timestamp + MAX_WINDOW + 1;
        vm.expectRevert(SnapfillSpoke.BadDeadline.selector);
        baseSpoke.open(req);

        req.fillDeadline = block.timestamp + 60;
        req.destinationChainId = BASE;
        vm.expectRevert(SnapfillSpoke.SameChain.selector);
        baseSpoke.open(req);

        req.destinationChainId = UNI;
        req.inputAmount = 0;
        vm.expectRevert(SnapfillSpoke.ZeroAmount.selector);
        baseSpoke.open(req);
        vm.stopPrank();
    }

    function test_reactGas_staysFarBelowNetworkLimit() public {
        (, Order memory order, IReactive.LogRecord memory opened) = _openBaseToUni();
        IReactive.LogRecord memory filled = _fill(uniSpoke, UNI, order);

        vm.prank(SYSTEM);
        uint256 g = gasleft();
        hub.react(opened);
        uint256 openedGas = g - gasleft();

        vm.prank(SYSTEM);
        g = gasleft();
        hub.react(filled);
        uint256 filledGas = g - gasleft();

        assertLt(openedGas, 200_000);
        assertLt(filledGas, 300_000);
        emit log_named_uint("react(Opened) gas", openedGas);
        emit log_named_uint("react(Filled) gas", filledGas);
    }

    function test_settleCallback_fitsTheGasThatReachesTheSpoke() public {
        (, Order memory order, IReactive.LogRecord memory opened) = _openBaseToUni();
        _react(opened);
        _react(_fill(uniSpoke, UNI, order));
        _deliver(0); // reverts if the settle needs more than callbackGasLimit - proxy overhead
        emit log_named_uint("settle() gas", lastCallbackGas);
        assertLt(lastCallbackGas, (CB_GAS - PROXY_OVERHEAD) * 3 / 4, "keep a 25% margin");
    }

    // ================================================================== on-chain index

    function test_index_recordsOrderLifecycle() public {
        (bytes32 id, Order memory order, IReactive.LogRecord memory opened) = _openBaseToUni();
        SnapfillSpoke.Escrow memory e = baseSpoke.escrowOf(id);
        assertEq(uint8(e.status), uint8(SnapfillSpoke.Status.Open));
        assertEq(e.openedAt, block.timestamp);
        assertEq(e.closedAt, 0);
        assertEq(OrderLib.id(e.order), id, "stored order hashes to its id");

        vm.warp(block.timestamp + 2);
        _react(opened);
        _react(_fill(uniSpoke, UNI, order));
        (address fSolver, uint64 filledAt, address fRepay) = uniSpoke.fills(id);
        assertEq(fSolver, solver);
        assertEq(filledAt, block.timestamp);
        assertEq(fRepay, solverRepay);

        vm.warp(block.timestamp + 1);
        _deliver(0);
        e = baseSpoke.escrowOf(id);
        assertEq(uint8(e.status), uint8(SnapfillSpoke.Status.Settled));
        assertEq(e.closedAt, block.timestamp);
        assertEq(e.paidTo, solverRepay);
    }

    function test_index_refundRecordsUserAsPaidTo() public {
        (bytes32 id, Order memory order, IReactive.LogRecord memory opened) = _openBaseToUni();
        _react(opened);
        vm.warp(order.fillDeadline + GRACE + 1);
        vm.chainId(BASE);
        vm.recordLogs();
        baseSpoke.requestResolution(id);
        _react(
            _find(vm.getRecordedLogs(), address(baseSpoke), ISnapfillSpoke.ResolutionRequested.selector, BASE)
        );
        _deliver(0);
        SnapfillSpoke.Escrow memory e = baseSpoke.escrowOf(id);
        assertEq(uint8(e.status), uint8(SnapfillSpoke.Status.Refunded));
        assertEq(e.paidTo, user);
    }

    function test_index_pagesNewestFirst() public {
        bytes32[] memory ids = new bytes32[](3);
        for (uint256 i; i < 3; ++i) {
            (ids[i],,) = _openBaseToUni();
        }
        assertEq(baseSpoke.openedCount(), 3);
        assertEq(baseSpoke.userOrderCount(user), 3);

        (bytes32[] memory page, SnapfillSpoke.Escrow[] memory es) = baseSpoke.recentOrders(0, 2);
        assertEq(page.length, 2);
        assertEq(page[0], ids[2]);
        assertEq(page[1], ids[1]);
        assertEq(es[0].order.nonce, 2);

        (page,) = baseSpoke.recentOrders(2, 10);
        assertEq(page.length, 1);
        assertEq(page[0], ids[0]);

        (page,) = baseSpoke.recentOrders(3, 10);
        assertEq(page.length, 0, "skip past the end");

        (page,) = baseSpoke.userOrders(user, 0, 10);
        assertEq(page.length, 3);
        assertEq(page[0], ids[2]);

        (page,) = baseSpoke.userOrders(makeAddr("nobody"), 0, 10);
        assertEq(page.length, 0);
    }

    function test_index_fillsOfAndRecentFills() public {
        (bytes32 a, Order memory oa,) = _openBaseToUni();
        (bytes32 b,,) = _openBaseToUni();
        _fill(uniSpoke, UNI, oa);

        bytes32[] memory q = new bytes32[](2);
        q[0] = a;
        q[1] = b;
        SnapfillSpoke.Fill[] memory f = uniSpoke.fillsOf(q);
        assertEq(f[0].solver, solver);
        assertEq(f[1].solver, address(0), "not filled");

        (bytes32[] memory ids, SnapfillSpoke.Fill[] memory rf) = uniSpoke.recentFills(0, 10);
        assertEq(ids.length, 1);
        assertEq(ids[0], a);
        assertEq(rf[0].repayTo, solverRepay);
        assertEq(uniSpoke.filledCount(), 1);
    }

    function test_index_pageSizeIsCapped() public {
        for (uint256 i; i < 3; ++i) {
            _openBaseToUni();
        }
        (bytes32[] memory page,) = baseSpoke.recentOrders(0, type(uint256).max);
        assertEq(page.length, 3);
        assertEq(baseSpoke.MAX_PAGE(), 100);
    }

    // ================================================================== fuzz

    function testFuzz_settlementPaysExactlyTheEscrow(uint96 amountIn, uint96 amountOut) public {
        amountIn = uint96(bound(amountIn, 1, 1_000e6));
        amountOut = uint96(bound(amountOut, 1, 1_000e6));
        OrderRequest memory req = _request(uniSpoke, UNI, address(usdcUni), address(usdcBase));
        req.inputAmount = amountIn;
        req.outputAmount = amountOut;

        (bytes32 id, Order memory order, IReactive.LogRecord memory opened) = _open(baseSpoke, BASE, req);
        _react(opened);
        _react(_fill(uniSpoke, UNI, order));
        _deliver(0);

        assertEq(usdcBase.balanceOf(solverRepay), amountIn);
        assertEq(usdcUni.balanceOf(recipient), amountOut);
        assertEq(usdcBase.balanceOf(address(baseSpoke)), 0);
        assertEq(uint8(_status(baseSpoke, id)), uint8(SnapfillSpoke.Status.Settled));
    }
}
