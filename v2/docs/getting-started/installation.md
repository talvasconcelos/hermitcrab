# Installation

This page takes you from a fresh Linux computer to a working HermitCrab chat, and explains what the installer creates. Read it before you install if you want to know what will be placed on disk, what needs to be present first, and how to recover from an interrupted first run.

## Before you start

HermitCrab is one program, `hc`, that you run as your normal user. It needs no root access, no database server and no cloud account of its own. It does need a model to talk to, which is a separate decision covered in [Choosing a model](choosing-a-model.md).

| Requirement | Why it matters | How to check |
| --- | --- | --- |
| Linux | HermitCrab's file locking, local socket and private-file handling are written for Linux. This beta supports recent 64-bit Linux on x86_64 or arm64; macOS and Windows are not supported. | `uname -s; uname -m` |
| A terminal | Setup asks questions, hides your bot token or API key, and the first chat is a full-screen terminal interface. | Run the commands in a terminal, not from a desktop launcher. |
| `curl` | The public one-line install command downloads `install.sh` and the archive. The installer also accepts `wget` when downloading the archive or Node.js. | `command -v curl` |
| util-linux `flock` | One writer at a time is enforced with `flock` so two gateways cannot change the same workspace. | `command -v flock` |
| `tar` and `gzip` | Unpack the verified private Node.js runtime when Node.js is missing. | `command -v tar; command -v gzip` |
| Node.js 22.19 or newer and npm | The program runs on Node.js. If a suitable Node.js is already installed, the installer uses it. Otherwise the installer downloads a verified private copy for x86_64 or arm64 into the install prefix, so you do not need to install Node.js yourself. | `node --version` (optional) |
| Disk space | The program, its bundled dependencies and an optional private Node.js runtime need room; conversation history and knowledge grow over time. Plan for about 1 GB free as orientation, not a hard limit. | `df -h ~` |

The public installer needs no manual prerequisite setup beyond recent 64-bit Linux
(x86_64 or arm64), `curl`, util-linux `flock`, `tar`, `gzip`, about 1 GB free and
either an internet connection or an existing Node.js 22.19+ with `npm`. It also
uses `sha512sum` and either `curl` or `wget` when it verifies the archive or
downloads Node.js; these are standard on normal Linux systems. If a required
tool is missing, the installer stops with a message naming it.

If you prefer to manage Node.js yourself, install a current release from
[nodejs.org](https://nodejs.org/en/download) or a version manager and confirm
`node --version` shows `v22.19.0` or newer. Distribution packages can be older
than 22.19; that is why the installer can supply a private copy automatically.
The same tools are required in the source checkout described below.

> **Orientation:** the disk figure is a planning guide. The installed program is much smaller than that, but workspace history, attachments and backups add up. Keep free space for backups too.

### What is free, and what can cost money

Installing HermitCrab and keeping a workspace on your computer does not require a paid HermitCrab account or subscription. The application, your Markdown workspace and your conversation history live locally.

What can cost money is the model provider you choose. Hosted model requests are billed by that provider according to its own rates, and a paid plan, credits or a free allowance may be involved. Nothing is sent to a provider until you approve that exact model during setup. [Choosing a model](choosing-a-model.md) explains consent and provider billing in detail.

## Get the release files or use the one-line install

> **Public beta for Linux.** Expect bugs. Test with noncritical data and verify important reminders. Choose your model through Pi. Model capabilities and costs vary. Hosted providers receive data you send them.
>
> Start fresh. Both versions use `~/.hermitcrab`. Stop the old gateway and services first. Rename the old folder to an unused backup name or delete it only if you intend to lose its contents. There is no migration. Start setup with the original path vacant. Never run both gateways on the same accounts. To roll back, stop the beta, move its folder aside and restore the old folder and Python service.

The recommended installation is one command from the pinned
[v0.2.0-beta.4 release](https://github.com/talvasconcelos/hermitcrab/releases/tag/v0.2.0-beta.4):

```sh
(f=$(mktemp) && trap 'rm -f "$f"' EXIT && curl -fsSL --proto '=https' --proto-redir '=https' https://github.com/talvasconcelos/hermitcrab/releases/download/v0.2.0-beta.4/install.sh -o "$f" && sh "$f")
```

This downloads the installer, which downloads `hermitcrab-0.2.0-beta.4.tgz` and
verifies its SHA-512 digest before installing anything.

For a manual download, get these files from the same release tag:

| Item | What it must be | How to check |
| --- | --- | --- |
| `install.sh` | The installer script from the release tag. | `ls -l install.sh` shows a readable file next to the archive. |
| Package archive | `hermitcrab-0.2.0-beta.4.tgz`. | `ls -l hermitcrab-0.2.0-beta.4.tgz` shows the file. |
| `SHA512SUMS` | The checksum file from the same release page. | `sha512sum --check SHA512SUMS` prints `OK`. |
| SHA-512 digest | For an explicit HTTPS URL only: exactly 128 hexadecimal characters. | A shorter or longer value is refused with `Expected a 128-character SHA-512 digest.` |
| Model access | Your own OpenRouter account and API key, or another provider available through Pi. Keep it private. | Choose a model from Pi’s catalog in setup. |

Put `install.sh`, `SHA512SUMS` and the archive in one folder. Never guess a
download URL, digest or API key. The package archive also contains `README.md`,
`QUICKSTART.md`, `CHANGELOG.md`, the `docs/` folder and the `LICENSE` file, so
anyone with only the archive can read the guides offline. After installation they
are under the program directory (`docs/`, `README.md`, `QUICKSTART.md`,
`CHANGELOG.md`, `LICENSE`).

## What installation will place on your computer

| Thing | Default location | Notes |
| --- | --- | --- |
| The `hc` and `hc-demo` commands | `~/.local/bin/hc`, `~/.local/bin/hc-demo` | Installed under an npm prefix. Set `HERMITCRAB_INSTALL_PREFIX` to choose another absolute prefix. |
| The program files | `~/.local/lib/node_modules/hermitcrab` | Reinstalling replaces the program only. |
| Optional private Node.js runtime | `~/.local/lib/hermitcrab/node` | Only created when Node.js 22.19+ with `npm` was not available. Reinstalling reuses it. |
| Shell profile lines | `~/.profile` and existing shell rc files | Added only when `~/.local/bin` is not already on `PATH`. Set `HERMITCRAB_NO_PATH_SETUP=1` to skip. |
| Your workspace | `~/.hermitcrab` | Editable Markdown, configuration and private runtime state. |
| Default identity | `owner` | The single owner of the workspace. |
| Private assistant Nostr key | Created later, outside the workspace | Only if you connect Nostr. Covered in [Nostr](nostr.md). |

The default workspace is `~/.hermitcrab` and the default identity is `owner`. One operating-system account normally owns one workspace. You can use another directory by putting `--workspace PATH` before every `hc` command; if you do, use the same `--workspace` value consistently so you do not configure two different workspaces by accident.

The workspace is plain Markdown and JSON on your disk. It is not encrypted by the application, so protect your operating-system account, disk encryption and backups. Private bookkeeping lives under `system/hermitcrab/` inside the workspace; the reference page lists every path: [Workspace layout](../reference/workspace-layout.md).

## Install HermitCrab

There are two supported ways to install. The release installer is the easy path
for normal users. The source checkout is for advanced users and contributors who
already have Git, Node.js 22.19+ and npm.

### Easy install with one pasted command

Open a terminal and copy-paste the one-line command from the previous section.
It downloads the pinned release archive, verifies its SHA-512 checksum, installs
HermitCrab, adds the prefix to your shell profile when needed, and starts the
setup wizard. You do not need to type a version number, digest or archive path.

### Manual download and local kit

If you prefer manual download, verify and run the files in one folder:

```bash
sha512sum --check SHA512SUMS
bash install.sh
```

With no arguments, the installer finds the only `hermitcrab-*.tgz` archive next
to `install.sh`, verifies it against `SHA512SUMS`, installs HermitCrab, adds the
prefix to your shell profile when needed, and starts the setup wizard. You can
also pass an archive path explicitly:

```bash
bash install.sh /absolute/path/hermitcrab-0.2.0-beta.4.tgz
```

If a `SHA512SUMS` file sits next to that archive, the installer still checks its
entry automatically. A relative archive path is resolved before the installer
changes directories.

### From an explicit HTTPS URL and its digest

```bash
bash install.sh HTTPS_URL EXPECTED_SHA512
```

`EXPECTED_SHA512` is the 128-character SHA-512 digest published beside the
archive; it is not a password. The installer downloads over HTTPS only, writes
the archive to a temporary directory, checks the digest with `sha512sum`, and only
then runs npm. If the digest does not match, nothing is installed.

The installer deliberately rejects `http://`, `ftp://` and `file://` URLs. For a
downloaded file, save the archive and use the local-archive form instead.

### From source (advanced users and contributors)

If you already have Git, Node.js 22.19+ and `npm`, clone the repository and link
the built package:

```bash
git clone https://github.com/talvasconcelos/hermitcrab.git
cd hermitcrab/v2
npm ci && npm run build
npm_config_prefix="$HOME/.local" npm link
export PATH="$HOME/.local/bin:$PATH"
hc
```

`npm ci` installs the exact locked dependencies, `npm run build` compiles the
program and `npm link` links `hc` and `hc-demo` into `~/.local/bin`. In this beta
tree the package lives in the repository's `v2/` directory. The
[development guide](../developer-guide/development.md) covers the contributor
workflow, disposable workspaces and tests.

### What the installer checks

1. The operating system is Linux with x86_64 or arm64 architecture.
2. `HERMITCRAB_INSTALL_PREFIX`, if set, is an absolute path.
3. The archive is available from a local file, the published release defaults, or
   the HTTPS URL and valid 128-character hexadecimal digest. For a local archive
   with a sibling `SHA512SUMS`, the matching entry is checked. Only `https://`
   downloads are accepted.
4. `flock` from util-linux, `tar` and `gzip` are available.
5. Node.js 22.19 or newer with `npm` is on `PATH`, or a verified private runtime
   is reused from `<prefix>/lib/hermitcrab/node`. If neither exists, the
   installer downloads the official Node.js 24.16.0 build for x86_64 or arm64,
   checks its SHA-256 digest and unpacks it into that runtime directory. This
   needs `curl` or `wget`, `tar`, `gzip` and `sha256sum`.
6. After npm installs the package, `dist/cli.js` and the `hc` launcher exist under
   the prefix. If either is missing, the installer stops with a clear message
   instead of leaving a broken command.

You can see the exact refusal messages in [Troubleshooting](../troubleshooting.md) if an install fails.

### What the installer prints

When it finishes, the installer either opens `hc` for you or prints the next commands. In a terminal it prints:

```text
Installed HermitCrab. Opening hc; press Ctrl+C to cancel.
```

It then starts `hc`. On a fresh home that opens the setup wizard and, when setup succeeds, the first chat.

When output is not a terminal, or when `HERMITCRAB_NO_WIZARD=1` is set, it does not start anything and prints:

```text
Installed HermitCrab. Run:
  ~/.local/bin/hc setup
  ~/.local/bin/hc chat
```

The installer prints the absolute path for your account; it is shown here with `~` for readability.

When `~/.local/bin` is not already on `PATH`, the installer adds it to `~/.profile`
and any existing `~/.bashrc`, `~/.zshrc`, `~/.bash_profile`, `~/.bash_login` or
`~/.zprofile`, and prints:

```text
Added /home/<user>/.local/bin to PATH in /home/<user>/.profile.
Open a new terminal to run hc from any directory.
```

If it cannot edit a profile (for example when `HOME` is not writable or
`HERMITCRAB_NO_PATH_SETUP=1` is set), it prints instead:

```text
Add ~/.local/bin to PATH to run hc from any directory.
```

Open a new terminal after installation to pick up the profile change. Until then,
call the full path printed by the installer. You do not need an install prefix or
the no-wizard options for a first install; the defaults above are the beginner
path.

The installer does not install a service or start a background daemon. The
optional service unit is described in [Deployment](../operations/deployment.md).

### Choose another install prefix

The default prefix is `~/.local`, which normally needs no elevated permissions. To install elsewhere:

```sh
HERMITCRAB_INSTALL_PREFIX=/opt/hermitcrab bash install.sh /absolute/path/hermitcrab-<version>.tgz
```

The prefix must be an absolute path and you must be allowed to write to it. Avoid running the whole installer with `sudo`; if the prefix needs elevated permissions, create and own the prefix first.

### Reinstalling or upgrading

Reinstalling with a newer archive replaces only the program and its dependencies under the prefix. It does not touch your `~/.hermitcrab` workspace, memory, keys or stored credentials. For a safe upgrade and rollback plan, read [Upgrades](../operations/upgrades.md) and take a backup first: [Backup and recovery](../operations/backup-and-recovery.md).

## First run

### Start the wizard

Run `hc` with no command. On a fresh home with no model configured, it starts the setup wizard. You can also run `hc setup` explicitly. If the installer opened `hc` for you, the wizard is already running.

The installer attaches the wizard to the controlling terminal when one is available, so the wizard works after a piped install as well. `hc setup` itself reads standard input, so it accepts piped answers for scripted setup and cancels cleanly when input ends or `0` is chosen.

### The wizard step by step

1. **Where should the assistant run its model?** Choose **On this computer** for an existing local model server, or **Online** for a hosted provider. Online providers may charge for usage. Local inference is supported in code but is not certified on this platform; see [Choosing a model](choosing-a-model.md).
2. **Choose a provider and sign in.** For an online provider, pick it by number or type part of its name, then choose a sign-in method if offered: a provider account sign-in or an API key. Signing in stores a credential; it does not grant access to your conversations.
3. **Choose a chat model.** The wizard lists available chat models for that provider. Type part of a name to search. This is the model that will answer you.
4. **Hosted-data consent.** If the model runs online, the wizard explains that conversation data and relevant workspace context would leave the computer, and presents numbered choices `1. Yes` and `2. No` for that exact provider and model. Choose `1` only if you accept the provider's terms and possible charges. Choosing `2` (or pressing Enter) stops setup without selecting the model. Sleep stays off until you select its model in settings; hosted Sleep asks separately with numbered choices before sending combined chat, tool failures and relevant notes.
5. **Time zone for reminders.** The wizard suggests your system time zone. Press Enter to accept it or type an IANA name such as `Europe/Lisbon`. Reminders use this zone; without one they fall back to UTC.
6. **Doctor.** Setup runs `hc doctor` and prints its checks. Doctor verifies configuration, credentials and consent without sending a model request. A warning about the local gateway or the session database is normal on a fresh workspace.

At the end, setup prints a short summary such as:

```text
Workspace setup for owner uses openrouter/deepseek/deepseek-v4.1-flash.

Reminder time zone is Europe/Lisbon.

Run `hc chat` to start the gateway and open your first conversation. Keep any --workspace and --identity options you used for setup.
```

The model line reflects your actual choice. If `hc doctor` found a problem, its findings are printed and the invitation to chat is omitted.

### If you press Ctrl+C

Nothing is corrupted. Setup stops with a message such as:

```text
Setup cancelled. Run the same setup command to continue.
```

If you had already completed a provider sign-in, the credential is saved privately and setup reuses it next time; a cancelled sign-in is not saved. No model request is sent during setup, so cancelling costs nothing at the provider. Run `hc setup` again, or `hc` if you have not configured a model yet.

### Your first chat

After setup, run:

```sh
hc chat
```

The terminal shows the HermitCrab header, an empty conversation area, a status line, an editor and the current model. Type a message and press Enter. For a simple check, send:

```text
Reply exactly READY.
```

If you get a reply, the model, credentials, consent and local gateway are working together. Type `/exit` to leave chat; the gateway keeps running so deliveries and reminders continue.

Useful keys and commands in terminal chat:

| Input | Effect |
| --- | --- |
| Enter | Send the message. |
| Alt+Enter, Ctrl+J, or a trailing backslash before Enter | Add a line instead of sending. |
| Esc or Ctrl+C while a reply is being produced | Stop the turn. |
| `/exit` | Leave chat and restore the previous terminal screen. |
| `/help` | Show chat commands. |
| `/status` | Show the current model, session and channel transport state. |

Run `hc doctor` any time to check configuration without spending a model request. Run `hc status` to see the effective model, Sleep destination, sessions, reminders and gateway state.

### What appears on disk

After setup, the important files are:

```text
~/.hermitcrab/
├── workspace.json                 workspace id, owner and settings
├── identities/owner/
│   ├── IDENTITY.md                the assistant's name, style and voice
│   ├── USER.md                    facts about you
│   ├── GUIDANCE.md                your operational rules
│   ├── memory/                    facts, decisions, goals, tasks, reflections
│   ├── knowledge/                 saved articles, books, docs and notes
│   └── journal/                   daily entries
└── system/hermitcrab/             private state, credentials and receipts
```

Everything under `identities/owner/` is yours to read and edit; everything under `system/hermitcrab/` is operational state. The complete and authoritative list is in [Workspace layout](../reference/workspace-layout.md). [Your first conversation](first-conversation.md) explains the three profile files and how to change them safely.

## Public beta notes and Python workspace migration

This is a public beta for Linux on x86_64 and arm64. macOS and Windows installers
do not exist, and Docker is not a supported installation. Expect bugs, use
noncritical data and verify important reminders.

There is no migration from the earlier Python product. Both versions use
`~/.hermitcrab`. To start fresh:

1. Stop the old gateway and any Python services.
2. Rename `~/.hermitcrab` to an unused backup name, or delete it only if you
   intend to lose its contents.
3. Start the beta installer with the original path vacant.
4. Never run both gateways on the same accounts.

To roll back, stop the beta, move its folder aside, and restore the old folder and
Python service. The old files stay untouched while you use the beta.

## Uninstall and upgrade

- **Upgrade:** install the newer archive with the same command. The prefix and workspace are preserved. See [Upgrades](../operations/upgrades.md).
- **Roll back:** keep the previous archive and take an operational backup before upgrading. See [Backup and recovery](../operations/backup-and-recovery.md).
- **Uninstall:** removing the program and optionally the workspace is described in [Deployment](../operations/deployment.md). Removing the program does not delete `~/.hermitcrab`; deleting the workspace removes your local memory and history permanently.

## Next

- [Choosing a model](choosing-a-model.md): pick a provider, understand consent and control costs.
- [Your first conversation](first-conversation.md): meet the assistant, name it and set preferences.
- [Troubleshooting](../troubleshooting.md): diagnose a failed install, setup or first reply.
