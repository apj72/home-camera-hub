#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
/bin/bash scripts/run.sh service install
echo 'The server has been restarted. Open http://localhost:8770 in your browser.'
if [ -t 0 ]; then read -r -p 'Press Return to close.'; fi
