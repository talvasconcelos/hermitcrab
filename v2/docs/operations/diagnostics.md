# Diagnostics

This page is the operator's troubleshooting runbook for HermitCrab: which read-only checks to run first, how to read their output, where the audit trail and logs live, and how to recognise stalled work without deleting state. It is for someone who runs the gateway on a Linux computer or server. For symptom-first fixes aimed at any reader, use [Troubleshooting](../troubleshooting.md); this page explains the evidence behind those fixes.

## Read-only checks first

These commands inspect state. They do not send a model request, change a record or deliver a message, and they work while the gateway runs.

| Command | Answers | Output |
| --- | --- | --- |
| `hc doctor` | Is the configuration, model, consent, identity, channel binding, queue and database usable? | Human checks or JSON with `{"ok":...}`. |
| `hc status` | Which workspace, identity, model, Sleep destination, sessions, reminders and gateway state are effective? | Human text or JSON. |
| `hc gateway status`, `hc channels status` | Running state, socket, process ID, transports, remote bindings and receipt count. | JSON or human text. |
| `hc gateway receipts` | What happened to each external send? | JSON array. |
| `hc reminder list`, `hc reminder show ID`, `hc reminder receipts` | Schedule state and delivery evidence. | Human text or JSON. |
| `hc session list|show|search|export|failure` | Conversation references, entries and redacted failure reports. | Human text or JSON. |
| `hc audit list [--limit N]` | Recent owner and delivery events. | Table or JSON rows. |
| `hc config show`, `hc model list|show|test`, `hc provider list` | Effective settings and whether credentials are present. | Table or JSON. |
| `systemctl --user status hermitcrab.service`, `journalctl --user -u hermitcrab.service` | Service state and the gateway's own log lines. | systemd output. |

Read-only commands never take the workspace writer lease, so an idle gateway does not block them. Do not start an investigation by editing or deleting anything.

## Read `hc doctor`

`hc doctor` checks configuration without spending a model request. It exits `1` when any check reports `FAIL` and `0` when checks are only `ok` or `warn`; read the lines for the reason. A typical output:

```text
Doctor found problems.

ok   workspace: workspace.json valid
ok   owner: owner owner
FAIL model: no model selected
     run model add NAME PROVIDER MODEL
ok   identity: identity active
ok   gateway: local terminal only; no remote channels configured
warn local-channel: local gateway not running (chat will start it)
ok   pending: no queued channel send
warn database: no session database yet
warn audit: no audit rows yet
ok   workspace-tidy: identity vault is tidy: every record is readable and in place
```

`FAIL` means a blocking problem; `warn` means normal on a new or idle workspace. The check identifiers and their meaning:

| Check | Meaning | Typical action |
| --- | --- | --- |
| `workspace` | `workspace.json` parses and validates. | Repair with `hc` commands or restore a backup; do not hand-merge. |
| `owner` | The workspace records an owner identity. | Restore configuration; setup normally sets it. |
| `model` | An effective chat model is selected. | `hc model add NAME PROVIDER MODEL` or `hc settings`. |
| `provider-auth` | The provider has credentials, or the model is a loopback connection. | `hc provider login PROVIDER` for a hosted route. |
| `local-context` | Declared context window versus what the local server reports. | Match the model's context window to the server allocation. |
| `hosted-consent` | The selected hosted model is in this identity's allowlist. | `hc config set hosted PROVIDER/MODEL`. |
| `identity` | The identity is active and not archived. | `hc users resume ID` as the owner. |
| `gateway` | `gateway.json` has explicit owner bindings, or there is no remote channel. | Repair the binding, or remove the file for local-only use. |
| `local-channel` | The local gateway socket exists. | `hc gateway start` or `hc chat`. |
| `pending` | A channel send is checkpointed and waiting for replay. | Start the gateway so the checkpoint is replayed or settled. |
| `database` | A session database exists. | Normal warning until the first conversation. |
| `audit` | The audit directory exists. | Normal warning until the first recorded action. |
| `workspace-tidy` | The vault has no unreadable, stray or too-deep records. | Move or rename the listed files; knowledge belongs in its collection folder. |

`hc doctor --json` returns `{"ok": boolean, "checks": [{"id", "status", "detail", "action"}]}` for scripts. `ok` is false when any check is `fail`.

## Read `hc status`

`hc status` is the quickest summary of what a command will use:

```text
Workspace  <workspace-id> (active)
Identity   owner (owner)
Root       /home/<user>/.hermitcrab
Model      openrouter deepseek/deepseek-v4.1-flash (main) [workspace default]
Memory     chat: on (facts, profiles, recall)
Sleep      openrouter/deepseek/deepseek-v4.1-flash (online); last 2026-12-14 complete; model openrouter/deepseek/deepseek-v4.1-flash; usage openrouter/deepseek/deepseek-v4.1-flash 1723 in/1711 out/3434 total; applied fact:0, lesson; pending evidence 0 turns/0 notes/0 pairs; next eligible 2026-12-15T00:00:00.000Z (daily-budget)
Sessions   present
Reminders  2 active, next 2026-01-31 09:00:00 UTC
Gateway    2 binding(s); socket present
Channel receipts 4
```

The fields mean:

- **Workspace** and **Identity** — the active workspace ID and the identity serving this command. `(owner)` marks the owner.
- **Root** — the directory in use. Confirm it before changing or repairing anything.
- **Model** — the effective provider, model ID, registered name and source (`default`, identity override or none).
- **Memory** — chat-time memory availability (`on`/`off`) for facts, profiles and recall, independent of Sleep. Chat recall works with Sleep off.
- **Sleep** — the configured destination (`off`, `no default model`, or local/online), the last Sleep admission's status and reason, pinned model, provider-reported usage, applied outcome keys, pending evidence counts and next eligibility (for example `daily-budget`, `idle`, `pending`, `ready`, `disabled`, `no-model`, `unauthorized` or `busy`). Pending evidence counts stay visible for an active or failed admission; a completed admission has zero pending evidence.
- **Sessions** — whether the durable database exists.
- **Reminders** — number of active reminders and the next due time.
- **Gateway** — number of remote channel bindings and local socket presence.
- **Channel receipts** — the number of channel delivery receipts, not reminder receipts.

`hc status --json` returns the same information with the `workspace`, `model`, `sessions`, `reminders`, `gateway`, `memory`, `background` and `sleep` keys. `memory.chat` is `on` or `off` independently of Sleep; `background` keeps the existing Sleep destination string for CLI compatibility. `sleep` contains `enabled`, `last` (`day`, `status`, `reason`, `request`, `model`, `usage`, `attempts`, `createdAt`, `applied`, `outcomes` and `evidence`), `pendingEvidence` and `nextEligibility` (`at`, `reason`). The last diagnosis remains visible after a later same-day budget tick. HermitCrab still keeps no aggregate spend report or local spend cap, so your provider's dashboard is the authority for usage and charges.

## Read gateway and channel state

`hc gateway status` always prints JSON:

```json
{"running":true,"socket":"/home/<user>/.hermitcrab/system/hermitcrab/owner/gateway/local.sock","pid":1234,"transports":[{"channel":"telegram","state":"connected"}]}
```

- `running` is confirmed by a request over the owner-authorized socket, not by a stale PID file.
- `socket` is the local endpoint; `pid` is the process to inspect or signal.
- `transports` lists remote channel state as structured entries: `channel` (`telegram` or `nostr`), `state` (`connected`, `configured`, `unavailable` or `disabled`) and, when degraded or disabled, a `detail` reason. An empty list means no remote channel is configured.

`hc channels status` adds the channel view:

```text
Local gateway  present (/home/<user>/.hermitcrab/system/hermitcrab/owner/gateway/local.sock)
Remote        telegram nostr 2 binding(s)
Nostr assistant public key: <hex public key>
Receipts      4
```

If the local socket is absent while `hc gateway status` says running, trust the status probe: the socket path is recreated on start, and the status request is the stronger evidence. If remote channels are not configured, the line says so with a hint. The assistant's Nostr public key is public; the socket path is private state but is not a credential.

## Delivery evidence: receipts

Receipts are the evidence for deciding whether a retry is safe. Check them before resending, cancelling or restoring anything.

`hc gateway receipts` prints a JSON array of external sends. Each row has:

| Field | Meaning |
| --- | --- |
| `event` | The request identity: channel, account, chat and message ID. Private; redact it in reports. |
| `route` | A digest of the authorized destination binding. |
| `status` | `delivered`, `failed` or `uncertain`. A stored `queued` row is reported as `uncertain`. |
| `submission` | The durable submission that produced the reply, when known. |
| `at` | When the receipt was written. |

With `HERMITCRAB_DEBUG=1`, rows also carry transcript entry IDs, conversation IDs and task identifiers.

`hc reminder receipts` prints a JSON array of reminder occurrences. Each row has `id`, `due`, `index`, `key`, `at`, `skipped` and `status`, and delivered or failed rows may also contain the reminder `title` and `body`. Treat this output as private. A reminder that was created without a channel destination stores its text in the receipt and is recorded as `delivered`; it is not sent to any chat. Create reminders in a conversation when you need them delivered to a phone.

`hc reminder list` summarises the same state per reminder, including `last send <status>` and the next due time. A reminder restored from a backup can look active even though its occurrence already fired; receipts tell you what actually happened.

## Read the audit trail

The audit trail is append-only JSON Lines at:

```text
<workspace>/system/hermitcrab/audit/audit.jsonl
```

It rotates at about 256 KiB into `audit/archive/audit-*.jsonl`. Read it with `hc audit list` rather than by hand:

```sh
hc audit list
hc audit list --limit 200
hc audit list --limit 20 --json
```

The default limit is 50 and the accepted range is 1 to 1000. The table columns are `ts`, `event`, `identity`, `tool`, `status` and `id`; event-specific fields are visible in the JSON form. `hc audit list` is owner-only.

Representative events:

| Event | What it records |
| --- | --- |
| `owner.attempt`, `owner.result`, `owner.refused` | A CLI command starting, succeeding or being refused, with a command name and arguments summary. |
| `turn.attempt`, `turn.result` | A model turn starting and finishing, including whether it was answered. |
| `tool.attempt`, `tool.result` | A tool call's metadata; no tool arguments or result bodies. |
| `tool.egress`, `web.search_refused` | Authorized web egress (the search phrase or host) or a refusal. |
| `channel.delivered`, `channel.failed`, `channel.uncertain`, `channel.refused`, `channel.retry_queued` | External delivery outcomes and refused senders. |
| `reminder.claim`, `reminder.delivered`, `reminder.refused` | Reminder occurrence handling. |
| `background.admitted`, `background.usage`, `background.failed`, `background.write_attempt`, `background.write_result` | Sleep admission, recorded attempt/token usage, failures and writes. |
| `gateway.warning`, `gateway.error`, `gateway.stopping` | Gateway lifecycle and warnings; richer with debug enabled. |
| `approval.issued`, `approval.used` | Single-use owner approvals. |

Owner CLI commands are recorded as `owner.attempt`/`owner.result` events when they use the audited command path, including `hc config set` changes such as hosted consent. Rows contain metadata and digests, not message bodies, prompts, raw tool arguments or credentials. Two exceptions matter for privacy: web-search egress records the authorized phrase or host, and receipts can contain reminder text. Treat the audit trail as private operational data and never paste a full log into a public forum.

Retention is short: about 256 KiB per file plus at most five archives. To keep longer evidence, copy `audit/audit.jsonl` and the `audit/archive/` directory into your backups or a log store on a schedule; a workspace backup captures only the files present at that moment. Consent and configuration changes are recorded through the same owner command events.

## Inspect conversations

Read-only conversation commands work while the gateway runs:

```sh
hc session list
hc session show REF
hc session search TEXT
hc session export REF
hc session failure SUBMISSION_REF
```

- `session list` prints one reference per conversation with `live` or `archived` and an entry count.
- `session show` prints the entries of one conversation, with their role and whether the conversation is live.
- `session search` prints matching entries with their entry references.
- `session export` prints a portable JSON export of one conversation, including local slash-command confirmations such as `/confirm` and `/undo` and their replies.
- `session failure` prints a redacted report for an unanswered submission. It is available after a restart and contains the submission, correlation ID, outcome, provider/model and a fixed explanation. It does not contain the prompt or the reply.

```json
{
  "submission": "<conversation>:owner:<entry>",
  "correlation": "<uuid>",
  "outcome": "unanswered (model_error)",
  "model": "provider/model",
  "message": "Model provider/model failed; no answer was completed. Tool effects, if any, remain recorded. Check the model connection and provider sign-in before starting a new turn."
}
```

A turn that failed at the provider leaves its input and any tool effects recorded. Read the session before retrying and do not assume the tool did nothing.

## Enable debug tracing

Set exactly `HERMITCRAB_DEBUG=1` on the process that runs the gateway, then restart it:

```sh
HERMITCRAB_DEBUG=1 hc serve
```

For the systemd unit, add it to `~/.config/hermitcrab/gateway.env` and restart the unit, or use a drop-in with `Environment=HERMITCRAB_DEBUG=1`. For a single CLI command, prefix the command.

With debug enabled:

- audit rows include the build identifier, so you can confirm exactly which program produced them;
- gateway warnings and errors carry timestamps and a per-run identifier; external-send audit rows carry the attempt count, duration, fixed failure cause and HTTP status when the transport reports one;
- channel refusals and background failures include a cause code instead of a generic reason;
- delivery traces and background evidence include transcript entry IDs, conversation IDs, provider and model.

Traces still exclude message bodies, raw tool arguments and credentials. Debug mode increases log and audit volume; remove the variable and restart when the investigation is over.

## Find stalled work

The gateway runs one model job at a time. Interactive turns, scheduled actions, reminder actions and Sleep share a serial queue, so a slow job delays the work behind it. That is expected, not automatically a failure.

Use this order:

1. `hc gateway status` — running and transports.
2. `hc doctor` — model, consent and the `pending` check.
3. `hc gateway receipts` and `hc reminder receipts` — delivery state.
4. `hc session list`, then `hc session failure SUBMISSION_REF` for an unfinished turn.
5. Foreground output or `journalctl --user -u hermitcrab.service`.

Recognising common patterns:

| Pattern | What it usually means | Safe next step |
| --- | --- | --- |
| A message is ignored while another conversation gets replies | The serial queue is busy with a turn, reminder or batch. | Wait; the queue drains in order. |
| A turn stays "working" with no output | The provider is slow, rate-limited or unreachable. | Check `session list` and the provider dashboard; wait, or stop a terminal turn with Esc. |
| A channel reply never arrives | The send failed or is uncertain, or the sender is unbound. | Check `gateway receipts` and `channels status`; restart once. |
| Receipts show repeated `failed` | Credentials, bindings or the transport are wrong. | Fix the configuration with the gateway stopped, then restart. |
| A receipt is stuck at `queued`/`uncertain` | A send was in flight during a restart or an outage. | Start the gateway and let the checkpoint replay; do not resend blindly. |
| Background learning is slow | Sleep runs after other work only after 30 idle minutes, at most once per identity per local day, and failures save nothing. | Wait for the next local day or change `background.sleep` with `hc config set` while the gateway runs. |
| `channels status` reports the socket absent while `gateway status` reports running | The process is still starting or the state is inconsistent; the socket is recreated on start. | Restart the gateway. |
| A mutating command says `workspace already has a writer` | The gateway holds the lease. | Use the conversation, or stop the gateway for the change. |

A channel send is retried only when it is confirmed unsent: the gateway shut down before the transport call started, or Telegram returned HTTP 429 before accepting any part of the message. Attempts are delayed and bounded. An attempt whose outcome is unknown is reported as `uncertain` and is not resent automatically. Telegram polling and authentication retry automatically, and Nostr relays reconnect with backoff. The full rule is in [Transport state and receipts](../advanced/integrations.md#transport-state-and-receipts).

### Background job cadence

The scheduler checks due work about every 30 seconds while the gateway runs and runs one model job at a time. Extraction waits for about six settled entries or roughly two minutes of idle time, then sends one request covering up to 12 entries. Reflection and journal run at most one batch per day in the identity's time zone. Jobs can be pinned or disabled, and a failed job saves nothing. `hc status` does not expose the next wake time; `hc tick` prints job state and next wake time but requires the gateway stopped.

### Handle provider failures

A provider failure can look like stalled work: the gateway is healthy, the conversation exists, but no answer arrives.

1. Run `hc doctor` and read the `provider-auth` and `hosted-consent` checks. A missing credential is fixed with `hc provider login PROVIDER`; a model outside the identity's allowlist is fixed with `hc config set hosted PROVIDER/MODEL`.
2. Run `hc session failure SUBMISSION_REF` for the unanswered turn. It reports the provider/model and a fixed explanation without the conversation text.
3. Retry only after the cause is clear. A rate limit or outage needs waiting; a revoked key needs a new sign-in; a retired model needs another model with `/new NAME` or `hc settings`.
4. Reminders that deliver stored text do not need the model, while scheduled actions and new replies do. Do not schedule a model-dependent action while the provider is failing.
5. Signing in or out works while the gateway runs; restart afterwards if you want the change to take effect predictably. Channel transport changes need the gateway stopped. Then send one short test turn.

### Recover an interrupted conversation

After a restart, the gateway resumes an accepted terminal turn with its original submission and points the terminal at the original session. To check where a conversation stands:

```sh
hc session list
hc session show REF
hc session failure SUBMISSION_REF
```

Model requests have a bounded wait (90 seconds). A failed model turn records a
safe failure class in `hc session failure SUBMISSION_REF`: `connectivity`,
`auth`, `rate_limit`, `timeout` or `unknown`. Reports never include provider
response bodies, credentials or request headers. Ordinary `hc doctor` stays
offline and makes no live provider request; run a live probe only with explicit
owner permission.

If a terminal reply is missing, run `hc chat REF` with the reference from `session list` and look for the resumed reply. If a channel reply may have been sent, check `hc gateway receipts` before asking again; a `delivered` or `uncertain` receipt means the answer may already be with the recipient. Do not attempt to repair the conversation database by hand, and do not delete the session to make the queue move.

### Recovery actions that preserve state

- **Restart the gateway.** `hc gateway stop` then `hc gateway start` (or `systemctl --user restart`). Accepted terminal turns resume with their original submission, queued sends replay from the checkpoint, reminders are claimed at their next due check and channels reconnect.
- **Read before retrying.** A failed or uncertain receipt, or an unanswered session, tells you what to reconcile. A provider-side failure that already produced tool effects must not be blindly repeated.
- **Fix configuration while stopped.** Repair a channel binding or rotate the Telegram bot token with the gateway stopped. Provider credentials can be changed while it runs, and model or consent changes too; restart afterwards so the next turn is predictable.
- **Escalate with evidence.** If a restart does not change the symptom, stop and collect the evidence below rather than deleting state.

### What not to do

- Do not delete `pi.sqlite`, receipts, `pending.json`, the gateway state directory or the lock to "reset" the gateway. They are authoritative state, and removing them loses history or makes a delivery ambiguous.
- Do not run two gateways, two workspace copies or a restored backup against the same channel account.
- Do not hand-edit `workspace.json`, `gateway.json` or `auth.json` while the gateway runs.
- Do not paste tokens, private keys, message bodies, chat IDs or full receipt rows into a support request.

## Safe evidence collection for support

### Identify the build

`hc --version` prints the installed build stamp (`--json` adds `{version, build}`). You can also record the installed package metadata and `dist/build.json` directly:

```sh
hc --version
cat ~/.local/lib/node_modules/hermitcrab/package.json
cat ~/.local/lib/node_modules/hermitcrab/dist/build.json
```

Include both when reporting a problem or before an upgrade. With `HERMITCRAB_DEBUG=1`, each audit row also carries the build stamp.

### Collect evidence

Collect read-only output into a directory and review it before sharing:

```sh
mkdir -p ~/hermitcrab-support
hc status --json > ~/hermitcrab-support/status.json
hc doctor --json > ~/hermitcrab-support/doctor.json
hc gateway status > ~/hermitcrab-support/gateway-status.json
hc channels status --json > ~/hermitcrab-support/channels.json
hc gateway receipts > ~/hermitcrab-support/gateway-receipts.json
hc reminder receipts > ~/hermitcrab-support/reminder-receipts.json
hc audit list --limit 50 --json > ~/hermitcrab-support/audit.json
journalctl --user -u hermitcrab.service -n 200 --no-pager \
  > ~/hermitcrab-support/service.log
```

Useful to include:

- operating system and `uname -s`, `node --version`, the installed program's `package.json` and `dist/build.json`, and whether the gateway is started by systemd or by `hc gateway start`;
- the exact command and the exact error text;
- the failing check identifiers and repeated event names, plus when it last worked and what changed.

Remove before sharing:

- message bodies, reminder text, memory or profile content, tokens, API keys, private keys and passphrases;
- `auth.json`, `gateway.json`, `pi.sqlite`, backups and full `gateway.env`;
- chat IDs, sender IDs, full receipt `event` values, and audit rows containing web-search phrases or hosts;
- anything under private state that you did not need to answer the question.

The audit trail, receipts and logs are private operational data even after debug is off. When in doubt, share the event name and status and describe the rest.

## When to stop the gateway

Stop it for backups, restore, channel setup, upgrades, direct workspace administration, repairing channel bindings or transport credentials, clearing a wedged transport, and changing which accounts are bound. Stopping is safe and normal: accepted turns, queued sends, reminders and cursors are stored. Start it again once the change is done and check `gateway status`, `channels status` and receipts.

## Read-only and state-changing at a glance

| Snapshot | Changing |
| --- | --- |
| `doctor`, `status`, `gateway status`, `channels status/npub`, `gateway receipts`, `reminder list/show/receipts`, `session list/show/search/export/failure`, `audit list`, `config show`, `model list/show/test`, `users list/status`, `profile show/review`, `show`, `recall`, `list`, `whats-left`, `history` | `setup`, `backup create/restore`, `tick`, `save`, `correct`, `undo`, `forget`/`restore` (routed through a running gateway), `reminder add/pause/resume/cancel`, `list add/check/uncheck/remove/undo`, `store save/remove`, `journal append`, `index rebuild`, `archive export/import`, `purge`, `approve`, `onboarding pause/resume/complete/reset`, `users add/suspend/resume/archive/restore/model/hosted`, `config set`, `model add/tune/remove/set-default` |

The exact per-command gateway rule is in the [command reference](../reference/commands.md#commands-and-the-gateway).

## Related

- [Troubleshooting](../troubleshooting.md): symptom-first checks for a silent channel, a locked workspace or a failed turn.
- [Gateway](gateway.md): start, stop, restart, single-writer rules and restart behaviour.
- [Backup and recovery](backup-and-recovery.md): clones, restore and delivery reconciliation.
- [Upgrades](upgrades.md): post-upgrade checks and rollback.
- [Workspace layout](../reference/workspace-layout.md): audit, receipts, socket and database paths.
- [Environment variables](../reference/environment-variables.md): debug mode and service variables.
