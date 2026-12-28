#!/bin/sh
set -eu

NODE_VERSION=24.16.0
NODE_SHA256_X64=2faf6a387e9b62b888e21c54f01249fb27537ffecf1842f29f4c919d0a59a0ff
NODE_SHA256_ARM64=589f5b6dd4fcfee4dfda73013903c966abaa8abd93dbc9d436544e472b4f0e74

# Filled by the release-copy generator for the published one-line installer.
DEFAULT_ARCHIVE_URL=
DEFAULT_ARCHIVE_SHA512=

usage() {
  printf 'Usage: sh install.sh [PACKAGE.tgz] | sh install.sh HTTPS_URL EXPECTED_SHA512\n' >&2
  printf 'With no argument, install.sh uses the hermitcrab-*.tgz archive and SHA512SUMS\n' >&2
  printf 'in the same folder as install.sh, or the release archive embedded in the\n' >&2
  printf 'published release copy.\n' >&2
  exit 1
}

help() {
  printf 'Install HermitCrab from a beta kit or a verified HTTPS download.\n\n'
  printf 'Usage:\n'
  printf '  bash install.sh\n'
  printf '      Use the hermitcrab-*.tgz archive and SHA512SUMS next to install.sh,\n'
  printf '      or the release archive embedded in the published release copy.\n'
  printf '  bash install.sh PACKAGE.tgz\n'
  printf '      Install a local archive. If SHA512SUMS sits beside it, verify it first.\n'
  printf '  bash install.sh HTTPS_URL EXPECTED_SHA512\n'
  printf '      Download over HTTPS and verify the 128-character SHA-512 digest.\n\n'
  printf 'The installer needs Linux (x86_64 or arm64), util-linux flock and basic\n'
  printf 'tools (tar, gzip). If Node.js 22.19 or newer with npm is missing, it\n'
  printf 'downloads a private verified copy of Node.js into the install prefix.\n'
  printf 'No root access is needed.\n'
  exit 0
}

die() {
  printf '%s\n' "$*" >&2
  exit 1
}

has() {
  command -v "$1" >/dev/null 2>&1
}

fail_download() {
  die 'Install curl or wget first (needed to download the package or Node.js).'
}

fetch_url() {
  if has curl; then
    curl --proto '=https' --proto-redir '=https' --fail --silent --show-error \
      --location --output "$2" -- "$1"
  elif has wget; then
    wget --quiet --https-only --output-document="$2" -- "$1"
  else
    fail_download
  fi
}

valid_sha512() {
  case "$1" in
    *[!0-9a-fA-F]*) return 1 ;;
  esac
  [ "${#1}" -eq 128 ]
}

node_version_ok() {
  "$1" -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || (major === 22 && minor >= 19) ? 0 : 1)' >/dev/null 2>&1
}

system_node_ok() {
  has node || return 1
  has npm || return 1
  node_version_ok node
}

cleanup() {
  [ -z "${download_temp:-}" ] || rm -rf -- "$download_temp"
  [ -z "${node_temp:-}" ] || rm -rf -- "$node_temp"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

case "${1:-}" in
  -h | --help) help ;;
esac

[ "$#" -le 2 ] || usage

if [ "$(uname -s)" != Linux ]; then
  die 'HermitCrab supports Linux only. macOS and Windows are not supported yet.'
fi

prefix=${HERMITCRAB_INSTALL_PREFIX:-}
if [ -z "$prefix" ]; then
  [ -n "${HOME:-}" ] || die 'Set HOME or HERMITCRAB_INSTALL_PREFIX.'
  prefix=$HOME/.local
fi
case "$prefix" in
  /*) ;;
  *) die 'HERMITCRAB_INSTALL_PREFIX must be absolute.' ;;
esac

if [ "$#" -eq 0 ]; then
  script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" 2>/dev/null && pwd -P || true)
  archive_count=0
  archive_found=
  if [ -n "$script_dir" ]; then
    for candidate in "$script_dir"/hermitcrab-*.tgz; do
      [ -e "$candidate" ] || continue
      archive_count=$((archive_count + 1))
      archive_found=$candidate
    done
  fi
  if [ "$archive_count" -eq 0 ]; then
    if [ -n "$DEFAULT_ARCHIVE_URL" ] && [ -n "$DEFAULT_ARCHIVE_SHA512" ]; then
      set -- "$DEFAULT_ARCHIVE_URL" "$DEFAULT_ARCHIVE_SHA512"
    elif [ -z "$script_dir" ]; then
      die 'Could not find the folder containing install.sh; pass the archive path.'
    else
      printf 'No hermitcrab-*.tgz archive was found next to install.sh.\n' >&2
      printf 'Keep install.sh, SHA512SUMS and the hermitcrab-*.tgz archive in one folder,\n' >&2
      printf 'or pass the archive path: bash install.sh PACKAGE.tgz\n' >&2
      exit 1
    fi
  elif [ "$archive_count" -gt 1 ]; then
    die 'More than one hermitcrab-*.tgz archive is next to install.sh. Pass the one you want: bash install.sh PACKAGE.tgz'
  else
    set -- "$archive_found"
  fi
fi

package_kind=file
expected_sha512=
case "$1" in
  https://*)
    [ "$#" -eq 2 ] || usage
    valid_sha512 "$2" || die 'Expected a 128-character SHA-512 digest.'
    expected_sha512=$2
    package_kind=url
    has sha512sum || die 'Install sha512sum (coreutils) first.'
    has curl || has wget || fail_download
    download_temp=$(mktemp -d)
    package=$download_temp/hermitcrab.tgz
    printf 'Downloading HermitCrab package...\n'
    fetch_url "$1" "$package" || die 'Could not download the package. Check the URL and your internet connection.'
    if ! (cd "$download_temp" && printf '%s  hermitcrab.tgz\n' "$expected_sha512" | sha512sum --check --status); then
      die 'Package SHA-512 digest does not match.'
    fi
    printf 'Verified the package SHA-512 digest.\n'
    ;;
  http://* | ftp://* | file://*)
    die 'Only https:// downloads are supported; pass a local archive path instead.'
    ;;
  *)
    [ "$#" -eq 1 ] || usage
    [ -f "$1" ] || die "Package archive not found: $1"
    has realpath || die 'Install realpath (coreutils) first.'
    package=$(realpath -- "$1")
    archive_dir=$(dirname -- "$package")
    archive_name=$(basename -- "$package")
    sums=$archive_dir/SHA512SUMS
    if [ -f "$sums" ]; then
      has sha512sum || die 'Install sha512sum (coreutils) first to check SHA512SUMS.'
      expected_sha512=
      while read -r digest name rest; do
        name=${name#\*}
        if [ "$name" = "$archive_name" ]; then
          expected_sha512=$digest
          break
        fi
      done <"$sums"
      [ -n "$expected_sha512" ] || die "No entry for $archive_name in $sums."
      valid_sha512 "$expected_sha512" || die "Invalid SHA-512 digest for $archive_name in $sums."
      if ! (cd "$archive_dir" && printf '%s  %s\n' "$expected_sha512" "$archive_name" | sha512sum --check --status); then
        die 'Package SHA-512 digest does not match.'
      fi
      printf 'Verified the package SHA-512 digest.\n'
    else
      printf 'Note: no SHA512SUMS file next to the archive; skipping digest verification.\n'
    fi
    ;;
esac

has flock || die 'Install util-linux flock first (it prevents two gateways from changing one workspace).'
has tar || die 'Install tar first.'
has gzip || die 'Install gzip first.'

runtime_dir=$prefix/lib/hermitcrab/node
runtime_bin=$runtime_dir/bin

runtime_node_ok() {
  [ -x "$runtime_bin/node" ] || return 1
  [ -e "$runtime_bin/npm" ] || return 1
  node_version_ok "$runtime_bin/node"
}

if runtime_node_ok; then
  PATH=$runtime_bin:$PATH
  export PATH
elif system_node_ok; then
  :
else
  case "$(uname -m)" in
    x86_64 | amd64)
      node_arch=x64
      node_sha256=$NODE_SHA256_X64
      ;;
    aarch64 | arm64)
      node_arch=arm64
      node_sha256=$NODE_SHA256_ARM64
      ;;
    *)
      die 'Node.js 22.19 or newer with npm is required. Automatic Node.js setup supports x86_64 and arm64 Linux.'
      ;;
  esac
  has sha256sum || die 'Install sha256sum (coreutils) first to set up Node.js.'
  has curl || has wget || fail_download
  printf 'Node.js 22.19 or newer was not found; downloading a private verified Node.js copy...\n'
  node_temp=$(mktemp -d)
  node_archive=node-v$NODE_VERSION-linux-$node_arch.tar.gz
  fetch_url "https://nodejs.org/dist/v$NODE_VERSION/$node_archive" "$node_temp/$node_archive" ||
    die 'Could not download Node.js. Check your internet connection, or install Node.js 22.19 or newer with npm first.'
  if ! (cd "$node_temp" && printf '%s  %s\n' "$node_sha256" "$node_archive" | sha256sum --check --status); then
    die 'The downloaded Node.js archive failed its checksum check; nothing was installed.'
  fi
  mkdir -p "$node_temp/unpack"
  tar -xzf "$node_temp/$node_archive" -C "$node_temp/unpack"
  extracted=$node_temp/unpack/node-v$NODE_VERSION-linux-$node_arch
  [ -x "$extracted/bin/node" ] || die 'The downloaded Node.js archive did not contain node.'
  rm -rf -- "$extracted/include" "$extracted/share" "$extracted/CHANGELOG.md" "$extracted/LICENSE" "$extracted/README.md"
  mkdir -p "$prefix/lib/hermitcrab"
  rm -rf -- "$runtime_dir"
  mv "$extracted" "$runtime_dir"
  runtime_node_ok || die 'Node.js setup did not produce a working runtime.'
  PATH=$runtime_bin:$PATH
  export PATH
  printf 'Installed Node.js v%s in %s.\n' "$NODE_VERSION" "$runtime_dir"
fi

printf 'Installing HermitCrab into %s...\n' "$prefix"
NO_UPDATE_NOTIFIER=1 npm_config_update_notifier=false npm_config_fund=false npm_config_audit=false npm install --global --prefix "$prefix" --ignore-scripts --no-audit --no-fund --no-update-notifier -- "$package"
[ -f "$prefix/lib/node_modules/hermitcrab/dist/cli.js" ] || {
  die 'Installed package has no dist/cli.js; the archive was packed without a build.'
}
hc=$prefix/bin/hc
[ -x "$hc" ] || {
  die 'Installed package has no hc launcher; check the npm prefix and its permissions.'
}

if runtime_node_ok; then
  launcher_tmp=$prefix/bin/.hc.hermitcrab.$$
  cat >"$launcher_tmp" <<'EOF'
#!/bin/sh
bin_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
prefix=$(dirname -- "$bin_dir")
runtime="$prefix/lib/hermitcrab/node/bin"
if [ -x "$runtime/node" ]; then
  PATH="$runtime:$PATH"
  export PATH
fi
exec node "$prefix/lib/node_modules/hermitcrab/dist/cli.js" "$@"
EOF
  chmod 755 "$launcher_tmp"
  mv -f -- "$launcher_tmp" "$hc"
  demo_tmp=$prefix/bin/.hc-demo.hermitcrab.$$
  cat >"$demo_tmp" <<'EOF'
#!/bin/sh
bin_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
prefix=$(dirname -- "$bin_dir")
runtime="$prefix/lib/hermitcrab/node/bin"
if [ -x "$runtime/node" ]; then
  PATH="$runtime:$PATH"
  export PATH
fi
exec node "$prefix/lib/node_modules/hermitcrab/scripts/demo-reliability.mjs" "$@"
EOF
  chmod 755 "$demo_tmp"
  mv -f -- "$demo_tmp" "$prefix/bin/hc-demo"
fi

path_state=present
path_files_added=
setup_path() {
  [ -z "${HERMITCRAB_NO_PATH_SETUP:-}" ] || return 0
  [ -n "${HOME:-}" ] || return 0
  case ":$PATH:" in
    *":$prefix/bin:"*) return 0 ;;
  esac
  path_state=manual
  has sed || return 0
  has grep || return 0
  path_marker="# HermitCrab installer: $prefix/bin"
  escaped=$(printf '%s' "$prefix/bin" | sed 's/[\\"$`]/\\&/g')
  found=0
  for name in .profile .bash_profile .bash_login .bashrc .zshrc .zprofile; do
    file=$HOME/$name
    if [ -f "$file" ] && [ -w "$file" ]; then
      found=1
      if ! grep -F "$path_marker" "$file" >/dev/null 2>&1; then
        printf '\n%s\nPATH="%s":"$PATH"; export PATH\n' "$path_marker" "$escaped" >>"$file"
      fi
      path_files_added="${path_files_added}${path_files_added:+ }$file"
      path_state=added
    fi
  done
  if [ "$found" -eq 0 ] && [ -w "$HOME" ]; then
    file=$HOME/.profile
    printf '\n%s\nPATH="%s":"$PATH"; export PATH\n' "$path_marker" "$escaped" >>"$file"
    path_files_added=$file
    path_state=added
  fi
}
setup_path

print_path_note() {
  case "$path_state" in
    added)
      printf '\nAdded %s to PATH in %s.\nOpen a new terminal to run hc from any directory.\n' "$prefix/bin" "$path_files_added"
      ;;
    manual)
      printf '\nAdd %s/bin to PATH to run hc from any directory.\n' "$prefix"
      ;;
  esac
}

# A piped install (`curl ... | sh`) leaves stdin on the pipe, so the wizard
# needs the controlling terminal. Only open it when this command's output goes
# to a terminal too, so captured or unattended installs never block.
if [ -z "${HERMITCRAB_NO_WIZARD:-}" ] && [ -t 1 ] &&
  (exec </dev/tty >/dev/tty 2>&1) 2>/dev/null; then
  print_path_note
  printf '\nInstalled HermitCrab. Opening hc; press Ctrl+C to cancel.\n' >/dev/tty
  cleanup
  exec "$hc" </dev/tty >/dev/tty 2>&1
fi
printf '\nInstalled HermitCrab. Run:\n  %s setup\n  %s chat\n' "$hc" "$hc"
print_path_note
