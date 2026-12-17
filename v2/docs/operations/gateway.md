# Gateway

The gateway is the long-running process that connects HermitCrab to your terminal, your Telegram bot and your Nostr identity, delivers reminders and scheduled work, and runs background learning. This page is for the operator who needs to start, stop, supervise and recover it without losing accepted work or delivery state. Read it with [Diagnostics](diagnostics.md) for evidence collection and [Troubleshooting](../troubleshooting.md) for symptom-first recovery.

## What the gateway does

While it runs, the gateway:

- serves the owner-only local socket that `hc chat` uses, so terminal chat is a local channel of the same process;
- keeps configured Telegram and Nostr transports connected and reconnects after network trouble;
- delivers due reminders and scheduled actions to their stored destination;
- runs Sleep, the single bounded background learning pass, when it is enabled, idle and within its local-day budget;
- runs one model job at a time: interactive turns, scheduled work, reminder actions and Sleep share a serial queue;
- holds the workspace writer lease, so only one gateway can own a workspace.

The gateway does not send requests on its own initiative: a model request comes from an answer to a message or from due scheduled or learning work. A reminder that only carries stored text needs no model; a scheduled action needs its pinned model at delivery time.

The gateway belongs to one workspace and one owner identity. Other identities in the same workspace are local-only and cannot be bound to a channel; see [Workspaces and identities](../advanced/workspace.md).

## Start the gateway

Choose one of these and keep using it. Do not run two gateways for one workspace.

| Command | What happens |
| --- | --- |
| `hc` or `hc chat` | Starts a detached gateway if none is running, then opens the terminal chat. `/exit` leaves the gateway running. |
| `hc gateway start` | Starts a detached gateway and prints JSON. Output is discarded, so failures are not visible after the fact. |
| `hc gateway` or `hc serve` | Runs in the foreground with signals handled and connection lines on standard error. |
| The systemd user unit | Runs `hc serve` in the foreground under systemd, with journal logs and restart on failure. |

A typical start looks like this:

```sh
hc gateway start
```

```json
{"running":true,"socket":"/home/<user>/.hermitcrab/system/hermitcrab/owner/gateway/local.sock","pid":1234,"transports":[]}
```

The socket path follows the workspace and identity. `transports` lists structured remote channel state, for example `[{"channel":"telegram","state":"connected"}]`; an empty list means no remote channel is configured. With Nostr configured, the object also includes `nostrPubkey`.

For a first start, or after a configuration change, prefer the foreground form so you can read the startup lines:

```sh
hc serve
```

```text
HermitCrab gateway listening
Nostr assistant public key: <hex public key>
```

If Telegram credentials are present but cannot be loaded, the gateway prints `Telegram disabled: check configured bot credentials, then restart the gateway` and keeps local chat, reminders and Nostr running. A missing or wrong Nostr key refuses startup with `Nostr key unavailable; run setup --nostr or set HERMITCRAB_NOSTR_KEY_FILE to an absolute private key file`. A missing model refuses startup with `no model configured; run model add NAME PROVIDER MODEL or model set-default NAME`.

## Check status

```sh
hc gateway status
```

```json
{"running":true,"socket":"/home/<user>/.hermitcrab/system/hermitcrab/owner/gateway/local.sock","pid":1234,"transports":[{"channel":"telegram","state":"connected"}]}
```

The command always prints JSON. `running` is confirmed by probing the local socket with the owner-authorized protocol, not by trusting a PID file or a leftover socket. When stopped:

```json
{"running":false,"socket":"/home/<user>/.hermitcrab/system/hermitcrab/owner/gateway/local.sock","pid":null}
```

`hc channels status` gives the channel view, including the local socket, configured remote transports, the assistant's Nostr public key and the number of delivery receipts:

```text
Local gateway  present (/home/<user>/.hermitcrab/system/hermitcrab/owner/gateway/local.sock)
Remote        telegram nostr 2 binding(s)
Nostr assistant public key: <hex public key>
Receipts      3
```

A workspace with no remote channel shows `Remote not configured` and an explanation. `hc channels npub` prints just the assistant's Nostr address and works without a running gateway or relay connection. The assistant key and channel configuration are covered in [Telegram](../getting-started/telegram.md) and [Nostr](../getting-started/nostr.md).

## Stop and restart

```sh
hc gateway stop
```

```json
{"status":"stopped","pid":1234}
```

`hc gateway stop` asks the running gateway to shut down, then waits up to ten seconds for the socket to disappear. If nothing is running it refuses with `no local gateway is running` and exits `1`.

Under systemd, use the unit instead:

```sh
systemctl --user restart hermitcrab.service
systemctl --user stop hermitcrab.service
systemctl --user start hermitcrab.service
```

Stopping is graceful: the gateway stops accepting new work, aborts the model job in progress, settles its queue and closes the transports. The supplied unit allows up to `TimeoutStopSec=120s` for this. A clean stop does not trigger `Restart=on-failure`. Send `SIGTERM` rather than `SIGKILL`; a hard kill is safe for stored state but can leave an external effect uncertain.

A stopped gateway is normal after maintenance. Accepted turns, queued channel sends, reminder state and channel cursors are stored in the workspace, and the next start checks them before doing new work.

## The single-writer rule

The gateway takes an operating-system lease on the workspace directory for its entire lifetime. A second gateway, or a CLI command that changes the workspace, is refused with:

```text
workspace already has a writer
```

This is expected. The lease prevents two processes from writing the same settings, schedules and session state. Read-only commands do not take the lease and keep working while the gateway runs. Two state-changing commands can still be used: `hc forget` and `hc restore` are routed through the running gateway instead of refusing, and `hc approve shell-effect` can be issued over the local channel.

Rules that follow from the lease:

- Run one gateway per workspace. A separate workspace has its own lease, so a second workspace may run its own gateway.
- Never run two gateways against the same Telegram bot, Nostr assistant key or pending deliveries, including a gateway on a restored copy of a workspace.
- Do not try to remove, rename or delete the lock. It is an operating-system lease on the workspace directory, not a file to clean up, and deleting private state does not release it.
- A mutating command that refuses is not corrupt: stop the gateway, run the command, and start the gateway again.

## What works while the gateway runs

Read-only inspection is safe and does not hold the writer lease:

| Command | Use |
| --- | --- |
| `hc status`, `hc doctor` | Configuration, model, consent, bindings, queue and database health. |
| `hc gateway status`, `hc gateway receipts` | Running state and channel delivery evidence. |
| `hc channels status`, `hc channels npub` | Configured transports, bindings and assistant address. |
| `hc reminder list`, `hc reminder show ID`, `hc reminder receipts` | Reminder state and delivery evidence. |
| `hc session list|show|search|export|failure` | Conversations and redacted failure reports. |
| `hc audit list` | Owner and delivery audit trail. |
| `hc config show`, `hc model list|show|test`, `hc provider list` | Effective settings and provider readiness. |
| `hc users list|status`, `hc profile show|review`, `hc onboarding status` | Identity and profile state. |
| `hc show`, `hc recall`, `hc list`, `hc history`, `hc whats-left` | Records and conversation history. |
| `hc store STORE list|show`, `hc journal list|show` | Knowledge and journal records. |
| `hc chat` | Sends a turn through the gateway. |

Model, consent and configuration edits take a separate short settings lease and also work while the gateway runs: `hc settings`, `hc model add|tune|remove|set-default` and `hc config set`. A model selected in an existing conversation stays bound; use `/new NAME` or a new conversation for the new default. You can sign in or out while the gateway is running (`hc provider login` and `hc provider logout` do not take the writer lease); the new credential is used for later requests. Restart the gateway afterwards if you want the change to take effect predictably. Changes that affect a loaded transport, such as the Telegram token, always need a restart.

Commands that need the gateway stopped:

| Command group | Why |
| --- | --- |
| `hc setup` (including `--telegram` and `--nostr`) | Channel setup writes bindings and verifies the transport. The help text says to stop the gateway first. |
| `hc backup create`, `hc backup restore` | A backup must be a consistent clone; restore writes a whole workspace. |
| `hc tick` | Processes due reminders and one Sleep pass synchronously when idle and in budget. |
| Record changes: `hc save`, `hc correct`, `hc undo`, `hc status ID VALUE`, `hc list ...` changes, `hc store ... save|remove`, `hc journal append`, `hc index rebuild` | They change the vault or its metadata. |
| `hc reminder add|pause|resume|cancel` | They change schedule state. Creating and changing reminders through chat works while the gateway runs. |
| `hc archive export|import`, `hc purge`, `hc approve` (except `approve shell-effect`) | These are owner administration and approval flows. |
| `hc turn`, `hc resume`, `hc session turn|resume|new|reset` | They open the session runtime directly. |
| `hc onboarding pause|resume|complete|reset`, `hc users add|suspend|resume|archive|restore|model|hosted` | Identity administration. |

The authoritative per-command table is in the [command reference](../reference/commands.md#commands-and-the-gateway).

## Local socket and private state

The local socket lives inside the identity's private state:

```text
<workspace>/system/hermitcrab/<identity>/gateway/
├── local.sock
├── local.pid
├── local-session.json
├── pending.json
├── local-outbox.jsonl
├── chats/
├── outbox/
└── receipts/
```

The directory is created with mode `0700` and the socket with mode `0600`, so only the owning account can connect. `local.pid` records the running process ID; `local-session.json` points the terminal channel at its conversation; `pending.json` checkpoints one channel send in flight; the outbox files hold scheduled retries; `chats/` maps a route to a conversation; `receipts/` holds channel delivery evidence. The full map is in [Workspace layout](../reference/workspace-layout.md).

Do not delete these files as a repair step. On start, the gateway removes a stale socket left by a process that no longer holds the lease, writes a new one and recreates what it needs. Deleting receipts or a pending checkpoint can turn a deliverable message into a lost or duplicated one.

## Remove or rebind a channel

Logging out of a provider (`hc provider logout`) removes the stored credential but
leaves any channel binding in place; a running gateway then disables that
transport. Remove the binding too when you intend to disconnect the channel.

Editing `gateway.json` is supported only for the documented recovery procedures here and in [Telegram](../getting-started/telegram.md) and [Nostr](../getting-started/nostr.md). Never edit it while the gateway runs, and never put a token, `npub` or private key in it.

1. Stop the gateway. If systemd manages it, stop the unit instead, then confirm with `hc gateway status`.
2. Record the current state with `hc channels status` and, when delivery matters, `hc gateway receipts`.
3. Edit `<workspace>/gateway.json` (mode `0600`):
   - **Correct a sender or chat ID.** Change only `sender` and `chat` in that row. For Telegram both are your numeric user ID, and `account` must equal `telegram.botId`. For Nostr both are your 64-character lowercase hex public key, and `account` must equal `nostr.pubkey`. If the bot ID or assistant public key itself changed, update the transport ID and every binding `account` together; replacing the assistant Nostr identity is covered below. Never use a username, an `npub` or a private key.
   - **Remove one remote channel.** Delete its transport object (for example the whole `"telegram"` block) and every binding row whose `channel` names it. Leave the other transport and rows untouched.
   - **Return to local-only.** Remove or rename the file. With no `gateway.json`, the gateway runs with no remote channels; an existing file with zero bindings is invalid.
4. Save as UTF-8 with mode `0600`. Run `hc doctor` and confirm the `gateway` check is `ok`, then check `hc channels status` describes the intended bindings.
5. Start the gateway and test from the intended account, for example `/start` then `Reply exactly READY.`, and check `hc gateway receipts`.
6. If the Telegram bot token changed, re-run `hc setup --telegram` with the same bot, then remove a stale `HERMITCRAB_TELEGRAM_TOKEN` from the service environment; the environment value overrides the saved token.
7. If the assistant's Nostr identity must be replaced, do not just delete the key file. The [Nostr](../getting-started/nostr.md) page documents the key storage and assistant-key rotation procedure; follow it to provision a new key, update `nostr.pubkey` and the binding `account`, and retire the old key.

## Restart behavior

A restart is a normal event, and the design assumes crashes:

- **Accepted terminal turns.** The durable runtime persists the input before the model is asked. After a restart, the gateway resumes an interrupted local conversation with its original submission and model binding and points the terminal at the original session when the reply is ready or recovery stops for review.
- **Queued channel messages.** Inbound requests are stored before processing and deduplicated by a request key, so a restart does not deliver the same answer twice. A message that arrived while the gateway was down is picked up on the next start where the transport supports catch-up.
- **Queued channel sends.** A reply queued for an external send is checkpointed before it is released. On restart the gateway replays it if that is safe. If a send may already have reached the recipient, the result is reported as `uncertain` and the next reply tells you rather than silently retrying.
- **Reminders and schedules.** Due reminders are claimed and delivered once an occurrence is due; missed interval occurrences are counted as skipped, and receipts are written before and after each delivery. An occurrence that was due while the gateway was down is processed at the next wake-up.
- **Background jobs.** A batch that was interrupted is settled or replayed from its stored state. Learning failures save nothing and are retried later.
- **Channels.** Telegram authenticates in the background, so an authentication outage cannot stop local chat, reminders or Nostr, and it retries automatically. A bot identity mismatch cannot receive or send; correct the token and restart. Nostr reconnects each relay with exponential backoff and then catches up from its stored cursor.
- **Activity state.** Actions waiting for a phone confirmation, such as a pending forget request, expire across a restart; ask again.

## Logs

The foreground gateway and the systemd unit write a small amount to standard error:

- `HermitCrab gateway listening`
- `HermitCrab gateway stopping`
- `Telegram disabled: check configured bot credentials, then restart the gateway`
- background warnings such as `Background work failed; chat and reminders remain available.`

Detailed evidence goes to the audit trail, not to the log. `hc gateway start` discards standard output and standard error, so use the foreground command or the systemd unit when you need to read a failure.

With a systemd unit:

```sh
journalctl --user -u hermitcrab.service -n 100 --no-pager
journalctl --user -u hermitcrab.service --since today
journalctl --user -u hermitcrab.service -f
```

Set `HERMITCRAB_DEBUG=1` in the gateway's environment for verbose diagnostics, then restart it. Debug output adds run identifiers, build identifiers, delivery attempt counts and failure causes to the audit trail; it still excludes message bodies, tool arguments and credentials. Remove the variable and restart when you are done. [Diagnostics](diagnostics.md) explains what to look for and what is redacted.

## Recover stalled work without deleting state

A long wait is not automatically a fault. The gateway serializes model jobs, so a slow turn, a scheduled action or a learning batch delays the work behind it. The first step is to find out which kind of wait it is.

1. `hc gateway status` — is the gateway running, and what does `transports` say?
2. `hc channels status` — are the local socket and expected remote channels present?
3. `hc gateway receipts` and `hc reminder receipts` — is a send `failed` or `uncertain`, or is there no receipt at all?
4. `hc doctor` — does the `pending` check report a queued channel send, and do the model checks pass?
5. `hc session list` and `hc session failure SUBMISSION_REF` — is a turn unfinished, and what was the redacted failure?
6. The foreground output or the journal — did a transport or background warning repeat?

Then choose the smallest action:

- **Wait** if a turn or batch is still progressing and the provider is merely slow.
- **Restart** the gateway with `hc gateway stop` then `hc gateway start`, or `systemctl --user restart`. Accepted turns resume, queued sends replay through the checkpoint and channels reconnect.
- **Stop cleanly and inspect** if restarting does not change anything. Leave the workspace in place and collect the evidence in [Diagnostics](diagnostics.md) before trying anything larger.
- **Rotate a credential or fix a binding** while the gateway is stopped, then start it again.

If `hc gateway stop` itself times out, find the process ID with `hc gateway status` and send `SIGTERM` to it once, then wait. Do not use `SIGKILL` unless the process cannot otherwise be stopped; an interrupted send may then be reported as uncertain.

## What not to do

- Do not run two gateways for one workspace, or two copies of a workspace against the same bot, Nostr account or pending deliveries.
- Do not delete the lock, `local.sock`, `local.pid`, `pending.json`, receipts, `pi.sqlite` or the private state directories to "reset" the gateway. Most of them are authoritative, and deleting them can lose history or make a delivery ambiguous.
- Do not edit `gateway.json`, `workspace.json` or credentials while the gateway runs. Stop it, correct one field, and restart.
- Do not copy a workspace, a backup or a key file between machines and start both copies.
- Do not leave `HERMITCRAB_DEBUG=1` enabled in normal operation, and do not paste tokens, private keys or message bodies into a support message.

## Related

- [Deployment](deployment.md): install, systemd user unit, environment and permissions.
- [Diagnostics](diagnostics.md): health checks, audit trail, debug tracing and evidence.
- [Backup and recovery](backup-and-recovery.md): stop the gateway, clone, restore and reconcile deliveries.
- [Upgrades](upgrades.md): stop, back up, replace and roll back.
- [Troubleshooting](../troubleshooting.md): symptom-first checks for silence, channels and locks.
- [Command reference](../reference/commands.md#commands-and-the-gateway): exact commands and which need the gateway stopped.
- [Workspace layout](../reference/workspace-layout.md): socket, receipts and private state paths.
