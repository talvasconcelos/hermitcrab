# Obsidian

This page explains how to open a HermitCrab identity as an Obsidian vault, what the folders and links mean, how to make safe edits, and how to recover if something goes wrong. It assumes no Obsidian experience and is for the owner of a workspace who wants to browse and edit memory as a graph rather than through the terminal. Obsidian is optional: HermitCrab stores ordinary Markdown and does not require any particular editor.

## What Obsidian is and why use it

Obsidian is a local Markdown application. A **vault** is simply a folder on your computer that Obsidian opens and indexes. It does not move your notes to a server, and it does not create a new file format: the files stay `.md` files you can read with any editor.

Using Obsidian with HermitCrab gives you:

- a navigable file tree instead of shell commands;
- a backlinks panel that shows which records link to the one you are reading;
- a graph view of how memories, journal days and records connect;
- comfortable editing of the same files the assistant reads on its next turn.

You can skip Obsidian entirely. Everything here is also accessible through the assistant and the `hc` commands.

## Find the folder to open

Open an **identity folder**, not the workspace root. The default is:

```text
~/.hermitcrab/identities/owner/
```

If you use a different identity or workspace, the shape is the same: `<workspace>/identities/<identity>/`. `hc users list` shows identity names. A different workspace passed with `--workspace` has its own identities folder.

Open this folder as a vault:

```text
~/.hermitcrab/identities/owner
```

Do **not** open `~/.hermitcrab` itself. The workspace root also contains private operational state under `system/hermitcrab/`: transcripts in a SQLite database, suppression ledgers, version snapshots, receipts, credentials and trash. Those are not knowledge files and must not be edited, indexed, synced or shared. Opening the whole workspace in Obsidian makes them visible as notes and invites accidental edits. If you already did, close that vault and open the identity folder instead; nothing is changed by looking, but do not edit what you find there.

## Open the folder as a vault

In Obsidian's first-run screen or vault switcher:

1. Choose **Open folder as vault**.
2. In the file browser, select `~/.hermitcrab/identities/owner` (the identity folder itself).
3. Click **Open**.

Obsidian adds a hidden `.obsidian/` settings folder inside the vault. Keep it; it holds your theme, hotkeys and plugin settings. Do not create a second vault inside the identity folder — nested vaults make indexing and links confusing.

Obsidian's own documentation covers the same flow under "Create a vault" and "Manage vaults". The exact labels can change between versions; the important part is that the vault path is the identity folder.

## What you will see

The folders exist as you create records. A used workspace might look like this:

```text
owner/
├── IDENTITY.md
├── USER.md
├── GUIDANCE.md
├── Index.md
├── memory/
│   ├── facts/
│   ├── decisions/
│   ├── goals/
│   ├── tasks/
│   └── reflections/
├── knowledge/
│   ├── articles/
│   ├── books/
│   ├── docs/
│   └── notes/
├── people/
├── lists/
├── projects/
├── reminders/
├── scratchpads/
└── journal/
    └── 2026-12-13.md
```

| Item | What it is |
| --- | --- |
| `IDENTITY.md`, `USER.md`, `GUIDANCE.md` | The editable personality and profile files described in [Personality and preferences](personality.md) |
| `Index.md` | A generated index of memory records grouped by category |
| `memory/<category>/*.md` | Facts, decisions, goals, tasks and reflections |
| `knowledge/<collection>/*.md` | Saved articles, books, docs and notes |
| `people/*.md` | Contact notes and structured contact fields |
| `lists/*.md` | Checklists |
| `projects/*.md` | Project records whose bodies can contain follow-up checklists |
| `reminders/*.md` | Reminder messages and their private scheduling fields |
| `scratchpads/*.md` | Session scratch notes |
| `journal/YYYY-MM-DD.md` | One append-only journal entry per local day |

Filenames are human-readable hints such as `draft-the-brief-ab1bbf68-3029-4ab7-9f3b-0ec707ed99bd.md`. The UUID inside the file is the record's identity. Renaming the file is safe for the record, but links written to the old name will not resolve until the index is rebuilt or the links are updated.

Every memory and everyday record begins with YAML frontmatter between `---` lines:

```yaml
---
id: ab1bbf68-3029-4ab7-9f3b-0ec707ed99bd
title: Draft the brief
type: tasks
journal: "[[journal/2026-12-13]]"
due: 2027-01-08
provenance:
  - source: owner:cli
---
Draft the Linden brief by Friday.
```

The body below the frontmatter is the content the assistant reads.

## Navigate memories and journal entries

If `Index.md` is not present yet, generate it with `hc index rebuild`. Then start with `Index.md`: it lists generated links by category, for example `[[memory/facts/likes-oolong-tea-...]]`. Clicking one opens the record. The index is a convenience, not the source of truth: it can be rebuilt from the records at any time with `hc index rebuild`, and hand edits to it are lost the next time it is rebuilt.

To move from a record to its day, open the `journal` property. Memory records carry a wikilink such as `"[[journal/2026-12-13]]"`; clicking it opens that day's journal. Journal files are append-only narratives with a timestamped heading per entry. They are not rewritten by the assistant, so editing an old entry is possible but unusual; prefer adding a new note.

Use Obsidian's search and quick switcher to find a title when you do not know the category. Inside a record, a checklist line such as `- [ ] Milk` is a normal Markdown task; ticking it in Obsidian's reading view changes the file exactly as the assistant's checklist tools would.

## Backlinks and related links

Obsidian's Backlinks core plugin shows every note that links to the one you are reading. HermitCrab's links are ordinary wikilinks, so they work in that panel:

- A memory record's `journal:` property links it to a day.
- The `related:` frontmatter field links records you explicitly connected.
- `Index.md` links every memory record by category.
- Knowledge and other store records store the creation date as a bare date link. Unlike a memory record's `journal/YYYY-MM-DD` link, that bare date may appear as an unresolved link unless a matching note exists.

The graph therefore grows from real relationships, not decoration. A record with no inbound links still appears in its folder and in `Index.md`, but it is isolated in the graph until something references it. The generated index is rebuildable; the record files and their links are the durable part.

## Graph view

Graph view is an Obsidian core plugin that visualizes the links in the vault. Open it from the command palette with **Graph view: Open graph view**, or from the ribbon, depending on your Obsidian version. Circles are notes (nodes), lines are internal links, and a note with more inbound links appears larger. Clicking a node opens the note; hovering highlights its connections; the scroll wheel or the `+` and `-` keys zoom.

Use the graph to spot clusters — for example, a project record surrounded by its tasks and journal days — and isolated notes that were saved but never linked. The graph reflects links only. It does not show that a record is suppressed, pending review or unreadable; those states live in HermitCrab, not in the graph.

Obsidian also has a local graph and search filters. They are Obsidian features, not HermitCrab data, and do not change the assistant's memory.

## Safe editing

Direct file edits are read by the assistant on the next turn. A few rules prevent damage:

- **Never change or remove the `id:` frontmatter field.** It is the record's identity. Duplicating it creates an "ambiguous record ID" error; changing it disconnects the record from versions, suppressions and links.
- **Keep the YAML valid.** Do not delete a `---` fence, add tabs where YAML expects spaces, or leave an unclosed quote. Invalid frontmatter makes the record unreadable and the assistant reports an error instead of guessing.
- **Keep files UTF-8 text.** Obsidian writes UTF-8; do not paste binary content into a note.
- **Memory bodies are editable.** Fixing a sentence by hand is allowed. It bypasses the assistant's correction journal, so prefer the correction commands when you want a version snapshot and a clear provenance trail.
- **Profiles follow their own rules.** Keep the managed headings, bullet format and `<!-- memory:UUID -->` comments described in [Personality and preferences](personality.md).
- **Reminder scheduling fields are operational.** You can edit the title and message body, but do not edit `schedule`, `next_due_at`, `occurrence`, `status` or `enabled`. Use [Reminders](reminders.md).
- **Checklist lines must stay flat.** In lists and projects, a checklist line is `- [ ] text` or `- [x] text` at the start of the line, outside fenced code blocks. Indented checkboxes are ignored by the parser; malformed bracket lines make the checklist unreadable.
- **Knowledge collection.** The `collection:` frontmatter field is authoritative and the folder mirrors it. To reclassify a record, update the field and move the file together; a mismatch is not supported. See [Workspace layout: knowledge records](../reference/workspace-layout.md#knowledge-records).
- **Do not edit `Index.md` by hand.** Rebuild it with `hc index rebuild`.
- **Do not retype forgotten content.** A record hidden by `hc forget` is suppressed by ID and content fingerprint. Retyping its text into a profile or note does not restore the source record and can create an unsourced duplicate. Use the restore commands.

For a batch of edits, stop the gateway first with `hc gateway stop`. While the gateway runs, its writer lease blocks most local `hc` writes; ordinary reads still work. Single-note edits are read on the next message without a restart.

## How edits affect later recall

Memory and knowledge are read from Markdown when needed. There is no separate index to refresh before recall, and no import step. Consequently:

- Editing a body changes the next answer that reads it.
- Editing a profile changes the next turn that loads the profile, within its prompt byte cap.
- Adding a record with a new UUID makes it available immediately.
- Breaking valid Markdown can make the affected memory or store reads fail until fixed; the assistant reports the failure rather than using partial data.
- Moving a file between knowledge collections does not reclassify it by itself; apply the frontmatter rule above and move the field with the file.
- Renaming a file leaves the record findable by ID, but inbound wikilinks to the old path break. Rebuild the index and fix links if the graph matters.

## Conflicts, invalid edits and recovery

Obsidian is a text editor, not a transactional client. Two kinds of mistakes are common: an invalid edit (broken YAML, duplicated ID) and a conflict (two copies of the vault, or an edit racing a record write). Recover in this order:

1. **Undo in Obsidian** if the change is still in the editor.
2. **Obsidian's File recovery core plugin**, if enabled, keeps periodic full snapshots of notes. Find it under **Settings → File recovery** in Obsidian and restore a previous version. It is a recovery aid, not a backup solution, and its retention is limited.
3. **HermitCrab record versions.** Memory and everyday-store corrections keep exact pre-images in private state; inspect them with `hc revisions ID` and reverse them with `hc undo ID [VERSION]`. Checklist changes can also be reversed with `hc list undo REF [VERSION]`. Profile edits keep versions under the private onboarding state and can be corrected with `hc profile correct`, or restored with `hc profile restore`. A manual edit that changed the file on disk conflicts with an older revision and is left untouched.
4. **A backup.** If a file is invalid beyond repair or a sync created duplicate IDs, restore the workspace from an operational backup. Stop the gateway first; never restore into a running workspace. See [Backup and recovery](../operations/backup-and-recovery.md).

After any repair, confirm the record is readable:

```sh
hc list
hc show ID
hc index rebuild
```

If `hc list` reports `invalid fact frontmatter`, `invalid fact ID` or `ambiguous record ID`, fix the specific file before using memory further. Do not delete the file to silence the error — that discards the record.

## Syncing and sharing the vault

The identity folder is plain text. Anything that syncs or shares a folder will send those files somewhere:

- **Obsidian Sync or a third-party sync tool** uploads your profiles, memories, knowledge and journal to that service. HermitCrab does not encrypt the live workspace at the application level.
- **Sharing the vault** shares the same personal content. Treat it like sharing a diary, not a settings folder.
- **Obsidian plugins** can read the vault. Install only plugins you trust, and remember that a plugin's own network behaviour is outside HermitCrab's control.
- **Two devices editing the same vault** can create conflict copies or duplicate IDs. HermitCrab assumes one gateway per workspace; overlapping edits are outside its control. If a sync tool produces a duplicate, fix it from a known-good version rather than keeping both.
- **Back it up separately.** Sync is not a backup, and Obsidian's file recovery is not a backup. Use `hc backup create PATH` for operational recovery; see [Backup and recovery](../operations/backup-and-recovery.md).

## What belongs to knowledge and what belongs to private state

Editable, knowledge-like files are the ones inside the identity folder: profiles, memory, knowledge, people, lists, projects, reminders, scratchpads, journal and the generated index. Edit them with the rules above.

Do not edit:

- `system/hermitcrab/` — transcripts, onboarding state, suppression ledgers, version snapshots, receipts, audit trail, trash and credentials;
- `workspace.json` and `gateway.json` — not vault content. Use `hc config`, `hc users` and `hc setup` for normal changes. Binding corrections and channel key rotation use the documented procedures with the gateway stopped: [Telegram](../getting-started/telegram.md), [Nostr](../getting-started/nostr.md) and [Gateway operations](../operations/gateway.md). Do not improvise field edits; `hc doctor` checks the result;
- `auth.json` or any file containing a token or key;
- anything in another identity's folder.

Editing operational state directly bypasses the checks that keep recall, delivery and credentials consistent. Config files are the exception only through the documented procedures above; do not improvise other edits. If a problem seems to require one, stop and use the documented recovery path or ask for help via [Troubleshooting](../troubleshooting.md).

## Related

- [Personality and preferences](personality.md) — the profile files you will edit most often.
- [Memory](memory.md) — records, corrections, forgetting and restoring.
- [Research and files](research-and-files.md) — knowledge records and attachments.
- [Tasks and lists](tasks-and-lists.md) — checklist syntax and project follow-ups.
- [Backup and recovery](../operations/backup-and-recovery.md) — a real backup, unlike sync or file recovery.
- [Advanced workspace](../advanced/workspace.md) — workspace and identity layout.
- [Reference: workspace layout](../reference/workspace-layout.md) — every file and which are authoritative.
