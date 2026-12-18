# Installation

This page takes you from a fresh Linux computer to a working HermitCrab chat, and explains what the installer creates. Read it before you install if you want to know what will be placed on disk, what needs to be present first, and how to recover from an interrupted first run.

## Before you start

HermitCrab is one program, `hc`, that you run as your normal user. It needs no root access, no database server and no cloud account of its own. It does need a model to talk to, which is a separate decision covered in [Choosing a model](choosing-a-model.md).

| Requirement | Why it matters | How to check |
| --- | --- | --- |
| Linux | HermitCrab's file locking, local socket and private-file handling are written for Linux. macOS and Windows are not supported. | `uname -s` |
| Node.js 22.19 or newer | The program is TypeScript compiled to JavaScript and runs on Node.js. | `node --version` |
| npm | The installer runs npm to place `hc` under your install prefix. | `npm --version` |
| util-linux `flock` | One writer at a time is enforced with `flock` so two gateways cannot change the same workspace. | `command -v flock` |
| A terminal | Setup asks questions, hides your bot token or API key, and the first chat is a full-screen terminal interface. | Run the commands in a terminal, not from a desktop launcher. |
| Disk space | The program and its bundled dependencies need room, and conversation history and knowledge grow over time. Plan for roughly 1 GB free as orientation, not a hard limit. | `df -h ~` |

Check the three runtime tools before you install:

```sh
node --version
npm --version
command -v flock
```

Expected output is Node.js `v22.19.0` or newer, an npm version bundled with that Node.js (for example `10.9.2`), and the path to `flock`. The installer checks that npm exists, not a minimum npm version.

Distribution packages can be too old. Recent Ubuntu and Debian releases have shipped Node.js 18, which the installer refuses. If `node --version` is below `v22.19.0`, install a current Node.js from the official Node.js download site or a version manager, then run `node --version` and `npm --version` again. Do not continue until both commands print a version.

> **Orientation:** the disk figure is a planning guide. The installed program is much smaller than that, but workspace history, attachments and backups add up. Keep free space for backups too.

### What is free, and what can cost money

Installing HermitCrab and keeping a workspace on your computer does not require a paid HermitCrab account or subscription. The application, your Markdown workspace and your conversation history live locally.

What can cost money is the model provider you choose. Hosted model requests are billed by that provider according to its own rates, and a paid plan, credits or a free allowance may be involved. Nothing is sent to a provider until you approve that exact model during setup. [Choosing a model](choosing-a-model.md) explains consent and provider billing in detail.

## Get your beta kit first

Installation cannot start without the private-beta kit. Before you run anything, ask the person who invited you to the beta for these four items and check them.

| Item | What it must be | How to check |
| --- | --- | --- |
| `install.sh` | The installer script from the same beta | `ls -l install.sh` shows a readable file next to the archive. |
| Package archive | A `.tgz` named like `hermitcrab-0.1.0.tgz`. The exact version must be the one your inviter names. | `ls -l hermitcrab-*.tgz` shows the file. |
| SHA-512 digest | Exactly 128 hexadecimal characters. Required for the HTTPS URL form; the local-archive form takes no digest. | Count the characters. A shorter or longer value is refused with `Expected a 128-character SHA-512 digest.` If the inviter supplies a digest for a local archive, compare it manually with `sha512sum hermitcrab-0.1.0.tgz`. |
| Model access | Either an OpenRouter account and API key included with the beta kit, or a clear instruction that you create your own. | Ask explicitly: "Is a model account or key included, or do I create one?" See [Choosing a model](choosing-a-model.md). Never post a key in chat. |

Stop here if any item is missing or unclear. Do not guess a download URL, a digest or an API key: ask your inviter. A local archive does not need a digest, but an HTTPS URL is refused without one.

The package archive also contains `README.md`, `QUICKSTART.md`, the `docs/` folder and the `LICENSE` file, so a tester with only the archive can read the guides offline. After installation they are under the program directory (`docs/`, `README.md`, `QUICKSTART.md`, `LICENSE`).

## What installation will place on your computer

| Thing | Default location | Notes |
| --- | --- | --- |
| The `hc` command | `~/.local/bin/hc` | Installed under an npm prefix. Set `HERMITCRAB_INSTALL_PREFIX` to choose another absolute prefix. |
| The program files | `~/.local/lib/node_modules/hermitcrab` | Reinstalling replaces the program only. |
| Your workspace | `~/.hermitcrab` | Editable Markdown, configuration and private runtime state. |
| Default identity | `owner` | The single owner of the workspace. |
| Private assistant Nostr key | Created later, outside the workspace | Only if you connect Nostr. Covered in [Nostr](nostr.md). |

The default workspace is `~/.hermitcrab` and the default identity is `owner`. One operating-system account normally owns one workspace. You can use another directory by putting `--workspace PATH` before every `hc` command; if you do, use the same `--workspace` value consistently so you do not configure two different workspaces by accident.

The workspace is plain Markdown and JSON on your disk. It is not encrypted by the application, so protect your operating-system account, disk encryption and backups. Private bookkeeping lives under `system/hermitcrab/` inside the workspace; the reference page lists every path: [Workspace layout](../reference/workspace-layout.md).

## Install from the private-beta archive

> **Gate:** do not continue until [Get your beta kit first](#get-your-beta-kit-first) is complete: `install.sh`, the archive, the digest if you use an HTTPS URL, and a model plan.

Use one of the two forms below.

### From a local archive

```sh
cd /path/to/installer
sh install.sh /absolute/path/hermitcrab-<version>.tgz
```

Run this from the directory that contains `install.sh`, and give the archive as an absolute path or a path relative to that directory. A relative archive path is resolved before the installer changes directories.

### From an HTTPS URL and its digest

```sh
sh install.sh HTTPS_URL EXPECTED_SHA512
```

`EXPECTED_SHA512` is the 128-character SHA-512 digest published or sent beside the archive; it is not a password. Obtain the URL and the digest from the same trusted source. The installer downloads over HTTPS only, writes the archive to a temporary directory, checks the digest with `sha512sum`, and only then runs npm. If the digest does not match, nothing is installed.

The installer deliberately rejects `http://`, `ftp://` and `file://` URLs. For a downloaded file, save the archive and use the local-archive form instead.

### What the installer checks

1. The operating system is Linux.
2. `node`, `npm` and `flock` are on `PATH`.
3. Node.js is 22.19 or newer.
4. For a URL install, `curl`, `sha512sum` and a valid 128-character hexadecimal digest are present.
5. For a local file, the archive exists and `realpath` is available.
6. `HERMITCRAB_INSTALL_PREFIX`, if set, is an absolute path.
7. After npm installs the package, `dist/cli.js` and the `hc` launcher exist under the prefix. If either is missing, the installer stops with a clear message instead of leaving a broken command.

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

If `~/.local/bin` is not already on `PATH`, it adds:

```text
Add ~/.local/bin to PATH to run hc from any directory.
```

Add that directory to your shell's `PATH` to run `hc` from any directory. Until then, call the full path printed by the installer. You do not need an install prefix or the no-wizard options for a first install; the defaults above are the beginner path.

The installer does not install a service, does not start a background daemon and does not add itself to your shell configuration. The optional service unit is described in [Deployment](../operations/deployment.md).

### Choose another install prefix

The default prefix is `~/.local`, which normally needs no elevated permissions. To install elsewhere:

```sh
HERMITCRAB_INSTALL_PREFIX=/opt/hermitcrab sh install.sh /absolute/path/hermitcrab-<version>.tgz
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

## Private beta only

> **Beta only:** public download hosting is not configured. There is no public one-line download link for a normal user yet. A private-beta installation needs the archive from the maintainer, either as a local file or from an HTTPS URL whose SHA-512 digest you received from the same trusted source. The installer is built for Linux only; macOS and Windows installers do not exist, and Docker is not a supported installation. Do not distribute the archive or the installer as if they were a public release.

For now, use only the archive or URL the maintainer gives you, and treat it as private-beta material rather than a public release.

## Uninstall and upgrade

- **Upgrade:** install the newer archive with the same command. The prefix and workspace are preserved. See [Upgrades](../operations/upgrades.md).
- **Roll back:** keep the previous archive and take an operational backup before upgrading. See [Backup and recovery](../operations/backup-and-recovery.md).
- **Uninstall:** removing the program and optionally the workspace is described in [Deployment](../operations/deployment.md). Removing the program does not delete `~/.hermitcrab`; deleting the workspace removes your local memory and history permanently.

## Next

- [Choosing a model](choosing-a-model.md): pick a provider, understand consent and control costs.
- [Your first conversation](first-conversation.md): meet the assistant, name it and set preferences.
- [Troubleshooting](../troubleshooting.md): diagnose a failed install, setup or first reply.
