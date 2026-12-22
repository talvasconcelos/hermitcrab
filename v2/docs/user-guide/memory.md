# Memory

This page explains what HermitCrab remembers about you, how to ask it to remember or explain something, and how to inspect, correct, forget and restore what it knows. It is written for the owner of a workspace, not for a developer. The outcome is that you can see the assistant's memory as ordinary editable Markdown, verify a claim against its record, and change or remove it with confidence.

## What HermitCrab remembers

Memory is stored in your identity folder, by default `~/.hermitcrab/identities/owner/`. Each record is a Markdown file with YAML frontmatter, and every record has a UUID in that frontmatter. The UUID is the record's identity; the filename is only a human-readable hint, so renaming a file does not change which record it holds.

| Kind of memory | Where it lives | What it is for |
| --- | --- | --- |
| `facts` | `memory/facts/` | Durable details about you, your routines and preferences |
| `decisions` | `memory/decisions/` | Choices you made, kept with their status (`active`, `superseded`) |
| `goals` | `memory/goals/` | Outcomes you are working towards |
| `tasks` | `memory/tasks/` | Commitments with an optional due date, priority and status |
| `reflections` | `memory/reflections/` | Behaviour lessons and session reviews written by Sleep |
| Profile entries | `USER.md`, `IDENTITY.md` | Standing preferences promoted for the prompt |
| Journal | `journal/YYYY-MM-DD.md` | One append-only narrative entry per local day |
| Knowledge | `knowledge/<collection>/` | Saved web pages, notes and documents |
| People | `people/` | Contact records with notes, aliases, roles and interactions |
| Lists, projects, reminders, scratchpads | `lists/`, `projects/`, `reminders/`, `scratchpads/` | Everyday working records |

On top of the records, HermitCrab keeps the conversation transcripts in a private database under `system/hermitcrab/`. Transcripts are history, not memory: the assistant searches them only when you ask about an earlier conversation. They are also not part of the editable vault.

## Asking the assistant to remember something

Talk to it normally, in your own words. The assistant writes a concise stored fact or summary and binds it to your message as its source; you do not need to dictate exact stored wording.

```text
You:  Remember that I prefer short agenda bullets and that I drink oolong tea in the afternoon.
It:   I've saved both.
```

*Example conversation. The assistant's exact wording will vary.*

The host adds a short receipt line such as `Saved.`, `Updated.`, `Unchanged.`, `Pending review.` or `Failed.` after a storage operation, based on the confirmed result. A reply with no operation has no host receipt. When a refused attempt is retried and the same operation succeeds later in the turn, the receipt shows only the final confirmed outcome; a genuinely separate failed operation still appears as `Failed.`. When a turn mixes outcomes, each line names its operation order and safe tool label, for example `Failed (operation 1: memory_correct).` and `Updated (operation 2: memory_correct).`.

The assistant may save a fact on its own when you state something lasting, and it may ask whether a detail is worth keeping. You can also be explicit about what kind of record you want:

- "Save that as a task due Friday." — a task with a due date.
- "That's a goal, not a task." — a goal record.
- "We decided to use the smaller supplier. Remember that decision." — a decision.
- "Add milk and bread to my shopping list." — a checklist, not a task.
- "Keep this article as knowledge." — a knowledge record with the source URL.

Locally, the same records can be created directly:

```sh
hc save facts "Likes oolong tea" "I drink oolong tea in the afternoon."
hc save tasks "Draft the brief" "Draft the Linden brief by Friday." --due 2027-01-08 --priority p1
hc save goals "Finish the report" "Finish the Linden report this quarter."
hc save decisions "Use the smaller supplier" "We chose the smaller supplier for the first run."
```

> **If a local command is refused:** if the output says `workspace already has a writer`, the gateway holds the workspace. Run `hc gateway stop`, repeat the command, then `hc gateway start`. Read-only commands and `hc forget`/`hc restore` work while the gateway runs.

Each command prints the category, title and new record ID:

```text
Saved facts "Likes oolong tea".
  b77b96e6-d6bf-4be7-a974-f334b34e6d62
```

Due dates and priorities apply only to `tasks` and `goals`. A due value is kept verbatim; a prose deadline such as "next week" is preserved as words rather than guessed into a date. Use an explicit date when you want the outstanding-work view to sort it.

## What the assistant may learn during conversation

Learning happens in several places, and none of them is a guarantee that every detail is remembered:

- **Explicit memory.** When you state a durable fact, the assistant can save a concise statement in its own words with provenance from your message.
- **Profile learning.** A standing preference about how you want it to speak or work can be promoted into `USER.md` or `IDENTITY.md`, linked to the source record. See [Personality and preferences](personality.md).
- **Sleep.** If enabled, one bounded Sleep pass after 30 idle minutes proposes grounded facts, reversible merges, at most one behaviour lesson, supported profile promotions and a partial-day journal from settled conversation, tool failures and relevant notes. It is off until you explicitly choose a model with `hc config set background.sleep`; hosted Sleep requires separate consent for that combined evidence. See [Configuration](../advanced/configuration.md) and [Advanced memory and learning](../advanced/memory-and-learning.md).
- **Explicit stores.** Knowledge, contacts, lists, projects and reminders are created only when you ask or use the matching tool.

The assistant is instructed to skip questions, one-off instructions, quotations and another person's details, and to route a reminder-only request to the reminder tool. It saves durable details, including sensitive or private ones, in its own words unless you ask it not to retain them; you can inspect, correct or forget them at any time. The host validates provenance, structure, permissions, revisions and suppression rather than interpreting wording.

## What it does not necessarily remember

Memory is a set of records, not a recording of everything. Important limits:

- A detail you mentioned but never saved is not memory. The assistant can search earlier chat when you ask, but it does not automatically carry every message forward.
- `/memory` in a channel lists saved facts, not tasks, decisions, goals, knowledge or contacts. Use the local commands for the full picture.
- Recall ranks by lexical overlap with the query, not semantics. A record written in different words can be missed; ask with a distinctive word from the saved text.
- Only a bounded slice of records is inserted into each turn. Many saved records can exist without all of them being relevant to a given answer.
- Forgotten records are excluded from recall and prompts, but they are not erased from transcripts, backups or provider logs.
- Malformed Markdown or ambiguous duplicate IDs are reported as errors instead of being guessed around. Fix the file before relying on memory.
- A hosted model can still ignore a memory it was given. The prompt is guidance, not a guarantee of behaviour.

## Asking what it knows about you

In any conversation, ask directly: "What do you remember about me?", "What have you saved about my work?", or "Do you know my preferred meeting time?" The assistant can search memory and inspect records before answering.

In Telegram and Nostr, the `/memory` command lists up to five saved facts and their sources. Narrow the list with a phrase: `/memory oolong` or `/memory meeting`.

Locally, use these commands:

| Command | What it shows |
| --- | --- |
| `hc list` | Every memory record with its category, status, due date and ID |
| `hc list facts` | One category: `facts`, `decisions`, `goals`, `tasks` or `reflections` |
| `hc recall QUERY` | Ranked lexical matches with excerpts and record IDs |
| `hc recall QUERY CATEGORY` | The same search restricted to one category |
| `hc show ID` | One record's title, category, ID and body |
| `hc whats-left` | Outstanding tasks, active goals, checklists, project follow-ups and reminders |
| `hc profile review` | Learned standing preferences and their source records |
| `hc store knowledge list` | Saved knowledge records |
| `hc store people list` | Contact records |

```sh
hc list facts
hc recall oolong
hc show b77b96e6-d6bf-4be7-a974-f334b34e6d62
```

```text
1 match for "oolong"

[facts] Likes oolong tea
  I drink oolong tea in the afternoon.
  b77b96e6-d6bf-4be7-a974-f334b34e6d62
```

## Review a memory suggestion

If Sleep finds a new detail with the same title as a different saved memory, it keeps the suggestion for you to review. In Telegram, Nostr or terminal chat, send `/review` to preview the first pending suggestion, or `/review 2` (item 1–100) to preview another. The preview shows the previous and proposed wording and the exact available commands in that chat. Natural-language requests cannot execute a review; the assistant may remind you to use the commands.

Decide in that chat within five minutes with one of the commands shown for the previewed item: `/review N 1` replaces the saved record, `/review N 2` keeps both memories, and `/review N 3` dismisses the suggestion. The first number must match the previewed item. Replace is shown and accepted only when there is one matching record in the same category. `/cancel` leaves the suggestion pending. Bare numbers and former phrases such as “Replace it” do not act.

If the memory changes while you decide, send `/review` again. The review runs locally. You can also inspect the pending list with `hc memory review` in a shell.

## Asking why it knows something

When a saved record shapes an answer, the assistant may add a short note naming it, for example "Memory used — oolong tea preference (record b77b96e6-…)." This is a claim about what informed the reply; the record ID is your handle for checking it. Ask "Why do you know that?" or "Show me where you learned that" if no note appears.

To inspect the record behind the claim:

```sh
hc show b77b96e6-d6bf-4be7-a974-f334b34e6d62 --json
```

The JSON output includes the frontmatter and its `provenance` entries. A source beginning with `pi:` points at an admitted conversation message; a source beginning with `owner:` is a local CLI or settings action; `url:` is an ingested web page. The assistant can also resolve the original sentence from the transcript when you ask for it. That original-entry lookup only works for records whose source is in this identity's conversations.

A profile entry is linked to its source record by the `<!-- memory:UUID -->` comment at the end of the bullet. `hc profile review` shows that link:

```text
- I prefer short agenda bullets in the morning. [325e5d44...]
  Learned from memory 10728136-4360-47ec-b8be-cb7124b6d2f9 — owner:cli
```

## Inspecting one memory

`hc show ID` prints the title, category, status, due date, priority, ID and body of one record. Use `--json` when you need the exact revision, frontmatter or provenance.

```text
Likes oolong tea
  facts · b77b96e6-d6bf-4be7-a974-f334b34e6d62

I drink oolong tea in the afternoon.
```

The revision is the SHA-256 of the file's exact bytes. It is what a correction or undo checks before writing, so a stale revision is refused rather than silently overwriting a newer edit:

```sh
hc show ID --json
```

In conversation, ask to inspect a record by ID or ask what a particular saved entry says. The assistant has an inspection tool and returns the same body and revision.

## Correcting a mistake

Correct in conversation by saying what is wrong and what you mean instead, in your own words: "That's wrong — I drink green tea in the afternoon now." The assistant inspects the record, then replaces its body with a concise edit in its own words and records a short reason so you can review and undo it. When you only add a detail, say to keep the existing note and add the new detail; the assistant appends it instead of replacing the note. It reports the outcome and keeps the old version. When one record holds several facts (several sentences or paragraphs), the assistant names the exact old sentence or paragraph to change, and only that unit is replaced; the other facts stay untouched. If the assistant sends the whole record as the replacement text, the host accepts it only when every untouched sentence and paragraph is copied byte-for-byte; a body that repeats another sentence is refused without writing. A single correction sentence will not silently replace a multi-fact record without selecting which sentence changes. The assistant answers saved-detail questions from the full record returned by recall, not just a short excerpt, and says plainly when a detail was never saved. Quoted or fenced material cannot authorize a change. After the assistant reads a webpage, file, knowledge record or earlier transcript, it can still save or correct useful information you asked for in its own words; copied retrieved text, reminders, status changes and profile controls are refused in that turn unless you state the change in a clean message.

Task wording can be corrected in chat with `memory_correct` together with `due` and/or `priority` (structured `p1` high, `p2` normal or `p3` low) scheduling metadata; status changes still use `record_status`. Locally, `hc correct ID REVISION BODY --due DATE --priority p1|p2|p3` updates the body and scheduling fields atomically on the same record. For contacts, `person_profile` update (or `store_correct` for the people store) updates notes and free-text role together while preserving the contact ID; conversational edits require a short reason.

Locally, correction needs the exact ID and revision:

```sh
hc show ID --json
hc correct ID REVISION "I drink green tea in the afternoon."
```

Copy the `revision` value from the JSON into that command. The result is:

```text
Corrected b77b96e6-d6bf-4be7-a974-f334b34e6d62.
```

A correction:

- replaces only the Markdown body;
- keeps the record ID, title (unless the title was auto-derived from the body), related links and both the original and correction sources;
- in conversation, stores the assistant's composed replacement with a short reason, the real source turn and model in private revision history; CLI edits stay literal, including negation, punctuation and non-Latin text;
- can append new detail (one or more sentences) without touching the existing body;
- writes a version snapshot of the previous body into the private workspace state;
- returns a new revision.

If the assistant misunderstands which record you mean, ask it to list the candidates and choose an exact ID. Two records with the same title and different bodies are deliberately sent to review instead of being merged. A curated title cannot be renamed in chat; when it names an old value, the body holds the current value and the title stays historical.

### Undoing a correction

`hc revisions ID` lists the current revision and ordered pre-images with their sources and timestamps, plus any stored edit reason, source reference, model and action. `hc undo ID` restores the most recent snapshot for a memory record (including tasks) or an everyday store record such as a project or contact. Optionally pass a snapshot order:

```sh
hc undo ID
hc undo ID 2
```

```text
Restored b77b96e6-d6bf-4be7-a974-f334b34e6d62 to an earlier version.
```

It is easier to read the current state first, then undo if needed. `hc undo` is for content versions. It is not the same as `hc restore`, which brings back a record hidden by `forget`.

## Forgetting and restoring

Forgetting hides a record from recall, prompts and further learning. It does not securely erase it. The file moves into the private operational state, and a suppression ledger records the ID and a content fingerprint. A recoverable copy remains locally, and the record can still be visible in conversation history and backups.

```sh
hc forget b77b96e6-d6bf-4be7-a974-f334b34e6d62
hc restore b77b96e6-d6bf-4be7-a974-f334b34e6d62
```

```text
Forgot b77b96e6-d6bf-4be7-a974-f334b34e6d62. It stays recoverable with: hc restore b77b96e6-d6bf-4be7-a974-f334b34e6d62
```

```text
Restored b77b96e6-d6bf-4be7-a974-f334b34e6d62.
```

In Telegram and Nostr, forgetting is a reviewed flow:

1. Send `/memory` to list saved facts. Narrow with a phrase if needed.
2. Send `/forget` followed by a distinctive phrase from the fact, for example `/forget oolong`. The bot shows the complete fact and a confirmation command such as `/confirm 1a2b3c4d`.
3. Send the exact `/confirm` command within five minutes, or `/cancel` to stop.

Then send `/undo` in the same chat within five minutes to restore it. While a fact is being reviewed, editing it makes the confirmation stale: send `/memory` again and start over.

The pending action is kept in memory for that chat route only. It is cleared by:

- sending `/cancel`;
- sending `/new`, which starts a fresh conversation;
- starting another forget request;
- restarting the gateway;
- letting the five-minute window expire.

A `/confirm` for a changed fact returns "That fact changed. Review it again with /memory." A `/undo` after memory has changed returns "Memory changed. Review it locally before restoring." Those messages mean the safe precondition no longer holds, not that the action was lost.

### What forgetting does not do

- It does not delete the record's history from the private transcript, earlier channel messages or backups.
- It does not remove content from provider logs if a hosted model previously saw it.
- It does not necessarily remove the text from derived records that quoted it before the suppression; the assistant refuses to save a forgotten quote again, but existing historical messages stay.
- It does not erase a reminder or a task that is a separate record.

Forgetting is suppression, not erasure. A visible record can be removed permanently with the purge flow below, but that still leaves copies in transcripts, provider logs and backups. Removing every local trace means restoring a backup made before the detail existed or deleting the whole workspace, and neither is a general-purpose "forget". See [Privacy and security](../privacy-and-security.md) for the full explanation.

### Which recovery command to use

| Command | Recovers |
| --- | --- |
| `hc undo ID [VERSION]` | An earlier body of the same record |
| `hc restore ID` | A record hidden by `forget` |
| `hc profile restore TARGET FORGOTTEN_ITEM REVISION` | A forgotten profile bullet and its source |
| `hc list undo REF [VERSION]` | An earlier checklist body |

### Remove a record permanently

`forget` is reversible suppression. `purge` is the irreversible removal of a visible record and its stored versions from the local workspace. It requires the owner identity and a single-use, time-limited approval for that exact record. Stop the gateway first:

```sh
hc approve purge facts ID
hc purge facts ID APPROVAL
```

The first command prints an approval object; copy its `id` into the second command. The token expires after one hour and works once:

```json
{
  "version": 1,
  "id": "c03b76fb-691b-4486-b0b0-4349a1ddf9cf",
  "workspace": "...",
  "identity": "owner",
  "action": "purge",
  "args": "...",
  "expires": "..."
}
```

`hc purge` then prints `{"id":"...","category":"facts","status":"purged"}`. The record file and its version snapshots are deleted. A forgotten record must be restored before it can be purged, because purge only accepts a visible record.

Purge does not remove conversation transcripts, earlier channel messages, provider copies, backups, journal entries or references that already mention the record. The audit trail records that the purge happened, without storing the body. It is permanent in the vault, not erasure everywhere. See [Privacy and security](../privacy-and-security.md).

Use `forget` when you may want the record back or only need it out of recall and prompts. Use `purge` only when you are sure the record and its versions should never return; there is no undo.

## Inspecting and editing knowledge and contacts

Knowledge and contacts are everyday stores, not memory categories. They share the record format but not the correction journal.

```sh
hc store knowledge list
hc store knowledge show ID
hc store knowledge save "Tea note" "Oolong is semi-oxidised." --collection notes
hc store knowledge remove ID

hc store people list
hc store people show ID
hc store people save "Ana Ribeiro" "Met at the design meetup. Prefers email."
```

Knowledge collections are `articles`, `books`, `docs` and `notes`. `hc ingest URL` saves a readable page into `articles` by default; `hc store knowledge save` defaults to `notes`. `--json` shows the collection and the `url:` provenance. To every other command, knowledge and people are flat stores: rename a file and it is still found by its UUID.

Contacts keep their structured fields — role, status, timezone, aliases, tags, primary flag and interaction log — through conversation tools. The local `store people` commands create and read the note but do not set those fields. Ask the assistant in chat to create a contact with a role and aliases, make one primary, log an interaction, or schedule a follow-up reminder. Follow-ups never contact the person.

To edit a knowledge record's body, edit its Markdown file directly (keep the `id:` frontmatter unchanged) or remove and re-create the record. There is no `hc store ... correct` command and no general knowledge-edit tool in chat. See [Obsidian](obsidian.md) for the safe editing rules.

## A fresh conversation is not a fresh workspace

These are different operations:

| Action | Conversation history | Saved memory |
| --- | --- | --- |
| `/new` or `hc session new` | Starts a new conversation; earlier transcripts stay on disk | Unchanged |
| `hc session reset REF` | Resets the named conversation | Unchanged |
| A new workspace (`--workspace PATH`, or a new install) | Empty | Empty; different identities folder |
| A new identity (`--identity NAME`) | Empty | Separate records in `identities/NAME/` |

Use `/new` when you want a clean thread without carrying the current topic. Use a fresh workspace only when you deliberately want a separate assistant with separate data.

## Memory across Telegram, Nostr and the terminal

All surfaces for one identity read the same records. A preference saved in a Telegram chat is available in the terminal conversation, and a task created with `hc save` is available to the assistant in Nostr. What differs is the conversation:

- Each channel conversation has its own transcript and its own `/new` thread.
- The `/memory` and forget review flow belongs to the channel chat where you start it; it is not a command that works in the terminal chat. In the terminal, use the `hc` commands on this page.
- A profile correction made in one channel changes the shared profile files, so the next turn on any surface sees it.
- A pending forget confirmation does not transfer to another channel or survive a restart.

If you are unsure which surface saved something, `hc list facts` shows the category, title and ID regardless of origin. `hc show ID --json` shows the provenance source.

## Why recall can occasionally fail

The assistant usually finds a relevant record when you ask with distinctive words. It can still miss for ordinary technical reasons:

- **Wording.** Recall is lexical, not semantic. "My morning drink" may miss a record saved as "oolong tea"; use a word from the saved text.
- **Budget.** Only a bounded number of records and bytes are inserted into a turn. A large memory can contain the answer without putting it in front of the model.
- **Suppression.** A forgotten record and anything matching its fingerprint are excluded from recall. `hc restore ID` is required to bring it back.
- **Damaged files.** A malformed frontmatter block, a missing `id:` or a duplicate ID makes the affected read fail loudly. Check `hc list` and repair the file.
- **Model behaviour.** A hosted model can ignore relevant context even when it is present. Asking directly — "Check your memory for my tea preference" — is more reliable than expecting it to volunteer.
- **Ambiguity.** Two titles with different content are held for review instead of being guessed. Resolve the duplicate before searching again.
- **Changes during the turn.** Corrections and forgetting re-check the revision; a concurrent edit can make an action return "stale revision" or "Memory changed", which means inspect again.

If a specific answer seems unsupported, ask for the record ID, inspect it, and correct or forget it. Do not assume the assistant is secretly retaining something outside the records and operational state described here.

## Related

- [Personality and preferences](personality.md) — standing preferences, profile review and correction.
- [Tasks and lists](tasks-and-lists.md) — tasks, goals, decisions and checklists.
- [Reminders](reminders.md) — scheduled messages and delivery receipts.
- [Research and files](research-and-files.md) — knowledge records, ingesting URLs and attachments.
- [Obsidian](obsidian.md) — inspect and edit memory as a vault.
- [Privacy and security](../privacy-and-security.md) — what local-first does and does not mean.
- [Reference: commands](../reference/commands.md) — exact `hc save`, `show`, `correct`, `undo`, `forget` and `restore` syntax.