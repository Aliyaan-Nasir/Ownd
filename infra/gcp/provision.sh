#!/usr/bin/env bash
# One-time setup of the Ownd host (Ubuntu 24.04). Run as root: bash provision.sh
set -euo pipefail
NODE_VERSION=v22.22.1

apt-get update -qq
apt-get install -y -qq curl ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https xz-utils rsync jq >/dev/null

# Node.js from nodejs.org, checked against the published SHA-256 list.
if ! command -v node >/dev/null || [ "$(node --version)" != "$NODE_VERSION" ]; then
  cd /tmp
  curl -fsSLO "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-linux-x64.tar.xz"
  curl -fsSLO "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt"
  grep " node-$NODE_VERSION-linux-x64.tar.xz\$" SHASUMS256.txt | sha256sum -c -
  tar -xJf "node-$NODE_VERSION-linux-x64.tar.xz" -C /usr/local --strip-components=1
fi
corepack enable
corepack prepare pnpm@10.7.0 --activate

# Caddy from its official apt repository (automatic HTTPS).
if ! command -v caddy >/dev/null; then
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -qq && apt-get install -y -qq caddy >/dev/null
fi

id ownd >/dev/null 2>&1 || useradd --system --create-home --home-dir /home/ownd --shell /bin/bash ownd
mkdir -p /opt/ownd /etc/ownd
chown ownd:ownd /opt/ownd
chmod 750 /etc/ownd && chown root:ownd /etc/ownd

for unit in /opt/ownd/infra/gcp/systemd/*; do install -m 644 "$unit" /etc/systemd/system/; done
systemctl daemon-reload
echo "provisioned: node $(node --version), pnpm $(pnpm --version), $(caddy version | head -1)"
