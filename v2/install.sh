#!/bin/sh
set -eu

usage() {
  printf 'Usage: sh install.sh PACKAGE.tgz | sh install.sh HTTPS_URL EXPECTED_SHA512\n' >&2
  exit 1
}
[ "$#" -ge 1 ] && [ "$#" -le 2 ] || usage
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
prefix=${HERMITCRAB_INSTALL_PREFIX:-}
if [ -z "$prefix" ]; then
  [ -n "${HOME:-}" ] || { printf 'Set HOME or HERMITCRAB_INSTALL_PREFIX.\n' >&2; exit 1; }
  prefix=$HOME/.local
fi
case "$prefix" in
  /*) ;;
  *) printf 'HERMITCRAB_INSTALL_PREFIX must be absolute.\n' >&2; exit 1 ;;
esac
case "$1" in
  https://*)
    [ "$#" -eq 2 ] || usage
    case "$2" in
      *[!0-9a-fA-F]*) printf 'Expected a 128-character SHA-512 digest.\n' >&2; exit 1 ;;
    esac
    [ "${#2}" -eq 128 ] || { printf 'Expected a 128-character SHA-512 digest.\n' >&2; exit 1; }
    for command in curl sha512sum; do
      command -v "$command" >/dev/null 2>&1 || { printf 'Install %s first.\n' "$command" >&2; exit 1; }
    done
    temp=$(mktemp -d)
    trap 'rm -rf -- "$temp"' EXIT
    trap 'exit 1' HUP INT TERM
    package=$temp/hermitcrab.tgz
    curl --proto '=https' --proto-redir '=https' --fail --silent --show-error --location --output "$package" -- "$1"
    (cd "$temp" && printf '%s  hermitcrab.tgz\n' "$2" | sha512sum --check --status) || {
      printf 'Package SHA-512 digest does not match.\n' >&2
      exit 1
    }
    ;;
  http://*|ftp://*|file://*)
    printf 'Only https:// downloads are supported; pass a local archive path instead.\n' >&2
    exit 1
    ;;
  *)
    [ "$#" -eq 1 ] || usage
    [ -f "$1" ] || { printf 'Package archive not found.\n' >&2; exit 1; }
    command -v realpath >/dev/null 2>&1 || { printf 'Install realpath (coreutils) first.\n' >&2; exit 1; }
    package=$(realpath "$1") ;;
esac
NO_UPDATE_NOTIFIER=1 npm_config_update_notifier=false npm_config_fund=false npm_config_audit=false npm install --global --prefix "$prefix" --ignore-scripts --no-audit --no-fund --no-update-notifier -- "$package"
[ -f "$prefix/lib/node_modules/hermitcrab/dist/cli.js" ] || {
  printf 'Installed package has no dist/cli.js; the archive was packed without a build.\n' >&2
  exit 1
}
hc=$prefix/bin/hc
[ -x "$hc" ] || {
  printf 'Installed package has no hc launcher; check the npm prefix and its permissions.\n' >&2
  exit 1
}
# A piped install (`curl ... | sh`) leaves stdin on the pipe, so the wizard
# needs the controlling terminal. Only open it when this command's output goes
# to a terminal too, so captured or unattended installs never block.
if [ -z "${HERMITCRAB_NO_WIZARD:-}" ] && [ -t 1 ] &&
  (exec </dev/tty >/dev/tty 2>&1) 2>/dev/null; then
  printf '\nInstalled HermitCrab. Opening hc; press Ctrl+C to cancel.\n' >/dev/tty
  [ -z "${temp:-}" ] || rm -rf -- "$temp"
  exec "$hc" </dev/tty >/dev/tty 2>&1
fi
printf '\nInstalled HermitCrab. Run:\n  %s setup\n  %s chat\n' "$hc" "$hc"
case ":$PATH:" in
  *":$prefix/bin:"*) ;;
  *) printf '\nAdd %s/bin to PATH to run hc from any directory.\n' "$prefix" ;;
esac
