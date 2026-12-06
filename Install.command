#!/bin/bash
set -u
cd "$(dirname "$0")"
export PATH="/opt/homebrew/opt/node@24/bin:/usr/local/opt/node@24/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
node_bin=""
for candidate in /opt/homebrew/opt/node@24/bin/node /usr/local/opt/node@24/bin/node /opt/homebrew/opt/node@22/bin/node /usr/local/opt/node@22/bin/node; do
  if [ -x "$candidate" ]; then
    if "$candidate" -e 'const [v,m]=process.versions.node.split(".").map(Number);process.exit((v===24||(v===22&&m>=19))?0:1)' >/dev/null 2>&1; then node_bin="$candidate"; break; fi
  fi
done
if [ -z "$node_bin" ]; then
  echo 'Homebrew Node 24 is required: brew install node@24 ffmpeg'
  result=1
else
  "$node_bin" scripts/install.mjs "$@"
  result=$?
fi
if [ -t 0 ]; then read -r -p 'Press Return to close.'; fi
exit "$result"
