# Deployment

This page is for running HermitCrab continuously on a personal Linux computer or server: installing the program without a source checkout, keeping the gateway alive in the background, configuring its environment and permissions, and removing it cleanly. It assumes Linux and a working `hc` command; if you have not installed HermitCrab yet, start with [Installation](../getting-started/installation.md). The result is a deployment you can supervise: a gateway that starts with the machine, keeps reminders and channels online, and can be inspected with [Diagnostics](diagnostics.md).

## Before you deploy

| Requirement | Why it matters | Check |
| --- | --- | --- |
| Linux | File locking, the local socket and private-file handling are written for Linux. This beta supports recent 64-bit Linux on x86_64 or arm64; the installer refuses other systems. | `uname -s; uname -m` |
| Node.js 22.19 or newer and npm | The program runs on Node.js. The installer uses an existing Node.js 22.19+ with npm, or downloads a verified private copy into the prefix when it is missing. | `node --version` (optional) |
| util-linux `flock` | The single-writer lease is enforced with `flock`. | `command -v flock` |
| A systemd user manager, for the service route | The supplied unit is a `systemd --user` unit, which needs no root access. | `systemctl --user status` |
| A model you can use | No reply is possible without a configured model and, for hosted routes, explicit consent. | `hc doctor`; see [Choosing a model](../getting-started/choosing-a-model.md) |
| `curl` | The public one-line install command downloads the installer and archive; the installer also accepts `wget`. | `command -v curl` |
| Free disk space | Plan for about 1 GB free for the program, bundled dependencies and an optional private Node.js runtime; conversation history, knowledge and backups grow over time. | `df -h ~` |

HermitCrab needs no root access, no database server, no container runtime and no cloud account of its own. Docker is not a supported installation, and macOS and Windows are not supported. For the full prerequisite and first-run explanation, use [Installation](../getting-started/installation.md); this page does not repeat the wizard.

## Network requirements

**Inbound.** The gateway opens no TCP port. There is nothing to publish, port-forward or allow inbound in a firewall. Local chat uses a Unix domain socket at `<workspace>/system/hermitcrab/<identity>/gateway/local.sock`, created with mode `0600` in a `0700` directory and reachable only by the same OS account.

**Outbound.** The gateway makes connections only for the cases below. HTTP(S) proxy environment variables are not read, so there is no proxy support; connections go directly.

| Destination | When | Notes |
| --- | --- | --- |
| The model provider's API endpoint | Any hosted-model turn, scheduled action or learning job | The endpoint is shown by `hc provider list`; `hc doctor` shows the selected route. |
| `api.telegram.org` over HTTPS | Telegram is configured | Long polling only; no inbound webhook. |
| The configured `wss://` Nostr relays | Nostr is configured | Up to eight relays, the built-in defaults or your own. |
| The Brave Search API, or DuckDuckGo's HTML search endpoint with Bing RSS fallback | Web search runs | Queries leave the machine; no API key does not disable search. |
| The URL of a requested web fetch | The assistant fetches a page | Private and loopback targets are refused. |
| Loopback model and MCP endpoints | A local model server or MCP server is used | These stay on the machine. |

DNS and outbound TCP 443 are normally required for the HTTPS endpoints and for `wss://` relays on port 443; the relay URL carries its own port. None of these destinations is a listener: an inbound firewall can stay closed.

During installation, the installer contacts the pinned GitHub release URL for the package archive. If Node.js 22.19+ with npm is missing, it also contacts `nodejs.org` to download the verified private Node.js runtime. Installation does not contact a model provider or channel account.

## Install without a source checkout

> **Public beta for Linux:** this distribution route is for the public beta on
> x86_64 and arm64. Start with a fresh workspace; there is no migration from the
> earlier Python product. The installer needs `curl`, util-linux `flock`, `tar`,
> `gzip` and about 1 GB free, or an existing Node.js 22.19+ with `npm` instead of
> the automatic Node.js download. macOS and Windows are not supported.

The package is a built archive that bundles its production dependencies, so the
target machine needs no checkout, compiler or dependency download. The normal path
is one pasted command from the pinned
[v0.2.0-beta.4 release](https://github.com/talvasconcelos/hermitcrab/releases/tag/v0.2.0-beta.4):

```sh
(f=$(mktemp) && trap 'rm -f "$f"' EXIT && curl -fsSL --proto '=https' --proto-redir '=https' https://github.com/talvasconcelos/hermitcrab/releases/download/v0.2.0-beta.4/install.sh -o "$f" && sh "$f")
```

For manual download, get `install.sh`, `hermitcrab-0.2.0-beta.4.tgz` and
`SHA512SUMS` from the release page, verify with
`sha512sum --check SHA512SUMS`, and run `bash install.sh` in that folder. Other
forms are available for a path, URL or contributor checkout:

```bash
bash install.sh /absolute/path/hermitcrab-0.2.0-beta.4.tgz
bash install.sh HTTPS_URL EXPECTED_SHA512
git clone https://github.com/talvasconcelos/hermitcrab.git
cd hermitcrab/v2 && npm ci && npm run build && npm_config_prefix="$HOME/.local" npm link
```

Use one installer form only. In order, the installer:

1. Refuses a non-Linux operating system and supports x86_64 and arm64.
2. Uses the local sibling archive, the published release defaults, or the URL form. For a local archive with a sibling `SHA512SUMS`, checks the matching entry. For the URL form, rejects anything but `https://`, requires `curl` or `wget` and `sha512sum`, and verifies the digest before installing anything.
3. Requires `flock` from util-linux. It uses `node` and `npm` when Node.js 22.19 or newer is already available; otherwise it downloads the official Node.js 24.16.0 build for x86_64 or arm64, checks its SHA-256 digest and unpacks it under `<prefix>/lib/hermitcrab/node`.
4. Runs `npm install --global --prefix PREFIX --ignore-scripts --no-audit --no-fund` with the archive. The prefix is `HERMITCRAB_INSTALL_PREFIX` when set, otherwise `$HOME/.local`; a non-absolute prefix is refused.
5. Verifies that `dist/cli.js` and `<prefix>/bin/hc` exist and that the launcher is executable. If a private Node.js runtime is present, `hc` and `hc-demo` become small launchers that use it, so they work without Node.js on `PATH`.
6. Adds `<prefix>/bin` to `~/.profile` and existing shell rc files when it is not already on `PATH` (set `HERMITCRAB_NO_PATH_SETUP=1` to skip).
7. Starts `hc` for you when the command has a terminal and `HERMITCRAB_NO_WIZARD` is unset, so a fresh home opens the setup wizard. Otherwise it prints the two commands to run and a `PATH` note.

Typical output in a non-interactive context:

```text
Installed HermitCrab. Run:
  /home/<user>/.local/bin/hc setup
  /home/<user>/.local/bin/hc chat

Added /home/<user>/.local/bin to PATH in /home/<user>/.profile.
Open a new terminal to run hc from any directory.
```

The installer does not install a service, start a daemon or touch an existing workspace. Reinstalling replaces only the program under the prefix. Optional variables change the install:

```sh
HERMITCRAB_INSTALL_PREFIX=/opt/hermitcrab bash install.sh /absolute/path/hermitcrab-<version>.tgz
HERMITCRAB_NO_WIZARD=1 bash install.sh /absolute/path/hermitcrab-<version>.tgz
HERMITCRAB_NO_PATH_SETUP=1 bash install.sh /absolute/path/hermitcrab-<version>.tgz
```

With the default prefix, the launchers are `~/.local/bin/hc` and `~/.local/bin/hc-demo`, the program is under `~/.local/lib/node_modules/hermitcrab/` (including `deploy/hermitcrab.service`), an optional private Node.js runtime is under `~/.local/lib/hermitcrab/node`, and the default workspace is `~/.hermitcrab`. The assistant's Nostr key and the optional `~/.config/hermitcrab/gateway.env` are described below and in [Workspace layout](../reference/workspace-layout.md).

## Choose how the gateway runs

Only one gateway may run per workspace. Choose one management method and keep using it.

| Method | Starts at boot | Restarts after a crash | Logs visible | Use it for |
| --- | --- | --- | --- | --- |
| `hc` or `hc chat` | No | No | No | Interactive use on your own computer. Chat starts a gateway if none is running. |
| `hc gateway start` | No | No | No | A quick background run while you are logged in. |
| `hc gateway` or `hc serve` in the foreground | No | No | Terminal and journal if supervised | Watching the startup lines, or running under your own supervisor. |
| The supplied systemd user unit | Yes, once enabled and lingered | Yes, on failure | journal | A computer or server that must keep working unattended. |

`hc chat` and `hc gateway start` detach the gateway and discard its output. If the detach fails, `hc` reports "gateway did not start; run `gateway` in another terminal to see why". Run the foreground form when you need to read a startup error.

### Run it in the foreground

Run `hc serve`; `hc gateway` with no arguments is the same command. It keeps running until `SIGINT` or `SIGTERM` (a second signal exits immediately), prints `HermitCrab gateway listening` and, when configured, the assistant public key. A Telegram credential failure is reported as "Telegram disabled: check configured bot credentials, then restart the gateway" while local chat, reminders and Nostr keep running.

### Run it detached

```sh
hc gateway start
```

Expected output (JSON is always used for this command):

```json
{"running":true,"socket":"/home/<user>/.hermitcrab/system/hermitcrab/owner/gateway/local.sock","pid":1234,"transports":[]}
```

When Nostr is configured the JSON also includes `nostrPubkey`; `transports` lists remote channel state. A detached gateway keeps running after you close the shell, but it does not survive a reboot and nothing restarts it after a crash. See [Gateway](gateway.md) for status and stop commands.

### Run it as a systemd user service

The installed program contains the unit file. Copy it into your user unit directory, enable it and start it:

```sh
mkdir -p ~/.config/systemd/user
cp ~/.local/lib/node_modules/hermitcrab/deploy/hermitcrab.service \
  ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now hermitcrab.service
systemctl --user status hermitcrab.service
```

Expected result: `status` reports `active (running)` with a main process, and the first journal lines include `HermitCrab gateway listening`. Follow the logs with:

```sh
journalctl --user -u hermitcrab.service -f
```

To keep the service running after you log out and to start it at boot, enable lingering for your account once, then verify it:

```sh
loginctl enable-linger "$USER"
loginctl show-user "$USER" -p Linger
```

Expected: `Linger=yes`.

| Setting | Effect |
| --- | --- |
| `ExecStart=%h/.local/bin/hc serve` | Runs the gateway in the foreground for the default workspace, so systemd owns it and journald keeps the logs. |
| `EnvironmentFile=-%h/.config/hermitcrab/gateway.env` | Reads the optional environment file. The leading `-` means a missing file is not an error. |
| `Restart=on-failure`, `RestartSec=5s` | Restarts after a crash or non-zero exit. A clean stop, such as `hc gateway stop`, is not restarted. |
| `TimeoutStopSec=120s` | Allows up to two minutes for a graceful shutdown before the service manager kills the process. |
| `UMask=0077`, `NoNewPrivileges=true`, `PrivateTmp=true` | Files the gateway creates are private, and standard hardening applies without changing normal operation. |

The unit assumes the default prefix `~/.local` and the default workspace. If you installed elsewhere or use another workspace, override `ExecStart` with a drop-in:

```sh
systemctl --user edit hermitcrab.service
```

```ini
[Service]
ExecStart=
ExecStart=/absolute/prefix/bin/hc --workspace /absolute/workspace serve
```

An empty `ExecStart=` line resets the previous command, so the second line replaces it. A drop-in is also where you add a directory to the service's `PATH` when `node` is not in a standard location:

```ini
[Service]
Environment=PATH=/absolute/node/bin:/usr/local/bin:/usr/bin:/bin
```

When the installer supplied a private Node.js runtime, the `hc` launcher points at it directly and needs no `Environment=PATH` drop-in. Otherwise `hc` uses the first `node` on the service manager's `PATH`; a version-managed Node is usually missing there, so the service fails while `hc` works in your shell. Apply changes with:

```sh
systemctl --user daemon-reload
systemctl --user restart hermitcrab.service
```

Do not also run `hc gateway start` or `hc gateway` for the same workspace: systemd would not supervise that process, and the second gateway is refused anyway.

## Configure the service environment

The unit reads `~/.config/hermitcrab/gateway.env` when it exists. The file is optional, is not created by the installer or by HermitCrab, and must stay private because it can hold credentials. Create it with owner-only mode before editing:

```sh
install -m 600 /dev/null ~/.config/hermitcrab/gateway.env
${EDITOR:-vi} ~/.config/hermitcrab/gateway.env
```

The file is a plain sequence of `KEY=VALUE` lines. Blank lines and lines starting with `#` or `;` are ignored. It is not a shell script: do not use `export`, command substitution or `$VARIABLE` expansion, and do not assume quoting rules beyond systemd's environment-file format.

```sh
# ~/.config/hermitcrab/gateway.env — keep mode 0600
BRAVE_API_KEY=replace-with-your-key
# HERMITCRAB_TELEGRAM_TOKEN=123456789:replace-with-the-bot-token
# HERMITCRAB_NOSTR_KEY_FILE=/absolute/path/outside/the/workspace.key
# HERMITCRAB_DEBUG=1
```

| Variable | Use in the service environment |
| --- | --- |
| `HERMITCRAB_TELEGRAM_TOKEN` | Overrides the token stored in the workspace. A stale value wins over the saved token, so remove it after rotating the bot token. |
| `HERMITCRAB_NOSTR_KEY_FILE` | Points at an existing assistant key on an absolute path outside the workspace. |
| `BRAVE_API_KEY` | Enables Brave Search for web search; without it web search uses a fallback. |
| `HERMITCRAB_DEBUG=1` | Adds verbose diagnostics. Use it briefly, then remove it and restart. |

Provider credentials and hosted consent are not configured here: they are stored in the workspace by `hc provider login` and `hc config set hosted`, and they survive restarts. The full list and precedence rules are in [Environment variables](../reference/environment-variables.md). After changing the file, restart the unit so the gateway reloads it:

```sh
systemctl --user restart hermitcrab.service
```

Check the mode occasionally with `stat -c '%a %n' ~/.config/hermitcrab/gateway.env`; expected `600`. An editor or a copied file can change it.

## File and directory permissions

HermitCrab writes its own workspace directories with mode `0700` and files with mode `0600`. The systemd unit adds `UMask=0077` so anything created by the service is private too. Keep those modes; do not loosen them to let another account read the vault.

| Path | Expected | Why |
| --- | --- | --- |
| Workspace directory, for example `~/.hermitcrab` | `0700`; files and subdirectories `0600` and `0700` | Contains history, credentials and private state. If you create the directory yourself, set its mode before the first `hc` command. |
| `~/.config/hermitcrab/gateway.env` | `0600` | May contain the Telegram token. |
| `~/.hermitcrab-nostr/` and its key file | `0700` and `0600` | The assistant's Nostr identity. Setup refuses looser permissions. |
| A backup destination | `0700` for a clone directory, `0600` for an encrypted file | A backup contains credentials and history. |

The live workspace is not encrypted by HermitCrab. Use full-disk encryption where the threat model matters, keep backups private, and read [Privacy and security](../privacy-and-security.md) and [Workspace layout](../reference/workspace-layout.md#permissions-guidance) before changing any permission.

## Use a dedicated service account

The supported arrangement is one Linux account per workspace. That account's `HOME` determines the default workspace, the assistant key directory and the service environment file, so setup, the CLI and the service should all run as the same account.

- Do not run `hc setup` with `sudo` and then the service as yourself: files created by root are not writable by your account, so workspace operations fail.
- On a server, log in as the dedicated account, or use `sudo -iu hermitcrab` for the interactive setup and the user unit.
- Copy data between accounts only through a backup: stop the gateway, run `hc backup create` as the old account, then restore into an empty directory as the new account. The assistant Nostr key file, if used, must be copied separately with mode `0600`; keep the default filename based on the workspace ID, or point `HERMITCRAB_NOSTR_KEY_FILE` at the copy.
- One account can hold several workspaces, but each workspace has its own gateway, lock, database and credentials. See [Multiple workspaces and identities](#multiple-workspaces-and-identities). A system-wide unit with `User=` is not supplied.

## Multiple workspaces and identities

For a personal and a work workspace, copy the unit under another name and give each its own channel accounts. Override the command:

```ini
[Service]
ExecStart=
ExecStart=%h/.local/bin/hc --workspace %h/work-assistant serve
```

Never point two workspaces or two gateways at the same Telegram bot, the same Nostr assistant key, or the same pending deliveries. Telegram allows one poller per bot, and two gateways using one account will compete for updates.

Inside one workspace, identities are separate personal contexts, not separate users. Only the owner can run the gateway and receive Telegram or Nostr messages; other identities are reachable only through local CLI commands scoped to their own vault. See [Workspaces and identities](../advanced/workspace.md).

## Monitor a deployment

Routine checks are read-only and work while the gateway runs:

```sh
systemctl --user status hermitcrab.service
journalctl --user -u hermitcrab.service -n 50 --no-pager
hc gateway status
hc channels status
hc gateway receipts
hc reminder receipts
```

Alert on these signals rather than only looking when something feels wrong:

| Signal | Check | Alert when |
| --- | --- | --- |
| Unit failed or inactive | `systemctl --user is-active hermitcrab.service` | not `active` on a host that should be serving channels |
| Gateway not running | `running` in `hc gateway status` | `false` while the machine is up |
| Channel silently degraded | `transports` in `hc gateway status`; `hc channels status` | a configured Telegram or Nostr transport is missing from `transports`, or bindings disappear |
| Delivery stopped | `hc gateway receipts`, `hc reminder receipts` | new `failed` or `uncertain` rows appear, or the receipt count stops growing after work you know was due |
| Queued send stuck | `pending` and other `FAIL` lines in `hc doctor` | a queued send persists across restarts, or a `FAIL` appears; `hc doctor` exits `1` on a failed check |

`hc gateway status` is the liveness probe: it is JSON, and it confirms the gateway over the local socket instead of trusting a stale PID file. A bad channel credential does not stop the process. Telegram can be disabled while local chat, reminders and Nostr continue, so watch the transport field and receipts, not only the unit. Point your existing monitoring at a probe on a timer: `hc doctor` exits `1` when a check fails, so it can gate a configuration health check, but it does not replace the liveness probe.

A minimal systemd user timer probe, assuming the default prefix and unit:

```sh
# ~/.local/bin/hermitcrab-probe (mode 0700)
#!/bin/sh
set -eu
systemctl --user is-active --quiet hermitcrab.service
"$HOME/.local/bin/hc" gateway status | grep -q '"running":true'
```

```ini
# ~/.config/systemd/user/hermitcrab-probe.service
[Unit]
Description=HermitCrab gateway probe

[Service]
Type=oneshot
ExecStart=%h/.local/bin/hermitcrab-probe
```

```ini
# ~/.config/systemd/user/hermitcrab-probe.timer
[Unit]
Description=Probe the HermitCrab gateway every five minutes

[Timer]
OnBootSec=5min
OnUnitActiveSec=5min

[Install]
WantedBy=timers.target
```

Enable it with `systemctl --user daemon-reload` and `systemctl --user enable --now hermitcrab-probe.timer`, then wire the timer unit's failure into your alerting with `OnFailure=` or your monitoring's systemd check. If you rely on a remote channel, extend the probe to match its structured transport state, for example `grep -q '"channel":"telegram","state":"connected"'`; only do that when Telegram is configured. For safe evidence, use [Diagnostics](diagnostics.md).

### Keep audit evidence

The audit trail at `<workspace>/system/hermitcrab/audit/audit.jsonl` is append-only, but it rotates at about 256 KiB per file into at most five archives under `audit/archive/`, and older archives are deleted. It contains metadata, not message bodies or credentials, although web-search phrases and reminder title/body can appear in some rows. Consent and configuration changes are not audited. To keep longer evidence, copy `audit/audit.jsonl` and the `audit/archive/` directory into your backups or log store on a schedule. A workspace backup captures only the audit files that exist at that moment.

## Upgrade and uninstall

To upgrade, stop the unit, take a backup, install the newer archive with the same installer, then restart and verify. [Upgrades](upgrades.md) covers the safe sequence, schema consequences and rollback.

Stop the gateway first, including one started with `hc gateway start`, then verify it is gone before removing the program:

```sh
hc gateway stop
hc gateway status
```

`no local gateway is running` from `stop` is fine. `status` must report `"running":false`. A detached gateway would otherwise keep running with deleted program files and still hold the workspace lease. Then remove the unit and the program:

```sh
systemctl --user disable --now hermitcrab.service
rm ~/.config/systemd/user/hermitcrab.service
systemctl --user daemon-reload
npm uninstall --global --prefix ~/.local hermitcrab
rm -rf ~/.local/lib/hermitcrab
rm ~/.config/hermitcrab/gateway.env
```

The `npm uninstall` command removes `hc` and `hc-demo` and the package under `~/.local/lib/node_modules/hermitcrab`. The `rm -rf ~/.local/lib/hermitcrab` line removes the optional private Node.js runtime that the installer may have added; omit it if you installed with your own Node.js or want a later reinstall to reuse it. The last line removes a stale token or debug setting from the service environment; keep the file instead if you will reinstall. The workspace, the assistant Nostr key and backups are not removed. Delete those deliberately, and only after a backup you have checked: removing the workspace removes your local memory, history and delivery state. If you installed to another prefix, use that prefix in these commands.

## Supported and unverified

| Scenario | Status |
| --- | --- |
| Linux with a systemd user manager and the default prefix and workspace | The documented service route. |
| A custom prefix or workspace, using the drop-in shown above | Documented; verify with `systemctl --user status` and `journalctl`. |
| Detached `hc gateway start` | Documented; no supervision, logs or boot start. |
| A system-wide unit with `User=`, another init system or a container runtime | Not supported. |
| Public release one-line or manual install on Linux x86_64 or arm64 | Supported distribution route. |
| macOS, Windows or Docker | Not supported in this beta. |
| A minimal host without `systemctl --user`, or without `node` on the service manager's `PATH` and without the installer's private runtime | Expect startup failure until the unit is corrected. |

## Related

- [Installation](../getting-started/installation.md): prerequisites, the wizard and the first conversation.
- [Gateway](gateway.md): lifecycle, status, single-writer rules and safe restarts.
- [Backup and recovery](backup-and-recovery.md): operational clones, restore and drills.
- [Upgrades](upgrades.md): replacing the program safely and rolling back.
- [Diagnostics](diagnostics.md): health checks, logs and stalled work.
- [Environment variables](../reference/environment-variables.md): every supported variable and its effect.
- [Workspace layout](../reference/workspace-layout.md): paths, permissions and what is inside the workspace.
