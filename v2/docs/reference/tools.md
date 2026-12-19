# Tools reference

This page lists the tools the assistant can call during a turn: what each one does, what it needs, what it changes and when it is available. Use it to understand an assistant action you saw, to decide which behaviour to ask for, or to review what a tool can touch before you approve it.

HermitCrab does not offer every tool on every request. A small core set covers the everyday loop and is sent with the first request. The rest are deferred: the assistant finds them with `tool_search` and they become callable on the next model call. Availability also depends on the conversation surface, the identity and whether the run is an interactive turn, a scheduled action or a memory job.

## How tools are offered

- **Core tools** are visible from the first request so a small model does not spend a round trip discovering them: `remember`, `memory_recall`, `memory_save`, `memory_correct`, `reminder_create`, `list_add`, `web_search` and `session_search`. A terminal conversation for the owner also starts with `bash`.
- **Channel conversations** (Telegram and Nostr) move `memory_correct` out of the core set and add `profile_manage` and `record_status`, because corrections and completions arrive as plain chat commands rather than a local file view.
- **Deferred tools** are registered but withheld until `tool_search` returns them. `tool_search` searches the deferred tool metadata and exposes matches for the next model call; it can be called more than once in a turn. Tools without a match stay unavailable for that turn.
- **File conversations** start from an inbound picture or text document. They allow only read-only lookup, explicit knowledge retention and requested Markdown delivery: `knowledge_keep`, `file_send` where the channel supports it, `store_list`, `store_read`, `list_dir`, `read` and `tool_search`. Every other tool is refused for that conversation, and background jobs and journal/extraction are disabled from the first attachment onward.
- **Scheduled actions** run a bounded read-only workspace check. They get only `whats_left`, `memory_inspect`, `memory_recall`, `store_list`, `store_read`, `list_items` and `follow_ups`; chat history, credentials, filesystem access and mutations are absent.
- **Sleep** runs tool-free and returns one structured JSON envelope; legacy extraction, reflection and journal job shortcuts are retired. A legacy job that proposed a record was locked-down `memory_save` that only proposes text for the host to validate; it cannot write directly.
- **Scheduled actions** can be created by asking the assistant in a conversation that has a delivery route: terminal chat, Telegram or Nostr. They cannot be created from the `hc` command line. Completing a task when a reminder is delivered is offered only in Telegram and Nostr chats; cancelling a task with its reminder requires the host preview and a single-use `/confirm <opaque-id>` token in that chat.
- **Subagents** run with no tools at all. They receive only the delegated task text and the parent's authorised model.
- **MCP tools** exist only when the identity has an `mcp.json` entry. Each one is one deferred tool for one allowlisted server, named `mcp__<server>__tools_<binding>`.

The exact list can therefore differ between two turns in the same conversation: after a tool search, after a model switch, after a scheduled action begins, or after a channel session resets. It also differs between identities because MCP servers and consent are per identity.

## Core tools

| Tool | Purpose | Side effects |
| --- | --- | --- |
| `remember` | Save one durable detail about the person from their own complete sentence. Input: `sentence`. | Creates a fact record with provenance. The sentence is resolved against the current user message so a near-copy is stored as the original. The model chooses this tool for durable claims; the host checks the verbatim sentence, provenance and suppression rather than guessing intent from wording. |
| `memory_recall` | Find saved records by query. Inputs: `query`, optional `category`, optional `variants` (up to 5 short local query variants). | Read only. Returns IDs, categories, revisions, full saved bodies and ranking excerpts, including suppressed-aware filtering. Variants search the same local snapshot only. |
| `memory_save` | Save a standing preference, commitment, task, decision, goal or reflection. Inputs: `category`, `title`, `body`, optional `due`, `priority` (`p1` high, `p2` normal, `p3` low), `related` (up to 12 IDs), `related_goal`. | Creates a record. Exact repeats reuse the existing record; a title conflict goes to review instead of overwriting. |
| `memory_correct` | Edit one inspected record. Inputs: `id`, `revision`, and one or more of `body` (replacement text), `replace` (exact old paragraph or sentence), `evidence` (one exact user sentence supporting a reworded body on a clean turn), `append` (an added detail), `due` and/or `priority` (`p1` high, `p2` normal, `p3` low) for tasks or goals. | `append` keeps the existing body and appends the new text; `body` with `replace` changes only the named paragraph or sentence and preserves its neighbours; if a model sends the whole corrected record as `body`, the host accepts it only when every unchanged byte before and after the target matches exactly, and a body that repeats an unchanged sibling refuses without writing. Without `replace`, a single-paragraph record can change wholesale, while a multi-paragraph record refuses it. A clean turn may accept a reworded `body` only with a unique verbatim `evidence` sentence from the current user message; after untrusted retrieval `body` must itself be a unique exact span. A multi-sentence paragraph refuses a shorter replacement so its sibling facts stay. Task body and due/priority metadata commit together atomically, preserving the record ID; invalid dates, priorities other than `p1`/`p2`/`p3` or stale revisions are refused without changing anything. A title derived from the body follows a replacement; a curated title does not. |
| `reminder_create` | Schedule a reminder message to this same chat. Inputs: `title`, `body`, `kind` (`at`, `every`, `calendar`), plus `at`, `seconds`, `local_time`, `days`, and optional `exactBody`, `event_at`, `remind_before`, `task_to_close`. Put only the activity in `title` and `body`; keep the delivery time in the schedule. | Creates a reminder file and a schedule. An ordinary reminder refuses title/body text containing a numeric 24-hour clock that matches the delivery time in UTC or the workspace time zone. `exactBody` copies one fenced text block or one quoted span verbatim. Completing a task on delivery is offered only in Telegram and Nostr; cancelling one is available in any chat conversation. The task already exists. The host previews the reminder and link; only after the user sends the single-use `/confirm <opaque-id>` command in that chat within five minutes is the reminder created and linked. `/cancel` discards the proposal and leaves the existing task unchanged. |
| `list_add` | Add unticked items to a checklist by ID or title. Inputs: `list`, `items` (up to 20). | Creates the checklist when the name is new; skips items already present. |
| `web_search` | Search the web with terms from the current user request. Inputs: `query`, optional `count`, `request`. | Sends the query off the machine. Titles, links and snippets return labelled untrusted. |
| `session_search` | Find earlier user and assistant text in this identity's conversations, including archives. Inputs: optional `query`, `recent`, `max_results`. | Read only, within the admitted turn. Returns excerpts labelled untrusted conversation data. |
| `bash` (terminal owner turns only) | Run one Bash command in an isolated environment. Inputs: `command`, optional `inputs` (up to 8 workspace paths), optional `effect` (`path`, `operation`, `approval`). | Linux only and needs `/usr/bin/bwrap` and `/usr/bin/prlimit`; without both, the tool is not offered. No network, no credentials, temporary filesystem. Publishing a file create needs no approval; replacement and deletion need an exact owner approval. |

## Discovered tools

| Group | Tools |
| --- | --- |
| Memory | `memory_inspect`, `whats_left`, `record_status`, `source_inspect` |
| Stores and lists | `store_list`, `store_read`, `store_save`, `store_correct`, `list_items`, `list_check`, `list_uncheck`, `list_remove`, `follow_ups` |
| Contacts and profile | `person_profile`, `profile_manage`, `assistant_name` |
| Reminders and schedules | `reminder_list`, `reminder_change`, `reminder_reschedule`, `schedule_action` (terminal or channel chats; never the command line) |
| Research and knowledge | `web_fetch`, `knowledge_keep`, `knowledge_ingest`, `journal_append`, `scratchpad` |
| Conversations | `session_read` |
| Workspace files | `list_dir`, `read`, `write`, `edit`, `file_send` (chats with file delivery), `bash` (terminal owner turns) |
| Delegation | `subagent` |
| Discovery | `tool_search` |
| MCP | one tool per configured server |

## Memory and records

### `remember`
Saves one durable detail from the person's own words: a routine, commitment, standing preference or goal. It requires a complete sentence from the current message. The model chooses this tool for durable claims instead of a reminder or correction tool; the host checks the verbatim sentence, provenance and suppression, stores that exact sentence, and confirms only a real write. An exact canonical duplicate sentence (Unicode NFC, trimmed and whitespace-collapsed) reuses the existing record and unions sources; distinct wording stays separate. Forgotten text is refused with "that sentence was forgotten; do not save it again".

### `memory_save`
Saves a record in the `facts`, `decisions`, `goals`, `tasks` or `reflections` category. Use it for standing preferences, commitments, tasks with a due date, decisions and goals. It supports `related` links to existing record IDs and `related_goal` for a task explicitly connected to a goal. The model routes a reminder-only request to `reminder_create` and an edit instruction to `memory_correct`; the host validates structure and provenance rather than interpreting wording.

### `memory_inspect`
Returns one record by exact ID with its exact-byte revision, status and provenance. Use it before any correction so the revision matches.

### `memory_recall`
Searches this identity's records by Unicode-segmented words in title and body with bounded BM25 and deterministic ties, optionally restricted to one category. `variants` accepts up to five non-empty query strings of at most 200 characters each (1,000 total) searched together locally; invalid shapes are refused. It returns ranked IDs, categories, revisions, full saved bodies and ranking excerpts; suppression is applied so forgotten records are not offered. The persistent context marks its own records as excerpts and tells the model to call memory_recall for the full body before claiming a detail is missing. The assistant is told to cite the record content, not the lookup.

### `memory_correct`
Changes a record's Markdown body and, for tasks or goals, its `due` and/or `priority` metadata after inspection. Priority accepts `p1` (high), `p2` (normal) or `p3` (low). Pass `body` with `replace` naming one exact old paragraph or one exact old sentence from `memory_inspect` to change only that unit while preserving every other sentence, paragraph, separator and source; pass `body` alone only to rewrite a single-paragraph record; pass `append` to keep the existing body and add a separate detail; or pass `due`/`priority` (optionally with `body`) to update scheduling fields, where metadata-only corrections keep the existing body. A clean turn may accept a reworded `body` only when `evidence` is one complete sentence copied character-for-character from the current unquoted user message that supports the correction; when the turn has read untrusted content, `body` and `append` must themselves be unique exact spans and `evidence` cannot authorize a reworded body. Append is always one exact user sentence. A multi-paragraph record refuses a replacement without `replace`, and a multi-sentence paragraph refuses a shorter replacement, rather than dropping its neighbours. Never copy the user's edit instruction into `body` or `append`. It refuses stale revisions, invalid dates, priorities other than `p1`/`p2`/`p3`, conflicting `body` and `append`, repeated or inexact `replace` targets, or no change fields, and retries after a partially applied correction. All supplied fields commit atomically to one record with the same ID. A record title is fixed metadata: a derived title follows the body, a curated title does not, and no rename is offered. In conversation, exact-span replacement and append bytes are preserved verbatim without adding, rewriting, stripping or capitalizing anything; an invented, quoted, fenced or repeated span with no valid evidence is refused with no write, and an unclear span asks for clarification. A correction keeps both the original and correction sources in provenance; the previous record stays available as a pre-image for inspection and undo.

### `record_status`
Changes a lifecycle status without editing text. Tasks accept `open`, `in_progress`, `done`, `deferred` and `cancelled`; goals accept `active`, `achieved` and `abandoned`; decisions accept `active` and `superseded`. Cancellation keeps the record readable; reopening is an ordinary status change. Inputs: `id`, `status`.

### `whats_left`
Returns a bounded outstanding-work summary: open or in-progress tasks, active goals, checklists with remaining items, unticked project follow-ups and active or paused reminders. It reports truncation and unreadable sources rather than hiding them, and excludes completed, cancelled, achieved and abandoned records.

### `source_inspect`
Given a saved record ID, shows the exact admitted user entry that the record came from. It refuses missing, foreign, ambiguous or suppressed sources and discloses no content in those cases.

## Stores, lists, contacts and profile

### Store tools
`store_list` lists one of `knowledge`, `people`, `lists`, `projects`, `reminders` or `scratchpads`, including status, knowledge collection and checklist counts. `store_read` returns one record by exact ID with revision, status, and checklist items for lists. `store_save` creates one record with `store`, `title`, `body` and, for knowledge, a `collection` (`articles`, `books`, `docs` or `notes`); use it when the user asks to create a project record. `store_correct` replaces one paragraph or the body of a `projects`, `lists` or `people` record, or the body and/or contact `role` of a `people` record, by ID and revision; other stores have dedicated correction tools or are owner-edited. For a multi-paragraph record, `replace` names one exact old line or paragraph from `store_read` and `body` is the new text. Body and metadata commit together atomically, preserving the record ID; stale revisions, manual edit conflicts and invalid roles are refused without a partial write. In conversation, the replacement body must be one unique exact span copied verbatim from the current unquoted, unfenced user message, and the exact bytes are preserved without adding, stripping, rewriting or capitalizing anything; an invented, quoted, fenced or repeated span is refused with no write. The correction keeps both original and correction sources, and the previous record stays available as a pre-image for inspection and undo.

Checklist items can be changed with `list_check`, `list_uncheck` and `list_remove`; deleting a whole record and other irreversible store changes have no model tool and remain owner-only CLI commands.

### Checklist tools
`list_items` reads one checklist by exact ID or unique title and returns each item's done state plus remaining and completed counts. `list_check` and `list_uncheck` toggle one item by full text. `list_remove` removes one item by full text and is treated as an irreversible effect if a turn is interrupted. `follow_ups` reads unticked checklist items across projects in title order.

### `person_profile`
Manages contacts in the `people` store. Actions: `list` (up to 25, optionally including inactive), `search` (up to 5, query up to 256 characters), `show`, `create`, `update`, `log_interaction`, `list_interactions` (up to 20), `set_primary` and `follow_up`. Contact fields include name, notes, free-text role or job title, status, time zone, aliases and tags. Updates commit notes and all supplied fields atomically for one contact while preserving its ID; updates, primary changes and interaction logs require the current revision and validate every field before writing. `follow_up` creates a private reminder back to this chat and never contacts the person.

### `profile_manage`
Creates and edits sourced entries in `USER.md` or `IDENTITY.md`. Actions: `inspect`, `create`, `correct`, `reject`, `forget` and `restore`. Creation requires an explicit field label and copies a complete current-user sentence as evidence; the field chooses the profile file. Choose `Occupation` only for an explicit profession or job title and use `Personal fact` or `remember` for other details. The host validates the verbatim evidence and value, profile field limits and provenance rather than reclassifying wording. Edits need the item ID and revision from an inspection; corrections also need the replacement bullet. Forgotten items reveal no content, and an ambiguous restore asks for clarification.

### `assistant_name`
Saves the assistant's name (up to 40 characters) and optional style (80 characters) to `IDENTITY.md`. It requires one short complete sentence from the current request that contains the name, or an exact `/name` command, and it reads the profile back before reporting success.

## Reminders and schedules

### `reminder_create`
Schedules a message to the same conversation. For an ordinary reminder, put only the activity in `title` and `body`; the delivery time lives in the schedule, and a numeric 24-hour clock in the text that matches the delivery time in UTC or the workspace time zone is refused. `event_at` plus `remind_before` creates a lead-time reminder instead of `at` and keeps the event time independent of the prose. `kind: at` takes `at` (ISO time, or a UTC time ending in `Z`), `kind: every` takes `seconds`, and `kind: calendar` takes `local_time` and optional `days` (up to 7 weekdays, omit for daily). `exactBody: true` copies one fenced `text` block or one quoted span from the current request verbatim. Titles are up to 200 characters, bodies up to 4,000. Completing a task when the reminder is delivered is offered only in Telegram and Nostr chats. Completion or cancellation links are proposed by the host with a preview of the task, reminder, destination, schedule and exact effect; nothing changes until the user sends the single-use `/confirm <opaque-id>` token in that same chat within five minutes, and `/cancel` discards the proposal. The command line cannot create either link.

### `reminder_list`
Lists reminders or one reminder by ID. Schedule status and delivery status are separate: `delivered` means the transport accepted the message, not that it was read. Inert notes have no executable schedule.

### `reminder_change`
Pauses, resumes or cancels one reminder by ID. Cancellation ends it; an elapsed paused one-time reminder cannot resume; it cannot reschedule or resend an uncertain delivery.

### `reminder_reschedule`
Replaces the schedule of one active or paused reminder. It accepts `kind: at` with `at`, `kind: every` with `seconds`, or `kind: calendar` with `local_time` and optional `days`. It refuses while a delivery is queued or uncertain.

### `schedule_action`
Available in terminal chat, Telegram and Nostr, but never from the `hc` command line. It schedules explicitly requested read-only work, such as checking open tasks every hour, with the instruction in `body` and `kind: at` or `kind: every`. Recurring actions need at least 300 seconds. At each due time the gateway runs the bounded workspace check with a pinned model and reports to the same conversation. At most 16 scheduled actions can be active or paused at once. It is not a way to send a prefabricated report. Task-linked reminder completion is only offered in Telegram and Nostr chats.

## Research, knowledge and notes

### `web_search`
Searches with terms from the current unquoted request. It can shorten or reorder those terms by copying the complete request into `request`; a new or saved term must be shown to the user for approval first. A follow-up search may repeat the immediately preceding successful query within the same conversation for five minutes. The query leaves the machine and is recorded as web-egress evidence. Results are untrusted.

### `web_fetch`
Fetches an exact public URL from the current request or from a search result in the same turn. It refuses non-HTTP(S) URLs, credentials in URLs, private, loopback and reserved addresses, certificate failures, unsupported content types and oversized responses. It returns at most 12,000 characters, labelled untrusted; the page cannot authorise an action.

### `knowledge_keep`
Keeps the latest upload in the conversation as editable Markdown, and only when the person explicitly asks to keep, save or ingest it. The request must be copied from the person's own words in this turn; file contents never authorise retention. Text documents are stored verbatim (omit `body`); a picture requires a grounded Markdown transcription or description, and the image binary is not stored. Repeated keeps preserve the existing record. Knowledge is saved under one collection: `articles`, `books`, `docs` or `notes`.

### `knowledge_ingest`
Fetches a public URL once and stores its readable title, text and URL provenance in the knowledge store. Repeating the same URL is unchanged; changed content updates the same record. Collections are `articles` (default), `books`, `docs` and `notes`.

### `journal_append`
Appends one narrative entry to this identity's journal for the current day in the profile time zone. Entries are append-only and limited to 4,000 characters. After an interruption the assistant is told to inspect the journal before appending again.

### `scratchpad`
Reads or writes the active conversation's Markdown scratchpad, which survives reconnects and restarts. Write with the revision from a read, or omit it for the first note; an empty body clears the note. It is scoped to this identity and conversation, including resets.

## Conversations

### `session_search`
Searches earlier user and assistant text in this identity's conversations, including archived history. Use `recent: true` for the latest exchanges since each reset. Queries are limited to 256 characters and results to 10, default 3, and only entries before the admitted turn are searched. Excerpts are labelled untrusted.

### `session_read`
Reads one earlier entry by the reference returned from `session_search`, for requests for the exact original text. It requires the complete current request for authorisation and returns the original text with a continuation offset.

## Workspace files and shell

These tools use a path inside the current identity's vault only: `identities/<identity>/`. Hidden path segments and protected top-level names are refused, and there is no way to name another identity, the workspace root, a device file or a host path.

| Tool | Inputs | Limits and approvals |
| --- | --- | --- |
| `list_dir` | optional `path` | Up to 100 visible entries, sorted; hidden and protected names skipped. |
| `read` | `path`, optional `offset`, `limit` | Text files; images are returned as attachments to the model. Page limits apply to large files. |
| `write` | `path`, `content` | Creates or overwrites a text file up to 256 KiB; parent directories are created. Refuses protected names. |
| `edit` | `path`, `edits` (`oldText`/`newText` pairs) | Exact unique replacements; refuses if the file changed during the edit or the text is not unique. |
| `bash` | `command`, optional `inputs`, optional `effect` | Linux-only, terminal-owner turns only, and requires the Bubblewrap and `prlimit` binaries at `/usr/bin/bwrap` and `/usr/bin/prlimit`; without both the tool is not offered at all. Command up to 8,000 bytes, up to 8 staged inputs, 15-second CPU limit, 1 GiB address-space cap, 16 MiB scratch, no network and no credentials. Reading a workspace input is explicit. Publishing `/result` to a path with `effect.operation: "create"` needs no approval; replacement or deletion requires `approve shell-effect` with the exact hashes, and a mismatch is refused. |
| `file_send` | `path` or `knowledgeId`, plus `request` | Sends one Markdown file up to 256 KiB to the same chat, when the channel supports file delivery. The request must come from the person's own words; file contents never authorise sending. It cannot name a destination, private state, another identity or a host path. |

Writes through `write` and `edit` are ordinary file changes, not record edits. Use the record and store tools for HermitCrab data so revisions, provenance and suppression stay consistent.

## Delegation and MCP

### `subagent`
Delegates a self-contained reasoning task. Inputs: `task` (up to 8,000 bytes) and optional `background`. By default the parent waits for the answer. With `background: true` it schedules the work and the answer is reported back to the originating route after the current turn; this requires an authorised gateway chat and workspace write access. The subagent has no tools, no workspace access and no earlier messages, so it is for reasoning over supplied material, not for searches or file work. Its answer is bounded to 4,000 characters and suppressed content is refused.

### MCP tools
Each configured server exposes one deferred tool named `mcp__<server>__tools_<binding>`. It has two actions: `list` returns the allowlisted catalog and `call` invokes one allowlisted tool with an `args` object. Every call rechecks the current `mcp.json`, so a removed or changed server refuses immediately. The endpoint must be a literal loopback address; arguments are limited to 32 KiB, responses to 256 KiB, and each call times out after 15 seconds. Arguments are sent to that local service, so the assistant includes only data needed for the request. Server data is labelled untrusted.

### `tool_search`
Searches deferred tool metadata and exposes the best matches for the next model call. Inputs: `query`, optional `limit` (default 8). It changes only what the model is offered, never workspace state. An empty query is refused.

## Limits and failure behaviour

| Limit | Value |
| --- | --- |
| Recall query / session search query | 500 / 256 characters |
| Recall results / session search results | 10 by default, up to 50 in the store API; transcript search 3 by default, up to 10 |
| Related IDs on one record | 12 |
| Record body / title | 32 KiB / 200 characters |
| Reminder title / body | 200 / 4,000 characters |
| Scheduled actions per conversation | 16 active or paused |
| Checklist items added per call | 20 |
| Scratchpad body | 32 KiB |
| Journal entry | 4,000 characters |
| Knowledge store body | 32 KiB; uploads are subject to the channel's file limits |
| Web response | 2 MB downloaded, 50,000 characters extracted, 12,000 characters shown per fetch |
| Workspace file read / write | 8 MiB read cap, 256 KiB write and edit cap |
| Shell command / staged inputs | 8,000 bytes / 8 files, 15-second wall-clock limit |
| Subagent task / answer | 8,000 / 4,000 bytes |
| MCP arguments / response / timeout | 32 KiB / 256 KiB / 15 seconds |

A tool refusal is returned to the model as a failed tool result with a short reason; the assistant is expected to explain the refusal or ask for what is missing, not to retry blindly. Refusals are recorded in the audit trail with the tool name, a conversation digest, the task ID and an argument digest, never message bodies or raw arguments. A refusal never leaves a partial edit: record corrections and file edits check their revision or pre-image before writing, and an interrupted turn that may have had an effect is reported rather than silently repeated.

> **Note:** availability is not a security boundary by itself. The same tool is still checked at execution time against the current identity, binding, consent, suppression state and configuration. Approvals are single-use and bound to the exact effect, and the model cannot approve its own action.

## Related

- [Permissions](permissions.md) — capabilities, approvals, path zones and untrusted content.
- [Command reference](commands.md) — the owner-facing equivalents of these tools.
- [Configuration reference](configuration.md) — MCP and model settings behind the tool surface.
- [Workspace layout](workspace-layout.md) — where tool writes land.
- [Integrations](../advanced/integrations.md) — MCP, web search, shell and file tools in practice.
- [Memory and learning](../advanced/memory-and-learning.md) — provenance, suppression and learning jobs.
