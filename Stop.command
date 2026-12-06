#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
/bin/bash scripts/run.sh service uninstall
echo 'The server is stopped. Settings, Keychain connections and recordings have been kept.'
if [ -t 0 ]; then read -r -p 'Press Return to close.'; fi
