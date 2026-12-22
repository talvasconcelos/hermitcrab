# HermitCrab quickstart

This guide takes you from "I have heard about HermitCrab" to a useful first
conversation in about ten minutes. It covers installation, the setup wizard, your
first conversation and one genuinely useful task. Everything else can wait.

> **Private beta.** HermitCrab currently runs on Linux. There is no public
> download page yet; the person who invited you will send the beta kit files. The
> [private beta notes](#private-beta-installation) explain exactly what is still
> missing for a public one-line download.

## Install with one pasted command

Put the beta kit files in one folder (for example `~/Downloads/hermitcrab-kit`).
Open a terminal in that folder: on most Linux desktops, right-click the folder
and choose **Open in Terminal**. Then copy-paste this single line and press
Enter:

```bash
bash install.sh
```

That is the whole installation. The script:

- checks that `SHA512SUMS` matches the `hermitcrab-*.tgz` archive in the folder;
- uses Node.js 22.19 or newer with `npm` if it is already installed, or
  downloads a verified private copy of Node.js into
  `~/.local/lib/hermitcrab/node` (no root or sudo needed);
- installs HermitCrab under `~/.local`;
- adds `~/.local/bin` to your shell profile if it is not already on `PATH`;
- starts the setup wizard so you can choose a model and your time zone.

You only need Linux, a terminal, about 1 GB of free disk space and either an
internet connection or an already installed Node.js 22.19+. `flock` from
util-linux is also required; it is present on normal Linux systems.

If `bash install.sh` says it cannot find the archive, make sure the terminal is
in the folder that contains `install.sh`, the `hermitcrab-*.tgz` archive and
`SHA512SUMS`. You can also pass the path from any folder:
`bash /full/path/to/hermitcrab-kit/install.sh`.

### Advanced users and contributors: clone from source

If you already have Git, Node.js 22.19+ and `npm`, and you want the source
checkout instead of the beta kit:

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

## Get your beta kit first

Before you start, confirm that the person who invited you has given you all of
these. If any item is missing, stop and ask them; you cannot get it from the
documentation.

| Item | What to check |
| --- | --- |
| The installer script | A file named `install.sh`. |
| The package archive | A file such as `hermitcrab-0.2.0-beta.4.tgz`. |
| Integrity check | Get `SHA512SUMS` from the person who invited you through a trusted channel. |
| Model | Use OpenRouter with your own API key. For example, try `deepseek/deepseek-v4.1-flash` or `thinkingmachines/inkling-2-mini`. |
| About ten minutes | For installation and the first conversation. |

Put the installer, checksum file and archive in the same folder. You will run the
installer from that folder.

## What you need

| Need | Details |
| --- | --- |
| Linux | A recent 64-bit Linux distribution (x86_64 or arm64). macOS and Windows are not supported yet. |
| A terminal | Any terminal where you can type commands and answer prompts. |
| Beta kit | `install.sh`, `SHA512SUMS` and the `hermitcrab-*.tgz` archive in one folder. |
| Node.js | Optional: the installer uses Node.js 22.19+ with `npm` when present, or downloads a verified private copy automatically. No manual Node.js setup is needed. |
| `flock` | Part of util-linux; normally already installed. Check with `flock --version` if in doubt. |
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
`~/.hermitcrab`, stop its services, back it up and move it aside intact first.
There is no import. Never run both programs against the same directory.

From the folder with the installer, checksum file and archive, copy-paste:

```bash
bash install.sh
```

The installer finds the `hermitcrab-*.tgz` archive in that folder, checks it
against `SHA512SUMS`, sets up Node.js if needed, installs HermitCrab and opens
the setup wizard. If you pass an archive path instead
(`bash install.sh /path/to/hermitcrab-0.2.0-beta.4.tgz`), the installer still
checks a `SHA512SUMS` file sitting next to it.

If the person who invited you gave you an HTTPS URL and its digest instead:

```sh
bash install.sh HTTPS_URL EXPECTED_SHA512
```

The second value is the 128-character SHA-512 digest published beside the
archive. The installer refuses to continue if the digest does not match. Only
`https://` downloads are accepted; there are no `http://`, `ftp://` or
`file://` alternatives.

### What the installer does

1. Checks that this is Linux and that util-linux `flock`, `tar` and `gzip` are
   available.
2. Verifies the archive against `SHA512SUMS` (or the supplied HTTPS digest)
   before installing anything.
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
| `bash install.sh` says no archive was found | Open a terminal in the folder containing `install.sh`, `SHA512SUMS` and `hermitcrab-*.tgz`, or pass the archive path explicitly. |
| No model is configured | `hc doctor`, then `hc settings` or `hc setup`. |
| Provider rejected the request | `hc doctor` checks configuration, not live access. Check the provider key and account, then retry. |
| The assistant did not reply | `hc gateway status` and `hc status`; look at `hc audit list --limit 20`. |
| A reminder did not arrive | `hc reminder list`, `hc reminder receipts`, and check that the gateway was running at the due time. |
| A fact looks wrong | `hc list facts`, `hc show <ID> --json` for the revision, then `hc correct <ID> <REVISION> <TEXT>` (stop the gateway first) or ask in chat. |
| A mutating command says `workspace already has a writer` | The gateway is running. Run `hc gateway stop`, repeat the command, then `hc gateway start`. Reads and the `forget`/`restore` commands work while it runs. |
| Something else is wrong | Start with [Troubleshooting](docs/troubleshooting.md). In the beta, contact the person who invited you with `hc doctor`, `hc status` and, for delivery problems, `hc reminder receipts` output. Never include keys, tokens or message bodies. |

The [troubleshooting guide](docs/troubleshooting.md) covers these symptoms in
depth, and [Known limitations](docs/known-limitations.md) explains what the
current release cannot do.

## Private beta installation

This section is temporary and describes the current private beta only.

The one-paste kit install above works today, but a public download URL does not
exist yet because:

- there is no public download hosting for the package archive;
- the installer is meant to be downloaded from a trusted release page with a
  published SHA-512 digest;
- guided phone pairing, a desktop app and macOS/Windows installers are future work;
- live Telegram and Nostr checks are still being run with real accounts.

Until public hosting is configured, the person who invited you supplies the
`install.sh`, `SHA512SUMS` and `hermitcrab-*.tgz` files, or an HTTPS URL plus its
digest. When public hosting exists, the same installer command will work with
that URL and digest instead. This section will be removed at that point.

## Next steps

- [Installation details](docs/getting-started/installation.md)
- [Choosing and configuring a model](docs/getting-started/choosing-a-model.md)
- [Your first conversation](docs/getting-started/first-conversation.md)
- [Everyday examples](docs/user-guide/everyday-examples.md)
- [How memory works](docs/user-guide/memory.md)
- [Documentation index and glossary](docs/README.md)
