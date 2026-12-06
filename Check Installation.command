#!/bin/bash
set -u
cd "$(dirname "$0")"
source scripts/bootstrap.sh
if hub_select_node "$PWD"; then
  "$hub_node_bin" scripts/install.mjs --check
  hub_result=$?
else hub_result=1; fi
if [ -t 0 ]; then read -r -p 'Press Return to close.'; fi
exit "$hub_result"
