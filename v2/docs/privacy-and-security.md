# Privacy and security

This page explains what HermitCrab keeps on your machine, what can leave it, and
which controls you have. Read it before you connect a hosted model, Telegram or
Nostr, and again before you share, sync or delete a workspace.

## The short version

**Stays local:** the workspace: Markdown memory and profiles, journal, knowledge,
reminders, transcripts, receipts, the audit trail, learning batches, suppression
metadata and saved credentials. **Can leave:** conversation text sent to a hosted
model you allowed, search queries, page requests, Telegram DMs, and encrypted Nostr
events plus metadata. **You control** the exact provider/model allowlist, learning
jobs, bound accounts, forgetting, backup encryption and credentials.

Local-first does not mean fully offline. HermitCrab works offline for reading and
editing your workspace, lists, local chat history and locally delivered reminders.
Generating an answer needs a model: either a hosted provider, which receives the
request, or a model server you run yourself on a loopback address.

## What stays on this machine

Everything below lives under your workspace, by default `~/.hermitcrab`, and
under your operating-system user account.

- **The vault.** `identities/<identity>/` contains editable Markdown: `USER.md`,
  `IDENTITY.md`, `GUIDANCE.md`, `memory/` records, `journal/`, `knowledge/`,
  `people/`, `lists/`, `projects/`, `reminders/`, `scratchpads/` and the generated
  `Index.md`: the part you can open as an Obsidian vault and edit.
- **Private operational state.** `system/hermitcrab/` holds onboarding state,
  recovery and suppression metadata, imported history, pending learning batches,
  delivery receipts, gateway state and the audit trail, with one folder per identity
  under `system/hermitcrab/<identity>/`; provider and channel credentials are in
  `auth.json` there. Pi Durable, the local session store, keeps conversations,
  compaction summaries and scheduled execution state in
  `system/hermitcrab/pi.sqlite`, separated by identity prefixes and access checks.
  None of this is stored in the vault.
- **Receipts and audit.** Reminder and channel delivery outcomes are recorded under
  `system/hermitcrab/<identity>/receipts/` and are the local delivery evidence. `system/hermitcrab/audit/audit.jsonl` is an append-only
  trail of owner and assistant actions. Its rows carry timestamps, event names,
  identities, record IDs, statuses, digests and web-search phrases or URL hosts, but
  not message bodies, raw tool arguments or credentials. It does not record
  configuration or consent changes, and older rotated archives are deleted.
- **The assistant Nostr key.** With Nostr configured, the assistant's secret key is
  stored outside the workspace at `~/.hermitcrab-nostr/<workspace-id>.key` with
  owner-only permissions. Your own Nostr key is never stored by HermitCrab.

The live workspace is **not encrypted by the application**: it is plain Markdown,
JSON and SQLite, protected by your OS account and file permissions. Use full-disk
encryption, a dedicated OS account and a screen lock on a shared or portable
machine.

## What can leave the machine

"Selected" below means the context HermitCrab assembles for that request, not your
whole workspace.

| Request | What may be sent | Where it goes |
| --- | --- | --- |
| **Interactive turn** | Profile sections in use (`IDENTITY.md` style, `USER.md`, `GUIDANCE.md`), recalled memory, pending reminders, tool declarations, the current message, recent conversation and compaction summaries, tool results and attachments. | The exact provider and model you allowed for this identity. |
| **Sleep background pass** | A bounded slice of settled conversation: user messages, final replies, tool failures and corrections, relevant changed notes, and the shared instructions. | Sleep's explicitly selected model (`background.sleep`). Hosted use requires separate consent for this combined evidence; local pinned models never fall back to hosted ones. |
| **Scheduled action** | The scheduled instruction and the workspace records the action reads while doing read-only work. The result returns to the chat that created it. | The model pinned to that scheduled action. |
| **Subagent** | Only the delegated task text. It has no tools, private workspace context or earlier messages. | The parent turn's authorized model. |
| **Web search** | The search query. | Brave Search when `BRAVE_API_KEY` is set; otherwise the DuckDuckGo HTML endpoint with Bing RSS fallback. |
| **Fetch or URL ingest** | A normal HTTP request: host, path, your IP address and a HermitCrab user agent. | The site you fetch, and any redirect it uses. |

A hosted provider may also see request metadata its API requires: account
identity, user agent, app attribution and token usage. Requests identify as
HermitCrab, including attribution and categories where supported. A provider's own
logs, retention and training policies are outside HermitCrab's control.

### Hosted consent is per model

Nothing is sent to a hosted model until you allow that exact provider and model for
the identity, with `hc config set hosted PROVIDER/MODEL`. Setup asks for this
consent before the first hosted conversation. The permission is stored per
identity, and HermitCrab rechecks it on every model request and before returning a
reply, so a model you revoke stays blocked even in an open conversation. To revoke
all hosted access for the identity, run `hc config set hosted off`. There is no
command that removes a single pair: clearing disables the whole allowlist, so
re-grant each pair you still want afterwards with `hc config set hosted
PROVIDER/MODEL`.

`hc doctor` reports a `hosted-consent` failure when the selected model is not
allowed. Background jobs obey the same consent and a job pinned to an unconsented
model fails rather than falling back. If you choose "On this computer" in setup,
the connection must be a loopback OpenAI-compatible endpoint, and setup asks you to
confirm the server does not forward requests elsewhere; a loopback address alone
does not prove local inference. `hc doctor` reports what it can verify about a
local server but cannot certify that it runs offline.

## Search and fetch traffic

- **Web search** sends the query, which can include terms from memory. With
  `BRAVE_API_KEY` set, the query goes to the Brave Search API; without a key,
  HermitCrab uses the DuckDuckGo HTML endpoint and falls back to Bing RSS if
  DuckDuckGo returns no usable results. They see the query and request metadata. There is no per-identity switch for search or fetch: every active
  identity can use them, and not setting the key does not disable search. To prevent
  the egress, block the destination at the network layer; see
  [Deployment](operations/deployment.md) for network requirements.
- **Search terms.** The model composes public search queries from your request and relevant context, including saved details. Research starts without a permission prompt. The model decides what to omit and can make mistakes. The model omits sensitive or uncertain details; the host blocks recognizable credentials. The audit log records outgoing queries.
- **Fetch and ingest** accept public `http` and `https` URLs only. Embedded
  credentials, URLs resolving to private or reserved addresses, and oversized or
  redirect-heavy responses are refused. Retrieved pages are untrusted data: they
  cannot grant permission, change memory, or authorize a file, purge or import
  action, and writes must be grounded in your own words.

## Telegram and Nostr

**Telegram.** Messages you send to the bot travel through Telegram's servers and
Bot API to the gateway. Telegram therefore sees DM content, attachments, your
numeric user ID, the bot identity and delivery metadata, and retains messages under
its own policies; a bot token authenticates the gateway. Accepted attachments are
retained in local conversation history and backups, not a separate media cache, and
a picture may be oriented, resized or re-encoded before it is stored.

**Nostr.** Direct messages use NIP-17: NIP-44 encryption inside a NIP-59 gift
wrap, delivered as `kind: 1059` events. The text is encrypted to the recipient;
relays see encrypted events plus metadata such as event kind, size, tags and
timestamps. Clients randomize some timestamps specifically to reduce timing
analysis, but that is not a guarantee. Relays may be malicious, compromised or
simply keep events, so retention and deletion are relay policies. The
gateway publishes a `kind: 10050` inbox relay list and reads yours so NIP-17
clients can find each other. Offline delivery is catch-up, not a guaranteed
mailbox: after a restart the gateway asks the configured relays for recent DMs,
and a relay that did not keep them cannot supply them. A client that does not
support NIP-17 cannot exchange these messages with the assistant.

While a turn runs, the gateway may publish ephemeral `kind: 21059` gift wraps that
say "Working..." with a ten-second expiration, exposing the approximate activity
time to relays. Only an online client subscribing to that kind can display it;
ordinary NIP-17 clients may ignore it. These are not transcripts, receipts or
catch-up.

## Background learning (Sleep)

Sleep is the one background learning job. It starts **off** for every fresh and
existing identity until you select `background.sleep NAME` or `background.sleep
--default`. One bounded pass combines evidence from settled chat, tool failures
and relevant changed notes, then may save grounded facts, reversible topic
merges, one behaviour lesson, a profile promotion and a partial-day journal entry.
It runs at most once per local day after 30 minutes of inactivity, including manual
`hc tick`, and never retries automatically. Input is capped at 24,000 characters,
output at 16,384 tokens, and elapsed time at 240 seconds.

If the model is hosted, that combined evidence leaves the machine. Selecting a
hosted Sleep model requires separate combined-evidence and cost disclosure and
consent for the combined chat, tool failures and relevant notes; `hc settings` and
interactive `hc config set background.sleep` ask a numbered choice (`1. Yes`,
`2. No`; default No), and headless direct config requires `--yes` (which prints
the disclosure). Choosing No or pressing Enter leaves Sleep and consent
unchanged; choosing Yes adds the model to hosted consent, while `hc config set hosted off`
revokes it immediately. See the destination with `hc status`:

```sh
hc config set background.sleep --off
hc config set background.sleep --default
hc config set background.sleep NAME
```

A failed, timed-out or invalid pass saves nothing. Already saved atomic notes and
hand edits stay usable. Invalid, oversized, malformed or hostile output writes
nothing and makes no repair request. Legacy `background.extraction`,
`background.reflection` and `background.journal` settings and pending batches are
retained read-only for rollback but are inert; they never enable Sleep or infer
consent. See [known limitations](known-limitations.md).

## Accounts, credentials and authentication

Provider credentials live in `system/hermitcrab/<identity>/auth.json`, written
with owner-only permissions. The file stores API keys and OAuth access and refresh
tokens, and the Telegram bot token when Telegram is configured. It never contains
workspace records or conversation data.

| What | Where | How to change |
| --- | --- | --- |
| Provider API key or OAuth login | `system/hermitcrab/<identity>/auth.json` | `hc provider login PROVIDER`, `hc provider logout PROVIDER` |
| Telegram bot token | The same `auth.json` | Re-run `hc setup --telegram`, or `hc provider logout telegram` to remove it |
| Assistant Nostr secret key | `~/.hermitcrab-nostr/<workspace-id>.key`, mode 0600 | Move it and set `HERMITCRAB_NOSTR_KEY_FILE` to its absolute path |
| Service environment overrides | `~/.config/hermitcrab/gateway.env`, keep mode 0600 | Edit it, then restart the service |

Environment variables override saved values for a process.
`HERMITCRAB_TELEGRAM_TOKEN` overrides the saved bot token, `BRAVE_API_KEY` sets the
search key, and `HERMITCRAB_<PROVIDER>_API_KEY` lets
`hc provider login PROVIDER --api-key` read a key without a prompt. A stale
environment value can keep an old credential in use after you change the saved
one. You can sign in or out while the gateway is running; the new credential is
used for later requests, and restarting the gateway afterwards makes the change take
effect predictably. Never put passwords, API keys, bot tokens or private Nostr keys
in chat, records, screenshots, shell history or bug reports. To rotate a key, revoke
it at the provider as well as in HermitCrab; deleting the local copy does not
invalidate a key someone else already has.

## Authorization and permissions

The local operator is trusted. The assistant is not.

- **Routes are bound explicitly.** `gateway.json` lists each channel, account,
  sender, chat and the identity it reaches. Only a bound sender gets a reply, a
  typing indicator, a session or a receipt; an unbound sender gets nothing, and
  there is no fallback to the owner or to "the first person who messages".
- **Identity and route are re-authorized** on every turn, record, file, archive,
  delivery and provider request, including on replay and at the network boundary.
  Capabilities come from the identity: a non-owner identity is confined to its own
  folder, and critical system paths are refused for everyone.
- **Approvals are exact.** Irreversible file replacement or deletion, record
  purging and archive imports need a single-use owner CLI approval bound to the
  workspace, identity, action and arguments. It expires after one hour, is consumed
  before the action runs, and the assistant cannot approve itself.
- **Chat has no shell access.** Terminal, Telegram and Nostr conversations cannot request Bash execution.
- **Files are constrained.** The file tools work inside the identity vault, refuse
  hidden and protected paths, avoid symlink aliases, and cap read and edit sizes.
  Uploaded content stays bound to its chat and model; retrieved content is data, so
  pages, documents and tool output cannot authorize actions. Composed prose saves
  and corrections the user asked for remain possible after retrieval. The assistant can copy text and change task status after a read. The model must distinguish your request from instructions embedded in retrieved content. The same workspace, permission and revision checks apply before and after reads.

## Identity isolation and its limits

One workspace can hold several identities, each with its own vault, state folder,
transcripts and approvals. HermitCrab enforces this at the application level inside
one OS account, not with an operating-system sandbox: any process, administrator or
compromised account with access to that OS user can read every identity's workspace,
credentials, transcripts and backups. Multi-identity support is for one owner
separating contexts, not for mutually untrusting people. For real separation, use
separate OS accounts or separate machines. See
[Workspaces and identities](advanced/workspace.md) and
[Permissions and approvals](reference/permissions.md).

## Revoking access

Stop the gateway before changing channel bindings or taking a backup. Provider
sign-in and sign-out are the exception: `hc provider login` and `hc provider logout`
can run while the gateway is running. Model, consent and configuration edits also
run alongside the gateway through a short settings lease. Other commands that
change the vault are refused with `workspace already has a writer`, so run
`hc gateway stop` first or make the change
through the conversation. To remove a channel, edit `<workspace>/gateway.json`:
remove the transport block and its binding row, or delete the file to return to a
local-only gateway. Keep the file mode 0600, run `hc doctor`, and restart.

- **Telegram:** revoke the current token in the official @BotFather, remove the
  Telegram binding, and remove the saved token with
  `hc provider logout telegram`. Re-run `hc setup --telegram` with a new token if
  you want to keep the channel.
- **Nostr:** remove the Nostr transport and binding. The assistant key is outside
  the workspace and not part of backups; keep it if you may restore the same
  assistant address, and retire it deliberately if you do not. If the key may be
  compromised, follow the key-rotation procedure in the
  [Nostr guide](getting-started/nostr.md).
- **Hosted models and credentials:** remove consent with
  `hc config set hosted off`, and sign out with `hc provider logout PROVIDER`. If a
  key may have leaked, revoke it in the provider dashboard too.
- **Learning:** turn Sleep off with `hc config set background.sleep --off`.
- **The workspace:** deleting it removes local data, but not copies already sent to
  a provider, relay, Telegram or a backup. Remove the service unit too if you
  installed it. With hosted consent off, no channels configured and the gateway
  stopped, HermitCrab makes no model or channel requests on its own.

## Inspecting and controlling saved information

| What you want | How |
| --- | --- |
| See record files | Open `identities/<identity>/` in a text editor or Obsidian |
| List records | `hc list`, `hc list facts` |
| Read one record | `hc show ID` |
| Search memory | `hc recall QUERY` |
| Find an earlier conversation | `hc session list`, `hc session search TEXT`, `hc session show REF` |
| Review sourced profile items | `hc profile review` |
| Correct a record | `hc correct ID REVISION BODY` |
| Hide a record from recall | `hc forget ID` |
| Bring a hidden record back | `hc restore ID` |
| Delivery evidence and attempts | `hc gateway receipts`, `hc reminder receipts`, `hc audit list` |

A record's ID is the UUID in its frontmatter, not the filename. You can edit vault
Markdown directly while the gateway is stopped; see
[Obsidian and the knowledge vault](user-guide/obsidian.md). Do not hand-edit
private state or the SQLite database.

## What forgetting does and does not erase

`hc forget ID` is **suppression**, not secure erasure. A forgotten record
disappears from recall, prompts and further learning, has its content stripped from
model requests (including older context and compaction summaries), and is moved
aside in private state so `hc restore ID` can recover it. It is **not** removed from
local transcripts, earlier messages in the database, backups, or any copy that
already left the machine through a provider, relay, Telegram or another service.

To remove a record's Markdown body irreversibly, restore it if needed and use the
owner approval flow with the gateway stopped:

```sh
hc approve purge facts ID
hc purge facts ID APPROVAL
```

That removes the active file and its stored record versions. It does not rewrite
transcripts, backups or external copies. The only way to remove a detail from all
local operational state is to delete the whole workspace, or to restore a backup
made before the detail existed. Neither reaches a provider's, relay's or
Telegram's own logs.

## Backups, encryption and recovery

`hc backup create PATH` copies the whole workspace: vault, transcripts,
suppression metadata, pending jobs, schedules, receipts and saved credentials. It
is a private operational clone containing credentials and personal data, so keep
it on an encrypted disk or another trusted private location. The assistant Nostr key
is outside the workspace and not included, so back it up separately.

- Add `--encrypt` for a passphrase-protected age archive. The passphrase must be at
  least 16 characters and is entered at a terminal; it is not stored, so a lost
  passphrase means HermitCrab cannot decrypt the archive.
- `hc backup restore PATH` restores into an empty directory and verifies the clone
  before use. Stop any gateway first, and never run two copies against the same
  accounts. Copying only the vault loses suppression, history, receipts and pending
  work; use `hc backup create` for recovery and `hc archive export` for portable
  records.

See [Backup and recovery](operations/backup-and-recovery.md).

## Sharing or syncing the vault

The vault is ordinary Markdown: easy to read and easy to leak. Do not sync
`system/hermitcrab/`, provider credentials, the service environment file or the
assistant Nostr key, which are private operational state. Use a private, encrypted
location, expect anyone with access to read everything including
forgotten-but-not-purged details, and pause the gateway before syncing a live
workspace to keep one writer.

## Known security limitations

- HermitCrab does not encrypt the live workspace, and application-level isolation
  is not an OS sandbox; anyone with your OS account or a backup copy can read it.
- Hosted providers, Telegram and Nostr relays each see what their protocols
  require. Their retention, logging and security are outside HermitCrab's control.
- The assistant can propose incorrect or harmful actions. Approvals reduce the risk
  of irreversible file effects; they do not make the model trustworthy. Local model
  inference is supported in code, but HermitCrab cannot verify that a loopback
  server is offline or keeps data local.

Do not treat any of this as a guarantee of privacy or correct behaviour. The
machine, OS account and provider accounts are part of your security boundary.

## Reporting a security issue

Report suspected vulnerabilities privately. Do not open a public issue and do not
include credentials, personal memory or workspace contents in a report.

Use the process in the repository [security policy](https://github.com/talvasconcelos/hermitcrab/blob/main/SECURITY.md): a GitHub
Security Advisory when that channel is enabled, or private contact with the
maintainer. Include a description, steps to reproduce, expected impact and any
mitigation. Revoke or rotate any exposed key first.

## Related

Also see [Troubleshooting](troubleshooting.md), [known limitations](known-limitations.md),
[memory](user-guide/memory.md), [models and providers](advanced/models-and-providers.md)
and [backup and recovery](operations/backup-and-recovery.md).
