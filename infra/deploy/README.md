# Deploying Ownd (testnet pilot)

One Ubuntu 24.04 host runs everything: three fnn v0.10.1 nodes, the API, the game host, the web app and nginx.
No Docker is needed; `docker` is not used anywhere.

## Names

- `PLAY_HOST`: the web app and `/api` (for example `ownd.example`).
- `GAMES_DOMAIN`: a separate registrable domain whose subdomains serve each game from its own origin (for example `*.ownd-games.example`), so a game can never read the play page's storage.
- `HUB_HOST`: the hub's WebSocket endpoint for browser Fiber nodes (for example `hub.ownd.example`), terminated by nginx on port 443 and passed to fnn's P2P port.
- DNS: A/AAAA records for `PLAY_HOST`, `HUB_HOST` and `*.GAMES_DOMAIN` pointing at the host.

## Steps

1. Install Node.js 22 or newer, pnpm 10, nginx with the stream module, and certbot; create a user `ownd`; clone the repository to `/opt/ownd`.
2. `pnpm install`, then `pnpm dev` once as the `ownd` user to download fnn, create keys, claim testnet CKB, fund the nodes, open the hub-to-developer channels, import the games and seed the database; then `pnpm dev stop`.
3. Write `/opt/ownd/keys/fnn.env` with `FIBER_SECRET_KEY_PASSWORD=` followed by the content of `keys/fnn-password`.
4. Production environment files:
   - `apps/api/.env`: `PLAY_ORIGIN=https://PLAY_HOST` (or a comma-separated list of origins, the primary first, such as `https://PLAY_HOST,https://OLD_PLAY_HOST` while an old address is still in use), `GAMES_BASE_URL=https://GAMES_DOMAIN`, `HUB_PEER_ADDRESS=/dns4/HUB_HOST/tcp/443/wss/p2p/<hub peer id from var/nodes/hub/fnn.log>`, `TRUST_PROXY=loopback`, and optionally `DATABASE_URL=postgres://...`.
   - `apps/gamehost/.env`: `PLAY_ORIGIN=https://PLAY_HOST` (the same value as the API), `GAMES_BASE_URL=https://GAMES_DOMAIN`, `GAMES_DIR=/opt/ownd/var/games`.
   - `apps/web/.env.production` (every variable and its default is in `apps/web/.env.example`): `OWND_API_ORIGIN=http://127.0.0.1:43001`, `OWND_GAMES_BASE_URL=https://GAMES_DOMAIN`, `OWND_HUB_WSS_ORIGIN=wss://HUB_HOST`, `NEXT_PUBLIC_SITE_URL=https://PLAY_HOST`, `NEXT_PUBLIC_OWND_NETWORK=testnet`; set `NEXT_PUBLIC_CKB_RPC_URL` and `OWND_CKB_RPC_ORIGINS` only to use CKB RPC endpoints other than the network's public ones, and leave `NEXT_PUBLIC_OWND_WATCHTOWER_URL` unset (this nginx template does not carry the watchtower relay's WebSocket); then `pnpm --filter @ownd/web build`.
5. Certificates: `certbot certonly --webroot` for `PLAY_HOST` and `HUB_HOST`; a DNS-01 challenge for the wildcard `*.GAMES_DOMAIN`.
6. Fill in `nginx.conf.template` and install it as `/etc/nginx/nginx.conf`; `nginx -t && systemctl reload nginx`.
7. Copy `systemd/*.service` to `/etc/systemd/system/`, then `systemctl enable --now ownd-fnn@hub ownd-fnn@dev1 ownd-fnn@dev2 ownd-api ownd-gamehost ownd-web`.
8. Check `https://PLAY_HOST/api/health`, then play a game past minute 10 in a browser.

## Operating rules

- Never restart an fnn node during live play: stop issuing invoices, wait for no `pending_tlcs` (`pnpm ops src/channels.ts list hub`), back up `var/nodes/<name>`, then restart (fnn issue 1778 can print a panic on shutdown; the store survives).
- Keep the hub's wallet split into many cells (`pnpm ops src/split-cells.ts hub 120 200`) so many players can open channels at once.
- The API keeps locks, the device lease and SSE in memory: run exactly one API process.
