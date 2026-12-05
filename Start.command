#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
# Prevent idle system sleep for this command's lifetime; display sleep is allowed.
exec /usr/bin/caffeinate -i /bin/bash scripts/run.sh start
