#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
node_bin="${RING_NODE_PATH:-}"
if [ -z "$node_bin" ]; then
  for candidate in /opt/homebrew/opt/node@24/bin/node /usr/local/opt/node@24/bin/node /opt/homebrew/opt/node@22/bin/node /usr/local/opt/node@22/bin/node "$(command -v node || true)"; do
    if [ -x "$candidate" ] && "$candidate" -e 'const [v,m]=process.versions.node.split(".").map(Number);process.exit((v===24 || (v===22 && m>=19))?0:1)' >/dev/null 2>&1; then
      node_bin="$candidate"
      break
    fi
  done
fi
if [ -z "$node_bin" ]; then
  echo 'Install Node 24 first: brew install node@24' >&2
  exit 1
fi
if [ "${1:-}" = '--test' ]; then
  exec "$node_bin" --test test/*.test.js
fi
if [ "${1:-}" = '--test-ui' ]; then
  exec "$node_bin" scripts/test-ui.mjs
fi
exec "$node_bin" src/cli.js "$@"
