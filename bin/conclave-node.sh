#!/bin/sh
set -eu
root=$(CDPATH= cd -- "${0%/*}" && pwd)
export PATH="$root/runtime:$PATH"
exec "$root/runtime/node" "$root/bin/conclave.mjs" "$@"
