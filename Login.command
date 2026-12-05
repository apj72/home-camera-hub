#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
bash scripts/run.sh login
echo 'Next: npm run cameras -- --save'
read -r -p 'Press Return to close.'
