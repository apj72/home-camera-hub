#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
export PATH="/opt/homebrew/opt/node@24/bin:/usr/local/opt/node@24/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
echo 'Home Camera Hub — installation'
if ! command -v npm >/dev/null 2>&1 || ! command -v ffmpeg >/dev/null 2>&1; then
  echo 'Install Homebrew if needed (https://brew.sh), then run: brew install node@24 ffmpeg'
  read -r -p 'Press Return to close.'
  exit 1
fi
npm ci --ignore-scripts
bash scripts/run.sh setup
echo 'Next, double-click Login.command, then run: npm run cameras -- --save'
echo 'After starting the recorder, visit http://localhost:8770 for the dashboard.'
read -r -p 'Press Return to close.'
