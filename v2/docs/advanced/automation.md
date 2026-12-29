# Automation

This page explains how HermitCrab schedules work: what a reminder is versus a scheduled model action versus a background learning job, how recurrence and time zones behave, how deliveries survive restarts, and how to inspect what is scheduled and what happened. It is for owners who rely on the scheduler and want to reason about failure and cost. Creating and managing everyday reminders is covered in [Reminders](../user-guide/reminders.md); exact command syntax is in the [Command reference](../reference/commands.md).

## What can be scheduled

HermitCrab schedules four kinds of work, and they behave differently.

| Kind | What it is | Created by |
| --- | --- | --- |
| Stored reminder | A saved message delivered at a time or interval. The text is fixed when you create it. | Chat tool `reminder_create`, or `hc reminder add` |
| Scheduled model action | An instruction the assistant executes at each due time using read-only workspace tools, then reports back to the originating chat. | Chat tool `schedule_action` |
| Sleep background pass | One bounded daily pass over settled conversations, tool failures, relevant notes, consolidation, one lesson and partial-day journal. | Enabled by configuration; starts off; runs in the gateway scheduler or manual tick |
| Explicit follow-up | A private reminder to check back about a contact or a delegated task. | Contact follow-up action, or background subagent delegation |

A reminder only sends the stored text. If you want the assistant to actually read your open tasks at that time and report the result, ask for a scheduled action, not a reminder. This distinction is visible in `hc reminder list`: scheduled actions have a `scheduled_action` model field.

There is no heartbeat, idle check-in or proactive conversation. HermitCrab does not initiate unprompted conversation beyond the reminders, scheduled actions and follow-ups described here. A legacy `heartbeat` setting is tolerated in old workspace files and has no effect on the schedules in this page.

## Creating scheduled work

Scheduled work can only be created in a conversation with a delivery route. The surfaces differ:

| Work | Terminal chat | Telegram or Nostr chat | `hc` command line |
| --- | --- | --- | --- |
| Stored reminder | Yes | Yes | Yes, with `hc reminder add`; it has no delivery route |
| Scheduled model action | Yes | Yes | Never: it cannot be created from the CLI |
| Completing a task when a reminder is delivered | No: the option is not offered; terminal delivery is queued before acknowledgement | Yes, after host preview and `/confirm` | No |
| Cancelling a task with its reminder | Yes, after host preview and `/confirm` | Yes, after host preview and `/confirm` | No |

Asking the assistant is the normal way to create any schedule. The CLI forms below create stored reminders only.

### In chat

Ask in the conversation where you want the result. The assistant uses `reminder_create` for saved text and `schedule_action` for work that needs a model at the due time. Examples:

- "Remind me in two minutes to check the connection." — a one-time stored reminder delivered to that chat.
- "Every weekday at 07:00 send me my open tasks." — a scheduled model action on a calendar schedule, or a recurring action with an interval; ask for whichever you mean.
- "Remind me 30 minutes before the synthetic event at 09:00 UTC." — a lead-time reminder.

Wording matters in two cases:

- **Exact text.** If you need the reminder to say something precise, include it as a single fenced `text` block and ask to use it verbatim. HermitCrab then copies that block rather than paraphrasing.
- **Linked tasks.** Linking an existing task to a reminder requires confirmation in the same chat. Completion on delivery is offered only in Telegram and Nostr chats because terminal reminders are queued to the local outbox and recorded as delivered before the terminal acknowledges them; cancellation links work in any chat conversation. The host previews the task, pending reminder, destination, schedule and exact effect with a single-use `/confirm <opaque-id>` token valid for five minutes. No reminder is created and no link is applied before you send that command; `/cancel` discards the proposal and leaves the existing task unchanged. The task must still match the approved revision when you confirm.

### From the command line

```sh
hc reminder add at 2026-12-20T09:00:00Z "Synthetic check" "Check the synthetic reminder."
hc reminder add at 2026-12-20T09:00:00 "Local nine" "Uses the identity time zone."
hc reminder add before 2026-12-20T09:00:00Z 30 "Early nudge" "Starts in 30 minutes."
hc reminder add every 3600 "Hourly check" "Check the synthetic queue."
hc reminder add calendar 09:00 weekdays "Weekday check" "Synthetic weekday check."
hc reminder add calendar 07:00 daily "Daily check" "Synthetic daily check."
hc reminder add calendar 08:15 mon,wed,fri "Training" "Synthetic training reminder."
```

A timestamp ending in `Z` is UTC. A timestamp without `Z` is interpreted as local wall time in the identity's configured time zone; if the identity has no time zone, UTC is used. A one-off local time that is ambiguous or does not exist because of a daylight-saving transition is refused, with a request to supply a UTC timestamp instead. Convert an explicit time in another zone to UTC yourself.

Calendar days use `sun`, `mon`, `tue`, `wed`, `thu`, `fri`, `sat`, or the keywords `daily` and `weekdays`. Full day names are not accepted; the error lists the accepted tokens.

The command-line forms create stored reminders only. A reminder created with `hc reminder add` has no chat destination, so it is a local schedule record rather than a message delivered to a chat; create it in the conversation where you want it delivered.

## Delivery destinations

A reminder records the conversation that created it as its delivery route. There are two route types:

- **Terminal chat**: delivered through the local gateway outbox as a durable JSONL queue. The terminal acknowledges each message; only then does the cursor advance. Messages are retained if the terminal is not connected and are replayed on reconnect.
- **Telegram or Nostr chat**: delivered to the exact binding and chat that created it, after rechecking that the binding still exists and the destination is still authorised.

A reminder created with `hc reminder add` has no route. `hc tick` or the gateway processes it and records the outcome in receipts, but it is not delivered to a chat; the receipt is where its title and body remain. Create reminders in the conversation where you want them delivered.

A scheduled action reports to the originating route. If that route is unbound or revoked by the time it is due, the delivery fails rather than being sent somewhere else.

## Recurrence, time zones and daylight saving

- **One-time** (`at`): fires once, then the record completes and keeps its text. A one-time reminder that elapsed while paused cannot be resumed; add a new one.
- **Before an event** (`before`): a one-time reminder computed as event time minus minutes. Whole positive minutes only. There is no separate "event" entity; it is just arithmetic at creation time.
- **Interval** (`every`): fires every N seconds, where N is a positive integer up to one year. The first occurrence is created at now + interval. Message reminders allow intervals as short as one second; scheduled model actions require at least 300 seconds and cannot use calendar recurrence.
- **Calendar** (`calendar`): a wall-clock time on one or more weekdays. It only applies to message reminders, not scheduled actions.

Time is stored in UTC. The CLI shows due times in UTC (an instant is unambiguous) and includes the stored zone for calendar schedules; conversational replies may phrase it in local time. A reminder keeps the time zone it was created with, so changing the identity time zone does not rewrite existing schedules. Rescheduling uses the current time zone.

Daylight-saving transitions are handled deliberately:

- For a one-time reminder, an ambiguous local time (repeated hour in autumn) or a nonexistent local time (skipped hour in spring) is refused, because guessing could fire at the wrong instant. Supply a UTC timestamp for that one reminder.
- For a recurring schedule, the wall-clock time is preserved across offset changes. If a slot falls in a spring-forward gap, it fires at the first valid instant after the jump; if a local time repeats in autumn, the earlier instant is used and the occurrence happens once.

## Missed occurrences and downtime

The scheduler is not a catch-up notifier that floods you after downtime.

- A recurring reminder records how many occurrences were skipped while nothing was running. When processing resumes, it advances past them and reports the count in the delivery receipt.
- After a restart, the gateway resumes its reminder tasks from the checkpointed schedule and processes anything already due. A scheduled action that became due while the gateway was stopped runs at the next opportunity.
- Occurrences are keyed by reminder ID, due time and occurrence index. A receipt that already exists for an occurrence is not delivered twice; an occurrence that settled without advancing is treated as a fault to inspect, not as a reason to fire again.
- The gateway processes reminders and Sleep on one scheduler loop, checks due work about every 30 seconds and runs one model job at a time. Sleep runs at most once per identity per local day after 30 idle minutes, including manual `hc tick`, and never retries automatically. Its cadence is documented in [Memory and learning](memory-and-learning.md#sleep-one-background-learning-job). A long model turn delays other work; it does not parallelise paid requests.

## Pausing, resuming, cancelling and rescheduling

```sh
hc reminder list
hc reminder show ID
hc reminder pause ID
hc reminder resume ID
hc reminder cancel ID
hc reminder receipts
```

- `pause` keeps the record and stops delivery. `resume` reactivates it; for a recurring reminder whose next occurrence passed while paused, resume skips to the next future occurrence.
- `cancel` ends the reminder permanently. It cannot be resumed. If the reminder was explicitly linked to a task for cancellation, cancel also settles that task once.
- Rescheduling moves the next occurrence. It is refused if a delivery for that occurrence is queued or uncertain, and it is refused for a time in the past. A paused or active one-time reminder can be moved; a delegated background task cannot be made recurring.
- A one-time reminder is marked completed after its occurrence is processed, even if delivery failed; the receipt records the outcome. A recurring reminder advances its occurrence.

Owner changes to schedule records are ordinary vault revisions with audit entries. Recipient-visible schedule changes are intentionally explicit; nothing changes a schedule silently.

## Failure handling and uncertain delivery

Every due occurrence gets a receipt on disk before the transport call, then a terminal status after it:

- `delivered` — the transport accepted the message or the local terminal acknowledged it.
- `failed` — no usable destination, a revoked binding, a suppression change, or a transport refusal before the message was accepted.
- `uncertain` — the process stopped or the transport failed after a request may have been accepted.

Channel retries follow the single narrow rule stated in [Integrations](integrations.md#transport-state-and-receipts); an in-flight attempt is never retried automatically. When delivery is uncertain, HermitCrab treats it as possibly delivered: the reminder advances, the receipt says uncertain, and the next chat reply can mention the uncertainty. Inspect before asking for a resend.

A scheduled model action that fails during its model turn is recorded as failed in its receipt; the occurrence still advances so it does not loop. It does not retry the model call. A learning job failure saves nothing and can retry on a later tick.

A reminder whose text now contains a forgotten detail is not delivered. The receipt records the failure and the reminder advances; it is not silently rewritten.

## Receipts: how to verify what happened

```sh
hc reminder receipts
hc gateway receipts
hc reminder list --json
```

`reminder receipts` returns one row per occurrence, sorted by due time, with the reminder ID, due time, occurrence index, skipped count and terminal status. For local (route-less) reminders it also includes the stored title and body; channel reminders deliberately omit the body from the receipt.

`gateway receipts` covers channel message deliveries, including turn replies, and shows the channel route and status. A receipt is the evidence HermitCrab uses to decide whether replay is safe; it is not a delivery guarantee for the other side's display.

For a stuck workflow:

1. Read `hc reminder list` and the relevant receipts.
2. Check `hc gateway status` and `hc channels status` for the transport.
3. Check the audit trail with `hc audit list`.
4. Only then consider a reschedule or a new reminder.

## Model restrictions on scheduled work

Scheduled actions run in a restricted mode so a schedule cannot quietly become a general-purpose assistant turn:

- The prompt is the stored instruction plus a fixed scheduled-work directive. Your profiles and ordinary conversation context are not injected.
- Only read-only workspace tools are offered: outstanding work, memory inspection and recall, store and checklist reads, and project follow-ups. No memory writes, no journal, no shell execution, no web search, no MCP, no file writes, no subagents.
- The turn has a three-tool-round ceiling and a 45-second timeout. Output is capped at 4000 characters; a longer report is truncated with an explicit notice.
- Delegated background tasks are tool-free and use their own instruction.
- Model tuning does not apply to scheduled turns. Routed OpenRouter requests still use their default reply budget of 16,384 output tokens, capped by the model's catalog maximum.
- The scheduled destination, hosted consent and suppression state are rechecked before the request, and suppressed content is filtered from the output. If anything changed, the occurrence fails rather than sending stale or unauthorised content.

## Approvals and cost

Scheduled work consumes model requests, and those requests bill your provider when the model is hosted. Practical implications:

- Each scheduled action occurrence is one scheduled model turn, which can include up to three tool rounds and therefore more than one provider request; it also sends a message.
- Sleep makes at most one model request per identity per local day, only after 30 minutes idle, with a 24,000-character input cap, a 16,384-token output cap and a 240-second limit; empty, unchanged or waiting work makes no request. Legacy extraction/reflection/journal jobs never run. Sleep requests low reasoning when supported. Lower model limits still apply.
- Hosted consent for the selected model is required at execution time. If you revoke consent, subsequent scheduled turns fail rather than quietly switching to another model.
- A local pinned model keeps work local; a hosted pinned model sends the stored instruction and tool results to that provider.
- You do not approve individual occurrences. Create, pause or cancel the schedule, and use `--off` for learning jobs you do not want. Purges and irreversible file changes cannot be scheduled.
- HermitCrab does not keep an aggregate spend or token report; your provider's own dashboard is the authority for usage and charges. There is no spend cap or budget per schedule.

## Examples and verification

A one-time reminder in a Telegram chat:

```text
You: Remind me in two minutes to check the HermitCrab connection.
Assistant: I'll remind you in two minutes.
```

```sh
hc reminder list                 # the record, its next due time and status
hc reminder receipts             # delivered / failed / uncertain, with skipped count
```

A recurring weekday action, created in chat:

```text
You: Every weekday at 07:00, read my open tasks and send me a short report.
Assistant: Scheduled. I'll report here each weekday at 07:00 Europe/Lisbon.
```

Verify it with `hc reminder list`, which shows a `scheduled_action` field, and confirm the delivery the next morning in the same chat and in `hc reminder receipts`.

Sleep verification:

```sh
hc status                        # Sleep model, local or online, or off
hc config show                   # exact background settings
hc list reflections              # reflection output
hc journal show                  # partial-day journal text for a day
hc tick                          # run due reminders and one Sleep pass when idle and in budget
```

A reminder that does not arrive should be diagnosed in this order: is the gateway running, is the delivery route still bound, is the time zone what you meant, and what does the receipt say? See [Troubleshooting](../troubleshooting.md) before recreating it.

## Related

- [Reminders](../user-guide/reminders.md) — creating and managing reminders in everyday language.
- [Memory and learning](memory-and-learning.md) — what the learning jobs read, write and cost.
- [Integrations](integrations.md) — channel bindings, receipts and transport limits.
- [Gateway operations](../operations/gateway.md) — running the scheduler continuously.
- [Reference: commands](../reference/commands.md) — `reminder` and `tick` syntax.
- [Troubleshooting](../troubleshooting.md) — delivery not arriving, duplicates and restarts.
