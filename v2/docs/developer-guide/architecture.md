# Architecture

This page explains what HermitCrab is made of, which layer owns each responsibility, and how a message becomes a reply. It is for developers who need to change the code without breaking the boundary between HermitCrab and the upstream Pi runtime, or who need to find where a behavior lives before they debug it.

## The short version

HermitCrab is a TypeScript program that runs on one Linux computer. It keeps a Markdown vault for durable knowledge, a SQLite database for conversation state, and an operational directory for receipts, credentials and jobs. A long-running **gateway** process owns the workspace and serializes model work; the terminal client and the Telegram and Nostr adapters are front ends to that gateway. The conversation engine is [Pi Durable](#pi-and-pi-durable); HermitCrab decides who may do what, which data may leave the machine, and what is stored where.

## Layer ownership

| Layer                | HermitCrab owns                                                                | Upstream owns                                                                                |
| -------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| Conversation runtime | Admission rules, authorization, prompt sections, tool policy, outcome handling | Turns, submissions, transcripts, task runtime, compaction, replay and recovery in Pi Durable |
| Models               | Registry aliases, binding precedence, consent gates, tuning and output caps    | Provider catalog, authentication, streaming and retry in Pi AI                               |
| Tools                | Which tools exist for a surface, capabilities, approvals, audit, file scoping  | Tool primitives and discovery (`defineTool`, `tool_search`) from Pi Durable                  |
| Terminal             | Chat workflow, commands, gateway client, local replies                         | TUI widgets from Pi TUI and message components from the coding-agent package                 |
| Knowledge            | Markdown records, profiles, recall, suppression, index, learning jobs          | Nothing: this layer is entirely HermitCrab                                                   |
| Delivery             | Bindings, receipts, retries, channels, scheduled actions                       | Durable scheduling primitives (tasks and sleeps)                                             |
| Operations           | Workspace layout, identity policy, locks, backups, audit, installer            | SQLite storage adapters in Pi Durable and Chord                                              |

Two rules follow from that table and are worth stating explicitly:

- HermitCrab never keeps a second copy of authoritative conversation state. It reads and writes Pi Durable through the harness API, and it stores operational metadata (receipts, cursors, batches) separately.
- HermitCrab does not fork the runtime. Custom behavior is added through supported seams: extensions, hooks, tools, documents, tasks and prompt sections.

## Project structure

Everything ships from the `hermitcrab` package with the `hc` binary. The source is organized by responsibility.

| Path                                  | Responsibility                                                                                           |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `src/cli.ts`                          | Argument parsing, command dispatch, help text, writer-lease acquisition, workspace creation              |
| `src/terminal.ts`                     | Interactive and piped terminal chat, input history, message rendering                                    |
| `src/local-client.ts`                 | Connects the client to the gateway socket, starts the gateway when needed, reports gateway state         |
| `src/channel.ts`                      | Gateway loop, serial job queue, inbound binding checks, outbound delivery, receipts, local socket server |
| `src/channel-transport.ts`            | Telegram Bot API long polling; Nostr NIP-17/44/59 messaging and assistant key handling                   |
| `src/workspace.ts`                    | Workspace validation, paths, safe file reads and publishes, writer lock                                  |
| `src/policy.ts`                       | Capabilities, path zones and critical system paths                                                       |
| `src/records.ts`                      | Record format, categories, YAML frontmatter, titles, links, index scanning                               |
| `src/memory/store.ts`                 | Memory CRUD, recall ranking, suppression ledger, versions, index generation                              |
| `src/stores.ts`                       | Everyday stores (knowledge, people, lists, projects, reminders, scratchpads), checklists, journal        |
| `src/reminders.ts`                    | Reminder records, schedules, occurrence receipts, Pi task integration                                    |
| `src/background.ts`                   | One Sleep admission, evidence selection, response validation, effects, profile promotion and recovery    |
| `src/onboarding.ts`                   | Profile files, onboarding state, projection caps, review and restore helpers                             |
| `src/overview.ts`                     | Outstanding-work overview and bounded prompt context                                                     |
| `src/pi/runtime.ts`                   | Pi Durable harness setup, tools, hooks, turn execution, recovery, session helpers                        |
| `src/pi/guidance.ts`                  | Fixed and per-turn prompt sections, profile projection, skills                                           |
| `src/pi/files.ts`                     | Scoped read/write/edit/list tools, file delivery                                                         |
| `src/pi/mcp.ts`                       | Allowlisted MCP tools on loopback HTTP endpoints                                                         |
| `src/pi/sessions.ts`                  | Session references, transcript reads and search, exported history                                        |
| `src/pi/suppression.ts`               | Filters forgotten content from prompts, compaction summaries and requests                                |
| `src/pi/provenance.ts`                | Direct-text and quotation boundaries plus source sentence checks                                         |
| `src/providers.ts`                    | Provider registration, loopback providers, transport guard, consent check                                |
| `src/models.ts`                       | Model registry and identity/workspace binding                                                            |
| `src/provider-auth.ts`, `src/auth.ts` | Sign-in flows and the per-identity credential store                                                      |
| `src/setup.ts`                        | First-run and settings wizard                                                                            |
| `src/operator.ts`                     | Human and JSON output for operator commands, status and doctor                                           |
| `src/backup.ts`, `src/archive.ts`     | Operational backups and portable record archives                                                         |
| `src/approvals.ts`, `src/audit.ts`    | Single-use owner approvals and the append-only audit trail                                               |
| `src/web.ts`                          | Web search, page fetch and ingestion with egress checks                                                  |
| `scripts/stamp-build.mjs`             | Writes the build stamp after compilation                                                                 |
| `test/`                               | Scripted and PTY tests; see [testing](testing.md)                                                        |

The CLI loads the Pi runtime lazily, so local inspection commands do not start it. A command that mutates the vault either takes the workspace writer lock itself or asks the running gateway to perform the operation.

## Pi and Pi Durable

The direct dependencies are pinned to one Pi release, currently `1.11.0`:

| Package                           | What it provides in HermitCrab                                                                                                                      |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@earendil-works/pi-durable`      | Durable conversations, entries, submissions, tasks, documents, hooks, tool registration, `tool_search`, image fitting, SQLite and in-memory storage |
| `@earendil-works/pi-ai`           | Model registry, built-in provider catalog, credentials, authentication checks, streaming                                                            |
| `@earendil-works/pi-schema`       | JSON Schema validation for tool parameters and configured files                                                                                     |
| `@earendil-works/pi-tui`          | Terminal primitives: alternate screen, editor, scroll view, loader, fuzzy filter                                                                    |
| `@earendil-works/pi-coding-agent` | Message components and Markdown theme reused by the terminal client                                                                                 |
| `@earendil-works/pi-mcp`          | MCP client, transport and schema normalization                                                                                                      |
| `@earendil-works/chord`           | The object-runtime context used for background storage calls                                                                                        |

Pi Durable is the source of truth for conversation state. It owns admission of an input, the durable submission lifecycle, the transcript entries, the tool-task and generation-task retries, compaction, and the replay that finishes an interrupted turn after a restart. HermitCrab supplies the model registry, tool set, extensions, hooks, prompts and task definitions that Pi Durable runs.

## Runtime model

A workspace has at most one gateway process, enforced with an advisory `flock` on the workspace directory. Starting chat when no gateway is running spawns a detached gateway; the terminal then connects to it. The gateway:

- serves a newline-delimited JSON protocol on an owner-only Unix socket under the operational state directory;
- accepts turns and commands from the terminal, and inbound messages from Telegram and Nostr;
- runs one model job at a time through a serial queue, while status reads and inspection can use a separate reader;
- wakes for reminders, Sleep and deferred replies on a timer, and checks due work before each queued job;
- writes a delivery receipt for every outbound send.

The upstream runtime is **not** where identity or consent lives. Every runtime instance is created for one workspace and one identity; the model, surfaces and tools are derived before any request is built.

```mermaid
flowchart LR
  Terminal[Terminal client] -->|JSON lines| Socket[Gateway local socket]
  Remote[Telegram and Nostr adapters] --> Socket
  Socket --> Queue[Serial job queue]
  Queue --> Runtime[Pi Durable runtime]
  Runtime -->|prompt and tool results| Provider[Pi AI provider]
  Runtime <--> SQLite[(pi.sqlite)]
  Runtime <--> Vault[(Markdown vault)]
  Queue --> State[(Operational state)]
  State --> Socket
```

The diagram shows ownership, not every path: scheduled work re-enters the same queue, and completed replies are written back to the terminal cursor or the channel outbox.

## Conversation lifecycle

1. **Admission.** The gateway validates the route against the configured bindings, assigns a request key, writes a pending checkpoint, and queue-schedules the job. Once Pi Durable accepts the submission, the turn belongs to the runtime even if the client disconnects.
2. **Authorization.** Opening a turn checks the workspace identity, the model binding and, for channel input, the originating route and bound model. Hosted consent is checked again immediately before any provider request is sent.
3. **Prompt assembly.** HermitCrab builds a fixed section (baseline behavior, profile projection, owner guidance, enabled skills, workspace guidance) and a per-turn section (identity header, onboarding scaffold, bounded memory context, admission time). Pi Durable pins the sections, so a replay compares stable content and sends only changes.
4. **Model call.** Pi AI streams the request through the guarded transport. The guard rechecks consent, refuses a request that contains forgotten content, applies the configured output ceiling, and rejects redirects.
5. **Tool calls.** The model may call only the tools offered for that surface and identity. Each call is permission-checked, audited, executed with replay semantics declared by the tool, and returned as a Pi Durable tool result. A tool marked `replay: 'unsafe'` is not re-executed blindly after a restart.
6. **Settlement.** Pi Durable records the assistant entry and settles the submission. HermitCrab reads the settled turn, collects reminders, corrections and proposals, and decides the reply outcome.
7. **Delivery.** For the terminal the gateway queues a reply row and advances the durable cursor only when the client acknowledges it. For Telegram and Nostr the reply is sent through the adapter, written to a receipt, and retried only in the narrow confirmed-unsent cases.
8. **Continuity.** Transcripts stay in `system/hermitcrab/pi.sqlite`. A session reference combines the workspace ID, identity and conversation number. Compaction is Pi Durable's; HermitCrab hooks filter suppressed content from summaries and lowers compaction budgets for models with small context windows.
9. **Recovery.** On restart the gateway resumes an admitted turn from its original submission, reports an interrupted tool action instead of retrying it, and never resends a reply whose delivery is uncertain. The terminal points at the original session when a reply is ready or when recovery needs review.

## Tools

Tools are registered with Pi Durable's `defineTool` and installed through an extension. HermitCrab decides the list, not the model:

- **Core tools** are offered in the first request: capture, recall, correction, reminders, reminder listing, outstanding-work summary, lists, checklist reads and toggles, web search, record inspection and correction history. There are also profile, status and discovery tools.
- **Discoverable tools** are marked deferred. The model finds them with `tool_search`, which searches tool metadata. Discovery costs a round trip, which is why the everyday loop and verification reads stay core.
- **Surface differences** are deliberate: channel chats share the core set plus profile, status and discovery tools; scheduled actions receive only read-only inspection tools; file conversations receive only the read/retain/send subset.
- **Capabilities** are checked per call: `memory:read`, `memory:write`, `store:read`, `store:write`, `journal:append`, `web:read` and owner-only `admin`. A capability the identity does not have means the tool is absent, not merely refused.
- **Replay classes** tell Pi Durable whether a pending call may run again after a restart: reads and idempotent lookups are safe; writes and outbound sends are unsafe.
- **File tools** are scoped to the identity vault with per-identity path checks, symlink-safe directory traversal, size limits, and protected names such as profiles and guidance.
- **Chat tools** exclude Bash on every surface.
- **MCP tools** come from an allowlist in the identity's operational state. Each configured server must be a literal loopback HTTP endpoint with an explicit tool list; tool names are bound to the destination so a config change cannot redirect a pending call.
- **The subagent tool** creates a tool-free child conversation that receives only the delegated task, uses the parent's authorized model, and returns its answer to the parent. Background delegation becomes a scheduled action whose result returns on the originating route.

Extension points that are supported:

- **Local model providers** in the workspace's `models.json`, restricted to loopback OpenAI-compatible endpoints.
- **MCP servers** through the per-identity allowlist.
- **Skills** selected in `skills/enabled.json` and loaded from `skills/<name>/SKILL.md`.
- **The model registry** in `workspace.json` with per-model tuning.

HermitCrab does not support arbitrary plugins, runtime extension discovery or loading third-party code into the gateway. The Pi extensions used here are part of the application source.

## Models

Model integration has four parts:

1. **Catalog.** Pi AI's built-in providers and their model catalogs are registered at runtime. Local providers from `models.json` are registered only after their base URL passes the loopback check.
2. **Authentication.** Pi AI reports which auth methods a provider supports. Credentials are stored by HermitCrab's file-backed credential store in the identity's operational state, or supplied by environment variables for headless sign-in. A provider's credentials never grant consent to send conversation data.
3. **Binding.** The model reference is either a named registry entry or an inline provider/model pair. An identity selection wins over the workspace default; existing conversations keep the model they were created with, and a new conversation picks the effective default.
4. **Consent and transport.** Hosted models require an exact consent grant for the provider/model pair before a request may leave the machine. The guarded transport rechecks consent, refuses forgotten content, rejects cross-origin local requests, and applies an output ceiling. Reasoning effort and reply token limits are per provider/model tuning and apply to interactive turns.

Learning and scheduled jobs can be pinned to their own model. A pinned local job never falls back to a hosted provider when it fails.

## Persistent state

State is split into an editable vault, upstream conversation storage, and private operational files.

### Markdown vault

The vault is `identities/<identity>/` and is safe to open in Obsidian. It contains:

- `IDENTITY.md`, `USER.md` and `GUIDANCE.md` for personality, person facts and operational rules;
- `memory/{facts,decisions,goals,tasks,reflections}/` for memory records;
- `knowledge/`, `people/`, `lists/`, `projects/`, `reminders/`, `scratchpads/` for everyday stores;
- `journal/` and a generated `Index.md`;
- optional `skills/` for owner-selected skills.

A record is Markdown with YAML frontmatter. Its identity is the UUID in the frontmatter, not the filename; the filename is a human hint. Revisions, provenance and related links are stored with the record; the generated index can be rebuilt from the records. Never treat `Index.md` as a source of truth.

### Pi Durable database

`system/hermitcrab/pi.sqlite` holds conversations, entries, submissions, tasks and documents. Platform tables are prefixed per identity (`hc_<hash>_`), and reminder tasks use their own prefix in the same database, so identities never share a table namespace. Scheduled occurrences run on in-memory storage; background maintenance runtimes use their own prefixed Pi store and sessions, so they do not write a second transcript.

### Operational state

`system/hermitcrab/` also holds the private files:

| Path                                                | Contents                                                                   |
| --------------------------------------------------- | -------------------------------------------------------------------------- |
| `workspace-id`                                      | Binds the directory to the UUID in `workspace.json`                        |
| `<identity>/onboarding/`                            | Onboarding state and profile transitions                                   |
| `<identity>/memory/`                                | Record versions, the forgotten ledger, suppressed copies                   |
| `<identity>/corrections/`                           | Correction markers that need review                                        |
| `<identity>/sleep/`                                 | Sleep admissions, consumed markers and scan cursor                         |
| `<identity>/extraction/`, `reflection/`, `journal/` | Retained legacy background batches, replay markers and history (read-only) |
| `<identity>/gateway/`                               | Local socket, PID file, pending input, reply outbox, cursors and receipts  |
| `<identity>/receipts/`                              | Reminder occurrence receipts                                               |
| `<identity>/auth.json`                              | Provider credentials (owner-only)                                          |
| `<identity>/mcp.json`                               | MCP allowlist                                                              |
| `<identity>/history.json`                           | Exported transcript history cache                                          |
| `audit/audit.jsonl`                                 | Append-only audit trail                                                    |
| `approvals/`                                        | Single-use owner approval tokens                                           |

The assistant's Nostr key is deliberately outside the workspace by default. Workspace backups therefore do not contain it; back it up separately.

## Workspace and identity boundaries

A workspace is identified by `workspace.json` (schema version 2) and validated in full before any read or write. Validation checks the UUID, owner, identity slugs, model registry, tuning, hosted consent lists and time zone. An invalid edit leaves the previous file in place.

- The **owner identity** is named in `workspace.json`. Only the owner may administer the workspace, approve irreversible effects, configure the gateway or restore backups. The gateway refuses to start for a non-owner identity.
- **Identity roots are derived** from slugs, not configured paths. Another identity has no wider view than its own root; only the owner may reach the rest of the workspace, and outside it only under an approval.
- **Path zones** are `identity`, `workspace` and `outside`. Critical system paths are refused for everyone, approval or not.
- **Multi-identity support is application-level isolation**, not an OS sandbox. It is useful for separating contexts, not for mutually untrusting people on one account.

The workspace writer lock serializes mutations. Reads take no lock, so inspection works while the gateway runs; configuration edits take a short settings lock independently of the gateway's runtime lock.

## Memory and recall

Capture is deliberate. The `remember` tool saves model-composed durable prose bound to the actual originating turn as provenance. Explicit work items use `memory_save`; profile facts use the profile tool. Ordinary saves and edits accept paraphrases and summaries; the host validates structure, identity, consent, revision and suppression, not prose matching. A quoted-only message cannot authorize a write. After a turn reads untrusted content, composed prose saves and corrections remain available unless the payload copies retrieved text, while structural actions need a clean direct message.

Recall is local and lexical. A query is normalized into terms; a match in the title scores higher than a match in the body, results are capped and ordered, and each result carries the full saved body, revision and a short ranking excerpt. A correction replacing an exact paragraph or sentence inside a multi-fact record splices only that span and preserves every sibling, separator and source; a multi-sentence record refuses a one-sentence wholesale rewrite without `replace`. The prompt context is a bounded snapshot: active and paused reminders come before lower-priority excerpts, followed by a small number of relevant records and an outstanding-work summary, capped by a byte budget. Recall never reuses a snapshot across an await or a mutation.

Suppression is a ledger, not deletion from history. Forgetting a record writes a tombstone and a private copy, hides the record from reads and prompts, and blocks its content from background batches and provider requests. Restoring reverses the tombstone. Every read path, the model request guard and compaction share the same filter, so a forgotten detail does not leak through a summary. Purging is irreversible and requires an owner approval.

## Sleep learning pass

One background job, **Sleep**, runs from the gateway scheduler or from manual `hc tick`
when the gateway is stopped. It is off for fresh identities until `background.sleep`
selects a model. After 30 idle minutes it admits at most one request per identity per
local day, binding the route, prompt, evidence revisions and suppression state before
egress. One bounded response may propose grounded facts, reversible topic merges, one
behaviour lesson, profile promotion and a partial-day journal; the host validates every
citation, reuses existing onboarding/profile caps and review paths, and rechecks
authorization before each effect. Legacy extraction/reflection/journal patches remain
only as inert settings and retained state for rollback. Admissions, attempts, token
usage and outcomes live under `system/hermitcrab/<identity>/sleep/`; a provider failure,
timeout, interrupted send or invalid response saves nothing and is never retried
automatically. Detail lives in [advanced/memory-and-learning](../advanced/memory-and-learning.md).

## Scheduling and delivery

Reminders are Markdown records in the vault with schedule fields in frontmatter. The gateway turns each due occurrence into a Pi Durable task that sleeps until the due time. The task first claims the occurrence by writing a receipt, then either delivers the stored text or runs a scheduled action with its pinned model and sends the result to the originating chat. Receipts are the evidence of what happened; a queued receipt with no completion becomes `uncertain` rather than being retried blindly.

A scheduled action gets a restricted runtime with only read-only inspection tools and no filesystem, credentials, general networking or mutation tools. Delivery rechecks the route, the identity and suppression before sending. The gateway retries a reply only when it can prove nothing was sent (shutdown before the transport call, or a Telegram rate limit before acceptance); otherwise the next reply tells the user that delivery is uncertain.

## Channel adapters

Channels are configured in `gateway.json` as transports plus explicit owner bindings. Each binding names the channel, account, sender, chat and identity, and the gateway validates all of them before routing anything.

- **Telegram** uses the Bot API by long polling, verifies the bot identity with the configured numeric bot ID, persists a cursor, and reads the token from the private credential store unless `HERMITCRAB_TELEGRAM_TOKEN` overrides it. A second poller or an active webhook breaks the channel.
- **Nostr** uses NIP-17 private direct messages with NIP-44 encryption and NIP-59 gift wrap, advertising an inbox with kind 10050 lists. The assistant has a separate key; the user's private key is never stored by HermitCrab.
- **Inbound limits** are enforced before a download: one picture up to 5 MiB, or one UTF-8 text document up to 32 KiB. Albums, voice and other formats are not accepted. Outbound Markdown is capped at 256 KiB.

## Approvals, audit and security boundaries

The security model is layered, and the layers are deliberately separate:

- **Admission** decides whether a route may talk to the identity at all.
- **Consent** decides whether an exact hosted model may receive conversation data.
- **Capabilities** decide which tools exist for the identity.
- **Path zones** decide which files a tool may touch.
- **Approvals** authorize one exact irreversible effect, for one identity, once.
- **Transport guards** recheck consent and suppression immediately before egress.

Approvals cover `purge` and `import`. They are owner-only, bound to the exact arguments by digest, valid for one hour, and consumed by renaming the token before the effect runs, so a restart cannot replay one. The model cannot approve its own action; the owner issues the approval locally.

The audit trail records owner attempts, results, tool outcomes, channel delivery outcomes and web egress evidence. It stores metadata and digests, never message bodies, raw tool arguments or credentials. Rotation is bounded, and an unavailable audit trail blocks the mutation rather than losing the record. Debug logging adds the build stamp and timings, still without message content.

These are application boundaries. They do not replace OS account security, disk encryption, or protecting backups. See [privacy-and-security](../privacy-and-security.md) for the user-facing account of what stays local.

## Related

- [Development](development.md): checkout setup, build, debug and verify commands.
- [Testing](testing.md): how the scripted suite proves these boundaries.
- [Contributing](contributing.md): conventions and review expectations.
- [Reference: workspace layout](../reference/workspace-layout.md) for the exact file list.
- [Advanced: workspace](../advanced/workspace.md) for identity administration.
- [Operations: gateway](../operations/gateway.md) for lifecycle and single-writer rules.
