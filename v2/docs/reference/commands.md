# Command reference

This page lists every HermitCrab command, the arguments and flags it accepts, and what it changes. Use it when you need the exact spelling or want to know whether a command is safe to run while the gateway is working; newcomer walkthroughs live in the getting-started pages.

The `hc` command is the only interface described here. Every entry in these tables comes from the command's own help output (`hc <command> --help`) and its validation rules, so if the two disagree, run the help command again.

## How commands are formed

```text
hc [--workspace PATH] [--identity ID] COMMAND [args]
```

- `--workspace PATH` selects a workspace other than `~/.hermitcrab`. It must come before the command. An explicit directory must already exist, including for `setup` and `init`; only the default `~/.hermitcrab` is created for you. Create an explicit workspace yourself first with mode `0700`; the path must resolve to a real directory, not a symlink.
- `--identity ID` selects an identity other than `owner`. It must come before the command and the identity must exist and be active.
- `--json` switches scriptable output to JSON. It is recognised anywhere in the argument list, before or after the command, and is described per command below. A few commands print JSON by default and accept the flag only to compact it or leave it unchanged: `init`, `gateway status`, `gateway start`, `gateway stop`, `backup restore` and `approve`. Use `--` before literal free text that starts with `--json`, for example `hc save facts "My note" -- --json`; without the marker `--json` is parsed as the output flag and a missing operand is refused.
- `--help` or `-h` after a command prints that command's synopsis. `hc help` prints the grouped command list, and `hc help model add` is equivalent to `hc model add --help`. `hc login` is accepted as an alias for `hc provider login`.

```text
$ hc model add --help
Usage: hc [--workspace PATH] [--identity ID] model add NAME PROVIDER MODEL [--default]
  Register a short name for an exact model ID from provider models PROVIDER. --default selects it for new sessions. Hosted models also need provider login (or an environment credential) and config set hosted PROVIDER/MODEL.
```

### Output, exit codes and errors

- Normal output goes to standard output. Refusals and errors go to standard error, one sentence, and produce exit code `1`.
- A successful command exits `0`. `hc turn` and `hc session turn` exit `1` when the returned status is `unanswered` or `unresolved`, even though the command itself ran.
- `hc doctor` exits `1` when any check has status `fail` and `0` when checks are only `ok` or `warn`. Its `FAIL` lines name the reason; `--json` prints the same result as `{"ok":boolean,"checks":[...]}`.
- Unknown commands, missing arguments, malformed flags, invalid IDs and unknown identity or workspace paths are refused before any change. The same validation protects the workspace file: an update that would make it invalid is not written.
- Commands that accept an ID require a record UUID, not a filename. Record IDs are printed by `hc list`, `hc recall`, `hc save` and the assistant.

### Identifying the build

Run `hc --version` (or `hc version`) to print the installed build stamp. Add `--json` for `{version, build}` fields from the installed package. `dist/build.json` remains the underlying stamp file. Include that value when reporting a problem; do not paste credentials or workspace contents with it.

### Commands and the gateway

The gateway owns the workspace while it runs. Read-only commands work normally; changes that need the exclusive writer are refused with a message such as `workspace already has a writer`. If you see that refusal, run `hc gateway stop`, repeat the command, then `hc gateway start` when you are done with local administration. In practice:

| Situation | Commands |
| --- | --- |
| Work while the gateway runs | `status`, `doctor`, `model list/show/test`, `provider list`, `config show`, `channels status`, `channels npub`, `audit list`, `users list/status`, `profile show/review`, `onboarding status`, `session list/show/search/export/failure`, `reminder list/show/receipts`, `store list/show`, `journal list/show`, `show`, `recall`, `whats-left`, `memory archive`, `list`, `history`, `gateway status/receipts`, `chat` |
| Take a short settings lease and work while the gateway runs | `settings`, `model add/tune/remove/set-default`, `config set` |
| Need the gateway stopped | `setup`, `backup create`, `backup restore`, `archive export/import`, `purge`, `approve purge`/`approve import`, `tick`, `turn`, `resume`, `session turn/resume/reset/new`, and every other command that changes the vault |
| Routed through a running gateway | `forget`, `restore` — the CLI asks the local gateway to make the change instead of refusing |
| Starts or stops the gateway | `chat` (starts it), `gateway start` (detaches), `gateway`/`serve` (foreground), `gateway stop` |

> **Destructive or irreversible** operations include purging a record, importing an archive and restoring a backup. Review the destination and keep a separate backup before proceeding.

> **Owner only:** commands marked *owner* require the workspace owner identity. They refuse with `owner administration required` or `this operation requires the owner identity` when run under another identity. This includes channel setup, the gateway, backups, approvals, purges, archive import, audit reading, configuration changes, model changes, onboarding control and identity administration. Read-only commands in those areas, such as `users list` and `onboarding status`, are also owner-only.

## Talk

| Command | What it does | Gateway |
| --- | --- | --- |
| `setup [--nostr] [--telegram]` | First-run wizard: model choice, hosted-data consent, reminder time zone and optional channel binding. Reads standard input; accepts piped answers for scripted setup and cancels cleanly when input ends or `0` is chosen. | Stop it first |
| `settings` | Change the chat model, add a connection, sign in to a provider, or choose the Sleep model. Works while the gateway runs. | Runs alongside |
| `init [--empty]` | Create a workspace and the owner identity in an empty directory. `--empty` skips the starter memory folders and profile text; Sleep starts off in both forms. | Stop it first |
| `chat [SESSION_REF] [--model NAME]` | Start or resume terminal chat through the local gateway, starting the gateway if needed. With piped input it sends one turn and prints only the reply on stdout; reminders and slow-turn progress stay on stderr. | Starts it |
| `session list` | List conversations for this identity. | Read only |
| `session show REF` | Show one conversation's metadata and recent entries. | Read only |
| `session search TEXT` | Search stored conversation text. | Read only |
| `session export REF` | Export one conversation as JSON. | Read only |
| `session failure SUBMISSION_REF` | Show a redacted model-failure report for an unanswered submission after a restart. | Read only |
| `history` | Print the root conversation's stored entries as a JSON array. Scoped to this identity's conversations; it does not list other identities. | Read only |
| `session new [MODEL \| PROVIDER MODEL]` | Create a conversation, optionally bound to a named model or an explicit provider/model pair. | Stop it first |
| `session reset REF` | Reset a conversation while keeping its stored history. | Stop it first |
| `session turn REF PROVIDER MODEL REQUEST_ID PROMPT` | Run one debug turn inside an explicit conversation. | Stop it first |
| `session resume REF PROVIDER MODEL SUBMISSION_ID` | Resume an interrupted turn inside an explicit conversation. | Stop it first |
| `turn PROVIDER MODEL REQUEST_ID PROMPT` | Run one turn in the root conversation with an explicit provider/model pair, for scripted checks. | Stop it first |
| `resume PROVIDER MODEL SUBMISSION_ID` | Resume an interrupted root-conversation turn after a restart. | Stop it first |

Notes:

- `setup` and `init` create `workspace.json` and the owner identity. A non-empty directory is refused; use `--workspace PATH` to point at an empty directory and keep existing data untouched.
- The installer attaches the wizard to the controlling terminal when one is available; `hc setup` itself reads standard input, so it also accepts piped answers for scripted runs. `settings` uses the same components and has no arguments.
- `chat` with no model configured walks into setup instead of refusing, and continues into the first chat when run in a terminal.
- In terminal chat, Esc cancels a running turn, Ctrl+C stops and exits, Enter sends, and Alt+Enter, Ctrl+J or a trailing backslash inserts a newline. `/exit` restores the previous screen; the gateway keeps running for delivery and reconnects.
- A turn ref has the form `origin:identity:conversation`, where `origin` is the workspace UUID.

## Memory

| Command | What it does | Gateway |
| --- | --- | --- |
| `save CATEGORY TITLE BODY` | Save a record. Categories: `facts`, `decisions`, `goals`, `tasks`, `reflections`. Flags: `--due VALUE`, `--priority p1|p2|p3`, `--related ID` (repeatable), `--related-goal ID`. Source is recorded as a local owner entry. | Stop it first |
| `recall QUERY [CATEGORY]` | Rank and search saved memory records by words in the title or body. It does not search everyday stores (knowledge, people, lists, projects, reminders, scratchpads); use `hc store STORE list` for those. | Read only |
| `show ID` | Show one record's title, category, ID and body. `--json` adds the revision hash, frontmatter and provenance. | Read only |
| `revisions ID` | Inspect one record's current revision and ordered pre-images, including each version's revision, body, sources, timestamp and any stored edit reason, source reference, model and action. Works for memory records and the everyday stores. | Read only |
| `whats-left` | Show open tasks, active goals, checklists with remaining items, unticked project follow-ups and active reminders. | Read only |
| `index rebuild` | Regenerate `Index.md` for this identity. The index is derived, never authoritative. | Stop it first |
| `status ID VALUE` | Change a record's lifecycle status without editing its body. Tasks: `open`, `in_progress`, `done`, `deferred`, `cancelled`. Goals: `active`, `achieved`, `abandoned`. Decisions: `active`, `superseded`. | Stop it first |
| `correct ID REVISION BODY [--due VALUE] [--priority p1|p2|p3]` | Replace the Markdown body and, for tasks or goals, supplied scheduling metadata together. Take the revision hash from `show ID --json`; stale revisions, invalid dates and priorities other than `p1`, `p2` or `p3` are refused without writing anything. The correction keeps both the original and new sources. | Stop it first |
| `undo ID [VERSION]` | Restore an earlier revision for a memory record (including tasks) or an everyday store record such as a project or contact. `VERSION` numbers the saved snapshots in order, starting at `1` for the original content; omit it to restore the most recent earlier version. | Stop it first |
| `forget ID` | Suppress a record from recall, prompts and further learning. Local history and a recoverable copy remain. | Routed to gateway |
| `restore ID` | Bring back a forgotten record. | Routed to gateway |
| `memory review` | Inspect conflicting background proposals. | Read only |
| `memory archive` | Move finished tasks, achieved or abandoned goals and superseded decisions to `memory/archive/YYYY/<category>/`, keeping versions and freeing record capacity. | Routed to gateway |
| `list [CATEGORY]` | List saved records, optionally one category. | Read only |
| `list add REF ITEM`, `list show REF`, `list check REF ITEM`, `list uncheck REF ITEM`, `list remove REF ITEM`, `list undo REF [VERSION]` | Read or edit one checklist in the `lists` store, addressed by exact ID or by a unique title. `add` requires an existing checklist; create one with the assistant or `store lists save`. | Mutating operations need it stopped |
| `store STORE list` / `show ID` | Read the `knowledge`, `people`, `lists`, `projects`, `reminders` or `scratchpads` store. Corrected store records keep pre-images that `hc undo ID [VERSION]` and `hc revisions ID` expose. | Read only |
| `store STORE save TITLE BODY [--collection NAME]` | Create a record in that store. Knowledge collections: `articles`, `books`, `docs`, `notes` (default `notes`). | Stop it first |
| `store STORE remove ID` | Move a record to the local trash for this identity. | Stop it first |
| `ingest URL` | Fetch a readable public URL and keep its title, text and source in `knowledge/articles`. Stores at most 32,768 characters of extracted text (the record body limit). Repeating the same URL is unchanged; changed content updates the record. | Stop it first |
| `journal list` / `show [YYYY-MM-DD]` | List journal days or print one day's journal. Defaults to today in the identity's time zone. | Read only |
| `journal append TEXT` | Append one entry to today's journal in the identity's time zone. Entries are append-only. | Stop it first |
| `backup create PATH [--encrypt]` | Copy the whole workspace to a private operational clone, or a passphrase-protected archive with `--encrypt`. The destination must be outside the workspace and empty. | Stop it first |
| `backup restore PATH` | Restore a clone or encrypted archive into an empty directory. Prints JSON in both modes. | Stop it first |
| `reminder add at TIMESTAMP TITLE BODY` | One-time reminder. `TIMESTAMP` is ISO time; a UTC time ends in `Z`. | Stop it first |
| `reminder add every SECONDS TITLE BODY` | Fixed-interval reminder, 1 to 31536000 seconds. | Stop it first |
| `reminder add before EVENT_AT MINUTES TITLE BODY` | Lead-time reminder before an event time. | Stop it first |
| `reminder add calendar HH:MM daily\|weekdays\|mon,wed,... TITLE BODY` | Recurring reminder at a local time in the identity's time zone. | Stop it first |
| `reminder list` / `show ID` / `receipts` | Inspect schedules and delivery outcomes. A delivered receipt means the transport accepted the message, not that anyone read it. | Read only |
| `reminder pause ID` / `resume ID` / `cancel ID` | Change one reminder. Cancellation ends it; an elapsed paused one-time reminder cannot resume. | Stop it first |

`forget` is suppression, not secure erasure. It hides the record from recall, prompts and learning but leaves earlier messages, transcripts and backups in place; `restore` reverses it. The full behaviour of each command is described in the memory user guide and its implementation page.

## Operate

| Command | What it does | Gateway |
| --- | --- | --- |
| `--version` / `version` | Print the installed build stamp; `--json` returns `{version, build}` without reading workspace state. | Read only |
| `status [ID VALUE]` | With no arguments, print the runtime diagnostic report (workspace, model, Sleep destination, last Sleep diagnosis and next eligibility, sessions, reminders, gateway, channel receipts). With two arguments, update one record's lifecycle status, like `status ID VALUE` above. | Read only / stop for the mutation |
| `doctor` | Run actionable checks for workspace validity, owner, model, provider auth, hosted consent, identity state, gateway configuration, local socket, queued sends, session database, audit trail and vault tidiness. It never sends a model request and prints no secrets. | Read only |
| `model list` | List named models with provider, model ID, default, selection and supported-release flags. | Read only |
| `model show NAME` | Show a model and its tuning overrides. | Read only |
| `model add NAME PROVIDER MODEL [--default]` | Register a short name for an exact catalog model. `--default` also makes it the workspace default. | Runs alongside |
| `model tune NAME reasoning-effort\|output-tokens VALUE\|--clear` | Set a supported reasoning level or the per-request reply token ceiling; `--clear` restores the default (low when supported, otherwise off). Applies to the next interactive turn. | Runs alongside |
| `model remove NAME` | Remove a name that no identity, default or Sleep setting uses. | Runs alongside |
| `model set-default NAME\|--clear` | Set or clear the workspace default for new sessions. An identity override wins and existing sessions keep their model. | Runs alongside |
| `model test NAME` | Check configuration and credential presence without sending a model request. It does not prove a provider will accept a live turn. Live probes require explicit owner permission. | Read only |
| `provider list` | List catalog providers, readiness, OAuth support, model counts and endpoints. | Read only |
| `provider models PROVIDER` | List the full provider catalog with exact model IDs, limits and a highlight for the beta test models; catalog search remains available in setup. | Read only |
| `provider login PROVIDER [--oauth\|--api-key]` | Sign in or store an API key for this identity. Headless `--api-key` reads `HERMITCRAB_<PROVIDER>_API_KEY` or one key line on stdin. Sign-in does not select a model or grant data consent. | Runs alongside; restart afterwards recommended |
| `provider logout PROVIDER` | Remove stored credentials for this identity. | Runs alongside; restart afterwards recommended |
| `config show` | Print the effective workspace and identity configuration, paths included. | Read only |
| `config set KEY VALUE [--yes]` | Change one supported setting. Keys are documented in the configuration reference; the same command validates the whole file before writing. Hosted `background.sleep` targets prompt with the separate Sleep disclosure in an interactive terminal; headless runs require `--yes`, which prints the disclosure and proceeds. | Runs alongside |
| `channels status` | Show local socket presence, remote transports, bindings, providers and receipt count. | Read only |
| `channels npub` | Print the assistant `npub`; with `--json`, `{"npub":"npub1..."}`. Refuses until Nostr is configured. | Read only |
| `audit list [--limit N]` | Print recent audit rows. `N` is 1 to 1000; default 50. | Read only |
| `users list` / `status SLUG` | List identities or show one identity's state. | Read only |
| `users add SLUG` | Create an isolated identity with profile files and an onboarding state. Hosted access stays disabled. | Stop it first |
| `users suspend\|resume\|archive\|restore SLUG` | Change an identity's availability. The owner identity cannot be suspended or archived, and no user data is deleted. | Stop it first |
| `users model SLUG NAME\|--clear` | Set or clear an identity's model override for new sessions. | Stop it first |
| `users hosted SLUG MODEL\|off` | Grant or revoke hosted consent for one identity and model. | Stop it first |
| `profile show [TARGET]` / `review [TARGET]` | Show a profile file or review learned items with their source records. `TARGET` is `USER.md` (default for show) or `IDENTITY.md`. | Read only |
| `profile name NAME [STYLE]` | Set the assistant's name and optional style. | Stop it first |
| `profile correct TARGET ID REVISION BULLET` | Replace one learned profile item. | Stop it first |
| `profile reject\|forget\|restore TARGET ID REVISION` | Reject, forget or restore one learned profile item. Rejection also suppresses its source memory. | Stop it first |
| `onboarding status` | Show turns and distinct conversations since onboarding began or resumed. Legacy extraction counters do not track Sleep or profile writes. Check `hc profile review` for sourced entries. | Read only |
| `onboarding pause\|resume\|complete\|reset` | Control onboarding without deleting profile or memory data. | Stop it first |

`config show --json` prints the same report as JSON. `doctor --json` prints `{"ok":boolean,"checks":[...]}`. `model list --json`, `provider list --json`, `channels status --json` and `audit list --json` print arrays.

You can sign in or out while the gateway is running; the new credential is used for later requests. Restart the gateway afterwards if you want the change to take effect predictably.

Example diagnostic output on a fresh workspace:

```text
$ hc status
Workspace  0c083692-5d97-4c12-956b-a3e96c8f8e18 (active)
Identity   owner (owner)
Root       <workspace>
Model      -  [none]
Memory     chat: on (facts, profiles, recall)
Sleep      no default model; no attempts yet; pending evidence 0 turns/0 notes/0 pairs; next eligible 2026-01-01T00:00:00.000Z (no-model)
Sessions   none
Reminders  0 active
Gateway    local terminal only; socket absent
Channel receipts 0
```

HermitCrab does not keep an aggregate spend or token report. `hc status --json` includes the last Sleep admission's `reason`, `model`, `usage`, `applied` changes, `pendingEvidence` and `nextEligibility` under `sleep`, while `background` remains the destination string; the human report adds one `Sleep` line. Your provider's own dashboard is the authority for usage and charges. The debug `hc turn ...` command reports usage for that one turn and requires the gateway stopped; it is not a spend report.

## Runtime

| Command | What it does | Gateway |
| --- | --- | --- |
| `gateway` or `serve` | Run the gateway in the foreground with signals handled: SIGINT/SIGTERM stop it once, a second signal exits. Prints connection lines to standard error. | Starts it |
| `gateway start` | Start the gateway detached and print `{"running":true,...}` JSON, plus `nostrPubkey` when Nostr is configured. | Starts it |
| `gateway status` | Print JSON with `running`, `socket` and `pid` fields. Always JSON. | Read only |
| `gateway stop` | Ask the running gateway to stop, wait up to ten seconds for the socket to disappear and print `{"status":"stopped","pid":N}`. | Stops it |
| `gateway receipts` | Print channel delivery receipts as a JSON array. `queued` entries are reported as `uncertain`. | Read only |
| `tick` | Process due reminders and one Sleep pass when idle and within the identity's local-day budget, then exit. | Stop it first |
| `archive export PATH` | Write one identity-scoped JSON bundle: memory records with their suppression state and stored revisions, the everyday stores and journal, and Pi session history. Refuses while a turn is pending and writes the bundle with owner-only permissions. | Stop it first |
| `archive import PATH [APPROVAL]` | Merge one identity's bundle from a different workspace. Refuses a different identity, overlapping session origins, or conflicting records and suppression state; replaces the destination only when it is empty. In a non-empty destination only additions are accepted, and those need a single-use owner approval. | Stop it first |
| `approve purge` or `approve import` | Mint a single-use owner approval for the exact operation. For import, supply the bundle path. | Stop the gateway first. |
| `purge CATEGORY_OR_STORE ID APPROVAL` | Permanently remove one record after a matching purge approval. This is not recoverable from the trash and is owner-only. | Stop it first |

Approvals expire after one hour and are bound to the workspace, identity, action and exact arguments. Never copy an approval token between workspaces or reuse it; it is single-use by design. The permission model is described in the permissions reference.

An archive is one JSON file scoped to a single identity, not a directory and not a whole-workspace backup. Export it to a path outside the workspace. Import it only into a workspace with the same identity: the bundle must come from a different workspace, and the import refuses session origins that already exist in the destination. In an empty destination the identity's records are replaced by the bundle. In a non-empty destination, identical content is unchanged, new files are additions, and any difference in a record or its suppression state is a conflict that leaves the destination untouched. Additions need an owner approval: run `hc approve import PATH`, then repeat `hc archive import PATH TOKEN`.

> **Public beta:** use the pinned Linux release installer or manual checksum-verified download for installation, and follow the channel setup pages rather than inventing download or bot steps.

## Interactive terminal commands

These are typed inside `hc chat`, not after `hc`. A line starting with `/` is treated as a command; anything else is sent as a message.

| Command | What it does |
| --- | --- |
| `/help` | Print the in-chat command list. |
| `/new [MODEL]` | Start a fresh conversation, optionally with a named model. History is kept. |
| `/model MODEL` | Move this chat to a fresh conversation bound to another named model. |
| `/resume` | Retry the last turn through the gateway's resume path. |
| `/name NAME [\| STYLE]` | Set the assistant's name and optional style. |
| `/profile show [TARGET]` | Show the profile target's revision, learned items and forgotten items as JSON. |
| `/profile correct TARGET ID REVISION BULLET` | Correct one learned profile item. |
| `/profile reject\|forget\|restore TARGET ID REVISION` | Reject, forget or restore one learned profile item. |
| `/confirm TOKEN` | Approve the proposal shown in this chat. For a memory, check the exact fact first. |
| `/undo` | Restore the last confirmed forget within five minutes, before opening another conversation or restarting the gateway. For later recovery use `hc restore ID`. |
| `/status` | Reprint the model and gateway status line. |
| `/exit` (also `/quit`) | Leave chat and restore the previous screen. The gateway keeps running. |

Esc during a turn cancels it; Ctrl+C during a turn stops it, and Ctrl+C while idle exits. Messages typed while a turn runs are queued, and Esc clears the queue.

## Channel chat commands

These are typed in the bound Telegram or Nostr private chat. Reply quoting and file uploads disable command handling for that message, so send commands as plain new messages.

| Command | What it does |
| --- | --- |
| `/start` | Confirm the route and show a short connection guide plus the command list. |
| `/help` | Show the available chat commands. |
| `/memory [PHRASE]` | List up to five saved facts with a source hint; a phrase narrows the list. |
| `/review [N]` | Preview pending memory suggestion N (1–100) and its exact decision commands. |
| `/review N 1\|2\|3` | Replace, keep both or dismiss the previewed suggestion; N must match the preview. |
| `/forget PHRASE` | Review a single matching fact and print a `/confirm` command valid for five minutes. |
| `/confirm CODE` | Execute a reviewed forget action, a model-requested memory-forget proposal or a pending task-link proposal. The token is single-use and bound to this chat for five minutes. An edited fact or changed task needs a fresh preview. |
| `/cancel` | Cancel a pending memory action, memory-forget proposal, review preview or task-link proposal. |
| `/undo` | Restore a fact within five minutes of confirming a forget in this chat. Do this before starting another chat or restarting the gateway. |
| `/new` | Start a fresh conversation and keep history. |
| `/model [NAME]` | List named models or move this chat to a fresh conversation on another model. Selection requires the owner identity. |

Memory actions expire after five minutes, and an intervening restart, new conversation or new forget request clears the pending action. Quotes and file messages never authorise a memory change.

## Keeping this reference accurate

The command list, synopsis lines and defaults in this page mirror the CLI help in `src/cli.ts` and the validation in `src/operator.ts`, `src/models.ts`, `src/workspace.ts` and `src/approvals.ts`. There is no generated document: when a command, flag or default changes, update this table in the same change that updates the CLI help. Treat `hc --help` and `hc <command> --help` as the user-facing source of truth, and this page as the explained version.

## Related

- [Configuration reference](configuration.md) — every config key, file and default.
- [Environment variables](environment-variables.md) — supported variables and when they override stored credentials.
- [Tools reference](tools.md) — what the assistant can do in a turn.
- [Workspace layout](workspace-layout.md) — what each command reads or writes on disk.
- [Permissions](permissions.md) — approvals, path zones and channel authorization.
- [Gateway runbook](../operations/gateway.md) — lifecycle and recovery in practice.
