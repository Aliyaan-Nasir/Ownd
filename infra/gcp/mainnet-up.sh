#!/usr/bin/env bash
# One-time, idempotent bring-up on the GCP host of:
#   - Ownd's mainnet stack: fnn hub-main, dev-main and the watchtower wt-main; ownd-api-main (43005),
#     ownd-gamehost-main (43006) and ownd-mcp-main (43007) behind api./hub./mcp./*.games.main.<domain>;
#   - the hosted testnet's watchtower node wt-test, wired into the testnet API.
# It never touches existing node data and never restarts a testnet fnn node. Run deploy.sh backend first (it ships the
# code, unit files and Caddyfile). Mainnet starts with no funds: the API reports "not admitting" until its hub is funded.
# Usage: infra/gcp/mainnet-up.sh
set -euo pipefail
HOST=${OWND_HOST:-35.224.0.63}
KEY=${OWND_SSH_KEY:-$HOME/.ssh/ownd_gce}
DOMAIN=${OWND_DOMAIN:-35-224-0-63.sslip.io}
MAIN_SITE=${OWND_MAIN_SITE:-https://mainnet.tryownd.site}
MAIN_API=${OWND_MAIN_API:-https://api.mainnet.tryownd.site}
USD_PER_CKB=${OWND_USD_PER_CKB:-0.00125}
USD_RATE_DATE=${OWND_USD_RATE_DATE:-2026-12-15}
cd "$(git rev-parse --show-toplevel)"

# 1. Keys the host needs (never the mainnet treasury): copied only where the host has none yet.
for k in hub-main dev-main wt-main licence-main wt-test play-token play-token-main; do
  test -f "keys/$k.key" || { echo "missing keys/$k.key (run: pnpm ops src/keys.ts $k)" >&2; exit 1; }
  scp -i "$KEY" -q "keys/$k.key" "deploy@$HOST:/tmp/ownd-$k.key"
  ssh -i "$KEY" "deploy@$HOST" "set -e; chmod 600 /tmp/ownd-$k.key
    if sudo test -f /opt/ownd/keys/$k.key; then echo 'key $k: already on host'; else sudo install -o ownd -g ownd -m 600 /tmp/ownd-$k.key /opt/ownd/keys/$k.key && echo 'key $k: installed'; fi
    rm -f /tmp/ownd-$k.key"
done

ssh -i "$KEY" "deploy@$HOST" "DOMAIN=$DOMAIN MAIN_SITE=$MAIN_SITE MAIN_API=$MAIN_API USD_PER_CKB=$USD_PER_CKB USD_RATE_DATE=$USD_RATE_DATE bash -s" <<'REMOTE'
set -euo pipefail
as_ownd() { sudo -u ownd -H bash -lc "cd /opt/ownd/ops && $*"; }

# 2. Node directories (config and first-run key), only for nodes that do not exist yet.
for n in hub-main dev-main wt-main wt-test; do
  if sudo test -d "/opt/ownd/var/nodes/$n"; then echo "node $n: exists"; else as_ownd "node --no-deprecation --import tsx src/nodes.ts prepare $n" ; fi
done
sudo systemctl daemon-reload
for n in hub-main dev-main wt-main wt-test; do sudo systemctl enable -q "ownd-fnn@$n"; sudo systemctl start "ownd-fnn@$n"; done

# 3. The mainnet hub's WebSocket address. fnn logs little under systemd, so its peer id is derived from node_info:
#    base58 of the SHA-256 multihash of the compressed public key (checked against the testnet hub's known pair).
for i in $(seq 1 60); do
  PK=$(curl -fsS -X POST 127.0.0.1:43016 -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"node_info","params":[]}' 2>/dev/null | python3 -c 'import sys,json; print(json.load(sys.stdin)["result"]["pubkey"])' 2>/dev/null || true)
  [ -n "$PK" ] && break; sleep 1
done
[ -n "$PK" ] || { echo "hub-main is not answering on 43016" >&2; exit 1; }
PEER=$(python3 -c '
import hashlib,sys
A="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
b=bytes([0x12,0x20])+hashlib.sha256(bytes.fromhex(sys.argv[1])).digest()
n=int.from_bytes(b,"big"); s=""
while n: n,r=divmod(n,58); s=A[r]+s
print(s)' "$PK")
echo "hub-main peer $PEER"

# 4. Mainnet environment files (written once; edit them on the host to change a setting).
write_env() { if sudo test -f "$1"; then echo "$1: exists"; else sudo install -o root -g ownd -m 640 /dev/stdin "$1" && echo "$1: written"; fi; }
write_env /etc/ownd/api-main.env <<EOF
NETWORK=mainnet
USD_PER_CKB=$USD_PER_CKB
USD_RATE_DATE=$USD_RATE_DATE
PORT=43005
HOST=127.0.0.1
PLAY_ORIGIN=$MAIN_SITE
GAMES_BASE_URL=https://games.main.$DOMAIN
GAMES_DIR=/opt/ownd/var/games-main
DATABASE_URL=pglite:///opt/ownd/var/db-main
DEVICE_CHECKS_FILE=/opt/ownd/var/device-checks-main.jsonl
HUB_RPC_URL=http://127.0.0.1:43016
HUB_PEER_ADDRESS=/dns4/hub.main.$DOMAIN/tcp/443/wss/p2p/$PEER
CKB_RPC_URL=https://mainnet.ckb.dev/
LICENCE_KEY_FILE=/opt/ownd/keys/licence-main.key
TREASURY_KEY_FILE=/nonexistent/no-treasury-on-mainnet
ALLOWED_NODE_HOSTS=127.0.0.1:43026
WATCHTOWER_RPC_URL=http://127.0.0.1:43036
WATCHTOWER_KEY_FILE=/opt/ownd/keys/wt-main.key
HUB_MANUAL_ACCEPT=true
PLAY_TOKEN_KEY_FILE=/opt/ownd/keys/play-token-main.key
TRUST_PROXY=true
MINUTE_MS=60000
EOF
write_env /etc/ownd/gamehost-main.env <<EOF
PORT=43006
HOST=127.0.0.1
GAMES_DIR=/opt/ownd/var/games-main
GAMES_BASE_URL=https://games.main.$DOMAIN
PLAY_ORIGIN=$MAIN_SITE
EOF
write_env /etc/ownd/mcp-main.env <<EOF
OWND_NETWORK=mainnet
OWND_USD_PER_CKB=$USD_PER_CKB
OWND_USD_RATE_DATE=$USD_RATE_DATE
OWND_API_URL=$MAIN_API
OWND_SITE_URL=$MAIN_SITE
OWND_MCP_PORT=43007
EOF

# 5. Testnet: its API relays wallets to the wt-test watchtower; its game host approves the mainnet games' TLS names.
add_line() { sudo grep -q "^$2=" "$1" || { echo "$2=$3" | sudo tee -a "$1" >/dev/null && echo "$1: added $2"; }; }
add_line /etc/ownd/api.env WATCHTOWER_RPC_URL http://127.0.0.1:43034
add_line /etc/ownd/api-main.env PLAY_TOKEN_KEY_FILE /opt/ownd/keys/play-token-main.key
# The watchtower pays claims to its own key; the API forwards them to players from it.
add_line /etc/ownd/api.env WATCHTOWER_KEY_FILE /opt/ownd/keys/wt-test.key
add_line /etc/ownd/api-main.env WATCHTOWER_KEY_FILE /opt/ownd/keys/wt-main.key
# The mainnet hub auto-accepts nothing; the API accepts registered wallets' channels.
add_line /etc/ownd/api-main.env HUB_MANUAL_ACCEPT true
add_line /etc/ownd/gamehost.env TLS_ASK_ALSO http://127.0.0.1:43006/tls-allowed

# 6. Mainnet games and database (seeded while its API is not running: PGlite is one process per database).
as_ownd "node --no-deprecation --import tsx src/games.ts /opt/ownd/var/games-main >/dev/null"
if ! sudo test -d /opt/ownd/var/db-main; then
  sudo -u ownd -H bash -lc "set -a; . /etc/ownd/api-main.env; set +a; cd /opt/ownd/apps/api && node --no-deprecation --import tsx src/seed.ts"
fi

# 7. Services. The testnet API and game host restart to read their new lines; no fnn node restarts.
for s in ownd-api-main ownd-gamehost-main ownd-mcp-main; do sudo systemctl enable -q "$s"; sudo systemctl restart "$s"; done
sudo systemctl restart ownd-api ownd-gamehost
for i in $(seq 1 60); do curl -fsS 127.0.0.1:43005/api/health >/dev/null 2>&1 && break; sleep 1; done
curl -fsS 127.0.0.1:43005/api/network && echo
for i in $(seq 1 60); do curl -fsS 127.0.0.1:43001/api/health >/dev/null 2>&1 && break; sleep 1; done
curl -fsS 127.0.0.1:43001/api/network && echo
REMOTE
