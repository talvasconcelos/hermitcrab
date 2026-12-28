# HermitCrab quickstart

This guide takes you from "I have heard about HermitCrab" to a useful first
conversation in about ten minutes. It covers installation, the setup wizard, your
first conversation and one genuinely useful task. Everything else can wait.

> **Public beta for Linux.** Expect bugs. Test with noncritical data and verify
> important reminders. Choose your model through Pi. Model capabilities and costs
> vary. Hosted providers receive data you send them.
>
> Start fresh. Both versions use `~/.hermitcrab`. Stop the old gateway and
> services first. Rename the old folder to an unused backup name or delete it only
> if you intend to lose its contents. There is no migration. Start setup with the
> original path vacant. Never run both gateways on the same accounts. To roll
> back, stop the beta, move its folder aside and restore the old folder and Python
> service.

## Install with one pasted command

Open a terminal and copy-paste this single line, then press Enter:

```sh
(f=$(mktemp) && trap 'rm -f "$f"' EXIT && curl -fsSL --proto '=https' --proto-redir '=https' https://github.com/talvasconcelos/hermitcrab/releases/download/v0.2.0-beta.4/install.sh -o "$f" && sh "$f")
```

That is the whole installation. The script:

- downloads the pinned `v0.2.0-beta.4` release archive and verifies its SHA-512
  checksum before installing anything;
- uses Node.js 22.19 or newer with `npm` if it is already installed, or
  downloads a verified private copy of Node.js into
  `~/.local/lib/hermitcrab/node` (no root or sudo needed);
- installs HermitCrab under `~/.local`;
- adds `~/.local/bin` to your shell profile if it is not already on `PATH`;
- starts the setup wizard so you can choose a model and your time zone.

You need recent 64-bit Linux on x86_64 or arm64, a terminal, `curl`, util-linux
`flock`, `tar`, `gzip`, about 1 GB of free disk space and either an internet
connection or an already installed Node.js 22.19+ with `npm`. macOS and Windows
are not supported in this beta.

### Advanced users and contributors: clone from source

If you already have Git, Node.js 22.19+ and `npm`, and you want the source
checkout instead of the release installer:

```bash
git clone https://github.com/talvasconcelos/hermitcrab.git
cd hermitcrab/v2
npm ci && npm run build
npm_config_prefix="$HOME/.local" npm link
export PATH="$HOME/.local/bin:$PATH"
hc
```

`hc` opens the setup wizard on a fresh home. The
[development guide](docs/developer-guide/development.md) covers the full
contributor setup and test commands.

## Manual download and checksum verification

If you prefer not to pipe a remote script to `sh`, download these files from the
[v0.2.0-beta.4 release](https://github.com/talvasconcelos/hermitcrab/releases/tag/v0.2.0-beta.4):

| Item | What to check |
| --- | --- |
| The installer script | `install.sh`, downloaded from the same release tag. |
| The package archive | `hermitcrab-0.2.0-beta.4.tgz`. |
| Integrity check | `SHA512SUMS` from the same release page. |

Put the installer, checksum file and archive in one folder. Verify the archive
and install it from that folder:

```sh
sha512sum --check SHA512SUMS
bash install.sh
```

The installer finds the single `hermitcrab-*.tgz` archive next to it and verifies
it against `SHA512SUMS` again before installing. To run it from elsewhere, pass
the archive path: `bash /full/path/to/install.sh /full/path/to/hermitcrab-0.2.0-beta.4.tgz`.
You can also use the explicit HTTPS form:
`bash install.sh HTTPS_URL EXPECTED_SHA512`.

## What you need

| Need | Details |
| --- | --- |
| Linux | Recent 64-bit Linux on x86_64 or arm64. macOS and Windows are not supported in this beta. |
| A terminal | Any terminal where you can type commands and answer prompts. |
| Basic tools | `curl` for the one-line install, util-linux `flock`, `tar` and `gzip`. |
| Disk space | About 1 GB free for the program, bundled dependencies and optional private Node.js runtime. |
| Node.js | Optional: the installer uses Node.js 22.19+ with `npm` when present, or downloads a verified private copy automatically for x86_64 or arm64. No manual Node.js setup is needed. |
| A model provider | A hosted provider account and its API key, or a local OpenAI-compatible model server. See [Choosing a model](docs/getting-started/choosing-a-model.md). |
| About ten minutes | The first conversation, not the whole product. |

### What is free and what may cost money

HermitCrab itself is free. The model is not always free:

- A **hosted provider** charges for model usage according to its own prices.
  HermitCrab never sends anything to a paid model before you approve that exact
  provider and model during setup.
- A **local model server** on your own computer has no per-request provider cost,
  but needs the model installed and is not yet a certified configuration.
- **Web search** may use a separate search provider key.
- Reminders, memory, lists and Markdown storage do not cost anything on their own.

> **No hidden spend.** Selecting a model in the wizard does not send a request.
> Approval for hosted data is a separate numbered consent choice.

## Step 1 — Install HermitCrab

This is a fresh installation. If you have an older Python workspace in
`~/.hermitcrab`, stop its gateway and services, back it up and move it aside
intact first. There is no import. Start setup with `~/.hermitcrab` vacant and
never run both programs against the same directory or accounts.

Use the one-line command from above. To install from manually downloaded files,
verify them and run the installer in their folder:

```sh
sha512sum --check SHA512SUMS
bash install.sh
```

The installer finds the `hermitcrab-*.tgz` archive, checks it against
`SHA512SUMS`, sets up Node.js if needed, installs HermitCrab and opens the setup
wizard. If you pass an archive path instead
(`bash install.sh /path/to/hermitcrab-0.2.0-beta.4.tgz`), the installer still
checks a `SHA512SUMS` file sitting next to it.

For an explicit HTTPS download and digest:

```sh
bash install.sh HTTPS_URL EXPECTED_SHA512
```

The second value is the 128-character SHA-512 digest published beside the
archive. The installer refuses to continue if the digest does not match. Only
`https://` downloads are accepted; there are no `http://`, `ftp://` or
`file://` alternatives.

### What the installer does

1. Checks that this is Linux with x86_64 or arm64 and that util-linux `flock`,
   `tar` and `gzip` are available.
2. Downloads the pinned release archive when run from the published copy, or
   uses the local archive, and verifies it against `SHA512SUMS` (or the supplied
   HTTPS digest) before installing anything.
3. Uses Node.js 22.19 or newer with `npm` when it is already installed.
   Otherwise it downloads the official Node.js 24.16.0 build for x86_64 or
   arm64, checks its SHA-256 digest, and unpacks a private copy under
   `<prefix>/lib/hermitcrab/node`. This needs `curl` or `wget`, but no root.
4. Installs the program into `~/.local` (or the absolute path in
   `HERMITCRAB_INSTALL_PREFIX`).
5. Verifies the installed launcher and build files. When the private Node.js
   copy is used, it writes `hc` and `hc-demo` launchers that use that copy.
6. Adds `<prefix>/bin` to `~/.profile` and any existing `~/.bashrc`, `~/.zshrc`,
   `~/.bash_profile`, `~/.bash_login` or `~/.zprofile` when it is not already on
   `PATH`. Set `HERMITCRAB_NO_PATH_SETUP=1` to skip this edit.
7. If you are in an interactive terminal, prints
   `Installed HermitCrab. Opening hc; press Ctrl+C to cancel.` and starts the
   setup wizard as its final step.

Reinstalling replaces only the program. Your workspace, memory, keys and stored
credentials are left untouched.

### After installation

The setup wizard opens automatically on a fresh install. If `hc` is not
recognised in a new terminal, open a new terminal window or add the install
location to your current shell:

```sh
export PATH="$HOME/.local/bin:$PATH"
```

Check that the command works:

```sh
hc --help
```

You should see the command list beginning with `HermitCrab` and
`Usage: hc [--workspace PATH] [--identity ID] COMMAND [args]`.

> If the installer printed the two commands instead of opening the wizard, run
> `hc setup` followed by `hc chat`.

## Step 2 — Let the wizard configure your workspace

If the installer did not start it, run:

```sh
hc setup
```

This creates your workspace in `~/.hermitcrab` with one identity, `owner`, and
asks a short sequence of questions:

1. **Where should the model run?** Choose **Online** for a hosted provider, or
   **On this computer** for an existing local OpenAI-compatible server.
2. **Which provider?** Pick your provider. If it needs an account, the wizard
   offers a sign-in or an API key.
3. **Which model?** Choose a chat model from the provider's available list.
4. **Hosted data consent.** For a hosted model you will see the exact
   provider/model pair, a clear question, and a numbered choice:
   `Allow this model to receive that data?` with `1. Yes` and `2. No`.
   Choose `1` only if you are comfortable with conversation text and relevant
   workspace material going to that provider. Choosing `2`, pressing Enter for
   the default, or entering anything else selects no model; you can run setup
   again.
5. **Time zone.** It suggests your system time zone, for example
   `Europe/Lisbon`. Reminders use this zone. Press Enter to accept or type
   another IANA name.
6. **Checks.** The wizard finishes with `hc doctor`, which reports missing or
   broken pieces without sending a model request.

### Recommended first setup

If you want the shortest supported path, choose:

- **Where:** Online.
- **Provider:** OpenRouter.
- **Model:** `deepseek/deepseek-v4.1-flash` (the flagship) or
  `thinkingmachines/inkling-2-mini` (smaller). These are the beta test models.
  You can choose any model available through Pi.

Before the wizard reaches the provider step, get an OpenRouter API key from
[openrouter.ai/keys](https://openrouter.ai/keys). You need an OpenRouter account
and whatever credit or free allowance your account provides; HermitCrab cannot
create or fund accounts. A key is a long string beginning with `sk-or-`. Keep it
private and paste it only at the hidden prompt.

When the wizard asks you to sign in, choose **Enter a provider API key** and paste
the key. You should then see the provider's model list. Successful sign-in is
confirmed by the ability to choose a model; the key itself is never printed and
the wizard says the sign-in is saved locally.

If you choose **On this computer** instead, HermitCrab connects to an
already-installed OpenAI-compatible server at a loopback address (the default is
Ollama at `http://127.0.0.1:11434/v1`). HermitCrab does not install or start that
server for you.

At the end you should see a message like:

```text
Workspace setup for owner uses openrouter/deepseek/deepseek-v4.1-flash.

Reminder time zone is Europe/Lisbon.

Run `hc chat` to start the gateway and open your first conversation.
```

Then, on a first run, HermitCrab opens the conversation automatically. If it
does not, run `hc chat`.

If you press Ctrl+C in the middle, nothing is broken. Run `hc setup` again or
`hc settings` to change a choice later.

## Step 3 — Meet your assistant

The terminal fills with a short greeting from a new assistant that knows nothing
about you yet. Talk to it the way you would talk to a capable colleague. There is
no special command language.

A realistic first exchange, with the exact wording left to the model:

```text
You:  Hello. I'm testing you. What can you help me with?

HermitCrab: I can keep track of things you tell me, set reminders, work through
      tasks and lists, research topics, and read or write Markdown in your
      workspace. What would actually be useful right now?

You:  I keep losing track of my shopping list. It's milk, bread and coffee.

HermitCrab: I've saved a shopping list with those three items. You can ask me to
      add something, tick something off, or show the list.
```

Try it yourself with something real — not a test phrase. Then ask it to remember a
preference:

```text
You:  Remember that I prefer short answers in the morning.

HermitCrab: Got it.
```

Verify from a second terminal, or after you exit with `/exit`:

```sh
hc list facts
```

You should see the saved fact with its record ID. `hc show <ID>` prints its body;
`hc show <ID> --json` adds the revision hash, frontmatter and provenance. This is
the important habit: HermitCrab stores durable knowledge where you can read and
correct it.

> **Naming is optional.** You can give the assistant a name in ordinary
> conversation, or keep calling it HermitCrab. It will not ask repeatedly if you
> skip it.

## Step 4 — Try one useful task now

Pick the one that matters today:

| If you want to… | Say something like… |
| --- | --- |
| Not forget something today | `Remind me in two hours to send the invoice.` |
| Keep a project moving | `Remember that the Linden brief is due Friday, and make it a task.` |
| Plan a day | `What's on my plate today?` |
| Stop losing a list | `Add oat milk to my shopping list.` |
| Research something | `Find the current official guidance on IANA example domains and cite it.` |
| Remember a person | `Marta is my accountant. She prefers email.` |

For a reminder, check it from another terminal:

```sh
hc reminder list
hc reminder receipts
```

`reminder list` shows what is scheduled. `reminder receipts` shows what was
actually delivered. The reminder arrives in the conversation where you asked for
it, provided the gateway is running at the due time.

End a terminal session with `/exit`. The gateway keeps running in the background
so reminders can be delivered. `hc gateway stop` stops it.

## Step 5 — Optional: connect your phone

You can use the same assistant from Telegram or Nostr. Both are optional and can
be added later.

- **Telegram** is usually the easiest: create a dedicated bot with Telegram's
  verified `@BotFather`, find your numeric Telegram user ID, then run
  `hc setup --telegram` and start the gateway. The complete walkthrough is
  [Telegram](docs/getting-started/telegram.md).
- **Nostr** is for people who want an encrypted, relay-based, self-sovereign
  identity. It needs a NIP-17 private messaging client. The complete walkthrough
  is [Nostr](docs/getting-started/nostr.md).

Both require the gateway to be running. Run only one gateway for a workspace, and
never run a second bot poller on the same Telegram bot or the same Nostr identity.

## If something goes wrong

| Symptom | First safe check |
| --- | --- |
| `hc: command not found` | Open a new terminal; the installer adds `~/.local/bin` to your profile. If it still fails, run `export PATH="$HOME/.local/bin:$PATH"`. |
| The one-line install fails before downloading | Check `curl`, `flock`, `tar`, `gzip` and free disk space, then retry. For manual files, run `bash install.sh` in the folder containing `install.sh`, `SHA512SUMS` and `hermitcrab-*.tgz`, or pass the archive path explicitly. |
| No model is configured | `hc doctor`, then `hc settings` or `hc setup`. |
| Provider rejected the request | `hc doctor` checks configuration, not live access. Check the provider key and account, then retry. |
| The assistant did not reply | `hc gateway status` and `hc status`; look at `hc audit list --limit 20`. |
| A reminder did not arrive | `hc reminder list`, `hc reminder receipts`, and check that the gateway was running at the due time. |
| A fact looks wrong | `hc list facts`, `hc show <ID> --json` for the revision, then `hc correct <ID> <REVISION> <TEXT>` (stop the gateway first) or ask in chat. |
| A mutating command says `workspace already has a writer` | The gateway is running. Run `hc gateway stop`, repeat the command, then `hc gateway start`. Reads and the `forget`/`restore` commands work while it runs. |
| Something else is wrong | Start with [Troubleshooting](docs/troubleshooting.md). If you report an issue, include the output of `hc --version`, `hc doctor`, `hc status` and, for delivery problems, `hc reminder receipts`. Never include keys, tokens, message bodies or full logs. |

The [troubleshooting guide](docs/troubleshooting.md) covers these symptoms in
depth, and [Known limitations](docs/known-limitations.md) explains what the
current release cannot do.

## Public beta notes

- Expect bugs. Test with noncritical data and verify important reminders.
- This beta is Linux only on x86_64 and arm64; there is no macOS or Windows
  support, and Docker is not a supported installation.
- Start with a fresh workspace. There is no migration from the earlier Python
  version. Move the old `~/.hermitcrab` folder aside and keep it for rollback.
- Container results do not establish desktop, systemd, live channel or model
  compatibility in every environment.
- Report issues at <https://github.com/talvasconcelos/hermitcrab/issues> with the
  installed `hc --version` output, channel, approximate time and time zone, what
  you tried and what happened. Never send keys, tokens, the workspace or complete
  logs.

## Next steps

- [Installation details](docs/getting-started/installation.md)
- [Choosing and configuring a model](docs/getting-started/choosing-a-model.md)
- [Your first conversation](docs/getting-started/first-conversation.md)
- [Everyday examples](docs/user-guide/everyday-examples.md)
- [How memory works](docs/user-guide/memory.md)
- [Documentation index and glossary](docs/README.md)
