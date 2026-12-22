# Workspace layout

This page maps every file and directory HermitCrab creates inside a workspace and names what each one is for, which parts are authoritative and which are rebuildable. Use it when you inspect a workspace, plan a backup, open the vault in an editor such as Obsidian, or decide whether a file is safe to touch.

A workspace has three layers. The **vault** under `identities/<identity>/` is the human-readable part you own and can open in an editor. The **configuration** files at the workspace root are small and explicit. The **private state** under `system/hermitcrab/` is operational bookkeeping that belongs to the application; read it for diagnosis, do not edit it by hand.

```text
<workspace>/
├── workspace.json               configuration document (authoritative)
├── gateway.json                 channel transports and owner DM bindings (optional)
├── models.json                  local OpenAI-compatible connections (optional)
├── identities/
│   └── <identity>/              editable vault for one identity
└── system/
    └── hermitcrab/              private operational state
        ├── workspace-id
        ├── pi.sqlite            durable conversation and scheduling state
        ├── audit/               append-only audit trail
        ├── approvals/           single-use approval tokens
        ├── trash/               removed records, per identity
        └── <identity>/          per-identity private state
```

The default workspace is `~/.hermitcrab` with identity `owner`. Directories are created with mode `0700` and files with mode `0600`. Only that default root is created for you: if you pass an explicit `--workspace` path, create the directory yourself with mode `0700` before the first command.

## Workspace root

| Path | Kind | Purpose | Safe to edit? |
| --- | --- | --- | --- |
| `workspace.json` | Authoritative | Workspace ID, owner, identities, model registry, tuning, default model and interactive turn budget. | Use `hc config set`, `hc model ...` and `hc users ...`. Hand edits are unsupported. |
| `gateway.json` | Authoritative | Enabled Telegram/Nostr transports and explicit owner bindings. | Setup normally writes it. Hand edit only through the documented binding-repair and channel key-rotation recovery procedure, with the gateway stopped; keep mode `0600`, run `hc doctor`, restart. |
| `models.json` | Authoritative | Local OpenAI-compatible providers and their models. | Hand-edited or written by setup's local-model flow. Keep providers loopback-only. |
| `identities/` | Vault | One directory per identity. | Open as an Obsidian vault; edit Markdown records. |
| `system/` | Private | Operational state; never part of the vault view. | Do not edit. |

## The identity vault

```text
identities/<identity>/
├── IDENTITY.md                  the assistant's name, style and voice
├── USER.md                      what the assistant knows about you
├── GUIDANCE.md                  editable operational rules for the assistant
├── Index.md                     generated index of memory records
├── memory/
│   ├── facts/
│   ├── decisions/
│   ├── goals/
│   ├── tasks/
│   ├── reflections/
│   └── archive/YYYY/<category>/   archived terminal records
├── knowledge/
│   ├── articles/
│   ├── books/
│   ├── docs/
│   └── notes/
├── people/                      contact records
├── lists/                       checklist records
├── projects/                    project records with follow-up items
├── reminders/                   scheduled reminder records
├── scratchpads/                 per-conversation notes
├── journal/YYYY-MM-DD.md        one append-only file per local day
└── skills/                      optional owner-selected skills
    ├── enabled.json
    └── <name>/SKILL.md
```

### Profile files

| File | Purpose | Loading limit |
| --- | --- | --- |
| `IDENTITY.md` | The assistant's name, style, voice, values and operating principles. Loaded as trusted style, not authority. | Prompt projection 4,096 bytes; file limit 64 KiB |
| `USER.md` | Durable facts about the person: name, occupation, language, goals, standing preferences. | Prompt projection 2,048 bytes; file limit 64 KiB |
| `GUIDANCE.md` | Editable operational rules, in the spirit of an AGENTS file. | Up to 8,192 bytes loaded |

Keep these files human-readable. The app caps what it projects into a prompt, and a very large file is clipped rather than truncated silently in the editor. Learned additions keep their source record, are capped per review and can be reviewed, corrected, rejected, forgotten or restored with `hc profile ...`.

### Memory records

`memory/<category>/` holds one Markdown file per record. The filename is a readable hint: `<slug>-<uuid>.md`, where the slug comes from the title. The record's identity is the UUID in the frontmatter, so renaming a file does not change which record it is, and moving a file within its category is harmless.

```markdown
---
id: babd3585-eec9-48a9-ab3e-737f7f0bacd4
title: Prefers tea
type: facts
journal: "[[journal/2026-12-13]]"
provenance:
  - source: owner:cli
---
The owner prefers green tea in the morning.
```

- `id` is the authoritative record identity.
- `title` and the body are editable.
- `journal` links a record to the journal day where it was captured.
- `provenance` lists where the record came from; sources are short strings such as `owner:cli` or a conversation reference, not copies of the conversation.
- A `status` field appears on tasks, goals and decisions; valid values are listed in the command reference.

A fresh workspace creates all five category folders. A category folder appears when its first record is saved; an empty folder is harmless.

### Knowledge records

`knowledge/` is a library split into four collections: `articles`, `books`, `docs` and `notes` (the default). Knowledge files are named `<slug>.md` and carry a `collection` field that mirrors the folder, plus provenance such as a URL. The frontmatter field is authoritative. To reclassify by hand, update the field and move the file together; a record whose folder and field disagree is not a supported state. Re-ingesting an unchanged URL reuses the existing record; changed content updates it.

### Other stores

`people/`, `lists/`, `projects/`, `reminders/` and `scratchpads/` are flat record folders, one `<slug>.md` per record, each with frontmatter and a UUID. Checklists are ordinary Markdown task lines (`- [ ]` / `- [x]`) in a list record. Corrections to project, task, contact and checklist records keep exact pre-images in private state so `hc revisions ID` can inspect them and `hc undo ID [VERSION]` or `hc list undo REF` can restore them. A reminders record holds its schedule, status, destination and provenance; delivery receipts live in private state, not in the vault.

### Journal, index and skills

- `journal/YYYY-MM-DD.md` is one append-only file per day in the identity's time zone. Entries carry a local time heading and optional related-memory links. The file is never rewritten.
- `memory/archive/YYYY/<category>/` holds terminal records moved by `hc memory archive`. Archived records stay out of recall and prompts, keep their version snapshots, and are included in native archive bundles.
- `Index.md` is a generated map of the identity's records and links. It is rebuildable at any time with `hc index rebuild`; it is not a source of truth and deleting it loses nothing.
- `skills/` is optional. `skills/enabled.json` lists up to eight enabled skill names and each `skills/<name>/SKILL.md` is loaded up to 4,096 bytes. There is no runtime skill discovery: only the listed files load.

## Private state

`system/hermitcrab/` belongs to the application. It is deliberately outside the vault so an editor or vault sync does not expose queues, credentials or replay evidence.

### Workspace-level state

| Path | Purpose | Notes |
| --- | --- | --- |
| `workspace-id` | The workspace UUID copied from `workspace.json`. | A mismatch refuses with `workspace binding changed`. |
| `pi.sqlite` | Durable conversation, compaction, scheduling and recovery state. | Owned by the durable runtime. Includes `-wal` and `-shm` companions while running. Never edit or copy one file out of the set. |
| `audit/audit.jsonl` | Append-only audit events for owner and model actions. | Rotates into `audit/archive/audit-*.jsonl` at 256 KiB per file; at most five archives are kept and older ones are deleted. See the retention note below. |
| `approvals/` | Single-use approval tokens for `purge` and `import`. | Expire after one hour; a consumed token is renamed `.used` and then cleaned up. Do not copy between workspaces. |
| `trash/<identity>/` | Records removed with `hc store ... remove`. | Kept for the identity so a removal is inspectable; not offered in normal reads. |

The audit trail is metadata, not a transcript: it holds event names, timestamps, identity, tool names, digests and status, not message bodies or credentials. Owner CLI commands appear as `owner.attempt`/`owner.result` rows where that command path writes them; `hc config set` changes (including hosted consent) are not audited. Web-search phrases and a reminder's title or body can appear in some rows, so treat the audit directory as private. Consent and configuration changes are not currently audited. Retention is bounded: `audit.jsonl` rotates at 256 KiB into `audit/archive/`, at most five archives are kept, and the oldest is deleted after that. To retain evidence for longer, copy the whole `audit/` directory during a backup or on a schedule; workspace backups include it.

### Per-identity state

Each identity has its own private directory, `system/hermitcrab/<identity>/`. Table prefixes inside `pi.sqlite` isolate conversation access per identity as well.

| Path | Purpose |
| --- | --- |
| `auth.json` | Stored provider credentials for this identity. Written by `hc provider login` and `hc provider logout`. Never hand-edit. |
| `mcp.json` | Allowlisted loopback MCP servers for this identity. Hand-configured. |
| `onboarding/state.json` | Onboarding counters and status. |
| `onboarding/audit.jsonl` | Onboarding evidence fingerprints, rotated into `onboarding/archive/`. |
| `onboarding/USER.md.unresolved`, `onboarding/IDENTITY.md.unresolved` | Markers for an interrupted profile transition. Their presence blocks the affected write until it is resolved. |
| `onboarding/versions/USER.md/`, `onboarding/versions/IDENTITY.md/` | Numbered `000000000001.md` pre-images for profile edits. |
| `memory/versions/<record-id>/<order>.md` | Numbered pre-images for corrected memory records. |
| `memory/versions/<record-id>.json` | Private per-record revision metadata: edit reason, source reference, model, action and time when available. Removed with the record on purge. |
| `memory/forgotten.md` | Suppression ledger: which records are forgotten, with their revisions and fingerprints. |
| `memory/forgotten/<record-id>.md` | Recoverable copy of a forgotten record. |
| `corrections/` | In-flight correction intents and their `.status` markers, used to finish or resolve an interrupted correction safely. |
| `store-versions/<store>/<record-id>/<order>.md` | Numbered pre-images for everyday-store edits, used by `hc revisions` and `hc undo` (and `list undo` for checklists). |
| `store-versions/<store>/<record-id>.json` | Private revision metadata for the same edits: reason, source, model, action and time when available. |
| `history.json` | Archived conversations and entries kept for search and export after live state rolls out. |
| `history/chat` | Terminal input history, one line per submitted message. A convenience, not a transcript. |
| `sleep/` | Sleep admissions (`admissions/YYYY-MM-DD.json`), `consumed/` replay markers and `scan.json`. |
| `extraction/`, `reflection/`, `journal/` | Retained legacy background batches, replay markers and history; preserved read-only for rollback and never replayed. |
| `receipts/<sha256>.json` | Reminder delivery receipts. |
| `gateway/` | Live gateway state: `local.sock`, `local-session.json`, `pending.json`, `local-outbox.jsonl`, `chats/<route>.json`, `receipts/<sha256>.json`, `outbox/<sha256>.json` and `welcome-<route>.json`. |
| `archive-stage/` | Temporary staging used by `hc archive import`. Safe to remove only when no import is running. |

### Outside the workspace

| Path | Purpose | Included in workspace backups? |
| --- | --- | --- |
| `~/.hermitcrab-nostr/<workspace-id>.key` | The assistant's Nostr secret key, mode `0600`. | No — back it up separately and keep it private. |
| `~/.config/hermitcrab/gateway.env` | Optional environment file for the systemd user unit, mode `0600`. | No |
| Installed program (`~/.local/lib/node_modules/hermitcrab`, `~/.local/bin/hc`, `~/.local/bin/hc-demo`) | The executable. | No |
| Optional private Node.js runtime (`~/.local/lib/hermitcrab/node`) | Created by the kit installer when Node.js 22.19+ was missing; the `hc` launchers use it. Reinstalling reuses it. | No |
| Shell profile lines (`~/.profile`, `~/.bashrc`, `~/.zshrc` and similar) | The installer adds `<prefix>/bin` to `PATH` once when it is missing. Set `HERMITCRAB_NO_PATH_SETUP=1` to skip. | No |
| A backup destination you choose | Operational clone or encrypted archive. | Not part of the live workspace |

## Permissions guidance

- Keep the workspace directory tree at `0700` and files at `0600`, as the app creates them. The optional system service sets `UMask=0077` for the same reason. If you create the workspace root yourself, set it to `0700` before running `hc`: the app creates its own subdirectories privately but does not change the mode of a directory it did not create.
- Do not loosen permissions to let another account read the vault. The live workspace is plaintext Markdown, JSON and SQLite; account separation and disk encryption are the real protection.
- Keep the assistant key file, `auth.json`, the service environment file and backup archives private. They are the only files that grant access rather than describe it.
- A backup archive contains credentials and private state. Keep encrypted backups encrypted and never place a clone in a shared or synchronised folder.
- Do not delete files under `system/hermitcrab/` as a troubleshooting step. Stop the gateway and use the diagnostics and recovery pages instead; deleting queues, receipts or snapshots can lose a delivery or make a correction unresolved.

## What backups include

`hc backup create PATH` copies the **entire workspace root**: both config files, `models.json`, every identity vault, `gateway.json`, `pi.sqlite` with its companions, the audit trail, approvals, receipts, queues, suppression ledger and version snapshots. It writes a `backup.json` manifest with the workspace UUID and a SHA-256 tree digest, then verifies the copy. A destination must be outside the workspace and empty.

Copying only `identities/` preserves your Markdown but not suppression, pending jobs, delivery receipts, queues or conversation history. Restoring into an empty directory with `hc backup restore PATH` verifies the manifest digest and refuses on mismatch. `--encrypt` writes a single age-encrypted file instead of a directory.

The assistant Nostr key and the service environment file live outside the workspace and are not included; back them up separately. Installed program files are replaceable and are not included either.

## Naming conventions

| Item | Convention |
| --- | --- |
| Identity directory | Slug `^[a-z][a-z0-9_]{0,31}$`, default `owner` |
| Memory file | `<slug>-<uuid>.md` under its category |
| Other store file | `<slug>.md` under its store, with `-2`, `-3` on name collisions |
| Knowledge file | `<slug>.md` inside one collection folder |
| Journal file | `YYYY-MM-DD.md` in UTC |
| Snapshot files | Twelve-digit order, starting at `000000000001.md` |
| Audit rows | JSON Lines, one event per line |
| Approval token | `<uuid>.json` |

Record identity always comes from frontmatter, never from the filename. You can rename a record file for readability; keep the frontmatter `id` unchanged.

## Related

- [Command reference](commands.md) — commands that read or write these paths.
- [Configuration reference](configuration.md) — the root JSON files in detail.
- [Permissions](permissions.md) — path zones, approvals and identity isolation.
- [Backup and recovery](../operations/backup-and-recovery.md) — cloning, restoring and drills.
- [Obsidian](../user-guide/obsidian.md) — opening and navigating the vault.
- [Memory and learning](../advanced/memory-and-learning.md) — provenance, suppression and rebuilds.
- [Workspace administration](../advanced/workspace.md) — moving and multiple workspaces.
