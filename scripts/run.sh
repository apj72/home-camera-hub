#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/bootstrap.sh
if [ "${1:-}" != '--test' ] && [ "${1:-}" != '--test-ui' ]; then hub_use_installed_release; fi
hub_select_node "$PWD"
node_bin="$hub_node_bin"
if [ "${1:-}" = '--test' ]; then
  exec "$node_bin" --test test/*.test.js
fi
if [ "${1:-}" = '--test-ui' ]; then
  exec "$node_bin" scripts/test-ui.mjs
fi
exec "$node_bin" src/cli.js "$@"
