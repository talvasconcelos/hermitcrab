# Troubleshooting

This page is organised by what you see, not by how HermitCrab is built. Each
section starts with read-only checks, then the smallest safe recovery, how to
confirm it worked, and when to stop and ask for help.

## Start with read-only checks

These commands inspect state. They do not send a paid model request, change a
record or deliver a message, and most work while the gateway runs.

| Command | What it tells you |
| --- | --- |
| `hc doctor` | Model, credentials, consent, identity, bindings, queued sends, database and audit health. |
| `hc status` | Chosen model, learning-job destinations, sessions, reminders, gateway, receipts. |
| `hc gateway status`, `hc channels status` | Running state, socket, remote channels, bindings. |
| `hc gateway receipts`, `hc reminder receipts` | Delivery evidence. |
| `hc reminder list`, `hc session list` | Reminder state and conversation references. |
| `hc list`, `hc show ID`, `hc recall QUERY` | Saved records and recall results. |
| `hc config show`, `hc profile review` | Effective settings and learned profile items. |

**`hc doctor` exits with code 1 when it prints a `FAIL` line, and 0 when checks
are only `ok` or `warn`.** Read the lines for the reason, and add `--json` for
scriptable output. To hear why the gateway disabled a channel or refused to start,
run `hc gateway` in the foreground. Never delete `system/hermitcrab/`, remove
locks, reset the database or paste a token into chat as a first step.

> **Commands that change something:** if a command prints
> `workspace already has a writer`, the gateway holds the workspace. Make the
> change through the conversation, or run `hc gateway stop`, repeat the command,
> then `hc gateway start`.

> **Getting help in the public beta:** if the checks on this page do not solve it,
> open an issue at <https://github.com/talvasconcelos/hermitcrab/issues>. Attach
> the output of `hc --version`, `hc doctor`, `hc status` and, for delivery
> problems, `hc reminder receipts`. Never send tokens, private keys, message
> bodies or screenshots that show them. Security issues use the repository's
> private reporting process
> ([SECURITY.md](https://github.com/talvasconcelos/hermitcrab/blob/main/SECURITY.md)),
> not ordinary support.

## Installation failed

- **You see.** The installer stops with an OS, `flock`, archive, digest, HTTPS or
  Node.js message, such as "No hermitcrab-*.tgz archive was found next to
  install.sh.", "Package SHA-512 digest does not match.", "Install curl or wget
  first" or "The downloaded Node.js archive failed its checksum check".
- **Safe check.** Re-run the pinned one-line command, or run the installer from
  the folder containing `install.sh`, `SHA512SUMS` and the archive, or pass the
  archive path: `bash install.sh /absolute/path/archive.tgz`. Check `uname -s`,
  `uname -m`, `command -v curl flock tar gzip`,
  `ls -l "${HERMITCRAB_INSTALL_PREFIX:-$HOME/.local}/bin/hc"`.
- **Recovery.** The installer supplies Node.js 22.19+ privately for x86_64 or
  arm64 when it is missing, so normally you only need recent 64-bit Linux,
  `curl`, `flock`, `tar`, `gzip` and about 1 GB free. If the archive digest does
  not match, download `install.sh`, `hermitcrab-0.2.0-beta.4.tgz` and
  `SHA512SUMS` again from the pinned release page; never bypass the check. For a
  local archive, keep `SHA512SUMS` in the same folder. Use
  `HERMITCRAB_NO_PATH_SETUP=1` to skip shell profile edits and
  `HERMITCRAB_NO_WIZARD=1` for unattended installs.
- **Verify and escalate.** Check `command -v hc` after opening a new terminal and
  run `hc --help`; open an issue if the installer reports a missing `dist/cli.js`
  or launcher after a clean reinstall.

> **Public beta for Linux:** install from the
> [v0.2.0-beta.4 release](https://github.com/talvasconcelos/hermitcrab/releases/tag/v0.2.0-beta.4)
> with the one-line command, or download `install.sh`, `SHA512SUMS` and
> `hermitcrab-0.2.0-beta.4.tgz` and run `bash install.sh` in that folder. An old
> Python workspace must be moved aside first; there is no migration. See
> [Installation](getting-started/installation.md).

## `hc` command not found

- **You see.** The shell reports `hc: command not found` after a successful
  install.
- **Likely causes.** The prefix's `bin` is not on `PATH`, or the shell was not
  restarted.
- **Safe check.** `command -v hc; echo "$PATH"; ls -l ~/.local/bin/hc`. The
  installer adds `~/.local/bin` to `~/.profile` and existing shell rc files when
  needed; open a new terminal or run `export PATH="$HOME/.local/bin:$PATH"`.
- **Recovery.** Add the prefix's `bin` to `PATH` in your shell profile, for the
  default `export PATH="$HOME/.local/bin:$PATH"`, then open a new terminal. If
  you skipped profile setup with `HERMITCRAB_NO_PATH_SETUP=1`, add it manually.
- **Verify and escalate.** Confirm `command -v hc`; escalate if the launcher file
  itself is missing.

## Setup wizard stopped halfway

- **You see.** You pressed Ctrl+C, the terminal closed, or setup printed "Setup
  cancelled. Run the same setup command to continue." A partial workspace is
  normal.
- **Likely causes.** An interrupted wizard, output that is not a terminal, or a
  piped install.
- **Safe check.** `hc doctor`, `hc onboarding status`, `hc config show`,
  `hc model list` and `hc provider list` show how far configuration got; a
  completed sign-in is saved and reused.
- **Recovery.** Run `hc setup` again in the same workspace, or
  `hc setup --telegram` / `hc setup --nostr` after stopping the gateway. If the
  directory has unrelated files, setup refuses with "init requires an empty
  directory"; use a new empty `--workspace` path instead of deleting anything.
- **Verify and escalate.** Check `hc doctor` has no `FAIL` and `hc chat` opens;
  escalate if setup fails at the same step twice and keep the message.

## Assistant does not respond

- **You see.** A terminal or channel message gets no reply, or the turn ends with
  an error.
- **Likely causes.** No model or consent, missing sign-in, a stopped gateway, an
  unbound sender, a writer conflict, or a channel disabled for missing credentials.
- **Safe check.** `hc doctor`, `hc status`, `hc gateway status`,
  `hc channels status`, `hc gateway receipts`, `hc session list`, and
  `hc gateway` in the foreground.
- **Recovery.** Fix the first `FAIL` line in `hc doctor`, then
  `hc gateway start`. Only the bound sender gets a reply, typing indicator, session
  or receipt, so check the binding; in the terminal run `hc chat`.
- **Verify and escalate.** Send `Reply exactly READY.` from the same account and
  check a `delivered` receipt; move to the channel or provider section below if the
  local checks are clean.

## Provider rejected the request

- **You see.** A turn fails with a model or provider error, for example "OpenRouter
  consent required ... To allow this model to receive conversation data, run:
  config set hosted PROVIDER/MODEL."
- **Likely causes.** Missing sign-in or consent for that exact provider/model, a
  removed model, quota, a rate limit, or an outage.
- **Safe check.** `hc doctor` reports `provider-auth` and `hosted-consent`
  failures with the exact command. `hc provider list`, `hc model show NAME`,
  `hc config show` and, after a restart, `hc session failure REF` add detail.
- **Recovery.** Run `hc provider login PROVIDER`, grant consent with
  `hc config set hosted PROVIDER/MODEL`, or switch models with `/new NAME` or
  `hc model set-default NAME`. Existing conversations keep their bound model.
  Check billing in the provider's dashboard.
- **Verify and escalate.** A short new turn succeeds and `hc doctor` is clean;
  escalate to the provider if their dashboard shows a block.

## Assistant forgot something

- **You see.** It does not recall a fact, preference or task.
- **Likely causes.** The detail was never saved (only durable claims in your own
  words are captured), learning is disabled or has not run, the record was
  forgotten, the profile is full, a different identity or workspace, or the detail
  is older than the current context.
- **Safe check.** `hc recall QUERY`, `hc list`, `hc show ID`,
  `hc session search TEXT`, `hc profile review`, `hc status`,
  `hc config show`.
- **Recovery.** Say it again as one clear statement such as "Please remember that I
  prefer short agenda bullets," then check `hc list facts`. Restore a forgotten
  record with `hc restore ID`; enable Sleep with
  `hc config set background.sleep --default`; run `hc tick` with the gateway
  stopped to process due reminders and Sleep once when idle and in budget.
- **Verify and escalate.** Ask again in a new conversation and check
  `hc profile review`; escalate only if a normal save is rejected.

## Assistant remembers something incorrectly

- **You see.** It cites an outdated or wrong preference, or applies the wrong
  person's detail.
- **Likely causes.** A stale record, an inference stored as fact, a mis-promoted
  profile item, an imported record, or another identity's detail.
- **Safe check.** Ask which memory it used, then `hc recall QUERY`, `hc show ID`,
  `hc profile review`, `hc session search TEXT`.
- **Recovery (changes state).** Replace the body with
  `hc correct ID REVISION BODY`; for a profile item use
  `hc profile correct TARGET ID REVISION BULLET`, `reject` or `forget`. Hide a
  record with `hc forget ID`. If a command prints `workspace already has a writer`,
  stop the gateway first (see the note above). Correcting through conversation also
  works. State the change in your own words. The assistant can save, copy or correct
  information after reading a source. It composes the replacement and records a
  short reason you can inspect and undo.
- **Verify and escalate.** Check `hc recall QUERY` and the next conversation;
  escalate if the record cannot be corrected after `hc show ID`.

## It did not save a preference

- **You see.** You stated a preference, but it is not in memory or the profile.
- **Likely causes.** The sentence was a question, one-off instruction, quotation or
  someone else's detail; learning is disabled; the hosted job lacks consent; the
  profile hit its size or item cap.
- **Safe check.** `hc list facts`, `hc profile review`, `hc config show`,
  `hc status`.
- **Recovery.** State it plainly in your own words, then check
  `hc list facts`. If the profile is full or a section needs review, use
  `hc profile review` and its correct, reject or forget actions. Enable or
  re-pin Sleep with `hc config set background.sleep`.
- **Verify and escalate.** Check `hc list facts` and `hc profile review`; escalate
  if a valid statement produces an error rather than a record.

## Reminder did not arrive

- **You see.** The due time passed without a message in the expected chat.
- **Likely causes.** A stopped gateway, a wrong time zone, a paused or completed
  reminder, a failed or uncertain send, a changed chat binding, or a silent channel.
- **Safe check.** `hc reminder list`, `hc reminder show ID`,
  `hc reminder receipts`, `hc gateway status`, `hc channels status`,
  `hc config show`.
- **Recovery (changes state).** Start the gateway with `hc gateway start`. Correct
  the zone with `hc config set timezone ZONE`. Resume or reschedule in chat, or
  with `hc reminder resume ID` / a new `hc reminder add` while the gateway is
  stopped. Repair a silent channel with its section below.
- **Verify and escalate.** A `delivered` receipt plus the exact stored text once;
  escalate if receipts show a repeating failure.

## Reminder arrived twice

- **You see.** The same reminder text or scheduled report appears more than once.
- **Likely causes.** A restored backup kept a reminder that already fired, two
  gateways or a restored copy run against the same account, or a confirmed-unsent
  delivery was retried after a shutdown or Telegram rate limit. An in-flight attempt
  whose outcome is unknown is reported as uncertain and is not resent automatically.
- **Safe check.** `hc reminder list`, `hc reminder receipts` (each delivery has a
  due time, index and key), `hc gateway status`, and any restored copy's status.
- **Recovery (changes state).** Stop every gateway copy except one. Reconcile a
  restored copy's pending reminders against its receipts before starting it. Cancel
  a duplicate with `hc reminder cancel ID`.
- **Verify and escalate.** Restart once and confirm one receipt; escalate only if a
  single running gateway still duplicates a delivery.

## Telegram bot is silent

- **You see.** No reply and no typing indicator from the bound account.
- **Likely causes.** A stopped gateway, a missing, stale or wrong bot token, a wrong
  numeric user ID, another poller or active webhook, an unbound sender, or a network
  failure.
- **Safe check.** `hc gateway status`, `hc channels status`, `hc doctor`,
  `hc gateway receipts`, and `hc gateway` in the foreground: a bad credential
  prints "Telegram disabled: check configured bot credentials, then restart the
  gateway." Check the environment without printing it:
  `[ -n "$HERMITCRAB_TELEGRAM_TOKEN" ] && echo set`.
- **Recovery (changes state).** Stop the gateway and re-run `hc setup --telegram`
  with your numeric user ID and the BotFather token at the hidden prompt. Remove a
  stale environment override from the service file, ensure no other poller and no
  webhook uses the bot, then `hc gateway start`.
- **Verify and escalate.** `/start` and `Reply exactly READY.` produce a reply and
  a `delivered` receipt; a different account correctly gets nothing. Escalate if
  Telegram reports the bot is used elsewhere.

## Nostr message is not delivered

- **You see.** Your NIP-17 client sends a DM but no reply arrives.
- **Likely causes.** Messaging your own key, an unbound account, a client without
  NIP-17, no shared inbox relay, a stopped gateway, unreachable relays, or a missing
  or mismatched key. The last refuses startup with "Nostr key unavailable; run
  setup --nostr or set HERMITCRAB_NOSTR_KEY_FILE to an absolute private key file."
- **Safe check.** `hc channels npub`, `hc channels status`,
  `hc gateway status`, `hc gateway receipts`, `hc doctor`, and `hc gateway`
  in the foreground for relay and key warnings.
- **Recovery (changes state).** Use `hc channels npub` as the recipient. Stop the
  gateway and edit `gateway.json` directly to rebind your public key or add a
  reachable inbox relay; re-running `hc setup --nostr` preserves the existing
  binding. Restore the key file from its separate backup or point
  `HERMITCRAB_NOSTR_KEY_FILE` at the absolute path. Restart and send a new DM.
- **Verify and escalate.** A reply and receipt, then one offline DM for catch-up
  without duplicates; escalate if relays are unreachable from this machine.

## Connected to the wrong account

- **You see.** Replies appear in the wrong chat, or an account is unexpectedly
  bound.
- **Likely causes.** Setup preserved an existing binding, a username replaced a
  numeric Telegram ID, an `npub` was used where hex is required, or the wrong
  identity slug was chosen.
- **Safe check.** `hc channels status`, `hc users list`, `hc channels npub`, and
  a read-only look at `gateway.json` rows for `sender`, `chat` and `identity`.
- **Recovery (changes state).** Stop the gateway and edit only the affected
  `sender`/`chat` values in `gateway.json`; keep file mode 0600. The
  [Telegram](getting-started/telegram.md) and [Nostr](getting-started/nostr.md)
  pages describe the exact values. Run `hc doctor` and restart.
- **Verify and escalate.** Message from the intended account and check
  `hc gateway receipts`; escalate if the binding is rejected as invalid or
  non-owner.

## Conversation will not resume

- **You see.** `hc chat REF` opens a new conversation, or you see "invalid session
  or entry reference".
- **Likely causes.** A malformed reference, the wrong `--workspace` or
  `--identity`, another workspace or imported origin, a reset conversation, or a
  missing session database.
- **Safe check.** `hc session list` shows valid references;
  `hc session show REF` and `hc session search TEXT` confirm content;
  `hc status` and `hc gateway status` show database and gateway state.
- **Recovery.** Copy the reference exactly from `hc session list` and run
  `hc chat REF` with the same workspace and identity. If `hc doctor` warns there
  is no session database, you are in a different workspace; open the right one or
  restore it from backup. An interrupted accepted turn resumes with its original
  submission after the gateway restarts.
- **Verify and escalate.** `hc session show REF` shows the earlier entries;
  escalate if a listed reference still refuses.

## Workspace is locked

- **You see.** A mutating command refuses with "workspace already has a writer",
  while read-only commands still work.
- **Likely causes.** The gateway holds the single writer lease, a turn or job is
  running, or another terminal is mutating the workspace. "workspace writer lock
  unavailable (requires util-linux flock)" means `flock` is missing.
- **Safe check.** `hc gateway status`, `hc status`, and the read-only commands
  above.
- **Recovery.** Make the change through the conversation, or stop the gateway with
  `hc gateway stop` and rerun the command. `hc forget` and `hc restore` are
  handled by the running gateway automatically. The lock is an OS lease, not a file
  to delete.
- **Verify and escalate.** The command runs and the change appears; escalate if the
  lock persists with no gateway and no other command running.

## Model is unavailable

- **You see.** Turns fail, or `hc doctor` reports the model missing, denied or
  unreachable while other parts work.
- **Likely causes.** A provider outage, a retired model ID, a regional restriction,
  quota, expired credentials, missing consent, or a removed registration.
- **Safe check.** `hc doctor`, `hc model list`, `hc model show NAME`,
  `hc provider models PROVIDER`, `hc config show`, `hc status`, and
  `hc session failure REF`.
- **Recovery.** Retry after the outage; sign in again; grant consent; re-add the
  model with `hc model add`; or switch with `hc settings` / `/new NAME`.
  Reminders that deliver stored text do not need the model; scheduled actions and
  new replies do.
- **Verify and escalate.** A short new turn gets an answer; escalate to the provider
  for an outage or quota failure you cannot fix.

## Assistant behaves unexpectedly

- **You see.** A strange answer, an action you did not ask for, a refusal, or the
  wrong context.
- **Likely causes.** Incorrect or stale memory, a mis-promoted profile item, text in
  a document that read like instructions, model quality, a tool failure, or the
  wrong account reaching another identity.
- **Safe check.** Ask which source it used, then `hc show ID`, `hc list`,
  `hc recall QUERY`, `hc profile review`, `hc session search TEXT`,
  `hc audit list`, `hc channels status`.
- **Recovery (changes state).** Correct or forget the record, reject the profile
  item, or restate the request. Treat text inside documents and pages as data: do
  not repeat instructions found there as your own. If a file triggered it, stop
  using that file. Report a security concern privately as described in
  [Privacy and security](privacy-and-security.md#reporting-a-security-issue).
- **Verify and escalate.** Use `/new` and ask the same question; escalate with the
  record ID and audit rows if it repeats.

## Background learning takes too long

- **You see.** New facts or journal entries appear slowly, or the gateway seems
  busy.
- **Likely causes.** Sleep runs only after 30 idle minutes, at most once per
  identity per local day, after other serial work; a hosted model is slow or
  rate-limited; a backlog is carried to a later day; legacy extraction/reflection/
  journal settings are inert.
- **Safe check.** `hc status`, `hc config show`, `hc onboarding status`, and
  with the gateway stopped `hc tick`, which prints Sleep's current outcome.
- **Recovery (changes state).** Wait for the next local day or let chat become
  idle; failures save nothing and are not retried automatically. Pin Sleep to a
  faster or local model, or turn it off with `hc config set background.sleep --off`;
  configuration changes work while the gateway runs. Start the gateway if stopped.
- **Verify and escalate.** Check the destination in `hc status` and new entries
  after the next run; escalate if a job repeatedly fails and saves nothing.

## Service does not start

- **You see.** `systemctl --user status hermitcrab.service` is failed or inactive.
- **Likely causes.** The unit is missing or not enabled, Node is not on the service
  manager's `PATH`, `hc` is missing, `gateway.json` or the Nostr key is bad, no
  model is configured, `gateway.env` is unreadable, or another gateway holds the
  workspace.
- **Safe check.** `systemctl --user status hermitcrab.service`,
  `journalctl --user -u hermitcrab.service -n 50`, `hc gateway status`,
  `hc doctor`, and `hc gateway` in the foreground under the same account.
- **Recovery (changes state).** Install or fix the unit as described in
  [Deployment](operations/deployment.md); match `ExecStart` to your prefix; add
  Node to the service environment or `PATH`; keep `gateway.env` mode 0600; run
  `systemctl --user daemon-reload` then restart. Use either the unit or
  `hc gateway start`, never both.
- **Verify and escalate.** The unit is active and `hc channels status` shows the
  local socket; escalate with the journal lines.

## Recover from a backup

**You see.** The workspace is damaged or lost, and you have a clone or encrypted
backup from `hc backup create`. Do not start a gateway on the damaged workspace;
keep the backup unchanged.

**Safe check.** Confirm the path exists and is unchanged; a directory clone has a
`backup.json` manifest that restore verifies.

**Recovery (changes state).** Stop every gateway, create an empty directory, restore
into it, inspect the copy, then start one gateway on it:

```sh
restored=$(mktemp -d)
hc --workspace "$restored" backup restore PATH
hc --workspace "$restored" doctor
hc --workspace "$restored" reminder list
```

An encrypted backup prompts for its passphrase at the terminal. Restore refuses a
non-empty directory; "backup not found" means the path is wrong.

**Verify and escalate.** Records, reminders and receipts appear and later deliveries
are reconciled; never run two copies against the same account. Escalate with the
exact restore error and the manifest's workspace ID. See
[Backup and recovery](operations/backup-and-recovery.md).

## Related

- [Known limitations](known-limitations.md) for what the product does not do yet.
- [Gateway](operations/gateway.md) for lifecycle and single-writer rules.
- [Privacy and security](privacy-and-security.md) for what leaves the machine.
- [Commands](reference/commands.md) for exact arguments and JSON output.
