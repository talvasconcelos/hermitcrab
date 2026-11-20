# HermitCrab v2 — owner CLI and gateway

Standalone TypeScript preview for Linux, Node **22.19.0+**, and util-linux `flock` on a local filesystem. Pi Durable and its directly used companions are pinned to **1.5.2**. There is no Python runtime dependency and no default workspace. Keep a dedicated v2 evaluation workspace, separate from existing HermitCrab or Pi data. The CLI trusts its local operator; its identity namespaces are not production multi-user or OS isolation. See the [security requirements](../SECURITY.md#v2-port-security-requirements).

## Start and keep a local evaluation workspace

Run from `v2/` on a host with [the supported Ollama model](#local-ollama-smoke) already available. `init` runs once and requires an empty directory. Keep the same private workspace path, identity, provider and model on subsequent invocations.

```sh
npm ci
npm run build
workspace="$HOME/hermitcrab-v2-eval"
mkdir -m 700 "$workspace"             # once; choose a new path
hc() { node --disable-warning=ExperimentalWarning dist/cli.js --workspace "$workspace" --identity owner "$@"; }
hc init                               # once
```

In `$workspace/workspace.json`, add this property under `identities.owner` (keep `active` and `hosted`):

```json
"model": {
  "provider": "ollama",
  "modelId": "lfm3:1.7b"
}
```

Run `hc chat`. Enter one message per line; type `/exit` or press Ctrl-D to close. Run `hc chat` again to continue the same Pi session. If a turn was interrupted, the reopened chat asks for `/resume` before accepting new messages. The CLI holds the workspace lock while chat is open.

Use `hc session new` and then `hc chat REF` for a separate session. The configured model applies to new sessions only; existing sessions and pending turns keep their original Pi model binding. Hosted models still require explicit opt-in and credentials. `hc session list` and `hc session search TEXT` work after exit.

Add owner-editable Markdown records under `identities/owner/memory/<category>/` using the format below. Chat can inspect or correct a record by ID, save a new one, recall by query, write to the everyday stores, and append to the journal.

Every owner mutation and model tool call is recorded in `system/hermitcrab-v2/audit/audit.jsonl` (mode 0600): one JSON row per event with a UTC timestamp, event name, identity, tool or command, record ID and digests. It never contains fact bodies, titles, prompts, tool arguments, revisions or credentials, so it is safe to share when reporting a problem. Model calls write `tool.attempt`/`tool.result`; owner commands write `owner.attempt`/`owner.result`, and a refusal writes `owner.refused` with its reason. Each mutation is recorded before it runs: if the trail cannot be written, the operation is refused instead of proceeding unrecorded. The file rotates at 256 KiB into `audit/archive/` and keeps the five newest archives. Read or copy it while no CLI process holds the workspace; do not edit it in place.

Run `npm run format` from `v2/` to format source, test code, and package docs/config. Use `npm run format:check` to check without writing. Exact-byte test fixtures are excluded.

## Records, stores and approvals

Memory categories are `facts`, `decisions`, `goals`, `tasks` and `reflections`. Each identity also keeps the everyday stores `knowledge`, `people`, `lists`, `projects`, `reminders` and `scratchpads` as separate Markdown directories, plus the append-only `journal/<YYYY-MM-DD>.md`. All of them use the same record format: a UUID in frontmatter is record identity and the filename is only a readable hint. Memory categories keep one version and suppression space per identity rather than per directory; the everyday stores keep records and move removals to trash, without snapshots.

```sh
hc save facts 'Deployment rule' 'Deploy on Fridays only after review.'
hc recall 'deployment rule'            # or: hc recall QUERY facts
hc store knowledge save 'Runbook' 'Drain the queue before the swap.'
hc store knowledge list
hc store knowledge show ID
hc store people remove ID              # moves the record to operational trash
hc journal append 'Reviewed the runbook.'
hc journal list ; hc journal show YYYY-MM-DD
```

- **Save is idempotent.** An exact repeat of the same title, body and source returns the stored record with no write and no snapshot. A confirmed match from a second source attaches that source once, with one snapshot. A shared title with different content returns `status: "review"` with the candidates and writes nothing; distinct claims need their own title. Content that was forgotten is refused.
- **Recall is a bounded deterministic scan** over the identity's own records with suppression applied. There is no index to rebuild and no cross-identity read. A record saved in one session is recallable in the next.
- **Deletion is reversible.** Everyday-store removals move the file to `system/hermitcrab-v2/trash/<identity>/`; memory uses `forget`/`restore`. Only `purge`, which also deletes snapshots, is irreversible.
- **Approvals gate the irreversible.** `hc approve purge CATEGORY ID` prints a single-use, expiring token bound to the workspace, identity, action and target; `hc purge CATEGORY ID TOKEN` spends it. A stale, retargeted, expired or already-used token is refused before anything is deleted. An `archive import` that would add records to a non-empty destination needs `hc approve import BUNDLE` and the same token argument.
- **Owner confinement.** Only the identity named by `owner` in `workspace.json` may approve, purge, or reach outside its identity root; a non-owner identity has no approval path. Critical system paths are refused for everyone. The model's tools never include delete, purge or execution: destructive changes are owner CLI actions only. `init` records the creating identity as `owner`; a workspace without that key grants these to no identity.

## Assistant capability contract

This is a single-owner development runtime. “Supported” below means a scoped implementation and deterministic scenario exist; live model quality and live Telegram/Nostr acceptance remain separate gates.

| Daily outcome                                                       | Status                                    | Chat path and remaining gap                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Capture, retrieve and correct personal information                  | Supported                                 | `memory_save`, `memory_recall`, `memory_inspect`, `memory_correct`; query recall is bounded. Forget/restore remain owner CLI pending scoped M7 controls.                                                                                                    |
| Capture and complete a commitment                                   | Supported                                 | Save a task, inspect outstanding tasks/goals with `whats_left`, complete or `cancelled` it with `record_status`; cancellation keeps the record readable and is undone by an ordinary status change.                                                         |
| Create and inspect an executable reminder                           | Supported                                 | `reminder_create`, `reminder_list`, `reminder_change` (pause/resume/cancel) and `reminder_reschedule` work in chat. A queued or uncertain delivery must be inspected before rescheduling; an uncertain one is never resent.                                 |
| Update checklists and undo a mistaken tick                          | Supported                                 | `store_save`, `list_items`, add/check/uncheck/remove, and `store_correct` for a reviewed body edit; full undo after removal is owner CLI.                                                                                                                   |
| Maintain project context and follow-ups                             | Supported                                 | Project records, `store_correct` body edits and `follow_ups` for unticked project items work in chat; removals stay owner CLI.                                                                                                                              |
| Answer all outstanding work accurately                              | Supported                                 | Chat `whats_left` and owner `whats-left` list every open/in-progress task and active goal; `done`, `deferred` and `cancelled` work is excluded but kept readable. Reminders and checklist items are separate views.                                         |
| Continue earlier conversation and explain remembered sources        | Partial                                   | Continuing a Pi conversation works; saves cite the user entry and `source_inspect` resolves that exact admitted entry for one visible memory record after restart or archive import. Transcript search and source lookup for other stores remain owner CLI. |
| Distinguish notes from executable schedules                         | Supported at storage boundary             | `store_save` in reminders creates an inert note; only validated `reminder_create` enables scheduling. A successful save is not evidence of delivery.                                                                                                        |
| Learn preferences silently, name the assistant and fade scaffolding | Implemented; recorded model verified      | Fresh identities learn from bounded settled chat after replies. Explicit naming, learned-profile inspection/correction, deterministic fade, and a reminder priority check are available.                                                                    |
| Proactive briefing, calendar cron, background journal synthesis     | Deferred                                  | Existing at/every reminders only; heartbeat is local status, reflection writes records, extraction quotes evidence. These do not establish Python proactive parity.                                                                                         |
| General shell, automatic skills/extensions, broad MCP, NIP-04       | Dropped from this port                    | No general execution or administrative chat capability. Nostr uses NIP-17 text DMs.                                                                                                                                                                         |
| Web/search, URL ingestion, media, subagents, reports                | Deferred outside current release contract | Unsupported; do not describe these actions as completed.                                                                                                                                                                                                    |
| Managed users with deployment isolation                             | Deferred, M9                              | Identity scopes are application boundaries, not a secure hosted multi-user product.                                                                                                                                                                         |

M7's deterministic gate is `test/m7.test.mjs`, alongside the daily-store and reminder regressions. Verified provider requests and on-disk state do not establish real-model usability. Tests for existing paths: `m2.test.mjs`, `m3-stores.test.mjs`, `m4-e2e.test.mjs`, `m5.test.mjs`, `m6-admission.test.mjs` and the M6.5 regressions. Model behavior, live channels, clean installation and full operational backup/restore still need release evidence.

## Checklists and record status

A list is an ordinary record in the `lists` store whose body holds Markdown task-list lines. Items are `- [ ] text` or `- [x] text` outside fenced code blocks; every other byte of the body is left alone, so prose, headings and hand edits survive. Within one list an item is identified by its normalized text (case, Unicode form and punctuation folded, whitespace collapsed) and matched like the Python line: an exact match wins, a substring match is accepted only when it identifies one item, and an ambiguous or missing match refuses without writing. A duplicate item text is skipped instead of added twice.

```sh
hc list add Groceries milk          # append one unticked item; a duplicate is a no-op
hc list show Groceries              # by unique title or exact ID
hc list check Groceries milk        # also: uncheck, remove
hc list undo Groceries              # restore the previous pre-image
hc store lists list                 # remaining and completed counts per list
hc whats-left                       # open and in-progress tasks plus active goals
```

Every checklist body edit first writes the displaced bytes to `lists/versions/<id>/<12-digit>.md`, so a toggle is reviewable and reversible with `list undo REF [VERSION]`; a refused or no-op edit writes no pre-image. Records are addressed by ID or unique title, never by a path, and a non-owner identity cannot see another identity's lists.

Tasks, goals and decisions carry a frontmatter `status`. Values follow the Python line plus an explicit cancellation: tasks `open`, `in_progress`, `done`, `deferred`, `cancelled`; goals `active`, `achieved`, `abandoned`; decisions `active`, `superseded`. `cancelled` is a status, not a trash directory: the record stays readable and recallable, and an ordinary status change back to `open` reopens it. A task with no status reads as `open`. `status ID VALUE` is a frontmatter-only edit: body bytes, line endings and unknown fields are preserved, and a memory record keeps its ordinary pre-image and undo. Chat `whats_left` uses the same complete task/goal selection, reports its scope explicitly, and excludes suppressed records within the authenticated identity; reminders and checklist items are separate views. Use `memory_inspect` for details. Status never moves or deletes a record, so completed, deferred and cancelled tasks stay readable and recallable by explicit query; `whats-left` counts only open/in-progress tasks and active goals, so those terminal statuses are excluded there but not lost. An unknown value, or a status on a category without a lifecycle (`facts`, `reflections`, everyday stores), is refused and changes nothing.

In chat the model gets `list_items` (read) plus `list_add`, `list_check`, `list_uncheck`, `list_remove` and `record_status`. All of them take a list reference or record ID, never a path, and every refusal is audited. An interrupted `list_remove` is not replayed automatically: inspect the list before trying again.

## Local reminders and background work

Chat can create scheduled reminders with `reminder_create`, inspect all or an exact ID with `reminder_list`, and pause/resume/cancel an exact ID with `reminder_change`. These tools use the authenticated identity and preserve existing schedule and receipt rules. Cancel ends the reminder; an elapsed paused one-time reminder must be replaced explicitly. Inert reminder-store notes remain inert. Rescheduling is not implemented; uncertain delivery is never automatically resent.

```sh
node dist/cli.js --workspace "$workspace" --identity alpha reminder add at 2027-01-15T09:00:00Z "Review" "Review the release notes."
node dist/cli.js --workspace "$workspace" --identity alpha reminder add every 3600 "Check" "Check the release board."
node dist/cli.js --workspace "$workspace" --identity alpha tick
node dist/cli.js --workspace "$workspace" --identity alpha reminder receipts
```

`at` runs once. A timestamp ending in `Z` is UTC; a timestamp without `Z` uses `identities.<id>.timezone` in `workspace.json` (IANA name, default `UTC`). Nonexistent or ambiguous local times are refused; specify UTC to disambiguate. `every` uses elapsed seconds, not local calendar time. Calendar cron is deferred. Use `reminder list`, `show ID`, `pause ID`, `resume ID`, or `cancel ID`. A one-time reminder that elapsed while paused has to be recreated. Old `store reminders` notes are inert. Chat can create reminders with `reminder_create`. Chat `reminder_reschedule` replaces an active or paused reminder's schedule; it is refused while a delivery is queued or uncertain, so inspect receipts first, and it never resends an uncertain occurrence.

Use `serve` to run reminders and background jobs continuously, or invoke `tick` again at or after `next_wake_at` for local reminders. A late wake coalesces recurring occurrences and records the number skipped. CLI and local-chat reminders get local receipts; a reminder created in a channel is pinned to that chat and uses `serve` for delivery. A local `tick` lists channel reminder IDs under `channel_reminders` and still runs local reminders and maintenance. A removed route fails closed and records `reminder.failed` in the audit; the occurrence is not retried. A channel `delivered` receipt means Telegram or at least one configured Nostr relay acknowledged the send, not that somebody read it. An `uncertain` occurrence is never resent; check the destination, then use `reminder receipts` and `reminder show ID` to reconcile. Recreate a missing one-time reminder in the intended chat (or use `reminder add` for a local one); a recurring reminder continues at its next interval. Do not treat a portable archive as a backup of pending tasks or receipts.

Extraction, reflection, and heartbeat are off by default. To opt in, add `"background": { "extraction": true, "reflection": true, "heartbeat": true }` under the selected identity; omit or set any flag to `false` to disable it. Model jobs use the identity's configured `model`. If you choose a hosted model, opt-in inputs go to that provider only when the identity also has hosted consent. Extraction scans at most 100 submissions per tick using a persisted Pi cursor and proposes at most 12 eligible settled user entries. Processed-source markers prevent replay. Finalized batch evidence moves to a history directory in groups of at most 100; a large older ledger reports `draining` until caught up. It saves only verbatim claims the model selects. It does not edit history. Reflection can save one record per UTC day. Both filter known forgotten content before model calls and writes. Heartbeat writes a local status note at most hourly and never runs a turn. It does not evaluate HEARTBEAT.md, synthesize a journal or initiate assistant work. A known optional model-selection failure is audited as `background.failed` without stopping gateway chat/reminders; authorization, filesystem and unexpected integrity errors stop for inspection. Turn results and reminder receipts are local to their identity; this is not OS isolation.

## Personalization

A fresh `init` enables silent learning. An existing workspace with no onboarding state is off (except for a legacy `.onboarding_mode` flag). Use the owner CLI `onboarding status|pause|resume|complete|reset`. Resume/reset restart the fade counters, not the profiles. Invalid state requires explicit reset. No learning analysis, confirmation step, or completion notice appears in chat.

- Send `/name Pebble` or `/name Pebble | Concise and practical` to name or rename the assistant. Without a name the assistant is HermitCrab. Naming works when learning is off.
- Ask what it learned to inspect the managed bullets. In chat, edits use `/profile` followed by JSON containing `target`, `action`, `id` and `revision` from inspection, plus `bullet` for `correct`. The actions are `correct`, `reject`, `forget` and `restore`. The current admitted user message must match the write; model output and profile text cannot authorize it.
- `USER.md` and `IDENTITY.md` are editable text within the identity root. `SOUL.md` is never used in the prompt. Learned bullets, profile revisions, snapshots, suppression state and rotating audit are local. Snapshots, backups and transcripts can still contain removed content; forget is not secure erasure. If a profile has an `.unresolved` marker under `onboarding/`, inspect the profile and its snapshots before clearing the marker. Native archives do not carry profile or onboarding files.
- Learning may make one extra request every three newly answered turns, only after the reply, using the same model and hosted-consent checks. It sends up to 12 settled text messages and 3,000 characters from the current conversation. Due reminders are processed first and imminent reminders cause learning to skip. No new proactive briefing, notification schedule or quiet-hours feature is enabled. The local CLI records local reminder receipts; channel delivery still requires `serve`.

## Telegram and Nostr gateway

Configure the workspace's owner and default model as above. Create a private `gateway.json` in the workspace. Omit either transport if you do not use it. Replace the example IDs and keys:

```json
{
  "telegram": { "botId": "123456789", "replyToMessage": true },
  "nostr": {
    "pubkey": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "relays": ["wss://relay.example/"]
  },
  "bindings": [
    {
      "channel": "telegram",
      "account": "123456789",
      "sender": "987654321",
      "chat": "987654321",
      "identity": "alpha"
    },
    {
      "channel": "nostr",
      "account": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "sender": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "chat": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "identity": "alpha"
    }
  ]
}
```

- **Telegram:** Supply `HERMITCRAB_TELEGRAM_TOKEN` in the service environment, not in the workspace. `botId` is the numeric prefix of the token; `sender` and `chat` are the owner's numeric Telegram user ID (as strings). Usernames, bots, groups, and unbound DMs are not admitted. Stop the previous poller and remove any webhook before reusing the bot. Telegram can read bot messages.
- **Nostr:** Set `HERMITCRAB_NOSTR_KEY_FILE` to an absolute path **outside** the workspace. It must be owned by the service user with mode 0600; it accepts an `nsec` or lowercase hex secret. `pubkey`, `account`, `sender`, and `chat` are public keys in lowercase hex. NIP-17 encrypted DMs only; no NIP-04. Use relays you trust that carry kind 1059 and publish kind 10050. The gateway advertises its inbox and only contacts the configured `wss:` relays, even if a contact advertises other URLs. Include at least one inbox relay used by the recipient. Relays can see envelope metadata.
- Start with `hc serve` (`hc gateway` is an alias); on Linux, see [the systemd user service template](deploy/hermitcrab-v2.service). One process owns the workspace at a time. Stop the gateway to use the local administration CLI, then restart it. A service restart is required for changes to transport settings or credentials. Removing a binding prevents new turns and sends with it. The first SIGINT/SIGTERM starts graceful shutdown; a second forces exit.
- Each bound chat has its own durable Pi conversation; `/new` starts fresh without deleting old history. Ask for reminders in the chat where you want them delivered. This is a text-only, single-owner gateway: no downloads, voice transcription, groups, proxy, or remote administration. Hosted models receive prompt context only under the existing workspace consent rules.
- Restart resumes a pinned inbound request. An outgoing reply may have reached the destination before an acknowledgement was recorded; check `hc gateway receipts` (with the service stopped) and check the chat before trying again. Delivery that might have happened is never auto-resent. Receipts contain metadata, not message bodies.
- NIP-17 catch-up starts at the first listener run and covers up to seven days, paging busy relay queries by time. It needs relay retention and an accurate system clock. The gateway keeps a live WebSocket subscription to each configured relay and runs catch-up only when connecting or reconnecting. NIP-01 has no continuation within one second; the gateway requests the whole second and warns if the relay may still have truncated it. Queries include an extra two days for deliberately backdated wraps; the decrypted rumor sets freshness and its ID deduplicates multiple wraps. Telegram catch-up is limited by Telegram's update retention.
- Do not run v1 and v2 with the same bot or Nostr key at the same time. Native archives do not carry poll offsets, credentials, chat mappings, pending sends, or runnable Pi state. Migration and installation are separate cutover work.

## Deterministic fixture smoke

```sh
cd v2
npm ci
npm run typecheck
npm run build
npm test

workspace=$(mktemp -d)
cp -R test/fixture/. "$workspace/"
id=448cede0-ec61-42b1-83c0-95bd861533a4
hc() { node dist/cli.js --workspace "$workspace" --identity alpha "$@"; }
hc list
hc show "$id"
hc turn scripted fixture correction-1 '{"id":"448cede0-ec61-42b1-83c0-95bd861533a4","body":"ALPHA_PRIVATE prefers oolong tea. See [[fixture-note]].\n"}'
hc history
hc undo "$id"
hc forget "$id"
hc restore "$id"
```

Owner commands: `list [CATEGORY]`, `whats-left`, `status ID VALUE`, `list add REF ITEM|show REF|check REF ITEM|uncheck REF ITEM|remove REF ITEM|undo REF [VERSION]`, `show ID`, `save CATEGORY TITLE BODY`, `recall QUERY [CATEGORY]`, `correct ID REVISION BODY`, `undo ID [VERSION]`, `forget ID`, `restore ID`, `purge CATEGORY ID TOKEN`, `approve purge|import ARGS`, `store STORE list|show ID|save TITLE BODY|remove ID`, `journal list|show [DATE]|append TEXT`. `history` views recent committed Pi entries (first 200 in transcript order for this slice). `turn PROVIDER MODEL REQUEST_ID PROMPT` prints a scoped submission token to stderr after admission. Use `resume PROVIDER MODEL SUBMISSION_TOKEN` with the same workspace, identity, and model. Request-ID deduplication is Pi-owned; recovery reacquires the original submission rather than submitting new input. Each conversation is bound to its original provider/model. Use `session new` to try a different model without changing the original conversation. The JSON `corrections` array is sourced from committed Pi results, not the assistant's explanation. A `done` answer can still contain an errored correction.

Journal appends use the injected runtime UTC clock and are unsafe to replay. If an append is interrupted, resume reports an interrupted tool result rather than appending again. Inspect `journal show DATE` before explicitly asking for another entry. Equal text in separate intentional appends is allowed. Journal inspection is currently an owner CLI operation.

The background operational layout now includes `scan.json`, `consumed/` and `history/`. Keep them with Pi state in operational backups. Do not downgrade in place to an older runtime that ignores replay markers; restore a complete pre-upgrade runtime copy instead. History and replay evidence grow with use; processing per tick is bounded, storage is not automatically pruned.

## Native fixture format

- `workspace.json`: `version: 2`, `disposable: true`, workspace UUID `id`, an optional `owner` identity slug (set by `init`; only that identity may approve, purge or reach outside its root), and an `identities` object keyed by slugs. An identity has `active` and `hosted: { enabled, models }`. Roots are derived as `identities/<slug>`; identity config cannot redirect them.
- `identities/<slug>/memory/<category>/*.md` and `identities/<slug>/<store>/*.md`: UTF-8 Markdown with YAML frontmatter, a UUID `id`, and a nonblank `title`. New records also carry `type` and `provenance`; unknown fields are preserved verbatim on body-only corrections. Paths are rebuilt from embedded IDs. `show` reports frontmatter (including provenance) and the full-file SHA-256 revision. A correction replaces only the body; the entire frontmatter is preserved verbatim. The replacement body should retain any links still applicable to the corrected fact. A rename is fine when no write is pending; duplicate IDs instead block lookup and preserve both files.
- `memory/versions/<id>/<12-digit-order>.md`: exact pre-images. Undo uses the numeric order, never mtime or a prefix ID, and snapshots what it displaces. Fixture alpha starts with a Tea preference and one version plus an alpha-only Desk fact; beta has its own Tea preference with the same ID.
- `memory/forgotten.md`: Markdown wrapping a JSON array of tombstones (`id`, `name`, `revision`, `fingerprint`). Exact archived bytes live in `memory/forgotten/<id>.md`. Suppression matches the ID or SHA-256 of the body after NFKC, Unicode lowercase, trimming, and whitespace collapse. `ＡＬＰＨＡ_PRIVATE\tPREFERS BLACK TEA.` and `alpha_private prefers black tea.` match (with the same punctuation); `likes dark tea` is a paraphrase and does not match. Forget does not purge transcripts, snapshots, or backups. M1 does not implement extraction or new fact creation. Restore never overwrites a competing live file.
- `system/hermitcrab-v2/`: private operational state. One SQLite file uses per-identity Pi table namespaces: one writable harness at a time, isolated scheduling and transcripts. App-level writer exclusion uses a kernel lock on the workspace directory, held by the CLI until exit. Correction intents are keyed by Pi tool task ID within the workspace and identity; operational files contain private pre-/post-images. Do not print, publish or manually edit them. Unresolved corrections preserve the evidence and block further managed mutations to that fact pending review. Interrupted owner-only corrections may also require manual review.

The kill tests pause at filesystem boundaries, read Pi's committed state, send real `SIGKILL`, and reopen the original submission. This is process-crash evidence, not a power-loss guarantee or protection against concurrent arbitrary changes by an editor during rename. An interrupted exclusive publication can leave a temporary hard link; unsafe links are refused rather than followed. The app assumes a trusted local operator, no external changes to operational state, and secure filesystem permissions.

## Sessions and identity guidance

- `session list`, `session search TEXT`, `session show REF`, and `session export CONVERSATION_REF` use a text-only, owner-facing view. Search is a case-insensitive substring scan over paged Pi entries and imported history (no index). Export prints JSON; redirect it to a private file if needed. A conversation ref is `WORKSPACE_UUID:IDENTITY:PI_CONVERSATION_ID`; a committed entry adds `:PI_ENTRY_ID`. `session show` accepts either form. Imported sessions are read-only and retain their exact source-workspace refs; those refs can be viewed and exported in the importing identity but never used for live turns. Views are bounded to 500 sessions, 100,000 raw Pi entries scanned, 20,000 projected entries, and roughly 8 MiB of projected history.
- `session reset CONVERSATION_REF` resets model context through Pi without deleting history or changing refs. It refuses pending work and imported history. `session turn` and `session resume` require an explicit live ref. Imported history never becomes model context.
- For the selected identity, optional `GUIDANCE.md` (8 KiB) and the explicitly ordered `skills/enabled.json` array (e.g. `["tea"]`) load `skills/tea/SKILL.md` (4 KiB per skill, at most eight). Pi persists the resulting instructions for an admitted turn; edits apply to new work, not resume. No executable skills, tool grants, automatic discovery, or arbitrary includes.

## Native archive v1 (offline)

From an initialized v2 workspace, run `hc archive export /path/outside/workspace/owner.json`. The file must not already exist. To import, use another private empty directory with the **same identity slug** and a fresh workspace UUID:

```sh
bundle="$HOME/hermitcrab-v2-owner.json" # choose a new, private path outside both workspaces
hc archive export "$bundle"
workspace=$(mktemp -d)
hc init --empty
hc archive import "$bundle"
hc archive import "$bundle"            # unchanged
hc list
hc session list
```

A bundle also carries the everyday stores, their checklist pre-images (`STORE/versions/<id>/<order>.md`) and the journal in an additive `stores` array; a bundle written before those records existed keeps the same `version: 1` shape. Only the owner identity may write or read a bundle outside the workspace; a non-owner identity is confined to its own root. The bundle path is an owner CLI choice, not model input, so it is recorded in the audit trail (digest only) rather than prompted for; approvals gate app-initiated irreversible or widening actions, not destinations the operator typed. A bundle covers every identity store and journal day file by design; credentials, hosted consent, Pi SQLite state and operational files are never included. An import into an empty destination publishes the whole identity in one rename. An import into a non-empty destination is either an exact repeat (`unchanged`) or a set of additions that requires `hc approve import "$bundle"` and the returned token: `hc archive import "$bundle" TOKEN`. Divergent bytes under the same record key are refused and reported by key and digest, and the destination is left untouched — approvals never authorize overwriting or reviving forgotten content.

The versioned JSON contains `workspace`, `identity`, `memory` (`{path,file}` records), and `history`. Each file payload carries its byte length (`bytes`), SHA-256 (`sha256`), and canonical RFC 4648 `base64`. Memory paths relative to the identity's `memory/` map to embedded fact UUIDs, snapshot UUID/order pairs, forgotten UUIDs, or the single suppression ledger. Markdown and ledger bytes are preserved, including line endings. Bounds: 32 MiB bundle, 2,000 memory files, 512 KiB per file, 12 MiB total memory, 8 MiB history.

History is ordered, committed user and assistant text plus reset markers. When present, `provenance` must be a list of mappings with nonblank `source` strings. To link a fact, use `source: pi:WORKSPACE_UUID:IDENTITY:PI_CONVERSATION_ID:PI_ENTRY_ID`. `session show ENTRY_REF` can resolve it after reset or import. Missing, malformed or out-of-scope refs are counted as `unresolvedReferences`, not followed or rewritten. Older buggy chat saves sometimes put a tool task ID in the entry position; there is no automatic repair because a coincidentally matching entry is not reliable evidence. Retain those bytes and inspect the original transcript before an explicit correction. The archive excludes credentials/configuration, guidance files, tool calls/results, Pi databases, and runnable work; it is not a live backup. **It still contains private text and forgotten bytes.** Keep it private. Import into an empty identity, or repeat the identical import (renamed facts are recognized by ID and bytes). Conflicts leave both the destination and bundle intact; there is no incremental merge.

## Opt-in live OpenRouter smoke

Use a **fresh** fixture and an out-of-band dedicated, spend-limited `OPENROUTER_API_KEY`. Never reuse a production workspace, provider profile, or key. `openrouter/free` is in the pinned Pi catalog. The checked-in fixture has consent disabled; make the following change **only in the disposable copy**. Run from `v2/` after building:

```sh
: "${OPENROUTER_API_KEY:?Supply a dedicated spend-limited smoke key out of band}"
workspace=$(mktemp -d)
cp -R test/fixture/. "$workspace/"
node --input-type=module -e '
  import { readFileSync, writeFileSync } from "node:fs";
  const file = process.argv[1];
  const config = JSON.parse(readFileSync(file));
  config.identities.alpha.hosted.enabled = true;
  writeFileSync(file, JSON.stringify(config));
' "$workspace/workspace.json"
id=448cede0-ec61-42b1-83c0-95bd861533a4
before="$workspace/identities/alpha/memory/facts/tea.md"
cp "$before" "$workspace/expected-preimage.md"
node dist/cli.js --workspace "$workspace" --identity alpha turn openrouter openrouter/free smoke-m1-1 \
  "Inspect fact $id using memory_inspect. Then explicitly correct the same fact to: ALPHA_PRIVATE prefers oolong tea. See [[fixture-note]]. Use the inspected ID and revision. Report the outcome."
node dist/cli.js --workspace "$workspace" --identity alpha history
node dist/cli.js --workspace "$workspace" --identity alpha show "$id"
cmp "$workspace/expected-preimage.md" "$workspace/identities/alpha/memory/versions/$id/000000000002.md"
```

Require one successful inspect, one successful correction, a final reply, the same UUID and provenance, the requested replacement body and link, and exactly two snapshots total. Check the returned `usage` for reported tokens and cost. This smoke is not evidence of offline inference. The automated suite exercises the OpenRouter transport and hosted policy without network access or credentials.

## Local Ollama smoke

Use an already running Ollama server at `http://localhost:11434` with `lfm3:1.7b` downloaded. The earlier Qwen 0.8B model stays registered so its sessions can resume. v2 uses Pi's OpenAI-compatible adapter at `/v1`, and disables thinking with `reasoning_effort: "none"`. No API key or hosted consent is required. The endpoint is fixed: `OLLAMA_HOST` does not redirect v2 requests. Other model IDs, including cloud models, are refused; there is no automatic pull or cloud fallback. Ollama itself is a trusted local service; disable its cloud access or block its external networking when proving offline operation.

From `v2/`, after building, use a **fresh** fixture (an existing conversation remains bound to its original provider/model):

```sh
model='lfm3:1.7b'
workspace=$(mktemp -d)
cp -R test/fixture/. "$workspace/"
id=448cede0-ec61-42b1-83c0-95bd861533a4
cp "$workspace/identities/alpha/memory/facts/tea.md" "$workspace/expected-preimage.md"
node dist/cli.js --workspace "$workspace" --identity alpha turn ollama "$model" smoke-ollama-1 \
  "Inspect fact $id using memory_inspect. Then explicitly correct its body to: ALPHA_PRIVATE prefers oolong tea. See [[fixture-note]]. Use the inspected ID and revision."
node dist/cli.js --workspace "$workspace" --identity alpha history
node dist/cli.js --workspace "$workspace" --identity alpha show "$id"
cmp "$workspace/expected-preimage.md" "$workspace/identities/alpha/memory/versions/$id/000000000002.md"
```

Check the committed tool results and exact snapshot bytes, not just the model's reply. LFM3 1.7B is the local transport/tool smoke target, not evidence that the later ~7B product acceptance gate passed.
