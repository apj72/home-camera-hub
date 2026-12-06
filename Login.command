#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
/bin/bash scripts/run.sh service uninstall
/bin/bash scripts/run.sh login
/bin/bash scripts/run.sh cameras --save
/bin/bash scripts/run.sh service install
echo 'Camera discovery and background startup completed. Open http://localhost:8770 in your browser.'
if [ -t 0 ]; then read -r -p 'Press Return to close.'; fi
