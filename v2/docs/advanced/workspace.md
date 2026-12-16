# Workspaces and identities

This page explains what a workspace is, how identities work inside one workspace, what the isolation guarantees do and do not cover, and how to move or duplicate a workspace safely. It is for owners who run HermitCrab on a machine or server and want to understand the storage model before changing it. The exact file list is in [Workspace layout](../reference/workspace-layout.md); backup procedure is in [Backup and recovery](../operations/backup-and-recovery.md).

## The workspace

A workspace is one directory that holds everything HermitCrab knows for one owner: the editable vault, the session database, delivery and scheduling state, credentials, receipts and audit trail. It is created by `hc setup` or `hc init`. The default is `~/.hermitcrab`.

```sh
hc                                    # default workspace, owner identity
hc --workspace ~/work-assistant status
hc --workspace ~/work-assistant --identity assistant chat
```

`--workspace PATH` and `--identity ID` must come before the command. Only the default `~/.hermitcrab` is created for you. An explicit `--workspace` path must already exist as a real directory: create it yourself with mode `0700` before running `hc init`, `hc setup` or any other command against it. The path must be canonical; a symlinked workspace path is refused. HermitCrab writes its own files with mode `0600`.

Inside a workspace:

```text
<workspace>/
  workspace.json                 policy: owner, identities, models, consent, jobs
  gateway.json                   optional remote channels and owner bindings
  models.json                    optional local model providers
  identities/<identity>/         the editable vault (open this in Obsidian)
  system/hermitcrab/             private operational state, never the vault
    workspace-id                 binds the directory to workspace.json's id
    pi.sqlite                    conversations, submissions, scheduled tasks
    <identity>/                  per-identity private state: credentials, receipts,
                                 suppression ledger, correction intents, pending jobs
    audit/audit.jsonl            owner and delivery audit trail
```

The vault is human-readable Markdown. The `system/` tree is not: it holds JSON, SQLite and JSONL state that programs own. Do not edit or delete it by hand; use the commands in this documentation and [Troubleshooting](../troubleshooting.md).

## The single-owner model

One workspace has one owner identity. `init` and `setup` create it as `owner`; `workspace.json` records it in the `owner` field. The owner is the only identity that can:

- run the gateway and therefore use Telegram and Nostr;
- run owner administration: adding, suspending and restoring identities, changing another identity's model or hosted consent, managing backups, exporting and importing archives, purging records;
- perform scheduled channel delivery and background learning, because those run inside the owner's gateway.

Everyone else in the workspace is an ordinary identity. Ordinary identities can use local terminal commands scoped to their own identity root and their own memory, lists, knowledge and credentials. They cannot run a gateway, so they are not reachable from Telegram or Nostr in this release. This is a deliberate, conservative access model, and it is also a limitation: a second identity is a separate personal context, not a multi-user account system.

## Identities

Identities are created with:

```sh
hc users add assistant
hc users list
hc users status assistant
```

Adding an identity creates its vault root, its memory categories and its profile files, plus its private state and onboarding state. Hosted access stays disabled until you grant it. New identities have no model selected unless you set one:

```sh
hc users model assistant flavor
hc users hosted assistant openrouter/example-model
hc config set timezone Europe/Lisbon            # current identity only
hc --identity assistant config set timezone UTC # the assistant identity
```

Lifecycle commands mutate policy only; they never delete user data:

```sh
hc users suspend assistant    # active: false; commands for it refuse "identity disabled"
hc users resume assistant     # active: true (unless archived)
hc users archive assistant    # active: false and archived: true
hc users restore assistant    # active: true, archived flag removed
```

The owner identity cannot be suspended or archived. Every lifecycle change is reversible with the matching command.

Each identity has its own:

- **Vault**: `identities/<slug>/` — profiles, memory categories, knowledge, people, projects, lists, reminders, journal, scratchpads.
- **Private state**: `system/hermitcrab/<slug>/` — credentials in `auth.json`, suppression ledger, correction intents, versions, receipts, onboarding state, Sleep admissions and retained legacy background batches.
- **Model, hosted consent, time zone and Sleep setting**, stored inside its `workspace.json` entry.
- **Conversation scope**: live sessions are stored in the shared SQLite database under an identity table prefix and are filtered by identity when read. Transcript search and export are scoped to the identity.

## Workspace policy: `workspace.json`

`workspace.json` is the authoritative policy document. It is validated as a whole before every read and write, so a malformed edit is refused rather than partially applied. Change it through `hc` commands, not by hand.

| Field | Meaning |
| --- | --- |
| `version`, `disposable` | On-disk format markers. |
| `id` | Workspace identifier used in bindings and receipts. |
| `owner` | Identity slug with administrative rights. |
| `identities` | Per-identity entries: `active`, optional `archived`, `hosted` (`enabled`, `models` allowlist), optional `model`, optional `timezone`, optional `background` job settings. |
| `models` | Named model registry, at most 64 aliases. |
| `modelTuning` | Optional per-`provider/modelId` reasoning and output-token overrides. |
| `defaultModel` | Workspace default alias, if any. |
| `interactiveMaxTurns` | Interactive tool-round ceiling; absent means 20. |

The file contains no credentials and no conversation data. Credentials are separate, in `auth.json`, so you can share or inspect policy without exposing secrets. If `workspace.json` is damaged, `hc doctor` reports it and suggests repairing it or restoring a backup; do not hand-merge it.

The private `workspace-id` file in `system/hermitcrab/` binds the directory to the `id` in `workspace.json`. A mismatch refuses operations with "workspace binding changed"; that is a corruption signal, not a prompt to delete the file.

## Isolation guarantees and their limits

HermitCrab enforces application-level isolation. It is real, and it is not an operating-system sandbox.

What is enforced:

- **Identity and workspace come from trusted bindings**, never from model arguments or message text. A request is authorized for the identity whose command or channel path was used.
- **Path zones.** A non-owner identity can read and write only inside its own identity root. The owner can reach the rest of the workspace. System paths such as `/etc`, `/usr`, `/proc` and `/var/lib` are refused for everyone, with or without approval.
- **Capabilities.** Memory, store and journal reads and writes are separate capabilities. Owner administration requires the owner identity.
- **Credentials are per identity.** Signing in as one identity does not sign in another.
- **Sessions, transcript search and export are identity-scoped.** A channel binding must name the owner identity.

What is not guaranteed:

- **The same OS account can read everything.** All identities, the SQLite database, receipts and audit are files owned by the account running HermitCrab. File modes `0700` and `0600` keep other OS users out, but not the account itself, root, backups or anyone with disk access.
- **The live workspace is not encrypted.** Encrypt the disk and keep backups private; `hc backup create --encrypt` can encrypt an operational clone, but that does not encrypt the live workspace.
- **Multi-identity is not safe isolation for mutually untrusting people.** Someone who can run an owner `hc` command, edit files as the OS account, or restore a backup can reach another identity's data. Use separate OS accounts or separate machines for that threat model.
- **One writer per directory, not one writer per machine.** A lock serializes mutations for a workspace directory. Two copies of a workspace, or two installations using the same bot or Nostr account, are outside that protection.

HermitCrab never claims to prevent a determined local administrator from reading the workspace. It does aim to prevent the assistant, retrieved web content or a confused model turn from crossing the boundaries above.

## Moving a workspace

To move or rename a workspace:

1. Stop the gateway: `hc gateway stop`.
2. Take an operational backup: `hc backup create /path/outside/workspace`.
3. Move the directory to the new location with your normal file tools, keeping the same owner account and permissions.
4. Start from the new path: `hc --workspace /new/path status` and then `hc gateway start` when you are ready.

Things that are tied to the machine or path:

- `gateway.json` uses relative identity names and chat IDs, so it survives a move. The Nostr assistant key does not: its default location is `~/.hermitcrab-nostr/<workspace-id>.key` outside the workspace. After moving to a different home or account, copy the key there with mode `0600`, or point `HERMITCRAB_NOSTR_KEY_FILE` at the existing absolute path.
- A service unit, cron entry or shell alias that names the old path must be updated.
- Local model providers in `models.json` use loopback URLs, which do not depend on the workspace path.

Restoring a backup into a new directory is the safer alternative when you also want to roll back state. Restore only into an empty directory:

```sh
mkdir -p /tmp/restored
hc --workspace /tmp/restored backup restore /path/to/backup
```

The restored copy reports the original workspace ID and verified state. Start a gateway on only one copy at a time; two copies must never share the same bot, relay identity or pending deliveries.

## Multiple workspaces on one machine

You can keep several independent workspaces on one machine, for example one personal and one work workspace:

```sh
hc --workspace ~/personal-assistant status
hc --workspace ~/work-assistant status
```

Each has its own writer lock, local socket, SQLite database, receipts, audit, credentials and Nostr assistant key. They do not share memory or configuration. Keep a separate gateway process for each workspace, and never point two workspaces at the same channel account: Telegram allows one poller per bot, and a Nostr assistant identity must be unique to one running gateway.

## Authoritative and generated data

Knowing what is source and what is rebuildable prevents the most common recovery mistakes.

Authoritative:

- **Vault Markdown.** Records are identified by the UUID in their frontmatter, not by filename; renaming a file does not change which record it holds. Frontmatter, bodies and provenance are the source of truth for memory, profiles, knowledge, notes and checklists.
- **`pi.sqlite`.** The session runtime owns transcripts, submissions, compaction and scheduled task state. Deleting it loses conversation history and can strand schedules.
- **`workspace.json` and channel configuration.** Policy and consent are authoritative for what runs.
- **Receipts.** Delivery receipts are the evidence used to decide whether a retry is safe.

Generated or derived:

- **`Index.md`** in an identity root is generated by `hc index rebuild`. It is rebuildable and never authoritative; if you author your own `Index.md`, HermitCrab refuses to overwrite it.
- **Chat session pointers, history caches and local outbox cursors** can be recreated from the runtime state and are not a substitute for it.
- **Versions and correction intents** under private state are recovery metadata, not a second copy of your records.

## Quick checks

```sh
hc status                 # workspace, identity, root, model, gateway, receipts
hc config show            # resolved policy and paths
hc users list             # identities, owner flag, model, hosted flag
hc channels status        # bindings and transport state
```

`hc status` prints the workspace root, and `hc config show` prints the root plus the identity, system and database paths. That is the quickest way to confirm which directory a command is using before you edit anything.

## Related

- [Configuration](configuration.md) — settings that live in `workspace.json` and how to undo them.
- [Reference: workspace layout](../reference/workspace-layout.md) — every file and directory.
- [Backup and recovery](../operations/backup-and-recovery.md) — clones, encryption, restore and rollback.
- [Deployment](../operations/deployment.md) — services, multiple workspaces on one host and environment.
- [Privacy and security](../privacy-and-security.md) — what stays local and what leaves.
- [Customization](customization.md) — profiles per identity.
