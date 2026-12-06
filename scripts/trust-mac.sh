#!/bin/bash
# Standalone client installer. A server-generated bundle supplies public data.
set -euo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
umask 077

finish() {
  result=$?
  trap - EXIT
  if [ "$result" -ne 0 ]; then
    printf '\nCertificate setup did not complete. No browser security settings were disabled.\n' >&2
  fi
  if [ -t 0 ] && [ "$#" -eq 0 ]; then read -r -p 'Press Return to close.' || true; fi
  exit "$result"
}
if [ "$#" -eq 0 ]; then trap finish EXIT; fi
fail() { printf 'Error: %s\n' "$1" >&2; exit 1; }

mode="${1:-install}"
case "$mode" in install|--check|--remove) ;; *) fail 'Use no arguments to install, --check to validate without changes, or --remove to remove user trust.' ;; esac
[ "$#" -le 1 ] || fail 'Too many arguments.'
[ "$(/usr/bin/uname -s)" = Darwin ] || fail 'This installer runs on macOS.'
[ "$(/usr/bin/id -u)" -ne 0 ] || fail 'Run as your normal Mac account, without sudo.'

bundle_dir="$(cd -- "$(dirname -- "$0")" && pwd -P)"
certificate="$bundle_dir/hub-root.pem"
leaf="$bundle_dir/hub-server.pem"
for name in hub-root.pem hub-server.pem hub-url.txt root-fingerprint.txt; do
  [ -f "$bundle_dir/$name" ] && [ ! -L "$bundle_dir/$name" ] || fail "Missing or linked bundle file: $name. Extract the complete installer ZIP first."
done
hub_url="$(/bin/cat "$bundle_dir/hub-url.txt")"
if [[ "$hub_url" =~ ^https://([a-z0-9][a-z0-9.-]*):([0-9]{1,5})$ ]]; then
  hub_host="${BASH_REMATCH[1]}"
  hub_port="${BASH_REMATCH[2]}"
else fail 'The bundle does not contain a valid HTTPS hub address.'; fi
[ "$hub_port" -ge 1 ] && [ "$hub_port" -le 65535 ] || fail 'Invalid hub port.'
if [[ "$hub_host" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  IFS=. read -r first second third fourth <<< "$hub_host"
  for octet in "$first" "$second" "$third" "$fourth"; do
    [ "${#octet}" -le 3 ] && [ "$((10#$octet))" -le 255 ] || fail 'Invalid hub IPv4 address.'
  done
  if ! { [ "$first" = 10 ] || { [ "$first" = 192 ] && [ "$second" = 168 ]; } || { [ "$first" = 172 ] && [ "$second" -ge 16 ] && [ "$second" -le 31 ]; }; }; then fail 'Only a private home-network address is allowed.'; fi
elif ! [[ "$hub_host" =~ ^[a-z0-9][a-z0-9-]*\.local$ ]]; then fail 'Only a private IPv4 address or a .local Mac hostname is allowed.'; fi

expected="$(/usr/bin/tr -d ':\r\n[:space:]' < "$bundle_dir/root-fingerprint.txt" | /usr/bin/tr '[:upper:]' '[:lower:]')"
[[ "$expected" =~ ^[a-f0-9]{64}$ ]] || fail 'Invalid root certificate fingerprint.'
actual="$(/usr/bin/openssl x509 -in "$certificate" -noout -sha256 -fingerprint)"
actual="${actual#*=}"
actual="$(printf '%s' "$actual" | /usr/bin/tr -d ':\r\n[:space:]' | /usr/bin/tr '[:upper:]' '[:lower:]')"
[ "$expected" = "$actual" ] || fail 'The certificate fingerprint does not match this installer bundle.'
/usr/bin/awk '/-----BEGIN CERTIFICATE-----/{count++} /PRIVATE KEY/{bad=1} END{exit(count!=1 || bad)}' "$certificate" || fail 'The bundle must contain one public root certificate and no private key.'
/usr/bin/openssl x509 -in "$certificate" -noout -text | /usr/bin/grep -q 'CA:TRUE' || fail 'This is not a root CA certificate.'
/usr/bin/openssl x509 -in "$certificate" -noout -subject -nameopt RFC2253 | /usr/bin/grep -q 'CN=Home Camera Hub Local CA$' || fail 'Unexpected certificate name.'

printf '\nHome Camera Hub — Mac certificate setup\n\nHub: %s\nRoot SHA-256: %s\n\n' "$hub_url" "$expected"
printf 'Use only a bundle downloaded from your own hub. Its fingerprint should match Network access on the server Mac.\n'

if [ "$mode" = --remove ]; then
  /usr/bin/security remove-trusted-cert "$certificate"
  printf '\nRemoved this root certificate’s trust settings for your Mac account.\n'
  exit 0
fi

/usr/bin/openssl verify -CAfile "$certificate" -purpose sslserver "$leaf" >/dev/null || fail 'The bundled server certificate is invalid or is not signed by this root. Download a fresh installer.'
printf '\nChecking the hub connection before changing trust…\n'
/usr/bin/curl --noproxy '*' --proto '=https' --connect-timeout 5 --max-time 20 --silent --show-error --fail --cacert "$certificate" --output /dev/null "$hub_url/" || fail 'Cannot verify the hub. Connect to the same home network, keep the server awake and check its address. No trust was added.'
if [ "$mode" = --check ]; then
  printf '\nPASS: bundle, certificate chain, host and HTTPS connection verified. No Keychain or trust settings were changed.\n'
  exit 0
fi

if /usr/bin/security verify-cert -c "$leaf" -p ssl -n "$hub_host" -L >/dev/null 2>&1; then
  printf '\nThis hub is already trusted by macOS. No changes were needed.\n'
else
  printf '\nAdding SSL trust for %s to your Mac account. Approve the macOS authorization prompt if asked.\n' "$hub_host"
  /usr/bin/security add-trusted-cert -r trustRoot -p ssl -s "$hub_host" -k "$HOME/Library/Keychains/login.keychain-db" "$certificate"
  /usr/bin/security verify-cert -c "$leaf" -p ssl -n "$hub_host" -L >/dev/null || fail 'The certificate was imported, but macOS verification failed. Your Mac may have a managed trust policy. Use --remove to undo this installer’s user trust settings.'
fi
printf '\nSetup complete. Quit and reopen your browser, then visit:\n%s\n\n' "$hub_url"
printf 'This setup applies to your current Mac account and this hub hostname only. Your browser was not opened or modified.\n'
