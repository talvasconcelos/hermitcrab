# Backup and recovery

This page is for the operator who is responsible for the data on a HermitCrab host: what an operational backup contains, how to create and verify one, how to restore into an empty workspace, and how to roll back to an earlier build. It assumes you can run `hc` as the workspace owner and can stop the gateway. Paths inside the workspace are listed in [Workspace layout](../reference/workspace-layout.md); the gateway lifecycle is in [Gateway](gateway.md).

## Why the vault alone is not enough

Your editable vault under `identities/<identity>/` is the part you can read and open in Obsidian, but it is not the whole assistant. The workspace also holds private operational state that changes what the assistant does:

- the **suppression ledger** and recoverable copies, which decide what stays forgotten;
- **conversation history and scheduling state** in the durable SQLite database, including accepted turns and pending submissions;
- **Sleep admissions and consumed markers** under `sleep/`, plus retained legacy `extraction/`, `reflection/` and `journal/` batches and replay markers kept read-only for rollback;
- **imported history** and portable archives;
- **credentials** for model providers, in the identity's private state;
- **delivery receipts** and in-flight channel sends, which are the evidence used to decide whether a retry is safe;
- the audit trail, approvals and version snapshots.

Copying only the Markdown vault preserves your notes but loses what the assistant owes you: a restored copy may recall forgotten facts, miss a pending reply or duplicate a reminder. `hc backup create` exists for that reason: it clones the whole workspace.

Two items live outside the workspace and are not in any workspace backup:

- the **assistant's Nostr secret key**, by default `~/.hermitcrab-nostr/<workspace-id>.key` (mode `0600`), or the path in `HERMITCRAB_NOSTR_KEY_FILE`;
- the **service environment file**, `~/.config/hermitcrab/gateway.env`, which may hold your Telegram token override and other service settings.

Your own Nostr private key is never stored by HermitCrab, so no backup can recover it.

## Before you back up

1. Stop the gateway. A clone made while it runs would not be a consistent snapshot, and `hc backup create` takes the workspace writer lease, so it refuses while the gateway holds it.

   ```sh
   hc gateway stop
   ```

2. Choose a destination outside the workspace, on a disk you trust. The command refuses a destination inside the workspace and refuses a non-empty destination.
3. Give the destination a descriptive name that includes the date, for example `hermitcrab-2026-01-31` or `hermitcrab-2026-01-31.age`.
4. Keep each copy private. A clone contains credentials and message history; an encrypted archive still needs a strong passphrase.

If the gateway is managed by systemd, stop the unit instead of using `hc gateway stop`:

```sh
systemctl --user stop hermitcrab.service
```

## Create a backup

```sh
hc backup create /absolute/path/outside/workspace/hermitcrab-<date>
```

The command creates the destination directory and any missing parent directories with mode `0700`, so a path such as `~/backups/hermitcrab-<date>` does not need to exist first. The destination must be outside the workspace and must be a new or empty directory; an existing file or non-empty directory is refused. The result is a directory clone of the entire workspace, plus a `backup.json` manifest with the workspace ID and a SHA-256 tree digest. The command verifies the copy before it reports success:

```text
Backup created at /absolute/path/outside/workspace/hermitcrab-<date>. Run only one copy against the same channels.
```

Add `--encrypt` to produce one passphrase-protected, age-encrypted file instead of a directory. The file must not already exist:

```sh
hc backup create /absolute/path/outside/workspace/hermitcrab-<date>.age --encrypt
```

You are prompted for a passphrase twice at the terminal. It must be at least 16 characters and must not be all digits, and the two entries must match. Encryption requires an interactive terminal, so a scheduled job cannot create an encrypted backup unattended; create encrypted backups from a terminal or use an unencrypted clone on a protected disk.

Expected output for the encrypted form:

```text
Encrypted backup created at /absolute/path/outside/workspace/hermitcrab-<date>.age. Run only one copy against the same channels.
```

On disk, a clone directory is created with mode `0700`, an encrypted file with mode `0600`, and the program files inside are private to your account. The manifest looks like this:

```json
{
  "version": 2,
  "workspace": "<workspace-id>",
  "identity": "owner",
  "digest": "<sha-256 tree digest>",
  "created": "2026-01-31T09:00:00.000Z"
}
```

`identity` records the identity that created the backup, which is the owner; the clone itself contains every identity in the workspace. The encrypted file uses the age format with a passphrase; `hc backup restore` is the supported way to unpack it. Record the digest in your backup log. A restore reports the digest it verified, so you can compare the two. `--json` prints the command result, including `destination`, `workspace`, `digest` and `encrypted`, as an object.

A failed copy is cleaned up so you can retry: the destination must be empty again for a new attempt. The backup is workspace-wide; it includes every identity in that workspace, not only the one named in the manifest.

## Keep backups private

A backup contains everything the live workspace contains: conversation history, memories, credentials, receipts and private state. Treat it like the live workspace, or more carefully if it leaves the machine.

- Use an encrypted backup when the copy leaves your control, is stored off-site, or is copied to removable media.
- Choose a long unique passphrase and keep it in a password manager, not in shell history, chat, a note in the workspace or the same folder as the archive.
- Never place an unencrypted clone in a shared or synchronised folder. Prefer encrypted archives for any synced or cloud storage.
- Remember that deleting a backup on a modern disk or SSD is not a secure erase. Encrypt it before it ever reaches untrusted storage.
- A clone does not contain the assistant's Nostr key, which lives outside the workspace. Back up that key separately with the same care.

## Restore into an empty workspace

Restore is deliberately conservative: it writes a whole workspace and refuses to merge into an existing one. Run these steps with every gateway stopped.

1. Stop all gateways that could touch this data. If systemd manages the gateway, stop the unit; otherwise ask the gateway to stop:

   ```sh
   systemctl --user stop hermitcrab.service
   hc gateway stop
   ```

   If the second command reports that nothing is running, continue.

2. Create a new empty directory for the restored copy. Do not restore over the old workspace; keep it for inspection.

   ```sh
   restored=$(mktemp -d)
   ```

3. Restore:

   ```sh
   hc --workspace "$restored" backup restore /absolute/path/outside/workspace/hermitcrab-<date>
   ```

   For an encrypted archive the command prompts for the passphrase once. Expected output is JSON, even without `--json`:

   ```json
   {"status":"restored","workspace":"<workspace-id>","identity":"owner","digest":"<sha-256 tree digest>","verified":true,"encrypted":false,"note":"Start the gateway on this copy. Do not run the old copy against the same channel bindings."}
   ```

   A wrong passphrase or a damaged archive prints `could not decrypt or unpack the backup; check the passphrase and file` and leaves the target empty. A digest mismatch prints `backup digest mismatch` or `restored copy digest mismatch` and refuses the restore.

4. Verify before starting anything. Read-only commands work on the restored copy:

   ```sh
   hc --workspace "$restored" doctor
   hc --workspace "$restored" status
   hc --workspace "$restored" list facts
   hc --workspace "$restored" reminder list
   hc --workspace "$restored" reminder receipts
   hc --workspace "$restored" session list
   ```

   The manifest digest must match the restore's `digest` field, `verified` must be `true`, and a spot check must find records, reminders and conversation references you expect. `hc doctor` warnings about a missing session database or audit trail are normal on a fresh workspace but not on a restored one; a warning there means the restore did not include that state.

5. Reconcile deliveries. A restored copy contains the delivery state as of the snapshot. Any reminder or prepared reply that fired after the snapshot may still be pending in the restored copy, and one that fired before it may be marked delivered. Check `hc reminder list`, `hc reminder receipts` and `hc gateway receipts`, and compare against what you know was sent since the backup. Resolve a pending or unclear item before connecting channels.

6. Start exactly one gateway on the restored copy, after pointing your service unit or command at the new path:

   ```sh
   hc --workspace "$restored" gateway start
   ```

   The original workspace is now obsolete. Keep it stopped and separate until you have confirmed the restored copy, then archive or remove it deliberately.

## Roll back to an earlier build

A rollback is a restore of the workspace state that the earlier build understands. The durable runtime migrates its SQLite database in place; the older build does not migrate it back. That is why the snapshot must be taken with the earlier build and kept untouched. The full procedure is in [Upgrades](upgrades.md); the workspace part is:

1. Stop the gateway.
2. With the previous executable, run `hc --workspace <workspace> backup create <snapshot>` before you ever start the newer build on that workspace, and keep this snapshot unchanged.
3. To roll back, stop the trial gateway and keep its workspace as it is for inspection.
4. With the previous executable, restore the snapshot into a fresh empty directory:

   ```sh
   restored=$(mktemp -d)
   hc --workspace "$restored" backup restore <snapshot>
   ```

5. Verify the restored copy as in the previous section, then reconcile deliveries between the snapshot time and now. A reminder sent after the snapshot may still be pending in the restored copy.
6. Start only one gateway, on the restored copy. Do not run the old workspace and the restored copy against the same accounts.

If the pre-upgrade snapshot does not exist, do not attempt a downgrade of the existing database. Keep the workspace intact and seek help with the evidence from [Diagnostics](diagnostics.md).

## Portable record archives

An operational backup clones the whole workspace. To move records between workspaces instead, use a portable archive:

```sh
hc archive export /absolute/path/records.json
hc archive import /absolute/path/records.json [APPROVAL]
```

- A bundle is one JSON file scoped to one identity. It carries that identity's memory records (including suppression state and stored versions), the everyday stores, and the durable session history.
- Export requires the workspace writer lease, so stop the gateway first. It refuses while a turn is pending and writes the bundle with owner-only permissions.
- Import must run with the same identity in a different workspace, using `--workspace PATH` before the command; stop that workspace's gateway first. It refuses overlapping session origins and conflicting records or suppression state. If the destination is empty it replaces it; otherwise it accepts only additions and needs a single-use owner approval, printed on the first attempt; repeat the command with the returned token.
- The bundle is plain JSON and can be inspected locally before import, but treat it as private: it can contain message history and memory. Test with a small synthetic bundle in a disposable workspace before moving real data.
- An archive is not an operational backup. It does not include credentials, channel bindings, delivery receipts, the audit trail or workspace settings; use `hc backup create` for recovery. Command details are in the [command reference](../reference/commands.md).

## Schedule backups

A backup nobody restores is not a recovery plan. A workable routine is:

- create an operational backup on a fixed schedule, for example weekly, and before every upgrade or configuration change;
- stop the gateway for the duration of the copy, then start it again;
- keep several generations (for example the last four) on a different disk from the live workspace;
- keep at least one encrypted generation off the machine if losing the computer would lose your assistant;
- try a restore into a temporary directory about once a quarter, or after changing the host;
- record the digest and the date with each copy.

Encrypted backups require an interactive terminal for the passphrase, so an unattended job cannot create one. The automatable path is: stop the gateway, create an unencrypted clone on a protected disk, restart the gateway, then encrypt the clone with a tool you trust before it leaves the machine and remove the plaintext copy after verifying the encrypted one. `hc backup create` creates the dated destination and its parents with mode `0700`, so the job does not pre-create them.

A manual routine:

```sh
hc gateway stop
hc backup create "$HOME/backups/hermitcrab-$(date -u +%Y%m%dT%H%M%SZ)"
hc gateway start
hc gateway status
```

A weekly systemd user timer can run the unencrypted-clone step. It assumes the default prefix and a gateway managed by `hermitcrab.service`; adjust the paths for a custom prefix or workspace. Create `~/.local/bin/hermitcrab-backup` with mode `0700`:

```sh
#!/bin/sh
set -eu
PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"
export PATH
unit_active=false
gateway_running=false
if systemctl --user is-active --quiet hermitcrab.service; then unit_active=true; fi
if hc gateway status | grep -q '"running":true'; then gateway_running=true; fi
restart() {
  if [ "$unit_active" = true ]; then systemctl --user start hermitcrab.service || true; fi
  if [ "$gateway_running" = true ]; then hc gateway start >/dev/null || true; fi
}
trap restart EXIT
if [ "$unit_active" = true ]; then systemctl --user stop hermitcrab.service || true; fi
hc gateway stop || true
hc backup create "$HOME/backups/hermitcrab-$(date -u +%Y%m%dT%H%M%SZ)"
```

The script records whether the unit or a detached gateway was running, so it restores that state and does not start a gateway you had stopped on purpose.

```ini
# ~/.config/systemd/user/hermitcrab-backup.service
[Unit]
Description=HermitCrab operational backup

[Service]
Type=oneshot
ExecStart=%h/.local/bin/hermitcrab-backup
```

```ini
# ~/.config/systemd/user/hermitcrab-backup.timer
[Unit]
Description=Weekly HermitCrab backup

[Timer]
OnCalendar=Sun *-*-* 04:00:00
Persistent=true

[Install]
WantedBy=timers.target
```

Enable and test it once:

```sh
systemctl --user daemon-reload
systemctl --user enable --now hermitcrab-backup.timer
systemctl --user start hermitcrab-backup.service
journalctl --user -u hermitcrab-backup.service -n 20 --no-pager
```

A successful run leaves a new dated directory under `~/backups`; the gateway is restarted even when the backup fails, and the failed unit is visible in `systemctl --user status` and the journal. Wire that failure into your alerting. Then encrypt the new clone with your own tool, verify the encrypted copy, and remove the plaintext clone. If you normally use `hc gateway start` instead of the unit, the script's restart function already covers that case, but the stop/start lines for the unit fail harmlessly when it is not installed.

## What backups do not protect

| Risk | What a workspace backup covers |
| --- | --- |
| Deleting the workspace or a record | Restores the snapshot; everything after the snapshot is lost. |
| A damaged or lost disk | Only if the backup is on another disk or off-site. |
| Recovering on a new computer | The workspace is recovered, but the assistant Nostr key file and `gateway.env` must be restored separately. |
| Forgetting a detail | The suppression ledger and recoverable copies are included; `forget` remains suppression, not erasure, and provider copies are outside HermitCrab's control. |
| Provider-side data or account loss | Nothing; the provider account, its billing and its logs are outside the backup. |
| An OS account compromise or a host administrator | Nothing. The live workspace is plaintext; an attacker with the account can read it and the backups. |
| Ransomware or deleting the live workspace and its local backup | Not covered when both were reachable from the same system. Keep an offline or immutable generation. |

## Drill checklist

Run this on a schedule, and after any change to hosting, storage or versions:

1. Confirm the gateway is stopped and the current workspace is otherwise idle.
2. Create a fresh backup to a new destination outside the workspace.
3. Record the manifest workspace ID and digest.
4. Restore it into a new empty directory.
5. Confirm `verified: true` and that the digest matches the manifest.
6. Run `hc --workspace <restored directory> doctor` and read the `FAIL` lines; it exits `1` when any check fails, so resolve a failure before starting the gateway.
7. Spot check `list facts`, `recall`, `reminder list`, `reminder receipts`, `session list` and `audit list --limit 20`.
8. Confirm the assistant Nostr key file and `gateway.env` are backed up separately, or deliberately documented as not needed.
9. Remove the drill copy only after recording the result, and never start a second gateway against live channels during the drill.

## Related

- [Workspace layout](../reference/workspace-layout.md): every path, what is authoritative and what is rebuildable.
- [Gateway](gateway.md): stop, restart and single-writer rules.
- [Upgrades](upgrades.md): replacing the program, schema consequences and rollback.
- [Diagnostics](diagnostics.md): receipts, audit and failed-delivery evidence.
- [Troubleshooting](../troubleshooting.md#recover-from-a-backup): short recovery sequence for a damaged workspace.
- [Privacy and security](../privacy-and-security.md): what stays local and how to protect credentials.
