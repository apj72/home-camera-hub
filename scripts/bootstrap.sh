#!/bin/bash
# Shared by double-click launchers and the login service. No development tools
# are needed when the transfer package contains its runtime directory.
hub_use_installed_release() {
  if [ ! -f "$PWD/runtime/manifest.json" ]; then return 0; fi
  hub_data="${RING_RECORDER_STATE_DIR:-$HOME/Library/Application Support/Home Camera Hub}"
  hub_installed="$(/usr/bin/plutil -extract directory raw -o - "$hub_data/installation.json" 2>/dev/null)" || { echo 'Run Install.command first. It will set up the installed application folder.'; return 1; }
  [ -d "$hub_installed" ] && [ -f "$hub_installed/package.json" ] || { echo 'The installed app folder is missing. Run Install.command to restore it using the saved settings.'; return 1; }
  if [ "$PWD" != "$hub_installed" ]; then printf 'Using installed application: %s\n' "$hub_installed"; cd "$hub_installed" || return 1; fi
}
hub_select_node() {
  hub_project="$1"
  hub_node_bin=""
  if [ -f "$hub_project/runtime/bin/node" ]; then
    [ "$(/usr/bin/uname -s)" = Darwin ] && [ "$(/usr/bin/uname -m)" = arm64 ] || { echo 'This installer is for Apple Silicon Macs (M1 or newer).'; return 1; }
    hub_minimum="$(/bin/cat "$hub_project/runtime/min-macos.txt")"
    [[ "$hub_minimum" =~ ^[0-9]+\.[0-9]+(\.[0-9]+)?$ ]] || { echo 'The runtime requirements file is invalid. Download a fresh installer.'; return 1; }
    hub_current="$(/usr/bin/sw_vers -productVersion)"
    /usr/bin/awk -v current="$hub_current" -v minimum="$hub_minimum" 'BEGIN{split(current,a,".");split(minimum,b,".");for(i=1;i<=3;i++){if(a[i]+0>b[i]+0)exit 0;if(a[i]+0<b[i]+0)exit 1}exit 0}' || { echo "This package requires macOS $hub_minimum or newer. This Mac is running $hub_current."; return 1; }
    hub_expected="$(/bin/cat "$hub_project/runtime/node.sha256")"
    hub_actual="$(/usr/bin/shasum -a 256 "$hub_project/runtime/bin/node")"; hub_actual="${hub_actual%% *}"
    [ "$hub_expected" = "$hub_actual" ] || { echo 'The bundled runtime is damaged. Download a fresh installer.'; return 1; }
    hub_node_bin="$hub_project/runtime/bin/node"
    export PATH="$hub_project/runtime/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
    return 0
  fi
  # Source checkouts remain usable on the development machine.
  for hub_candidate in "${RING_NODE_PATH:-}" /opt/homebrew/opt/node@24/bin/node /usr/local/opt/node@24/bin/node /opt/homebrew/opt/node@22/bin/node /usr/local/opt/node@22/bin/node "$(command -v node || true)"; do
    if [ -x "$hub_candidate" ] && "$hub_candidate" -e 'const [v,m]=process.versions.node.split(".").map(Number);process.exit((v===24||(v===22&&m>=19))?0:1)' >/dev/null 2>&1; then hub_node_bin="$hub_candidate"; return 0; fi
  done
  echo 'This is a source-only checkout. Download the complete home-camera-hub-mac.zip installer; it includes everything the iMac needs.'
  return 1
}
