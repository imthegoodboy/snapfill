#!/usr/bin/env bash
# Deploys Snapfill to Reactive Lasna + Base Sepolia + Unichain Sepolia, wires the hub to both spokes, funds
# everything, and mints test tokens. Re-runnable: finished steps are remembered in deployments/testnet.env.
#
#   bash script/deploy.sh
#
# Needs PRIVATE_KEY (deployer + demo user) and SOLVER_PRIVATE_KEY in .env, ETH on Base/Unichain Sepolia and
# lREACT on Lasna for the deployer.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$PATH:$HOME/.foundry/bin"
set -a; . ./.env; set +a

REACTIVE_CHAIN=5318007
BASE_CHAIN=84532
UNI_CHAIN=1301
SYSTEM=0x8888888888888888888888888888888888888888
BASE_PROXY=0x476F44b11F5C942c58f4c8E3d0300E5710743585
UNI_PROXY=0x775c9B990ADe401060B78D0e98684eEf8d2466C1

CALLBACK_GAS=${CALLBACK_GAS:-300000}
REFUND_GRACE=${REFUND_GRACE:-60}           # seconds after the deadline before a refund may be requested
MAX_FILL_WINDOW=${MAX_FILL_WINDOW:-3600}   # longest order lifetime users may pick
EMERGENCY_DELAY=${EMERGENCY_DELAY:-86400}  # liveness fallback for users if Reactive is down
HUB_DEPOSIT=${HUB_DEPOSIT:-1.5ether}       # lREACT for reactions
SPOKE_DEPOSIT=${SPOKE_DEPOSIT:-0.0005ether} # ETH for callbacks (~0.000001 ETH each)
SOLVER_GAS=${SOLVER_GAS:-0.001ether}       # ETH for the solver's fills on each L2

STATE=deployments/testnet.env
mkdir -p deployments
touch "$STATE"
. "$STATE"

DEPLOYER=$(cast wallet address --private-key "$PRIVATE_KEY")
SOLVER=$(cast wallet address --private-key "$SOLVER_PRIVATE_KEY")
echo "deployer/user: $DEPLOYER"
echo "solver:        $SOLVER"

save() { echo "$1=$2" >> "$STATE"; eval "$1=$2"; echo "  $1=$2"; }
done_() { [ -n "${!1:-}" ]; }

# create <var> <rpc> <chain> <contract> [ctor args...]  -> saves address in <var> and its tx in <var>_TX
create() {
  local var=$1 rpc=$2 chain=$3 contract=$4; shift 4
  if done_ "$var"; then echo "✓ $var already deployed: ${!var}"; return; fi
  echo "→ deploying $var ($contract) on chain $chain"
  local out args=()
  [ $# -gt 0 ] && args=(--constructor-args "$@")
  out=$(forge create "$contract" --broadcast --rpc-url "$rpc" --chain-id "$chain" --private-key "$PRIVATE_KEY" \
    --json "${args[@]}")
  save "$var" "$(echo "$out" | python -c 'import json,sys; print(json.load(sys.stdin)["deployedTo"])')"
  save "${var}_TX" "$(echo "$out" | python -c 'import json,sys; print(json.load(sys.stdin)["transactionHash"])')"
}

# step <var> <rpc> <cast send args...>  -> runs once, saves tx hash in <var>
step() {
  local var=$1 rpc=$2; shift 2
  if done_ "$var"; then echo "✓ $var done: ${!var}"; return; fi
  echo "→ $var"
  local out
  out=$(cast send "$@" --rpc-url "$rpc" --private-key "$PRIVATE_KEY" --json)
  local status
  status=$(echo "$out" | python -c 'import json,sys; r=json.load(sys.stdin); print(r["status"])')
  [ "$status" = "0x1" ] || [ "$status" = "1" ] || { echo "✗ $var failed: $out"; exit 1; }
  save "$var" "$(echo "$out" | python -c 'import json,sys; print(json.load(sys.stdin)["transactionHash"])')"
}

forge build --quiet

echo "== 1. Reactive hub (Lasna)"
create HUB "$REACTIVE_RPC" $REACTIVE_CHAIN src/SnapfillHub.sol:SnapfillHub "$CALLBACK_GAS" "$REFUND_GRACE"

echo "== 2. Test tokens"
create TOKEN_BASE "$BASE_SEPOLIA_RPC" $BASE_CHAIN src/mocks/TestToken.sol:TestToken "Snapfill Test USD" tUSD 6
create TOKEN_UNI "$UNICHAIN_SEPOLIA_RPC" $UNI_CHAIN src/mocks/TestToken.sol:TestToken "Snapfill Test USD" tUSD 6

echo "== 3. Spokes (escrow + fill venue on each chain)"
create SPOKE_BASE "$BASE_SEPOLIA_RPC" $BASE_CHAIN src/SnapfillSpoke.sol:SnapfillSpoke \
  $BASE_PROXY "$HUB" "$MAX_FILL_WINDOW" "$EMERGENCY_DELAY"
create SPOKE_UNI "$UNICHAIN_SEPOLIA_RPC" $UNI_CHAIN src/SnapfillSpoke.sol:SnapfillSpoke \
  $UNI_PROXY "$HUB" "$MAX_FILL_WINDOW" "$EMERGENCY_DELAY"

echo "== 4. Wire the hub to both spokes (subscriptions)"
step ADD_SPOKE_BASE_TX "$REACTIVE_RPC" "$HUB" "addSpoke(uint256,address)" $BASE_CHAIN "$SPOKE_BASE"
step ADD_SPOKE_UNI_TX "$REACTIVE_RPC" "$HUB" "addSpoke(uint256,address)" $UNI_CHAIN "$SPOKE_UNI"

echo "== 5. Fund reactions (lREACT) and callbacks (ETH)"
step FUND_HUB_TX "$REACTIVE_RPC" $SYSTEM "depositTo(address)" "$HUB" --value "$HUB_DEPOSIT"
step FUND_SPOKE_BASE_TX "$BASE_SEPOLIA_RPC" $BASE_PROXY "depositTo(address)" "$SPOKE_BASE" --value "$SPOKE_DEPOSIT"
step FUND_SPOKE_UNI_TX "$UNICHAIN_SEPOLIA_RPC" $UNI_PROXY "depositTo(address)" "$SPOKE_UNI" --value "$SPOKE_DEPOSIT"

echo "== 6. Demo balances: user gets tUSD on both chains, solver gets tUSD + gas on both chains"
step MINT_USER_BASE_TX "$BASE_SEPOLIA_RPC" "$TOKEN_BASE" "faucet()"
step MINT_USER_UNI_TX "$UNICHAIN_SEPOLIA_RPC" "$TOKEN_UNI" "faucet()"
step MINT_SOLVER_BASE_TX "$BASE_SEPOLIA_RPC" "$TOKEN_BASE" "mint(address,uint256)" "$SOLVER" 10000000000
step MINT_SOLVER_UNI_TX "$UNICHAIN_SEPOLIA_RPC" "$TOKEN_UNI" "mint(address,uint256)" "$SOLVER" 10000000000
step GAS_SOLVER_BASE_TX "$BASE_SEPOLIA_RPC" "$SOLVER" --value "$SOLVER_GAS"
step GAS_SOLVER_UNI_TX "$UNICHAIN_SEPOLIA_RPC" "$SOLVER" --value "$SOLVER_GAS"

echo "== 7. Write deployments/testnet.json"
python - "$STATE" <<'PY'
import json, sys
env = dict(l.strip().split("=", 1) for l in open(sys.argv[1]) if "=" in l)
out = {
    "reactive": {"chainId": 5318007, "name": "Reactive Lasna", "rpc": "https://lasna-rpc.rnk.dev/",
                 "explorer": "https://lasna.reactscan.net", "hub": env["HUB"], "hubTx": env["HUB_TX"]},
    "chains": {
        "84532": {"name": "Base Sepolia", "rpc": "https://sepolia.base.org", "explorer": "https://sepolia.basescan.org",
                  "spoke": env["SPOKE_BASE"], "token": env["TOKEN_BASE"],
                  "callbackProxy": "0x476F44b11F5C942c58f4c8E3d0300E5710743585"},
        "1301": {"name": "Unichain Sepolia", "rpc": "https://sepolia.unichain.org", "explorer": "https://sepolia.uniscan.xyz",
                 "spoke": env["SPOKE_UNI"], "token": env["TOKEN_UNI"],
                 "callbackProxy": "0x775c9B990ADe401060B78D0e98684eEf8d2466C1"},
    },
    "setupTxs": {k: v for k, v in env.items() if k.endswith("_TX")},
}
json.dump(out, open("deployments/testnet.json", "w"), indent=2)
print(json.dumps(out, indent=2))
PY
echo "Done."
