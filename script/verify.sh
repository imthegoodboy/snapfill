#!/usr/bin/env bash
# Publishes the source of every deployed contract on Sourcify (Reactscan on Lasna, Blockscout-style explorers,
# and any tool that reads Sourcify). Safe to re-run: already verified contracts are reported as such.
#
#   bash script/verify.sh
set -uo pipefail
cd "$(dirname "$0")/.."
export PATH="$PATH:$HOME/.foundry/bin"
. deployments/testnet.env

BASE_PROXY=0x476F44b11F5C942c58f4c8E3d0300E5710743585
UNI_PROXY=0x775c9B990ADe401060B78D0e98684eEf8d2466C1
CALLBACK_GAS=${CALLBACK_GAS:-300000}
REFUND_GRACE=${REFUND_GRACE:-60}
MAX_FILL_WINDOW=${MAX_FILL_WINDOW:-3600}
EMERGENCY_DELAY=${EMERGENCY_DELAY:-86400}

verify() { # chain address contract ctor-args
  echo "→ $3 at $2 on chain $1"
  forge verify-contract "$2" "$3" --chain-id "$1" --verifier sourcify --constructor-args "$4" --watch 2>&1 |
    grep -iE "verified|match|already|error|fail" | head -3
}

TOKEN_ARGS=$(cast abi-encode "constructor(string,string,uint8)" "Snapfill Test USD" tUSD 6)
verify 5318007 "$HUB" src/SnapfillHub.sol:SnapfillHub "$(cast abi-encode "constructor(uint64,uint256)" "$CALLBACK_GAS" "$REFUND_GRACE")"
verify 84532 "$SPOKE_BASE" src/SnapfillSpoke.sol:SnapfillSpoke \
  "$(cast abi-encode "constructor(address,address,uint256,uint256)" $BASE_PROXY "$HUB" "$MAX_FILL_WINDOW" "$EMERGENCY_DELAY")"
verify 1301 "$SPOKE_UNI" src/SnapfillSpoke.sol:SnapfillSpoke \
  "$(cast abi-encode "constructor(address,address,uint256,uint256)" $UNI_PROXY "$HUB" "$MAX_FILL_WINDOW" "$EMERGENCY_DELAY")"
verify 84532 "$TOKEN_BASE" src/mocks/TestToken.sol:TestToken "$TOKEN_ARGS"
verify 1301 "$TOKEN_UNI" src/mocks/TestToken.sol:TestToken "$TOKEN_ARGS"
