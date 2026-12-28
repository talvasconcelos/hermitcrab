# Memory and learning

This page describes how memory, corrections, forgetting and Sleep work: what is stored, what is injected into a prompt, what Sleep reads and produces, and how to inspect, pause or disable it. It is for technically inclined owners. The everyday guide is [Memory in everyday language](../user-guide/memory.md); the vault navigation guide is [Obsidian and the knowledge vault](../user-guide/obsidian.md).

## Two layers of memory

HermitCrab has a durable Markdown layer you own and a conversation layer the runtime owns.

- **Memory records** are Markdown files with YAML frontmatter in the identity vault. They are the editable, portable source of truth for what was learned.
- **Conversation transcripts** live in `system/hermitcrab/pi.sqlite`. The session runtime writes them, compacts them when needed, and searches them on request. They are original history, not a summary of the vault.

The two are linked by provenance. A memory record can point at the exact conversation entry it came from, and a profile entry can point at the memory record that justified it. Forgetting a record is applied to both layers when they are read: prompts, recall and later model requests filter it, and a compacted summary that may contain it is revalidated against the raw history before use.

## Records and categories

Memory records live in five categories:

| Category | Use |
| --- | --- |
| `facts` | Durable first-person facts and standing preferences. |
| `decisions` | Choices with a status: `active` or `superseded`. |
| `goals` | Intentions with a status: `active`, `achieved`, `abandoned`. |
| `tasks` | Work items with a status: `open`, `in_progress`, `done`, `deferred`, `cancelled`. |
| `reflections` | Behaviour lessons written by Sleep. |

Everyday stores are separate from memory: `knowledge`, `people`, `lists`, `projects`, `reminders` and `scratchpads`. Knowledge is split into collections (`articles`, `books`, `docs`, `notes`). The journal is an append-only daily file, not a record store, and never carries a record ID.

### Frontmatter

```markdown
---
id: 4a930081-e350-4ccf-8f3a-c7d1897a9fa2
title: Morning tea
type: facts
journal: "[[journal/2026-12-13]]"
related:
  - "[[memory/goals/plan-the-week]]"
related_goal: "[[memory/goals/plan-the-week]]"
due: 2026-12-20
priority: p1
provenance:
  - source: "pi:workspace-id:owner:12:34"
---
I prefer tea with breakfast.
```

- `id` is the record identity. Filenames are human hints: HermitCrab finds records by frontmatter ID, not by path, so renaming a file does not change which record it holds. Two files with the same ID are refused as ambiguous.
- `title` is the human label. Bodies are limited to 32 KiB.
- `type` matches the category for memory records and the store name for store records. `collection` appears on knowledge records.
- `journal` and `related` are Obsidian wikilinks, which is what makes backlinks and the graph view useful. `related_goal` links a task to a goal.
- `due` is free text preserved verbatim for tasks and goals; a prose deadline such as "next week" is kept, not guessed into a date. `priority` accepts optional structured `p1` (high), `p2` (normal) or `p3` (low); older free-text values remain readable, display unchanged and order as normal priority.
- `provenance` is a list of `{ source }` entries, up to 50. Source strings include conversation references (`pi:...`), owner commands (`owner:...`), ingested URLs (`url:...`) and background writes (`background:...`). Provenance is evidence, not authority.

The revision of a record is the SHA-256 of its raw bytes. Corrections compare revisions, so an edit made after you inspected a record is detected and refused rather than overwritten.

## Recall and relevance selection

Two things happen on every interactive turn.

**The assistant can search explicitly.** `memory_recall`, `memory_inspect`, `whats_left`, store tools and `session_search` are tools the model calls when it needs detail. Recall returns up to 10 records by default, ranked by bounded BM25 over Unicode-segmented title and body tokens with deterministic ties and an exact-key substring boost. Each returned record carries its full saved body, record ID, category, status and revision, plus a short excerpt anchored on the best-matching words for ranking and quick display. Search covers the live, unsuppressed Markdown in the current identity only. Retrieval folds case and accents for matching but keeps original text for evidence, suppression and IDs; it applies no number-word, exercise-synonym or stopword lists. Because wording and morphology are not guessed by the host, the model may pass up to five short local query variants (for example another word, script or inflection) to `memory_recall`; they are searched together on the local snapshot and never sent elsewhere. Without variants, raw lexical recall still works; an empty result returns a retry hint and a bounded list of recent fact titles so the model tries broader or alternate wording instead of treating one miss as absence. Prompt context requires stronger overlap than a single weak body or title word, while a short follow-up can reuse the previous query.

**The host also injects a bounded snapshot.** Before the model sees the turn, HermitCrab builds "persistent context" from the current identity and clips it to a byte budget. The snapshot contains:

- a short workspace map;
- active and paused scheduled reminders immediately after the map, with title, status, recurrence summary and next due time, so lower-priority excerpts cannot push them out of the budget;
- up to 6 relevant memory records, deduplicated by title, with a bounded excerpt and a note that the full body comes from `memory_recall`;
- up to 4 relevant knowledge records, up to 4 relevant project records and up to 3 relevant people;
- at most one recent session-review lesson, as an observation rather than an instruction;
- up to 8 open or in-progress tasks, 5 active goals, 5 checklists with remaining items, 5 projects with follow-ups, and 5 scheduled reminders;
- a closing note that detailed reads belong in the tools.

The query is the current direct user text, with quotes and fenced blocks excluded and long queries shortened head-and-tail. A short follow-up can reuse the immediately previous query when the new one finds nothing, but long prior topics are not carried forward. If context has to be clipped, it is clipped on a line boundary, and the assistant is told to use tools for exact detail.

Each supplied context item is labelled with its subject, type and date role, and project records appear as project context rather than task deadlines. Current saved values are supplied; superseded values remain only in revision history and do not enter fresh context. The assistant is told to inspect the supplied context separately from its answer, keep a task deadline distinct from a project review date, count each fixed commitment once at its stated time when planning, and respect reserved blocks such as protected afternoons.

This is approximate relevance, not a semantic index. Expect it to miss a record whose wording does not overlap your request; that is what the explicit recall tools are for.

## Structured stores

Store records share the same Markdown, frontmatter and revision model without the memory categories. Notable behaviours:

- **Knowledge** keeps the URL as provenance. Ingesting the same URL twice is `unchanged` when the text is identical and updates the same record when the page changed.
- **People** carry a `contact` frontmatter object with role, status, timezone, aliases and tags. Follow-ups schedule a private reminder back to the same chat; they never contact the person.
- **Lists** are checklists. Each add, check, uncheck, remove and undo keeps an exact pre-image under private state, so a toggle is reversible with `hc list undo REF [VERSION]`.
- **Projects** are checklists intended for ongoing work; `follow_ups` reads their unticked items.
- **Reminders** are schedule records, not ordinary list items; they are covered in [Automation](automation.md).
- **Scratchpads** are free-form working notes.

Removing a store record with `hc store STORE remove ID` moves it to the private trash under the workspace, keeping the file recoverable outside the vault. Purging is irreversible and requires an owner approval.

## Corrections, versions and undo

A correction is not an in-place overwrite. HermitCrab writes an intent file that records the before and after revisions and a snapshot of the original bytes, then applies the change. If the process is interrupted, the intent is reconciled on the next read: the change is either completed or marked unresolved for owner review. Reads that would have to guess refuse instead.

```sh
hc show ID
hc correct ID REVISION "The corrected body."
hc correct ID REVISION "The revised task." --due 2027-01-07 --priority p1
hc undo ID            # most recent snapshot
hc undo ID 1          # a specific version
```

- Versions live under `system/hermitcrab/<identity>/memory/versions/<record-id>/` and are numbered; private per-record metadata beside that directory stores the model edit reason, source reference, model and time when available. `hc undo` restores a prior body as a new revision; it does not delete history. Forget and restore keep this private history hidden; purge removes it with the record.
- A stale revision is refused with `stale revision`. Re-read the record and retry.
- Corrections are audited as owner attempts and results.
- Checkboxes are not the only mutable body: task and goal statuses change through a validated lifecycle, and every status change is a normal revision.

The model's own correction path is `memory_correct`, which needs the inspected ID and revision and, for content edits, a short nonempty `reason`. The model composes the corrected `body` in its own words and preserves unrelated details. The host validates reason shape and stores it with the actual source turn, model and time in private revision history; the reason grants no permission and is never treated as proof of a source. A quoted-only message cannot authorize a change. After reading untrusted content, the assistant may still save or correct composed prose the person asked for unless the payload copies retrieved text or performs a structural action; successful host statuses and ordinary user-owned reads do not taint a turn. For a multi-sentence or multi-paragraph record, `replace` names one exact old paragraph or one exact old sentence from `memory_inspect`; the host replaces only that unit and preserves every other sentence, paragraph, separator and source. If `body` holds the whole corrected record instead of only the replacement unit, the host accepts it only when every unchanged byte before and after the target matches exactly; a body that would repeat another sentence refuses without writing. A multi-paragraph record requires `replace`, a multi-sentence paragraph refuses a shorter replacement so its sibling facts stay, and a repeated or inexact target refuses without writing. `append` adds new detail text, which may be one or more sentences. Write outcomes are recorded in the audit ledger and internal receipts; they are not appended as status labels to the chat reply. When a refused attempt is followed by a successful retry of the same operation in one turn, the internal receipt records the final confirmed result while a genuinely separate failed operation stays recorded separately. `hc revisions ID` exposes the stored reason, source and model with the pre-image; `hc undo ID` reverses the edit.

## Forgetting, suppression and restore

`forget` is suppression, not secure erasure. It does four things:

1. Adds a tombstone to a suppression ledger with the record ID, filename, revision and a content fingerprint.
2. Moves a recoverable copy into private state.
3. Removes the record from the vault.
4. Filters the record out of recall, prompt context, background learning, scheduled output and channel egress, and revalidates compacted summaries against raw history.

The ledger also matches by content fingerprint, so saving the same body again is refused while it remains forgotten; a differently worded copy is a different claim. `hc restore ID` brings the record back only when the archived bytes, revision and fingerprint still agree. If they do not, restoration refuses with an unresolved state rather than restoring something ambiguous.

```sh
hc forget ID
hc restore ID
```

Important limits:

- Forgetting local memory does not erase the provider's copy of anything already sent, earlier chat messages already stored as raw history, or operational backups. It stops HermitCrab from using or sending the detail again.
- Revoking hosted consent or forgetting a record does not recall data a provider already received.
- To remove a detail from local operational state entirely, restore a pre-detail backup or delete the workspace; both are heavy actions, so plan them.
- Interrupted forget and restore operations are recoverable, but they block further mutations on that record until reconciled. Inspect the record and use the command's message rather than deleting state.

### Remove a record permanently

If suppression is not enough, the owner can purge one record irreversibly. This is a two-command approval flow and both commands are mutating, so stop the gateway first (`hc gateway stop`).

```sh
hc approve purge facts RECORD_ID
hc purge facts RECORD_ID APPROVAL_ID
```

`hc approve purge` prints an approval object; use its `id` value as `APPROVAL_ID`. The approval is owner-bound, single-use, expires after one hour and is consumed by renaming it before the purge runs. The same form works for another memory category in place of `facts`, or for a store name in place of the category.

Purging deletes the record file and its saved versions from the vault. It is irreversible and cannot be undone with `hc undo` or `hc restore`. It does not remove the text from conversation transcripts, audit rows, backups already taken, or any provider that already received it. Audit evidence for the purge remains. For the full data-removal picture see [Privacy and security](../privacy-and-security.md).

## Sleep: one background learning job

Sleep replaces extraction, reflection and journal synthesis with one bounded pass.
It is off for every fresh identity until you select its model:

```sh
hc config set background.sleep --off
hc config set background.sleep --default
hc config set background.sleep flavor
```
A hosted target prompts with the separate combined-evidence and cost disclosure in
an interactive terminal; headless use requires `--yes`, which prints the disclosure
and proceeds. Decline leaves Sleep and consent unchanged, and `--off` or local
targets never prompt. Confirming adds that model to hosted consent.

While the gateway runs, its scheduler checks due work about every 30 seconds and
runs one model job at a time. Sleep is eligible only after 30 minutes without
activity, at most once per identity per local day, including manual `hc tick`.
Manual ticks and the gateway share the same local-day reservation. Inputs combine
settled chat turns, tool failures or corrections, relevant changed notes and the day
context under local labels; current profiles and saved notes are supplied so Sleep
omits duplicate facts and style entries, while already saved sentences, forgotten
content, secrets and other identities are excluded. Credential filtering matches structural formats and
opaque-looking tokens; an unlabeled secret written as ordinary prose cannot be
reliably recognized and relies on Sleep's model route consent and your suppression
controls. Empty, unchanged, dismissed and ineligible work makes no request. The request has a 24,000-character input cap, 16,384 output tokens
and a 240-second timeout; a failed or uncertain send is never retried automatically.
Late and missed work is carried forward oldest first and journal output is labelled
as a partial day. Options are resolved as described in [Models and providers](models-and-providers.md).
A pinned local model never falls back to a hosted one, and legacy extraction,
reflection and journal settings and pending batches remain read-only for rollback.

### What one Sleep response may propose

- **Facts and corrections**: the model cites supplied turn and sentence labels
  and composes each `store` entry as one atomic durable fact in its own words;
  combined sentences may produce several atomic entries, and unrelated new facts
  in a correction turn remain available to Sleep. Supersession and retraction use
  optional `supersedes`/`retracts` references to earlier admitted entries, with
  optional exact proposed text to target one atomic fact from a shared sentence.
  Sensitive details are saved like any other durable fact unless the person asked
  not to retain them. The host validates labels, bounds, temporal order,
  uniqueness, contradictions, source provenance, authorization, revisions and
  suppression before applying; missing or invalid decisions reject without
  writing. Retraction writes nothing and superseded earlier proposals are omitted.
- **Topic merges** cover 2–12 notes connected by supplied pairs. The current
  prompt asks only for note labels and an optional short title; the host preserves
  every source claim, source and pre-image revision. Overlapping proposals are
  rejected before writing. Legacy admissions that still carry exact claim text
  and pairwise relation labels remain replayable and structurally validated, but
  those checks verify citation structure, not semantic truth. Claim deduplication
  merges only exact canonical text (NFC, trimmed and whitespace-collapsed) while
  unioning sources; accents, punctuation, signed numbers, times, conditions, roles
  and reordered frequency stay separate claims.
- **Reflection and profile**: at most one concrete lesson tied to a correction or
  failure, plus at most one `USER.md` or `IDENTITY.md` promotion request following
  existing caps, provenance, disclosure, reject, forget and restore rules.
- **Journal**: at most one entry for a supplied local day, citing its turns, appended
  with an idempotency marker and an explicit `Partial day` label. It is refused if
  any other proposal in the same response was rejected, needs review or is
  unresolved, so it never claims an unapplied change.
- **Failure behaviour**: an invalid, truncated, missing, oversized or hostile
  response writes nothing, records hashed/redacted metadata, makes no repair
  request, and leaves existing notes and edits untouched. A failed or interrupted
  send is not resent automatically. `hc status` shows Sleep off or its local/online
  destination, the last admission's reason, model, usage, applied changes, pending
  evidence and next eligibility, even after a later same-day budget tick;
  `hc config show` shows `background.sleep`.

## Profile promotion

A reflection fact can be promoted into a profile file. Promotion is host-controlled:

- The source record must still be a visible `facts` record, contain or supply the promoted text and carry the genuine source reference.
- The entry is appended as a bullet with a `<!-- memory:ID -->` tag inside the managed section, subject to the caps in [Customization](customization.md).
- At most one promotion per file per review, and at most six managed entries per file.
- A full profile, a malformed section or an unresolved transition means the preference stays in memory and is reported as skipped.

Review, correct, reject, forget and restore with `hc profile ...`. Reject suppresses the source memory as well as removing the bullet; forget keeps it recoverable. The assistant has a narrower `profile_manage` tool for the same operations when you ask for them in chat.

## Identity and workspace isolation

Every memory read, write, recall, store operation and background input is bound to the identity and workspace of the caller, then revalidated at access and again before egress. Background batches store the workspace and identity they were admitted for and refuse if either changes. The suppression ledger is per identity. Transcript search and export are identity-scoped.

This is application-level isolation. An OS account that can read the workspace files can read every identity's vault and the SQLite database. See [Workspaces and identities](workspace.md).

## Backlinks, the graph and the index

Because records use Obsidian wikilinks, the vault behaves as a graph in Obsidian:

- memory records link to the day's journal and to related records or goals;
- journal entries list related memory at the end when a job wrote them;
- store records link to their creation day's journal;
- backlinks in Obsidian show which records point at a note.

`Index.md` is generated, not authoritative:

```sh
hc index rebuild
```

It contains only visible (unsuppressed) memory records, grouped by category, and starts with a generated marker. If you replaced it with your own authored file, rebuild refuses to overwrite it. Forgetting or purging a record invalidates a generated index so it cannot present stale links; rebuild regenerates it.

## Inspecting, pausing and disabling learning

Useful commands:

```sh
hc status                          # enabled jobs and their destinations
hc config show                     # background settings and model choices
hc list reflections                # reflection records
hc show ID                         # one record, revision, provenance and body
hc recall QUERY                     # ranked recall with excerpts
hc list facts                       # stable order, no excerpts
hc whats-left                       # outstanding tasks, goals and follow-ups
hc store knowledge list             # knowledge records
hc journal list                     # journal days
hc session search TEXT              # earlier transcripts
hc audit list                       # owner and background actions
hc tick                             # run due work once with the gateway stopped
```

To stop Sleep without deleting anything, run `hc config set background.sleep --off`. Legacy `background.extraction`, `background.reflection` and `background.journal` keys and pending batches are retained for rollback but inert. To pause onboarding prompts specifically, use `hc onboarding pause`; that affects how much the assistant asks about you, not whether memory works. Read-only inspection of what was learned is always available through the commands above.

## What learning costs

- Chat-time capture through `remember` is part of the current turn's model request; there is no extra after-reply model call.
- Sleep makes at most one model request per identity per local day after 30 idle minutes, shared by manual `hc tick` and the gateway. Its input is capped at 24,000 characters, output at 16,384 tokens, and elapsed time at 240 seconds. Sleep requests low reasoning when supported. Lower model limits still apply.
- A hosted Sleep model bills that provider's usage; `--default` inherits a hosted chat model, while `--off` guarantees no Sleep requests. Legacy `extraction`/`reflection`/`journal` settings never run.

HermitCrab does not publish prices, keep an aggregate spend or token report, or provide a budget cap; your provider's own dashboard is the authority for usage and charges. Use `hc status` before enabling a hosted job to confirm its destination and model. The only detailed usage output is the debug `hc turn ...` command, which reports one turn and requires the gateway stopped.

## Related

- [Memory in everyday language](../user-guide/memory.md) — recall, correction, forget and undo without implementation detail.
- [Customization](customization.md) — profile files, provenance tags and skills.
- [Automation](automation.md) — how Sleep shares the scheduler with reminders.
- [Workspaces and identities](workspace.md) — isolation and private state.
- [Reference: workspace layout](../reference/workspace-layout.md) — exact paths and generated files.
- [Privacy and security](../privacy-and-security.md) — what learning sends off the machine.
