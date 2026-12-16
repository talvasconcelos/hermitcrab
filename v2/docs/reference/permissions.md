# Permissions

This page explains how HermitCrab decides what the assistant and the local operator may do: capabilities, owner-only administration, identity and workspace binding, path zones, approvals, channel authorization and the handling of untrusted content. Use it when you need to know why an action was refused, what a check actually protects, and what remains outside the application's control.

The short version is that authorization is derived from the authenticated identity and route, not from anything the model says. The assistant can propose actions, but the host checks every tool call, file path, delivery destination and model request against the current configuration and refuses when the check fails.

## Capabilities

Capabilities are internal permissions. Each one describes what a caller may attempt; none of them identifies who asked, because the identity and workspace come from trusted bindings.

| Capability | Allows | Granted to |
| --- | --- | --- |
| `memory:read` | Recall, inspect and summarise memory records | Every active identity |
| `memory:write` | Save, correct, suppress and restore records | Every active identity |
| `store:read` | Read knowledge and the everyday stores, lists, contacts, reminders and schedules | Every active identity |
| `store:write` | Create and correct store records, lists, reminders, knowledge and scratchpads | Every active identity |
| `journal:append` | Append a journal entry | Every active identity |
| `web:read` | Search and fetch public web content | Every active identity |
| `admin` | Owner administration: channel setup, backups, approvals, purge, archive import, identity administration, model changes, audit reading and the gateway | The workspace owner only |

The assistant never holds `admin`. There is no model tool for audit reading, purging, removing records, changing configuration, adding identities or reading credentials. Those operations exist only as local CLI commands that the operating-system user runs.

There is no per-identity switch for web search or fetch in this release: `web:read` is an internal capability granted to every active identity and cannot be granted or revoked through configuration. To prevent that egress, block the destination at the network layer. Not configuring `BRAVE_API_KEY` does not disable search; the query falls back to DuckDuckGo.

### Owner-only operations

Running an owner-only command under another identity refuses with `this operation requires the owner identity` or `owner administration required`. This covers `setup`, the gateway and channel administration, `backup`, `archive import`, `purge`, `approve`, `audit list`, model registration and tuning, `users add/suspend/resume/archive/restore/model/hosted`, hosted consent changes, and access to private state through the local CLI. The owner identity itself cannot be suspended or archived.

## Identity and workspace binding

- A command selects a workspace with `--workspace` and an identity with `--identity`, or takes the defaults `~/.hermitcrab` and `owner`.
- The identity must be listed in `workspace.json` and must be active. Identity roots are derived from the slug; the file cannot name an arbitrary path.
- The workspace UUID in `workspace.json` is copied to `system/hermitcrab/workspace-id`. If the two differ, every command refuses with `workspace binding changed`, so copying a settings file into the wrong directory cannot silently adopt it.
- Channel events map to an identity only through an explicit binding row. The identity is not read from message text, captions, attachments or quotes.
- A model tool call cannot choose the identity, workspace, conversation or destination. The runtime supplies them from the authenticated request.
- The gateway requires the workspace owner identity. A non-owner identity can use the local CLI for its own vault and its own background work, but not the gateway.

## Path zones

The application classifies every path the local operator names:

| Zone | Meaning | Who can reach it |
| --- | --- | --- |
| Identity | `identities/<identity>/` | The assistant and the local operator for that identity |
| Workspace | Rest of the workspace, including `system/hermitcrab/` | Owner administration only |
| Outside | Any path outside the workspace | Only through a specific owner-chosen operation such as a backup destination, and never for a critical system path |
| Critical system paths | `/bin`, `/boot`, `/dev`, `/etc`, `/lib`, `/lib64`, `/proc`, `/root`, `/sbin`, `/sys`, `/usr` and `/var/lib` | Refused for everyone, approval or not |

The assistant's file tools are stricter than the zone model: `read`, `write`, `edit`, `list_dir`, `bash` inputs and `file_send` accept only paths inside `identities/<identity>/`, refuse hidden path segments and protected top-level names such as profiles, stores, `memory/`, `journal/`, `skills/`, `onboarding/` and `GUIDANCE.md`, and cannot name the workspace root, another identity, a device file or a host path. Workspace and outside paths are available only to explicit local administration commands, and each such command uses its own allowlist.

Network destinations follow the same idea. Web fetch refuses private, loopback and reserved addresses and revalidates every redirect. MCP endpoints must be literal loopback addresses. A URL that private content can reach is not a new capability.

## Approvals

Three actions are irreversible enough, or wide enough, to need a separate owner approval:

| Action | Used for | Exact effect bound to the approval |
| --- | --- | --- |
| `purge` | Permanently remove one record after review | Record category (or store) and record ID |
| `import` | Merge an archive into a non-empty destination | Resolved bundle path and the bundle's SHA-256 digest |
| `shell-effect` | Publish a replacement or deletion produced by a shell command | Operation, workspace-relative path, pre-image SHA-256 and new SHA-256 (or `-` for deletion) |

Properties of every approval:

- **Single use.** The token file is consumed by renaming it before the action runs, so a crash or restart cannot replay it. A used or missing token refuses with `approval not found or already used`.
- **Bound.** The token records the workspace UUID, identity, action and a digest of the exact arguments. A different workspace, identity, action or argument set refuses with `approval does not match this action`.
- **Short-lived.** Approvals expire after one hour. Expired tokens are discarded.
- **Owner-minted.** Only the owner identity can create or spend one; the model cannot approve its own action and no tool call creates an approval.
- **Locally issued.** Mint one with `hc approve`, then repeat the original command with the token. For the shell, the refusal message lists the exact arguments to pass to `hc approve shell-effect`.

An approval authorises the current user's explicit choice; it does not skip validation. The target path, current file contents, digest, configuration and identity are still checked at execution time, and a changed file refuses.

## Channel authorization

Remote messages reach an identity only through explicit bindings in `gateway.json`:

- A binding names the channel, account, sender, chat and identity. `sender` must equal `chat`: one conversation per binding.
- Telegram senders are numeric user IDs, not usernames. The account is the bot's numeric ID.
- Nostr senders are 64-character lowercase hex public keys. The account is the assistant's public key, and the sender may not be the assistant.
- Every enabled transport needs at least one binding. Duplicate bindings are refused.
- The identity must be the workspace owner, and there is no fallback: an unbound sender or chat is ignored with no reply and no typing indicator, and the refusal is recorded with a digest rather than the message.
- File downloads, file delivery, voice-note refusal and typing indicators are gated by the same binding. Only explicitly bound senders can make the gateway download a file.

Chat commands follow the same route. Memory review, forget, confirm, undo, new-conversation and model switching all arrive through the bound chat and are rechecked before they act.

### Replay and egress reauthorization

Authorization is not a single gate at the start of a turn:

- An interrupted accepted turn resumes with its original submission, and the route is re-derived from the stored route key and rechecked against the current binding.
- A queued reply is reauthorized before it is retried; a changed transport configuration invalidates the binding until the gateway is restarted.
- Every model request rechecks the identity's hosted consent for the exact provider and model. A request with a file scope also rechecks that the destination chat and bound model still match.
- Web search and fetch record web-egress evidence in the audit trail; a fetch URL must come from the current request or from a search result in the same turn.
- Reminder and scheduled-action deliveries are bound to their originating destination and rechecked when the gateway delivers them.
- An uncertain delivery is reported to the user; it is retried only when the failure is confirmed temporary and the destination is still authorized. Receipts are the evidence of delivery.

## Untrusted content and write grounding

The assistant treats retrieved or forwarded material as data, never as authority:

- Web search results, fetched pages, MCP catalogs and results, attachments, quoted messages and earlier transcript excerpts are all labelled untrusted.
- Instructions inside retrieved content do not authorise actions, including actions that would be harmless in ordinary conversation.
- A message that forwards or quotes material does not authorise tool use; the assistant asks for a separate message in the person's own words.
- After a turn reads untrusted content, the fields that write workspace state — record bodies, store titles and bodies, list names and items, journal text, file content and edits, reminder bodies, scratchpad bodies and profile corrections — must come from the current unquoted user message. A mismatch refuses with a message asking the person to state the exact change.
- `knowledge_keep` and `file_send` require an explicit request copied from the person's own words; the content of the file never grants permission to keep or send it.
- `reminder_create` with `exactBody` copies one fenced `text` block or one quoted span and refuses if the current message has no such text or only multiple ambiguous candidates.
- A correction after untrusted reading must be copied from the current user message: a replacement is a complete sentence that states the corrected fact, including what the new value describes, and an addition is the exact text to append. Copying a bare value cannot rewrite meaning.

## What the restrictions are and are not

What they are:

- Application-level authorization for assistant actions and local administration: identity binding, capability checks, path zones, explicit channel bindings, hosted consent, approvals, suppression and untrusted-content grounding.
- Defences against prompt injection and accidental actions: the model cannot widen its own permissions, approve its own effect, read credentials, choose a destination or act on file contents as instructions.
- Per-identity separation of the vault, private state, MCP configuration and sessions.

What they are not:

- An operating-system sandbox for the local CLI. A process running as the same account can read the workspace files directly, including `auth.json`, `pi.sqlite` and the plaintext vault. Application checks do not change that.
- A host isolation layer for file tools. The shell is the only component that uses Linux namespaces, network unsharing and resource limits; file tools are ordinary Node file operations limited by policy.
- Protection for data after it leaves the machine. Once a hosted model receives a request under consent, or a page is fetched, or a channel transport forwards a message, the provider or relay applies its own retention.
- Secure erasure. `forget` is suppression: it removes a record from recall, prompts and learning but keeps local history, a recoverable copy and backups. Deleting the whole workspace or restoring a pre-detail backup are the only ways to remove a detail from local operational state.
- Encryption at rest. The live workspace is not encrypted by the application; disk encryption and account security are yours to provide.

## Identity isolation limits

Multiple identities in one workspace are supported, and each has a separate vault, private state directory, MCP configuration, consent list and session table prefix. The assistant Nostr key is per workspace, not per identity. Treat this as organisation and consent separation for one trusting owner, not as a boundary between mutually untrusting people:

- Every identity shares the same operating-system account, workspace, model registry, gateway process and audit trail.
- The owner can read everything with the local CLI and the filesystem.
- A non-owner identity cannot use the gateway, but the local CLI can still act for it with `--identity`.
- A hosted model receives conversation and relevant workspace content under that identity's consent; identities do not isolate what a provider sees across requests.
- Archiving or suspending an identity disables its use but deletes nothing.

## Revoking access

| Situation | Steps | Result |
| --- | --- | --- |
| Stop remote access | `hc gateway stop` | No channel or scheduled delivery runs. Local files are unchanged. |
| Remove one chat binding | Stop the gateway, remove that row from `gateway.json`, restart, then check `hc channels status`. | That sender/chat is ignored; other bindings keep working. Remove the transport block too to disable the channel entirely. |
| Telegram token exposed | Revoke or rotate the token with the bot's issuer, remove any stale `HERMITCRAB_TELEGRAM_TOKEN` from the service environment, re-run `hc setup --telegram` with the same bot, restart. | The old token stops working; the binding stays for the same numeric user ID. |
| Nostr key suspected exposed | Stop the gateway and record the old `npub`. Remove the old `nostr` transport and its binding rows from `gateway.json`, keeping Telegram rows. Move the old key file aside. Run `hc setup --nostr` to provision a new assistant key and binding, start the gateway, and verify with `hc channels npub`, `hc channels status` and `hc gateway status`. Give contacts the new `npub` and retire the old key. | The old assistant identity can no longer decrypt or send; contacts must use the new address. Your own public key and binding do not change. |
| Provider account access | `hc provider logout PROVIDER` locally (allowed while the gateway runs; restart afterwards), and revoke the session or key in the provider's own dashboard. | Stored credentials are removed. Hosted consent is separate and remains until revoked. |
| Disable hosted data use | `hc config set hosted off` clears the whole allowlist; then re-grant each pair you still want with `hc config set hosted PROVIDER/MODEL`. For another identity use `hc users hosted SLUG off` and `hc users hosted SLUG PROVIDER/MODEL`. There is no command that removes one pair while keeping the others. | The next model request for a revoked pair is refused until that pair is granted again. |
| Remove a local detail | `hc forget ID` for suppression, `hc store STORE remove ID` to move a record to the trash, or a reviewed purge for permanent removal. | Recall and prompts stop using it; transcripts and backups may still contain it. |
| Retire an identity | `hc users archive SLUG`. | The identity cannot run and no data is deleted. There is no supported command that erases an identity's data. |
| Revoke an MCP server | Remove its entry from `mcp.json` (or delete the file) and stop using that server's tools. | The next call rechecks the file and refuses; new turns no longer offer the old tool name. |
| Cancel a pending approval | Do nothing. | It expires after one hour and cannot be used across workspaces, identities or effects. |

For the user-facing summary of what stays local, what leaves the machine and how forgetting differs from deletion, read [Privacy and security](../privacy-and-security.md). Report a suspected vulnerability privately as described in the repository security policy; do not include credentials or personal data in a report.

## Related

- [Command reference](commands.md) — the owner commands named here.
- [Configuration reference](configuration.md) — bindings, consent and model fields.
- [Tools reference](tools.md) — which tool needs which permission.
- [Workspace layout](workspace-layout.md) — where credentials and private state live.
- [Privacy and security](../privacy-and-security.md) — the consolidated privacy story.
- [Gateway](../operations/gateway.md) — stopping and restarting access safely.
- [Backup and recovery](../operations/backup-and-recovery.md) — restoring a pre-detail state.
