# Upgrades

This page is for the operator who replaces HermitCrab with a newer build on a machine that holds real state. It covers preparation, the upgrade itself, what changes in the workspace, how to verify the result and how to roll back. The procedure assumes you can stop the gateway and take a backup; if you cannot yet, read [Gateway](gateway.md) and [Backup and recovery](backup-and-recovery.md) first.

## How an upgrade works

HermitCrab is one installed program plus one workspace:
- the program lives under the install prefix (default `~/.local`), together with its dependencies;
- the workspace lives in a directory you own (default `~/.hermitcrab`) and is not replaced by an installation.

Upgrading means installing a newer package over the old one under the same prefix. The installer replaces the program and leaves the workspace, memory, keys and stored credentials untouched. The conversation database and private state are opened by the newer program, and that is the part that needs care.

> **Public beta:** each release is a pinned tag on the
> [releases page](https://github.com/talvasconcelos/hermitcrab/releases), with its
> archive, generated `install.sh` and `SHA512SUMS`. Keep the archive you installed;
> it is also your rollback material. There is no migration from the earlier Python
> product.

## Before upgrading

1. Stop the gateway and any supervision that would restart it. If systemd manages it, stop the unit first; then ask the gateway to stop if it is still running.

   ```sh
   systemctl --user stop hermitcrab.service
   hc gateway stop
   ```

   A failure from either line means there was nothing running under that manager; continue. Confirm the result with `hc gateway status`: `running` must be `false` before you replace the program or open the workspace with a newer build.

2. Record what is running. `hc --version` prints the installed build stamp; the installed program also records its version in its `package.json` and its build stamp in `dist/build.json`:

   ```sh
   hc --version
   cat ~/.local/lib/node_modules/hermitcrab/package.json
   cat ~/.local/lib/node_modules/hermitcrab/dist/build.json
   node --version
   ```

   Keep the output with the backup. It tells you exactly what you can return to.

3. Take an operational backup with the current build, to a destination outside the workspace:

   ```sh
   hc backup create /absolute/path/outside/workspace/pre-upgrade-<date>
   ```

   The backup must be made by the current build, before the newer build ever opens the workspace. Keep it unchanged until you are satisfied with the upgrade. If you encrypt it, store the passphrase somewhere the workspace and the machine account cannot reach it.

4. Keep the old program archive. The previous `.tgz` is the only reliable way back to the previous executable on a release install. Copy it somewhere durable, with its SHA-512 digest.

5. Check the free space and the Node.js situation. The installer writes the new program over the old one under the prefix. It uses Node.js 22.19 or newer when present, or a verified private runtime under `<prefix>/lib/hermitcrab/node`, downloading one only when neither is available.

## Perform the upgrade

Install the newer archive with the same installer and the same prefix:

```sh
HERMITCRAB_NO_WIZARD=1 bash install.sh /absolute/path/hermitcrab-<new-version>.tgz
```

If `SHA512SUMS` sits beside the archive, its entry is verified automatically. Or use the HTTPS form with the digest supplied beside the archive. The installer verifies what it installs and replaces the program under the prefix. `HERMITCRAB_NO_WIZARD=1` keeps it from starting `hc` automatically so you can verify first; omit it if you prefer the wizard to open.

If you installed to a non-default prefix, pass it explicitly:

```sh
HERMITCRAB_INSTALL_PREFIX=/absolute/prefix \
  HERMITCRAB_NO_WIZARD=1 bash install.sh /absolute/path/hermitcrab-<new-version>.tgz
```

The workspace is not touched. Do not re-run setup as an upgrade step: setup configures a workspace and channels, it does not replace the program.

## Node.js and dependency compatibility

- HermitCrab requires Node.js 22.19 or newer. If your system Node.js is older, the installer downloads a verified private Node.js 24.16.0 runtime into the prefix instead of refusing; `hc` then uses it automatically.
- If you use a version manager, remember that the systemd unit resolves `node` through the service manager's `PATH`, not your shell's `PATH`, unless the installer wrote a launcher for a private runtime under the prefix. An upgrade that changes your system Node.js installation can leave a system-node service unable to start until the unit's environment is corrected; see [Deployment](deployment.md#run-it-as-a-systemd-user-service).
- Dependencies are bundled in the archive. There is no separate dependency upgrade step, no package manager state to rebuild and no external service to migrate.
- Model provider catalogs and their adapters ship with the program. A newer build may add, remove or rename catalog entries. Named models in your workspace keep their provider and model ID; if a model ID is retired by its provider, select another with `hc model add` and `/new NAME`.
- Keep provider sign-in and hosted consent as they are. An upgrade does not change which models you allowed to receive conversation data.

## Schema changes and one-way state

The durable conversation and scheduling database inside the workspace is owned by the runtime library bundled in the program. Its SQLite schema is upgraded in place the first time a newer build opens an existing workspace. The upgrade is one-way: the older build does not downgrade the database.

Consequences:

- **Take the pre-upgrade backup before starting the newer build on an existing workspace.** After the newer build has opened it, the backup is the only supported way back.
- **Do not run an older build against a workspace a newer build has opened.** It may refuse, or produce an error that looks like corruption; do not try to repair it by editing or deleting the database.
- **Do not run two builds against one workspace at the same time**, even briefly, for example an old foreground gateway while trying the new one.
- **Restore, rather than downgrade.** To roll back, install the previous archive and restore the pre-upgrade backup into an empty directory with the previous executable.
- Private state and the Markdown vault are file-based and readable without a schema step, but the same single-writer and backup rules apply.

If the workspace is disposable or newly created, the risk is small. If it holds a long history, reminders and channel bindings, treat the backup as mandatory.

## Verify after upgrading

Start with read-only checks, then start the gateway:

```sh
hc doctor
hc status
hc gateway start
hc gateway status
hc channels status
hc list facts
hc reminder list
hc reminder receipts
hc gateway receipts
hc session list
```

What to look for:

- `hc doctor` has no `FAIL` line. It exits `1` when a check fails and `0` when checks are only `ok` or `warn`.
- `hc status` shows the expected workspace, identity, model and memory-job destinations.
- `hc gateway status` reports `running: true` and the expected transports.
- `hc channels status` shows the local socket present and the remote bindings you expect.
- Records, reminders and conversations from before the upgrade are present.
- A reminder that is due later is still scheduled; a recent receipt still shows its delivered or uncertain outcome.
- A short turn succeeds, for example send `Reply exactly READY.` in the terminal or from a bound channel, if you are willing to spend the request.

If a check fails, stop and keep both builds and the backup intact. Diagnose with [Diagnostics](diagnostics.md) before changing state. If the failure is in the workspace rather than configuration, rolling back is safer than guessing.

## Roll back to the previous build

Rollback means: previous executable + pre-upgrade backup + a fresh directory.

1. Stop the new gateway:

   ```sh
   hc gateway stop
   systemctl --user stop hermitcrab.service
   ```

2. Keep the upgraded workspace for inspection. Do not delete it and do not point the old build at it.
3. Install the previous archive you kept, with the same prefix and `HERMITCRAB_NO_WIZARD=1`.
4. Restore the pre-upgrade backup with the previous executable into a new empty directory:

   ```sh
   restored=$(mktemp -d)
   hc --workspace "$restored" backup restore /absolute/path/outside/workspace/pre-upgrade-<date>
   ```

5. Verify the restored copy read-only: `doctor`, `status`, `list facts`, `reminder list`, `reminder receipts`, `session list`.
6. Reconcile deliveries. The backup predates later messages and reminder sends. A reminder that fired after the snapshot may still be pending in the restored copy; a reply prepared after it is gone. Check the stopped workspace's receipts against the restored copy and resolve the difference before connecting channels.
7. Start one gateway on the restored copy, for example:

   ```sh
   hc --workspace "$restored" gateway start
   ```

   If the service unit points at the old path, correct it first or stop the unit while you check the restored copy with the CLI.

8. Keep the upgraded workspace and its own backup until you are certain, then remove them deliberately.

If you no longer have the previous archive, you can still restore the data with the current build, but you cannot return to the previous executable. Expect the restored copy's schema to be upgraded again on first use.

## Install a specific version

HermitCrab is not published to a package registry, and the one-line installer always follows its pinned release tag. To install a specific version:

1. Open that version's tag on the
   [releases page](https://github.com/talvasconcelos/hermitcrab/releases) and get
   its built archive, `install.sh`, `SHA512SUMS` and digest.
2. Verify the checksum and run the installer with the archive path, the local kit
   form, or the explicit HTTPS URL and digest.
3. Record which archive was installed and keep it for rollback.

Keep one archive per version you might return to, plus the passphrase for any encrypted backup taken before that version. An archive without a matching backup is not a rollback plan.

## Remove a version

Removing the program does not remove your workspace, but stop and verify the gateway before you remove the program:

```sh
hc gateway stop
hc gateway status
```

`no local gateway is running` is fine; `status` must report `"running":false`. A detached gateway would otherwise keep running with deleted program files and still hold the workspace lease. Then remove the unit and the program:

```sh
systemctl --user disable --now hermitcrab.service
rm ~/.config/systemd/user/hermitcrab.service
systemctl --user daemon-reload
npm uninstall --global --prefix ~/.local hermitcrab
rm -rf ~/.local/lib/hermitcrab
rm ~/.config/hermitcrab/gateway.env
```

The last line removes a stale token or debug setting from the service environment; keep the file instead if you plan to reinstall. The other commands remove `~/.local/bin/hc`, `~/.local/bin/hc-demo`, `~/.local/lib/node_modules/hermitcrab` and the optional private Node.js runtime under `~/.local/lib/hermitcrab` (omit that line if you installed with your own Node.js or want to reuse the runtime on reinstall). The workspace, the assistant Nostr key and backups remain, so you can install another version later or restore a backup. Delete the old archives only after you no longer need the rollback path. Deleting the workspace is irreversible and outside an ordinary uninstall; see [Deployment](deployment.md#upgrade-and-uninstall).

## Supported and untested upgrade paths

| Path | Status |
| --- | --- |
| Previous beta release archive to a newer archive, same prefix, with the pre-upgrade backup | The documented route. |
| Reinstalling the same archive to repair a program file | Supported; the workspace is not touched. |
| Upgrade with a custom prefix or workspace | Supported when the installer prefix and the service `ExecStart` both point at the right place. |
| Downgrade by opening a migrated workspace with an older build | Not supported. Restore the pre-upgrade backup with the previous executable instead. |
| Upgrading without a backup or without the previous archive | Not recommended; no rollback path remains. |
| Changing Node.js major version during the same maintenance window | Possible, but verify the service `PATH` and run the post-upgrade checks. |
| Upgrading a workspace created by an unknown or much older build | Not covered here; take a backup and expect schema and configuration differences. |

## Related

- [Deployment](deployment.md): install prefix, systemd unit, environment and permissions.
- [Backup and recovery](backup-and-recovery.md): clones, encryption, restore and reconciliation.
- [Gateway](gateway.md): stopping, restarting and accepted work.
- [Diagnostics](diagnostics.md): what to check when a post-upgrade turn or channel fails.
- [Installation](../getting-started/installation.md): the installer forms and first run.
- [Models and providers](../advanced/models-and-providers.md): model aliases, sign-in and consent.
