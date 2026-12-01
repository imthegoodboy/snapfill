// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";

/// @notice Stand-in for the Reactive Network system contract (0x8888...8888) in unit tests.
///         Records subscriptions and callback requests so tests can assert on them and replay callbacks.
contract MockSystem {
    struct Sub {
        uint256 chainId;
        address contractAddress;
        uint256 topic0;
        uint256 topic1;
        uint256 topic2;
        uint256 topic3;
        bool active;
    }

    Sub[] internal _subs;
    ISystemContract.CallbackConfiguration_V_1_0[] internal _callbacks;

    receive() external payable {}

    function debt(address) external pure returns (uint256) {
        return 0;
    }

    function subscribe(uint256 c, address a, uint256 t0, uint256 t1, uint256 t2, uint256 t3) external {
        _subs.push(Sub(c, a, t0, t1, t2, t3, true));
    }

    function unsubscribe(uint256 c, address a, uint256 t0, uint256 t1, uint256 t2, uint256 t3) external {
        for (uint256 i; i < _subs.length; ++i) {
            Sub storage s = _subs[i];
            if (
                s.active && s.chainId == c && s.contractAddress == a && s.topic0 == t0 && s.topic1 == t1
                    && s.topic2 == t2 && s.topic3 == t3
            ) s.active = false;
        }
    }

    function requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0 memory config) external {
        _callbacks.push(config);
    }

    // ---- test helpers

    function subCount() external view returns (uint256) {
        return _subs.length;
    }

    function activeSubCount() external view returns (uint256 n) {
        for (uint256 i; i < _subs.length; ++i) {
            if (_subs[i].active) n++;
        }
    }

    function sub(uint256 i) external view returns (Sub memory) {
        return _subs[i];
    }

    function callbackCount() external view returns (uint256) {
        return _callbacks.length;
    }

    function callbackAt(uint256 i)
        external
        view
        returns (ISystemContract.CallbackConfiguration_V_1_0 memory)
    {
        return _callbacks[i];
    }
}
