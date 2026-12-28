# Known limitations

This page lists what HermitCrab cannot do today and where a limit is a choice
rather than a bug. Each section says what to use instead, so you can decide whether
the current behaviour is acceptable for your work.

These are descriptions of the current product, not promises about later releases.

## Platform and installation

- **Linux only.** This public beta supports recent 64-bit Linux on x86_64 and
  arm64. macOS and Windows are not supported. The installer refuses a non-Linux
  platform. Locking, local sockets and file permissions are tested on Linux.
- **No Docker support.** There is no supported container image or Compose setup.
  Container checks do not establish desktop, systemd, live channel or model
  compatibility in every environment.
- **Public beta starts fresh.** Install from the pinned release one-line command
  or manual download and checksum verification. There is no migration from the
  earlier Python product: move the old `~/.hermitcrab` folder aside and start
  setup with the original path vacant. See
  [Installation](getting-started/installation.md).
- **Install prerequisites.** The installer needs `curl` for the one-line
  command, util-linux `flock`, `tar`, `gzip` and about 1 GB of free disk space.
- **Node.js 22.19+ with `npm` runs the program.** The installer uses an existing
  Node.js 22.19+ with `npm`, or downloads a verified private Node.js 24.16.0
  runtime for x86_64 or arm64 when a suitable Node.js is missing, so manual
  Node.js setup is optional. Minimal systems that lack `flock`, `tar` or `gzip`
  are still refused; downloading Node.js also needs `curl` or `wget`.
- **Version and build stamp.** `hc --version` (or `hc version`) prints the
  installed build stamp; `--json` returns `{version, build}`. The same stamp is
  stored in `dist/build.json`, and the release number is in `package.json`.

**Meanwhile:** run HermitCrab on a Linux machine, a Linux VM or a Linux server
under a dedicated account. Do not expect a macOS or Windows install to work, even
if the code builds.

## Models and providers

- **Hosted models need your own provider account.** HermitCrab does not include a
  bundled model, free inference or a subscription. You sign in with a provider or
  run a compatible model server yourself, and you pay the provider for usage.
- **Choose any model available through Pi.** Model capabilities, tool
  reliability and costs vary. The beta acceptance matrix uses OpenRouter with
  `deepseek/deepseek-v4.1-flash` or `thinkingmachines/inkling-2-mini`; other
  providers and model IDs appear in `hc provider list` but are not certified on
  every environment, and provider behaviour can change without notice.
- **Local inference is supported in code but not certified.** A loopback
  OpenAI-compatible server works in principle, and setup asks you to confirm it
  does not forward requests. HermitCrab cannot prove that a server runs offline,
  that its context allocation matches the declared window, or that a model is
  tool-capable.
- **Model availability and pricing are outside HermitCrab's control.** A provider
  can retire a model, rate-limit you, change terms or raise prices. Check the
  provider's own status and billing pages.
- **Model quality varies.** Answers can be wrong, incomplete or inconsistent. Do
  not treat a reply as verified fact without checking the source. Scripted checks
  and the offline `hc-demo` exercise host rules. Models can miss a request to save
  a routine, infer an assignment or give a wrong date. Check saved records and
  reminder receipts before relying on a plan.
- **No aggregate spend or usage report.** `hc status` keeps no token, cost or usage
  counters, and there is no report per conversation or per Sleep attempt. Your
  provider's own dashboard is the authority for usage and charges.
- **Some model registry fields have no supported setter.** `contextWindow`,
  `maxTokens` and `api` in a model entry, and inline model refs on an identity, are
  accepted by the workspace schema but cannot be set through a supported command.
  Aliases inherit catalog values.

**Meanwhile:** keep a second registered model you can switch to with `/new NAME`,
and use `hc doctor` before relying on a new route.

## Accounts, identities and hosting

- **One owner is the default and the supported mode.** This is a personal assistant,
  not a shared service with independent accounts.
- **Identity separation is application-level.** One workspace can hold several
  identities, but they share one OS account and are not a security boundary between
  people. Do not use them for mutually untrusting users.
- **No general multi-user hosting.** There is no sign-up, user administration
  console, password reset, tenant billing or per-user quota.
- **No cloud sync.** The workspace lives where you put it. Syncing is your own
  file-sync choice and needs care; see
  [Privacy and security](privacy-and-security.md#sharing-or-syncing-the-vault).
- **No web UI or mobile apps.** The terminal, Telegram and Nostr are the supported
  ways in.

**Meanwhile:** use Telegram or Nostr from your phone as remote surfaces, and use a
separate OS account or a separate machine when you need genuine separation.

## Channels

**Telegram**

- Incoming content: one PNG or JPEG picture up to 5 MiB **or** one UTF-8 text
  document (`.txt` as `text/plain`, `.md` as `text/markdown`) up to 32 KiB.
  Albums, PDFs, voice notes and other formats are not supported.
- A picture only works when the conversation's bound model accepts image input.
  Otherwise the bot explains how to choose a capable model and does not download
  the picture.
- Outgoing Markdown is limited to 256 KiB of UTF-8.
- Telegram rate limits and outages can leave a send failed or uncertain. HermitCrab
  reports uncertainty rather than blindly retrying a possibly delivered message.
- One bot must have one poller and no active webhook. HermitCrab does not manage
  bot ownership for you.

**Nostr**

- Delivery depends on relays and on the other side supporting NIP-17. A client that
  only speaks older or different direct-message schemes cannot exchange messages
  with the assistant.
- There is no guaranteed offline mailbox beyond the relays' own retention and the
  gateway's catch-up after a restart. Relay policies differ and can change.
- NIP-04 direct messages are not supported.
- Activity events are ephemeral and may be invisible in ordinary clients; relays
  may still observe the approximate activity time.

**Other surfaces**

- There is no email, SMS, voice call or voice-note support, no built-in calendar
  integration, and no web chat interface.

**Meanwhile:** send text for reliability, split large files, use a NIP-17 client
for Nostr, and keep the gateway online when you expect remote replies.

## Assistant capabilities

HermitCrab does **not** provide:

- email or calendar integration;
- voice input, voice output or phone calls;
- a web UI, mobile apps or desktop apps beyond the terminal;
- Docker packaging or a turnkey appliance;
- a plugin marketplace, arbitrary plugin installation, or generic extension
  discovery;
- automatic heartbeat or unprompted proactive messaging;
- general multi-user hosting or cloud sync;
- a CLI command that creates scheduled actions or task-linked reminders. Ask for a
  scheduled action in a conversation with a delivery route (terminal chat,
  Telegram or Nostr); the result returns to that conversation. Completing a task
  when a reminder is delivered is offered only in Telegram and Nostr chats:
  terminal chat reminders are queued to the local outbox and recorded as
  delivered before the terminal acknowledges them. Cancelling a task with its
  reminder is available in any chat conversation through the host preview and
  `/confirm <opaque-id>` token.

It does provide a useful subset: conversation with memory, reminders and scheduled
actions, lists and tasks, web research, local files and documents, a terminal chat,
and Telegram and Nostr delivery. Background delegation can report later, and
follow-ups can be prepared, but the assistant does not start conversations by
itself.

**Meanwhile:** use Telegram or Nostr for phone access, ask for scheduled reminders
or read-only reports when you want something to happen later, and keep sensitive
work in files you control.

## Memory and learning

- **Recall is not guaranteed.** Only durable claims in your own words are captured,
  prompts project a bounded profile, long conversations are compacted, and a model
  may miss a relevant record.
- **Learning is best-effort.** Jobs can fail, time out or produce invalid output; in
  that case nothing is saved. Reflection runs at most once per day in the identity's time zone.
- **Learning can be slow and can cost money.** A fresh workspace points learning
  jobs at the effective chat model. When that model is hosted, background requests
  are billed by the provider, and one model job runs at a time.
- **Forgetting is suppression, not erasure.** Forgotten details disappear from
  recall, prompts and learning, but transcripts, backups and copies already sent to
  a provider, relay or Telegram are not rewritten.
- **Profile space is capped.** `USER.md` and `IDENTITY.md` have prompt-size limits
  and a limited number of managed items, so not every preference can be promoted.
- **There is no human-like consciousness or feeling.** The assistant can be wrong,
  can misread a sentence, and cannot guarantee that it understood you.

**Meanwhile:** state important preferences as one clear sentence, review
`hc profile review` now and then, and keep your own notes for anything you cannot
afford to lose. Use `hc forget`, `hc restore` and the owner purge flow when you
need to remove or hide a record.

## Security limits

- The live workspace is not encrypted by the application. Protect the OS account,
  disk and backups.
- Application-level checks are not an OS sandbox. A host administrator or a
  compromised OS account can read the workspace.
- Hosted providers, Telegram and Nostr relays see what their protocols require.
  Their retention and security practices are outside HermitCrab's control.
- Approvals constrain irreversible file effects; they do not make the model
  trustworthy or guarantee that a suggestion is safe.
- **No per-identity switch for web search or fetch.** Every active identity can use
  them. Not setting `BRAVE_API_KEY` does not disable search: the query falls back to
  the DuckDuckGo HTML endpoint and then Bing RSS. To prevent that egress, block the
  destinations at the network layer.
- **No proxy support.** HTTP(S) proxy environment variables are not read. Requests
  go directly to the selected model provider, Telegram, the configured relays, the
  search provider or the URL you fetch.
- **Short audit retention, and consent changes are not audited.** The audit trail
  rotates at 256 KiB per file into at most five archives, deleting older ones; it
  holds metadata, though web-search phrases and reminder title/body can appear in
  some rows. Configuration and consent changes are not recorded. Copy the audit
  directory during backups if you need longer evidence.
- Security controls are still changing. Do not treat them as a guarantee.

**Meanwhile:** read [Privacy and security](privacy-and-security.md), use full-disk
encryption, and revoke keys or channels you no longer need.

## Operational limits

- **One writer per workspace.** The gateway holds a writer lease. Read-only
  commands work while it runs, `forget` and `restore` are routed through it, and a
  few settings commands take a short lease; other mutating CLI commands are
  refused. Use the conversation or stop the gateway.
- **One gateway per workspace and account.** Never run a second copy against the
  same bot, Nostr account or pending deliveries, including from a restored backup.
- **One model job at a time.** A long turn or learning job delays other model work.
- **Interactive turns have a tool-round ceiling.** The default is 20; raise it for
  long tasks with `hc config set interactive-max-turns N` if you need to.
- **Backups need a stopped gateway**, and restore only into an empty directory.
- **Scheduled actions do read-only workspace work.** They are not a general
  automation language and cannot run arbitrary programs.
- **Uploads are conversation content, not knowledge, unless you ask to keep them.**
  Transcript search and portable export also omit file conversations from the first
  attachment onward.

**Meanwhile:** plan maintenance while the gateway is stopped, keep one gateway per
account, and ask for the work in a single clear turn when it needs several tools.

## What to do instead

| If you need | For now |
| --- | --- |
| Phone access | Telegram or a Nostr NIP-17 client; no mobile app exists. |
| Something to happen later | A reminder or a scheduled read-only report. |
| Real separation between people | Separate OS accounts or machines. |
| Offline inference | A local model server you validated yourself; it is not certified. |
| A macOS or Windows install | Use a Linux machine or VM; this beta has no macOS or Windows installer. |
| Voice or email | Use another tool; HermitCrab does not connect to these. |
| More than one model at once | Run work in sequence; the gateway serializes model jobs. |

## Related

- [Privacy and security](privacy-and-security.md) for what leaves the machine and
  how to revoke access.
- [Troubleshooting](troubleshooting.md) for checks and recovery.
- [Installation](getting-started/installation.md) for prerequisites and the current
  distribution.
- [Models and providers](advanced/models-and-providers.md) for supported routes and
  costs.
- [FAQ](FAQ.md) for short answers.
