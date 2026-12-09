#!/bin/sh
set -eu

if [ "$#" -lt 2 ] || [ ! -f "$1" ]; then
  echo 'Usage: scripts/deploy-node.sh ARCHIVE USER@HOST [--upgrade [--force]] [SSH_OPTION ...]' >&2
  exit 2
fi
archive=$1
target=$2
shift 2

upgrade=0
force=0
while [ "$#" -gt 0 ]; do
  case $1 in
    --upgrade) upgrade=1 ;;
    --force) force=1 ;;
    *) break ;;
  esac
  shift
done

if [ "$force" -eq 1 ] && [ "$upgrade" -eq 0 ]; then
  echo '--force only applies to --upgrade.' >&2
  exit 2
fi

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

if [ "$upgrade" -eq 1 ]; then
  force_arg=
  if [ "$force" -eq 1 ]; then force_arg=--force; fi
  ssh -o StrictHostKeyChecking=yes "$@" -- "$target" "sh -s -- $upload upgrade $force_arg" <<'REMOTE'
set -eu
umask 077
archive=$1
mode=$2
shift 2
[ "$mode" = upgrade ] || { echo 'Unknown deployment mode.' >&2; exit 2; }
install_root="$HOME/.local/opt"
staging=
cleanup() {
  rm -f -- "$archive"
  if [ -n "$staging" ]; then rm -rf -- "$staging"; fi
}
trap cleanup EXIT
mkdir -p "$install_root"
staging=$(mktemp -d "$install_root/.conclave-upgrade-script.XXXXXXXXXX")
tar -xzf "$archive" -C "$staging" conclave-node/upgrade-node.sh
sh "$staging/conclave-node/upgrade-node.sh" "$archive" "$@"
REMOTE
  trap - EXIT
  exit 0
fi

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
