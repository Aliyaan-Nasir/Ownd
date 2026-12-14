#!/usr/bin/env bash
# Prints the latest phone-check reports sent by /play/diagnostics. Usage: infra/gcp/device-checks.sh [count] [code]
set -euo pipefail
HOST=${OWND_HOST:-35.224.0.63}
KEY=${OWND_SSH_KEY:-$HOME/.ssh/ownd_gce}
ssh -i "$KEY" "deploy@$HOST" "sudo tail -n 500 /opt/ownd/var/device-checks.jsonl 2>/dev/null" | python3 "$(dirname "$0")/device-checks.py" "${1:-5}" "${2:-}"
