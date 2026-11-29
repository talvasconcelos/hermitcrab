#!/bin/sh
set -eu

if [ "$#" -ne 1 ]; then
  printf 'Usage: sh install.sh PACKAGE.tgz-or-HTTPS-URL\n' >&2
  exit 1
fi
if [ "$(uname -s)" != Linux ]; then
  printf 'This gateway installer currently supports Linux only.\n' >&2
  exit 1
fi
for command in node npm flock; do
  command -v "$command" >/dev/null 2>&1 || {
    printf 'Install %s first (Node.js 22.19+ and util-linux flock are required).\n' "$command" >&2
    exit 1
  }
done
node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || (major === 22 && minor >= 19) ? 0 : 1)' || {
  printf 'Node.js 22.19 or newer is required.\n' >&2
  exit 1
}
case "$1" in
  https://*) package=$1 ;;
  *)
    [ -f "$1" ] || { printf 'Package archive not found.\n' >&2; exit 1; }
    package=$(realpath "$1") ;;
esac
prefix=${HERMITCRAB_INSTALL_PREFIX:-"$HOME/.local"}
case "$prefix" in
  /*) ;;
  *) printf 'HERMITCRAB_INSTALL_PREFIX must be absolute.\n' >&2; exit 1 ;;
esac
npm install --global --prefix "$prefix" --ignore-scripts --no-audit --no-fund -- "$package"
printf '\nInstalled HermitCrab. Run:\n  %s/bin/hc setup\n  %s/bin/hc chat\n' "$prefix" "$prefix"
