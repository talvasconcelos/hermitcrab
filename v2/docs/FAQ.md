# Frequently asked questions

Short answers to the questions people ask before and after starting with
HermitCrab. Each answer links to the page that owns the details.

## What is HermitCrab?

A local-first personal assistant for one owner. You talk to it in a terminal,
Telegram or Nostr; it keeps durable memory in plain Markdown on your machine,
delivers reminders and scheduled reports, and can research the web. Start with the
[product overview](../README.md) and the [quickstart](../QUICKSTART.md).

## Is it free?

HermitCrab itself is released under the MIT licence, with no subscription; the
repository's `LICENSE` file has the terms. It is not free to run if you pay a model
provider: hosted model requests are billed by that provider, and your provider's
dashboard is the authority for usage and charges. A model server you run yourself
costs only your hardware and electricity. See
[Choosing a model](getting-started/choosing-a-model.md).

## What do I need to run it?

A Linux computer or server, util-linux `flock`, a terminal, and either a
provider account or a local model server. The beta-kit installer uses an existing
Node.js 22.19+ with `npm`, or downloads a verified private copy for you, so you do
not need to install Node.js manually. Building from source needs Node.js 22.19+
and npm. Telegram needs a bot token and your numeric user ID; Nostr needs a
NIP-17 client. See [Installation](getting-started/installation.md).

## Which models can I use?

HermitCrab supports the full range of models available through Pi. The beta matrix uses OpenRouter with `deepseek/deepseek-v4.1-flash` or
`thinkingmachines/inkling-2-mini`. Other providers and model IDs are available but
not certified on this platform. A local OpenAI-compatible server is supported in
code but not certified. See
[Models and providers](advanced/models-and-providers.md).

## Does it work offline?

Partly. Your workspace, memory, lists, transcripts and locally delivered reminders
keep working offline. Answering a question needs a model: either a hosted provider,
which receives the request, or a model server on your own machine. Local inference
is not certified and HermitCrab cannot prove a server stays offline. See
[Privacy and security](privacy-and-security.md).

## Where is my data?

Under your workspace, by default `~/.hermitcrab`. Editable memory and profile files
are in `identities/<identity>/`; private state, credentials and the SQLite
transcripts are in `system/hermitcrab/`. See
[Workspace layout](reference/workspace-layout.md).

## Can I inspect, edit or delete what it remembers?

Yes. Use `hc list`, `hc show ID` and `hc recall QUERY`, or open the vault in a text
editor or Obsidian. Correct records, review learned profile items, and forget or
restore them. To delete a record irreversibly, restore it if needed and, with the
gateway stopped, run `hc approve purge facts ID` then `hc purge facts ID APPROVAL`
from the owner CLI.
See [Memory](user-guide/memory.md) and
[what forgetting does and does not erase](privacy-and-security.md#what-forgetting-does-and-does-not-erase).

## Does forgetting erase everything?

No. Forgetting is suppression: the detail disappears from recall, prompts and
learning, but remains in conversation transcripts and backups and in copies already
sent to a provider, relay or Telegram. Purging a record removes its Markdown file,
not those other copies. See [Privacy and security](privacy-and-security.md).

## Does it remember everything?

No. It captures durable claims in your own words, promotes a bounded number of
profile items, compacts long conversations, and can still miss something relevant.
Important details deserve a clear sentence and an occasional profile review. See
[Memory](user-guide/memory.md).

## Can I use it from my phone?

Yes, through Telegram or a Nostr NIP-17 client while the gateway runs on your
computer or server. There is no mobile app. See
[Telegram](getting-started/telegram.md) and [Nostr](getting-started/nostr.md).

## Telegram or Nostr, which should I choose?

Telegram is the easier start: create a bot, bind your numeric ID and message it.
Nostr is for people already using NIP-17 clients and willing to choose relays. You
can connect both. See [Integrations](advanced/integrations.md).

## Is it secure?

HermitCrab is local-first and applies explicit bindings, approvals and file and
network boundaries, but it is not a hard security boundary. The live workspace is
not encrypted by the app, application isolation is not an OS sandbox, and hosted
providers, Telegram and relays see what their protocols require. See
[Privacy and security](privacy-and-security.md).

## Can I run it on a server?

Yes, on a supported Linux server under a dedicated account, as a foreground gateway
or an optional systemd user unit. It is still a single-owner assistant, not shared
hosting. See [Deployment](operations/deployment.md).

## Can I use it with multiple people or identities?

One workspace can hold several identities, but isolation is application-level inside
one OS account and is not intended for mutually untrusting users. Real separation
means separate OS accounts or machines. See
[Workspaces and identities](advanced/workspace.md).

## Can I use it on macOS or Windows?

No. Linux is the supported platform for this implementation. macOS and Windows are
not supported or verified. See [Known limitations](known-limitations.md).

## How do I back it up?

Run `hc backup create PATH` with the gateway stopped. It copies the whole workspace,
including private state and credentials; add `--encrypt` for a passphrase-protected
archive and keep the clone private. Restore with `hc backup restore PATH` into an
empty directory. See
[Backup and recovery](operations/backup-and-recovery.md).

## How do I update it?

There is no public update channel yet. If you installed from a private-beta archive,
install a newer archive the same way; reinstall replaces the program and leaves
`~/.hermitcrab` untouched. Take a backup and read
[Upgrades](operations/upgrades.md) before changing versions.

## What if it forgets something or behaves oddly?

Ask it which source it used, then inspect with `hc show ID`, `hc recall QUERY` and
`hc profile review`. Correct or forget the record, and start a new conversation with
`/new`. The [troubleshooting](troubleshooting.md) page lists safe checks by symptom.

## What is the difference between a reminder and a scheduled action?

A reminder delivers stored text at the due time. A scheduled action performs
read-only workspace work with its pinned model and sends the result to the chat that
created it. Both are handled by the gateway. See
[Reminders](user-guide/reminders.md) and [Automation](advanced/automation.md).

## Can it contact me on its own?

No. There is no automatic heartbeat or unprompted messaging. It sends reminders,
scheduled reports and background delegation results you set up, and it catches up on
messages you sent while it was offline. See [Automation](advanced/automation.md).

## What happens if my model provider is down?

A turn fails without a completed answer, and nothing is silently invented. Reminders
that deliver stored text still work; scheduled actions and new replies need the
model. Retry later, or switch models with `/new NAME`. See
[Troubleshooting](troubleshooting.md).

## How do I install it?

For now the supported path is Linux with util-linux `flock`. The kit installer
supplies a verified private Node.js runtime when Node.js 22.19+ is missing. A
private-beta tester uses a kit (`install.sh`, `SHA512SUMS` and the built archive)
or an HTTPS URL plus its SHA-512 digest. There is no public download link yet.
See [Installation](getting-started/installation.md) and
[Known limitations](known-limitations.md).

## Does it support voice, email, a calendar or a web interface?

No. There is no voice, email, built-in calendar integration, web UI or mobile app.
Web research, documents, lists and reminders are the supported capabilities. See
[Known limitations](known-limitations.md).

## Can I move the workspace to another computer?

Yes, with care: stop the gateway, move or restore the workspace, and copy the
assistant Nostr key separately because it lives outside the workspace. Use the same
OS account or set `HERMITCRAB_NOSTR_KEY_FILE`. See
[Backup and recovery](operations/backup-and-recovery.md).

## How do I get help?

Start with [Troubleshooting](troubleshooting.md). In the beta, contact the person or
maintainer who invited you, attaching the output of `hc doctor`, `hc status` and,
for delivery problems, `hc reminder receipts`. Remove tokens, private keys and
message bodies first. Report security issues privately through the process in
[Privacy and security](privacy-and-security.md#reporting-a-security-issue), not
through ordinary support; do not open a public issue for a vulnerability.

## Related

- [Documentation index](README.md)
- [Quickstart](../QUICKSTART.md)
- [Privacy and security](privacy-and-security.md)
- [Known limitations](known-limitations.md)
- [Troubleshooting](troubleshooting.md)
