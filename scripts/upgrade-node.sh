#!/bin/sh
set -eu

usage() {
  echo 'Usage: upgrade-node.sh ARCHIVE [--force]' >&2
  exit 2
}

[ "$#" -ge 1 ] || usage
archive=$1
shift
force=0
while [ "$#" -gt 0 ]; do
  case $1 in
    --force) force=1 ;;
    *) usage ;;
  esac
  shift
done
[ -f "$archive" ] || { echo "Archive not found: $archive" >&2; exit 2; }

umask 077
install_root=${CONCLAVE_NODE_INSTALL_ROOT:-$HOME/.local/opt}
installed=$install_root/conclave-node
previous=$install_root/conclave-node.previous
systemctl_cmd=${CONCLAVE_SYSTEMCTL:-systemctl}
core_unit=conclave-node-core.service
daemon_unit=conclave-node-daemon.service
core_home=${CONCLAVE_HOME:-$HOME/.local/state/conclave-node}

fail() {
  echo "Upgrade failed: $1" >&2
  if [ -d "$previous" ]; then
    echo "The previous installation is kept at $previous. To roll back:" >&2
    echo "  rm -rf -- '$installed' && mv -T '$previous' '$installed' && $systemctl_cmd --user restart $daemon_unit && $systemctl_cmd --user restart $core_unit" >&2
  fi
  exit 1
}

[ -d "$installed" ] || { echo "No Conclave node is installed at $installed. Use deploy-node.sh for the first install." >&2; exit 1; }
[ -x "$installed/conclave" ] || { echo "The installation at $installed is incomplete." >&2; exit 1; }
[ ! -e "$previous" ] || fail "a previous installation is still kept at $previous; roll it back or remove it first"

mkdir -p "$install_root"
staging=$(mktemp -d "$install_root/.conclave-upgrade.XXXXXXXXXX") || fail 'cannot create a staging directory'
cleanup() { rm -rf -- "$staging"; }
trap cleanup EXIT HUP INT TERM

tar -xzf "$archive" -C "$staging" || fail 'cannot unpack the archive'
package=$staging/conclave-node
[ -x "$package/conclave" ] || fail 'the archive does not contain conclave'
[ -f "$package/runtime/conclave-daemon" ] || fail 'the archive does not contain the daemon'
"$package/conclave" zero-gcc || fail 'the compiler-free check failed'

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

sha256_of() {
  if [ -f "$1" ]; then sha256_file "$1"; else echo missing; fi
}

same_daemon=0
if [ "$(sha256_of "$installed/runtime/conclave-daemon")" = "$(sha256_of "$package/runtime/conclave-daemon")" ]; then
  same_daemon=1
fi

active_sessions() {
  listing=$(CONCLAVE_HOME="$core_home" "$installed/conclave" ls --json) || return 1
  printf '%s' "$listing" | "$installed/runtime/node" --input-type=module - <<'JS'
let text = ''
for await (const chunk of process.stdin) text += chunk
const rows = JSON.parse(text || '[]')
const active = rows.filter(row => row.chat?.turn === 'running' || row.starting === true ||
  ['accepted', 'starting', 'sending'].includes(row.initialMessage?.phase))
process.stdout.write(String(active.length))
JS
}

if [ "$same_daemon" -eq 0 ]; then
  active=$(active_sessions) || {
    [ "$force" -eq 1 ] || fail 'cannot read the active sessions; wait for the node or pass --force'
    active=unknown
  }
  if [ "$active" != 0 ] && [ "$force" -eq 0 ]; then
    echo "The daemon changed and $active active session(s) are running. Wait for them to end, or pass --force." >&2
    exit 1
  fi
  if [ "$active" != 0 ]; then
    echo "Restarting with $active active session(s) because --force was given." >&2
  fi
fi

digest=$(sha256_file "$archive")
printf '%s\n' "$digest" > "$package/.archive-sha256" || fail 'cannot record the archive digest'
mv "$installed" "$previous" || fail 'cannot move the current installation aside'
if ! mv "$package" "$installed"; then
  mv "$previous" "$installed" 2>/dev/null || true
  fail 'cannot move the new installation into place'
fi

restart_core() {
  "$systemctl_cmd" --user restart "$core_unit" || fail "cannot restart $core_unit"
}

if [ "$same_daemon" -eq 1 ]; then
  # The daemon keeps every agent and PTY; only Core needs to pick up the new build.
  restart_core
else
  "$systemctl_cmd" --user restart "$daemon_unit" || fail "cannot restart $daemon_unit"
  restart_core
fi

wait_for_health() {
  "$installed/runtime/node" --input-type=module - "$installed" "$core_home" <<'JS'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
const [installDir, home] = process.argv.slice(2)
const { readLocalCore } = await import(pathToFileURL(`${installDir}/scripts/local-core-rpc.mjs`).href)
const deadline = Date.now() + 30_000
while (Date.now() < deadline) {
  const endpoint = await readLocalCore(home).catch(() => null)
  if (endpoint) {
    const response = await fetch(`${endpoint.url}/health`, {
      headers: { Authorization: `Bearer ${endpoint.token}` }, signal: AbortSignal.timeout(1000)
    }).catch(() => null)
    if (response?.ok && (await response.json().catch(() => null))?.ok === true) process.exit(0)
  }
  await delay(200)
}
process.exit(1)
JS
}
wait_for_health || fail 'Core did not answer /health within 30 seconds'

rm -rf -- "$previous"
if [ "$same_daemon" -eq 1 ]; then
  echo 'Upgraded Conclave Core without restarting the daemon; running agents and PTYs were kept.'
else
  echo 'Upgraded Conclave Core and daemon.'
fi
