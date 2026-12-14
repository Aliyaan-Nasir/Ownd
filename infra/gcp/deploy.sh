#!/usr/bin/env bash
# Redeploys Ownd's code to the GCP host and the web app to Vercel. Node data and keys are never touched;
# the fnn nodes are not restarted (see CLAUDE.md). Mainnet services (set up once by mainnet-up.sh) are redeployed
# with the rest when they exist. Usage: infra/gcp/deploy.sh [backend|web|web-main|all]
set -euo pipefail
HOST=${OWND_HOST:-35.224.0.63}
KEY=${OWND_SSH_KEY:-$HOME/.ssh/ownd_gce}
WHAT=${1:-all}
cd "$(git rev-parse --show-toplevel)"
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then echo "commit first: deploys ship HEAD only" >&2; exit 1; fi

if [ "$WHAT" = backend ] || [ "$WHAT" = all ]; then
  TMP=$(mktemp -d)
  git archive --format=tar.gz -o "$TMP/src.tgz" HEAD
  scp -i "$KEY" -q "$TMP/src.tgz" "deploy@$HOST:/tmp/ownd-src.tgz"
  ssh -i "$KEY" "deploy@$HOST" 'set -e
    sudo tar xzf /tmp/ownd-src.tgz -C /opt/ownd --warning=no-unknown-keyword && rm /tmp/ownd-src.tgz
    sudo chown -R ownd:ownd /opt/ownd
    sudo -u ownd -H bash -lc "cd /opt/ownd && pnpm install --frozen-lockfile >/dev/null && cd ops && node --no-deprecation --import tsx src/games.ts /opt/ownd/var/games >/dev/null"
    sudo install -m 644 /opt/ownd/infra/gcp/systemd/*.service /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable -q ownd-mcp
    sudo cp /opt/ownd/infra/gcp/Caddyfile /etc/caddy/Caddyfile && sudo systemctl reload caddy
    sudo systemctl restart ownd-api ownd-gamehost ownd-mcp
    MAIN=""
    for s in ownd-api-main ownd-gamehost-main ownd-mcp-main; do systemctl is-enabled -q "$s" 2>/dev/null && MAIN="$MAIN $s"; done
    if [ -n "$MAIN" ]; then
      sudo -u ownd -H bash -lc "cd /opt/ownd/ops && node --no-deprecation --import tsx src/games.ts /opt/ownd/var/games-main >/dev/null"
      sudo systemctl restart $MAIN
    fi
    for i in $(seq 1 60); do curl -fsS 127.0.0.1:43001/api/health >/dev/null 2>&1 && break; sleep 1; done
    curl -fsS 127.0.0.1:43001/api/health >/dev/null && echo "backend ok after ${i} s"
    for i in $(seq 1 30); do curl -fsS 127.0.0.1:43003/healthz >/dev/null 2>&1 && break; sleep 1; done
    curl -fsS 127.0.0.1:43003/healthz >/dev/null && echo "mcp ok after ${i} s"
    if systemctl is-enabled -q ownd-api-main 2>/dev/null; then
      for i in $(seq 1 60); do curl -fsS 127.0.0.1:43005/api/health >/dev/null 2>&1 && break; sleep 1; done
      curl -fsS 127.0.0.1:43005/api/health >/dev/null && echo "mainnet backend ok after ${i} s"
    fi'
  rm -rf "$TMP"
fi
if [ "$WHAT" = web ] || [ "$WHAT" = all ]; then
  # Not "cmd && echo": set -e ignores a failure inside an && list, and a failed deploy went by silently once.
  if ! vercel deploy --prod --yes >/dev/null; then echo "web deploy FAILED" >&2; exit 1; fi
  echo "web deployed: https://ownd-rose.vercel.app"
fi
if [ "$WHAT" = web-main ] || [ "$WHAT" = all ]; then
  if ! vercel deploy --prod --yes --project ownd-mainnet >/dev/null; then echo "mainnet web deploy FAILED" >&2; exit 1; fi
  echo "mainnet web deployed: https://ownd-mainnet.vercel.app"
fi
