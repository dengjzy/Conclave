#!/bin/sh
set -eu
umask 077

install_dir=$(CDPATH= cd -- "${0%/*}" && pwd -P)
if [ "$install_dir" != "$(CDPATH= cd -- "$HOME/.local/opt/conclave-node" && pwd -P)" ]; then
  echo 'Extract conclave-node under ~/.local/opt before installing its user services.' >&2
  exit 1
fi

units="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
mkdir -p "$units"
cat > "$units/conclave-node-daemon.service" <<'UNIT'
[Unit]
Description=Conclave Node Daemon

[Service]
Environment=CONCLAVE_HOME=%h/.local/state/conclave-node
Environment=PATH=%h/.local/opt/conclave-node/runtime:%h/.local/bin:/usr/local/bin:/usr/bin:/bin
WorkingDirectory=%h/.local/opt/conclave-node
ExecStart=%h/.local/opt/conclave-node/runtime/node packages/daemon/dist/main.mjs --reuse-existing
Restart=on-failure
UNIT

cat > "$units/conclave-node-core.service" <<'UNIT'
[Unit]
Description=Conclave Node Core
Wants=conclave-node-daemon.service
After=conclave-node-daemon.service

[Service]
Environment=CONCLAVE_HOME=%h/.local/state/conclave-node
Environment=PATH=%h/.local/opt/conclave-node/runtime:%h/.local/bin:/usr/local/bin:/usr/bin:/bin
WorkingDirectory=%h/.local/opt/conclave-node
ExecStart=%h/.local/opt/conclave-node/conclave start --no-daemon --host 127.0.0.1 --port 43551
Restart=on-failure

[Install]
WantedBy=default.target
UNIT

systemctl --user daemon-reload
systemctl --user enable --now conclave-node-core.service

cd "$install_dir"
./runtime/node --input-type=module - "$HOME/.local/state/conclave-node" <<'JS'
import { setTimeout as delay } from 'node:timers/promises'
import { readLocalCore } from './scripts/local-core-rpc.mjs'

const deadline = Date.now() + 15_000
let ready = false
while (Date.now() < deadline) {
  const endpoint = await readLocalCore(process.argv[2]).catch(() => null)
  if (endpoint) {
    const response = await fetch(`${endpoint.url}/health`, {
      headers: { Authorization: `Bearer ${endpoint.token}` }, signal: AbortSignal.timeout(1000)
    }).catch(() => null)
    if (response?.ok && (await response.json().catch(() => null))?.ok === true) {
      ready = true
      break
    }
  }
  await delay(100)
}
if (!ready) throw new Error('Conclave Core did not become ready. Check journalctl --user -u conclave-node-core.service.')
console.log('[conclave-node] Core is ready at http://127.0.0.1:43551')
JS
