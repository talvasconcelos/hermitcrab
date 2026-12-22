# Reminders

This page explains how to create, check, change and cancel reminders in HermitCrab, including one-time, recurring and lead-time reminders, and how to read the delivery receipts that prove what happened. It is for the owner of a workspace who wants a message to arrive at the right time in the right chat. The outcome is that you can phrase a reminder naturally, verify the stored schedule, and recover if a delivery is late, missed or uncertain.

## What a reminder is

A reminder is stored text delivered at a due time to the chat where you created it. It does not run code and does not produce a report; it sends the title and body you approved. A **scheduled action** is different: it asks the assistant to do bounded read-only workspace work at a due time and report the result to the same chat. See [Reminder or scheduled action](#reminder-or-scheduled-action) below.

A reminder created in terminal chat is delivered to the local terminal session when the gateway is running. A reminder created with `hc reminder add` has no chat route: the gateway or `hc tick` processes it and records the outcome in receipts, and its title and body remain in the receipt rather than appearing as a chat message. A reminder created in a Telegram or Nostr chat is delivered back to that same chat, which requires the gateway to be running.

## Asking in conversation

In any chat, describe the reminder in ordinary language. The assistant resolves "today", "tomorrow" and relative times using the current date in your configured time zone.

```text
You:  Remind me tomorrow at 9 to call the dentist.
It:   Saved: "Call the dentist" for tomorrow, 2026-12-14 at 09:00 (Europe/Lisbon).
```

*Example conversation. Wording, IDs and the assistant's confirmation will vary.*

```text
You:  Remind me 30 minutes before the dentist appointment on 1 February at 3 pm.
It:   Saved: "Dentist appointment" for 2027-02-01 at 14:30 (Europe/Lisbon), 30 minutes before the event.
```

Useful phrasings include:

- "Remind me in two hours to stretch." — a one-time reminder.
- "Every weekday at 08:30, remind me to review my day." — a calendar reminder.
- "Every hour, nudge me to check the build." — an interval reminder.
- "Forty-five minutes before the 14:00 call, remind me to open the notes." — a lead-time reminder.
- "Remind me at 18:00 on Monday and Thursday to take the bins out." — a calendar reminder on selected weekdays.

If your time zone has never been configured, the assistant asks before scheduling a local-clock reminder. You can set it directly:

```sh
hc config set timezone Europe/Lisbon
hc config show
```

If a date is genuinely ambiguous — 03/04 can mean 4 March or 3 April — the assistant asks which reading you mean before saving. Do not rely on it guessing a date format.

After the reminder is saved, the assistant confirms the resolved local date, time and zone. Verify it yourself:

```sh
hc reminder list
```

For an ordinary reminder, the assistant puts only the activity in the title and body and keeps the delivery time in the schedule. If the text contains a numeric 24-hour clock matching the delivery time in UTC or your workspace time zone, the host refuses it so the wording stays accurate if the schedule moves. Event times belong in `event_at` with `remind_before`; to keep a quoted clock as exact wording, use the exact-text form below.

### Exact reminder text

If you need the delivered message to be copied word for word, put it in a single fenced `text` block and ask the assistant to use it verbatim:

````text
Remind me in two minutes. Use exactly this text:

```text
TUNE THE LINDEN CLOCK.
```
````

The host can copy the block directly, so an accidental paraphrase does not change the delivered message. Include only one fenced block in that request. A single quoted span works too when the text is short enough for one line:

````text
Remind me in two minutes. Use exactly ‘TUNE THE LINDEN CLOCK.’
````

If the message has more than one candidate block or quoted span, the assistant asks once which text to use instead of guessing.

## Creating reminders with the CLI

The local command has a fixed grammar. `TITLE` and `BODY` are separate arguments, so quote both when they contain spaces.

```sh
hc reminder add at TIMESTAMP TITLE BODY
hc reminder add before EVENT_TIMESTAMP MINUTES TITLE BODY
hc reminder add every SECONDS TITLE BODY
hc reminder add calendar HH:MM daily|weekdays|mon,wed,... TITLE BODY
```

| Form | Meaning | Example |
| --- | --- | --- |
| `at` | One delivery at a specific instant | `hc reminder add at 2027-01-01T09:00:00Z "Call the dentist" "Ask about the Friday slot."` |
| `before` | One delivery a whole number of minutes before an event | `hc reminder add before 2027-02-01T15:00:00Z 30 "Dentist at 3" "Bring the insurance card."` |
| `every` | A fixed interval of 1 second to 31,536,000 seconds | `hc reminder add every 3600 "Stretch" "Stand up and stretch."` |
| `calendar` | A local time on selected weekdays | `hc reminder add calendar 09:00 weekdays "Morning check" "Review the day."` |

Use `daily` for all seven days, `weekdays` for Monday to Friday, or a comma-separated list from `sun,mon,tue,wed,thu,fri,sat`. The `before` form takes the event timestamp first and the lead time in minutes second.

> **If a local command is refused:** if the output says `workspace already has a writer`, the gateway holds the workspace. Run `hc gateway stop`, repeat the command, then `hc gateway start`. Read-only commands and `hc forget`/`hc restore` work while the gateway runs.

Each command prints the stored schedule, status, next due time and record ID:

```text
Reminder
  at 2027-01-01 09:00:00 UTC · active · next 2027-01-01 09:00:00 UTC
  f6f71d7d-caab-4464-be35-6f748a0aa6bf
```

```text
Reminder
  mon, tue, wed, thu, fri at 09:00 (Europe/Lisbon) · active · next 2026-12-14 09:00:00 UTC
  f91308a6-3b57-48fe-9d4a-9a103305946f
```

*Example output; IDs and times depend on your workspace.* The `before` form prints the final delivery time, not the event time, so check that the title and body make the event clear. The lead time itself is stored in the private scheduling fields.

## Times and time zones

A reminder stores both an instant and the identity time zone it was created in. The zone matters for calendar reminders and for how an ambiguous local time is interpreted.

- **`at` with a trailing `Z`** is a UTC timestamp, for example `2027-01-01T09:00:00Z`.
- **`at` without a trailing `Z`** is read as a local wall-clock time in your identity time zone. With `Europe/Lisbon`, `2027-07-01T09:00:00` resolves to 08:00 UTC in summer.
- **`calendar`** keeps the local clock time across daylight-saving changes. `calendar 09:00 daily` stays 09:00 local, even when the UTC offset changes.
- **`before`** converts the event time the same way as `at`, then subtracts the lead minutes.

A one-time local time must be unambiguous. When the clock jumps forward, a wall time such as 01:30 may not exist; when the clock falls back, it may occur twice. The CLI refuses both cases with the same message:

```text
ambiguous or nonexistent local reminder time; supply UTC ending in Z
```

For a one-off in that window, supply the exact UTC instant instead. Recurring calendar reminders do not have that problem: if a local time is skipped by a clock change, the reminder fires at the first valid instant after the jump and then continues on its normal local schedule.

`hc reminder list` prints due times in UTC and includes the stored zone on calendar entries. That is deliberate — an instant is unambiguous — but it means a summer calendar reminder can show `next 08:00:00 UTC` for a 09:00 local schedule. Read the `(Europe/Lisbon)` part and the `next` value together.

## Recurring reminders

Three forms recur:

- **Interval.** `hc reminder add every 3600 ...` fires every hour from the moment it was created. The first due time is one interval after creation. The interval is a fixed number of seconds, not a local clock time, so it drifts across daylight-saving changes.
- **Calendar, daily.** Omit the day selection in conversation, or use `daily` on the CLI.
- **Calendar, selected days.** `weekdays` means Monday to Friday; a comma list means only those days. The stored schedule keeps the local time and the selected weekdays.

Recurring reminders do not end on their own; pause, cancel or replace them. A recurring reminder has an occurrence counter and a next due time in its frontmatter, which the gateway advances after a delivery. Do not hand-edit those scheduling fields; use the commands described here.

## Lead-time reminders

"Thirty minutes before" is a one-time reminder whose due time is the event time minus the lead. In conversation:

```text
You:  Remind me 30 minutes before the 15:00 dentist appointment on 1 February to bring the insurance card.
It:   Saved for 14:30 on 1 February (Europe/Lisbon), 30 minutes before the event.
```

On the CLI, the same reminder is:

```sh
hc reminder add before 2027-02-01T15:00:00Z 30 "Dentist at 3" "Bring the insurance card."
```

It prints `at 2027-02-01 14:30:00 UTC` as the delivery time. If you change the event, create a new reminder and cancel the old one; there is no CLI command that edits a reminder in place.

## Where reminders are delivered

Delivery follows the chat that created the reminder:

| Created in | Delivered to | Requires |
| --- | --- | --- |
| Terminal chat | The local terminal session | The gateway running |
| Telegram DM | The same Telegram chat | The gateway running with that binding |
| Nostr DM | The same Nostr conversation | The gateway running with that binding |

A reminder created in terminal chat prints as a reminder line. A CLI-created reminder has no route, so `hc tick` only records its delivery receipt. A channel reminder carries a private delivery route; if it comes due while the gateway is stopped, the schedule waits. Running only `hc tick` while channel reminders are due reports them as pending channel work rather than delivering them locally; start the gateway with `hc gateway start`.

The gateway is the single writer for reminder delivery. Do not run two gateways against the same workspace or account.

## Receipts and verification

Schedule status and delivery status are separate:

- **Schedule status** is `active`, `paused`, `cancelled` or `completed`. A one-time reminder becomes `completed` once its occurrence is processed, even if the send failed; the receipt records the outcome.
- **Delivery status** is `queued` while a send is in progress, then `delivered`, `failed` or `uncertain`. `delivered` means the transport accepted the message; it does not prove that a person read it.

Check both views:

```sh
hc reminder list
hc reminder show ID
hc reminder receipts
hc gateway receipts
```

`hc reminder list` includes the last delivery when one exists:

```text
Check the oven
  at 2026-12-13 15:01:26 UTC · completed · last send delivered (2026-12-13 15:01:26 UTC)
  81c3426d-c0ad-4d36-a84e-dc3fdf9a9c5f
```

`hc reminder receipts` prints JSON. A local delivery receipt looks like this:

```json
[
  {
    "workspace": "8463b131-4452-499c-9109-332f81c6bfe7",
    "identity": "owner",
    "id": "81c3426d-c0ad-4d36-a84e-dc3fdf9a9c5f",
    "due": "2026-12-13T15:01:26.000Z",
    "index": 0,
    "key": "reminder:81c3426d-...:2026-12-13T15:01:26.000Z",
    "at": "2026-12-13T15:01:28.769Z",
    "skipped": 0,
    "status": "delivered",
    "title": "Check the oven",
    "body": "Turn the oven off."
  }
]
```

Channel receipts omit the title and body; they record the occurrence, status and timing. The `skipped` field counts recurring occurrences that passed without individual delivery; it is `0` for one-time reminders. For a quick check, `hc reminder list` already shows a `last send delivered (...)` line; for a receipt, find the entry and look for `"status": "delivered"`.

To verify a reminder you just created, check three things: the title and body in `hc reminder list`, the next due time in UTC, and — after the due time — a `delivered` receipt and the actual message in the originating chat.

## Pausing, resuming and cancelling

```sh
hc reminder pause ID
hc reminder resume ID
hc reminder cancel ID
```

- **Pause** keeps the schedule but stops delivery. A paused reminder still shows its next due time.
- **Resume** reactivates it. If a one-time reminder's due time passed while paused, resume is refused with `one-time reminder elapsed while paused; add a new one`. A recurring reminder jumps to its next future occurrence and records the skipped occurrences.
- **Cancel** ends the reminder permanently. Its next due time becomes empty and the status becomes `cancelled`. Cancellation is available through conversation (`reminder_change`) and the CLI.

In conversation, just ask: "Pause my stretch reminder", "Resume the bins reminder", "Cancel the dentist reminder". The assistant finds the exact ID, asks if more than one reminder matches, and reports the actual new status.

## Correcting a reminder

There is no `hc reminder edit` command. Use one of these approaches:

- **Conversation.** Ask for the change and the assistant can reschedule the existing reminder by exact ID — for example "Move the dentist reminder to 10:30." The change is refused while a delivery is queued or uncertain, because the old occurrence may still be in flight.
- **Replace locally.** Create the corrected reminder, verify it with `hc reminder list`, then cancel the old one.
- **Edit the text only.** The reminder body is a normal Markdown body, but the scheduling fields are operational state. Do not change `schedule`, `next_due_at`, `occurrence`, `status` or `enabled` by hand; use the commands.

If a reminder was created with the wrong chat, cancel it and create a new one from the correct chat. Re-running channel setup does not move existing reminders between routes.

## Restarts, missed occurrences and duplicates

**Restarts.** Reminders are persisted as records plus private scheduling state. After a restart the gateway resumes future reminders. A one-time reminder that came due while the gateway was stopped is delivered once when it next runs; the receipt's `at` time shows the actual delivery time, which may be later than `due`.

**Missed occurrences.** A recurring reminder does not replay every missed occurrence. It advances to the next future occurrence, and the receipt's `skipped` count tells you how many were skipped. If the schedule should restart from now, resume it; if it should be replaced, cancel and create a new one.

**Duplicates.** Reminder creation is idempotent for the same request in the same conversation: a retry after an interruption returns the existing reminder instead of creating a second one. That protection does not span a new conversation, a new identity or a differently worded request. The safest check before re-asking is `hc reminder list`.

**Uncertain delivery.** If a receipt says `uncertain`, the gateway cannot prove whether the message reached the chat. Check the actual chat and the receipts before acting. Do not blindly repeat the reminder; an error-free `delivered` receipt is the evidence that matters. `failed` means the send was refused or errored and can normally be retried after fixing the channel.

## Reminder or scheduled action?

| | Reminder | Scheduled action |
| --- | --- | --- |
| What it sends | The stored title and body | A report produced by bounded read-only workspace work |
| Who runs the work | The gateway transport | The gateway with a pinned model |
| Created from | Any chat, or the CLI | Terminal chat, Telegram or Nostr conversation; never the CLI |
| Recurrence | Interval or calendar | Interval only, at least 300 seconds apart |
| Calendar schedules | Supported | Not supported |
| Local CLI list | `hc reminder list` | Also appears in `hc reminder list` with its schedule |

Ask for a scheduled action in a conversation with a delivery route — terminal chat, Telegram or Nostr — when you want work performed, for example "Every hour, check my open tasks and send me a short report." It cannot be created from the `hc` CLI. For a message, use an ordinary reminder. The two have different failure modes, and a scheduled action can send workspace content to a hosted model under your existing consent. See [Automation](../advanced/automation.md) for the scheduling semantics across restarts.

## Reminders linked to tasks

In Telegram and Nostr, a one-time reminder can be linked to a task so that a confirmed delivery completes the task. Terminal chat does not offer this completion link: its reminder delivery is queued in the local outbox and recorded as delivered before the terminal acknowledges it, so it is not a confirmed delivery. Any chat conversation that can create reminders can link a reminder to cancel the task when you cancel the reminder. Ask the assistant to link the task in the conversation where you create the reminder.

The task already exists before you confirm. The host shows a preview of that task, the pending reminder, destination, schedule and exact effect, with a single-use `/confirm <opaque-id>` command valid for five minutes. No reminder is created and the task link is not applied until you send that exact command in the same chat. Send `/cancel` to discard the proposal; it leaves the existing task unchanged. An expired token, a restart, a new conversation, a changed task revision or a token from another chat has no effect.

Completion is applied only after a confirmed delivery, and cancellation only when the reminder is actually cancelled; in both cases the task must still match the state you approved. The CLI cannot create these links. Check the linked task's status and the reminder's receipt; the link fields are stored in the reminder's Markdown frontmatter. See [Tasks and lists](tasks-and-lists.md) for the task side.

## Related

- [Tasks and lists](tasks-and-lists.md) — tasks, goals, projects and checklists, including task reminders.
- [Automation](../advanced/automation.md) — scheduling semantics, background work and delivery guarantees.
- [Telegram](../getting-started/telegram.md) and [Nostr](../getting-started/nostr.md) — channel setup and recovery.
- [Operations: gateway](../operations/gateway.md) — restart, single-writer rules and receipts.
- [Privacy and security](../privacy-and-security.md) — where reminder text is stored and who can see it.
- [Reference: commands](../reference/commands.md) — exact `hc reminder` grammar and JSON fields.