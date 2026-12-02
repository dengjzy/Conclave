#!/bin/sh
set -eu

if [ "$#" -lt 2 ] || [ ! -f "$1" ]; then
  echo 'Usage: scripts/deploy-node.sh ARCHIVE USER@HOST [SSH_OPTION ...]' >&2
  exit 2
fi
archive=$1
target=$2
shift 2

upload=$(ssh -o StrictHostKeyChecking=yes "$@" -- "$target" 'mktemp /tmp/conclave-upload.XXXXXXXXXX')
suffix=${upload#/tmp/conclave-upload.}
case "$suffix" in
  *[!a-zA-Z0-9]*) suffix= ;;
esac
if [ "${#suffix}" -ne 10 ] || [ "$suffix" = "$upload" ]; then
  echo 'Failed to allocate a temporary upload on the node.' >&2
  exit 1
fi
remove_upload() {
  ssh -o StrictHostKeyChecking=yes "$@" -- "$target" "rm -f -- $upload"
}
trap 'remove_upload "$@" >/dev/null 2>&1 || true' EXIT
scp -o StrictHostKeyChecking=yes "$@" -- "$archive" "$target:$upload"

ssh -o StrictHostKeyChecking=yes "$@" -- "$target" "sh -s -- $upload" <<'REMOTE'
set -eu
umask 077
archive=$1
install_root="$HOME/.local/opt"
installed="$install_root/conclave-node"
staging=
cleanup() {
  rm -f -- "$archive"
  if [ -n "$staging" ]; then rm -rf -- "$staging"; fi
}
trap cleanup EXIT
sum=$(sha256sum "$archive")
digest=${sum%% *}

mkdir -p "$install_root"
if [ ! -e "$installed" ]; then
  staging=$(mktemp -d "$install_root/.conclave-node.XXXXXXXXXX")
  tar -xzf "$archive" -C "$staging"
  "$staging/conclave-node/conclave" zero-gcc
  printf '%s\n' "$digest" > "$staging/conclave-node/.archive-sha256"
  mv -Tn "$staging/conclave-node" "$installed"
fi

if [ "$(cat "$installed/.archive-sha256" 2>/dev/null || true)" != "$digest" ]; then
  echo 'A different Conclave node archive is installed. Schedule a service upgrade before replacing it.' >&2
  exit 1
fi
"$installed/install-service"
REMOTE
trap - EXIT
