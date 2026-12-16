# Everyday examples

These scenarios show HermitCrab handling ordinary life across several days: learning a preference, carrying a project forward, planning a day, running errands, setting and fixing reminders, doing research, working with a document, keeping in touch and reviewing commitments. They are for the owner of a workspace who wants to see how the pieces fit together, and they end with the check that proves each action really happened. All transcripts are illustrative: your assistant's wording, record IDs and exact timings will differ.

## How to read these examples

Each scenario is labelled as an example conversation. It shows intent and continuity, not promised model wording. Under each one, a **Verify** block gives the local command or observable result that independently confirms the action. Commands assume the default workspace; add `--workspace PATH` if yours is elsewhere. The scenarios assume a configured assistant and, for channel chats, a running gateway.

## Scenario 1: A preference you did not write down

```text
Day 1
You:  From now on, keep status updates short — a few bullets, no preamble.
It:   Noted. I'll keep updates short from now on.

Day 9
You:  Where are we on the supplier decision?
It:   • Supplier chosen: the smaller one.
      • Contract draft is open.
      • You asked to review it before Friday.
```

*Example conversation.* The second answer is short without being asked again because the preference became a standing record. If it overdoes the brevity later, correct it in words: "Short, but keep the context sentence." The correction replaces the preference rather than adding a contradictory one.

**Verify.** Ask "What have you learned about how I like updates?" or run:

```sh
hc profile review
```

Look for the bullet and its source record ID. The source record is inspectable with `hc show ID`.

## Scenario 2: An ongoing project

```text
You:  The Linden launch is a project. Add a checklist: draft the brief, book the room, pick a date.
It:   Created "Linden launch" with three follow-up items.

Later
You:  Mark the room as booked and add "send invites".
It:   Done. Linden launch has two remaining items: draft the brief and send invites.
```

*Example conversation.* A project holds context and its checklist in one record; unticked items are follow-ups, and the outstanding view collects them without you remembering which list they came from.

**Verify.**

```sh
hc store projects list
hc store projects show PROJECT_ID
hc whats-left
```

The project body shows the checklist, and `hc whats-left` shows the remaining items under project follow-ups. Local checklist ticking in a project is done by editing the file or asking in chat; see [Tasks and lists](tasks-and-lists.md).

## Scenario 3: Resuming work in a fresh conversation

```text
You:  /new
It:   Started a new conversation. Your history is still available.

You:  Pick up where I left off on Linden.
It:   Open: draft the brief (due 8 January) and send invites.
      You also saved the decision to use the smaller supplier.
```

*Example conversation.* `/new` starts a clean thread without clearing memory or deleting earlier transcripts, so the assistant can still find outstanding records and search earlier conversations.

**Verify.**

```sh
hc whats-left
hc list tasks
hc session search Linden
```

The tasks exist independently of the conversation; the session search confirms the earlier chat is still on disk.

## Scenario 4: Planning a day

```text
You:  Plan my Tuesday. I need to finish the brief, call the dentist and buy groceries.
It:   Three items:
      1. Finish the brief — morning, before the 11:00 review.
      2. Call the dentist — ask for the Friday slot.
      3. Groceries — milk, bread, coffee.
      I can add all three as tasks and remind you at 08:30.

You:  Yes, and remind me at 17:00 to check what's left.
It:   Saved the tasks and both reminders.
```

*Example conversation.* Planning is a combination of records: tasks for commitments, a checklist for shopping, reminders for time triggers. The assistant should ask before creating several records if the request is ambiguous.

**Verify.**

```sh
hc list tasks
hc reminder list
hc list show "Shopping"
```

## Scenario 5: Tasks and a shopping list

```text
You:  Add milk, bread and coffee to the shopping list.
It:   Added three items to Shopping.

You:  I got the milk.
It:   Marked milk as done. Two items remain: bread and coffee.
```

*Example conversation.* If the assistant is unsure which item you mean, it should ask rather than tick the wrong line; a unique phrase or the full item text resolves it.

**Verify.**

```sh
hc list show "Shopping"
```

The checklist output shows `[x]` for milk and `[ ]` for the rest. If a previous tick was a mistake, `hc list undo "Shopping"` restores the prior body.

## Scenario 6: One-time, recurring and lead-time reminders

```text
You:  Remind me in two minutes to check the oven.
It:   Saved for today at 15:01.

You:  Every weekday at 08:30, remind me to review the day.
It:   Saved the weekday reminder.

You:  Remind me 30 minutes before my 15:00 dentist appointment on 1 February.
It:   Saved for 14:30 on 1 February, 30 minutes before the event.
```

*Example conversation.* These are three different schedules: a one-time instant, a calendar recurrence and a lead-time one-off. All three appear in the same reminder list, with the schedule shown.

**Verify.**

```sh
hc reminder list
hc reminder show REMINDER_ID
```

The list shows the due times and the stored zone. The one-time reminder becomes `completed` after delivery; the recurring one advances to its next weekday occurrence.

## Scenario 7: Checking delivery and understanding a late reminder

```text
You:  Did my oven reminder actually arrive?
It:   Yes. The receipt says delivered at 15:01, and the reminder is completed.
```

*Example conversation.* A delivery receipt is the evidence. `delivered` means the transport accepted the message; it does not prove a person read it. A reminder that came due while the gateway was stopped is delivered when the gateway next runs, with an actual send time later than the due time.

**Verify.**

```sh
hc reminder receipts
hc reminder list
```

The receipt's `status`, `due`, `at` and `skipped` fields tell the story. If the status is `uncertain`, check the chat before asking for a resend.

## Scenario 8: Correcting and cancelling a reminder

```text
You:  Move the dentist reminder to 16:00.
It:   Moved the one-time reminder to 16:00 on 1 February.

You:  Actually, cancel it — the appointment moved.
It:   Cancelled the reminder. Nothing will be sent.
```

*Example conversation.* Rescheduling keeps the same reminder and changes its schedule; cancelling ends it permanently. A reminder whose delivery is queued or uncertain cannot be rescheduled until the old occurrence is settled, so check receipts if the assistant refuses.

**Verify.**

```sh
hc reminder list
hc reminder show REMINDER_ID
```

A cancelled reminder has status `cancelled` and no next due time. If you replace rather than reschedule, create the new reminder first, verify it, then cancel the old one.

## Scenario 9: Researching and saving the result

```text
You:  What does IANA say about example domains? Save the useful part.
It:   I read the IANA "Example Domains" page. example.com, example.net and
      example.org are reserved for documentation and testing. Saved as an article.

You:  Where did it come from?
It:   The saved record's source is https://www.iana.org/help/example-domains.
```

*Example conversation.* The assistant distinguishes a search-result snippet from a page it inspected, and the saved record keeps the URL as provenance so the claim can be checked later.

**Verify.**

```sh
hc store knowledge list
hc store knowledge show RECORD_ID --json
```

The JSON shows the body and the `url:` provenance. Repeating the same ingest does not create a duplicate.

## Scenario 10: Working with a document

```text
You:  Read notes/brief.md and tighten the opening paragraph.
It:   Tightened the opening and kept the rest unchanged.

You:  Send me the file.
It:   Sent notes/brief.md as a Markdown attachment.
```

*Example conversation for Telegram.* A local file works the same way in the terminal conversation, but sending it back is a Telegram capability. You can also upload a `.txt` or `.md` file (up to 32 KiB) or a PNG/JPEG (up to 5 MiB) in Telegram, then ask for it to be kept as knowledge; reading alone does not save it.

**Verify.** Open `notes/brief.md` in the workspace or Obsidian and check the edit. For an upload, `hc store knowledge list` shows the kept record, and the chat shows the delivered attachment. For a send, the gateway receipts show the delivery outcome.

## Scenario 11: Contacts and follow-ups

```text
You:  Add Ana Ribeiro as a client. She prefers email and goes by Ana.
It:   Created the contact with a client role and the alias "Ana".

You:  Log that we spoke today about the launch.
It:   Logged the interaction.

You:  Remind me next Tuesday to follow up with Ana.
It:   Saved a private follow-up reminder for Tuesday.
```

*Example conversation.* Contacts hold notes and structured fields such as role, aliases, timezone and interaction history. A follow-up reminder comes back to your chat and the assistant never contacts the person; the reminder carries the contact link in its operational fields.

**Verify.**

```sh
hc store people list
hc store people show PERSON_ID
hc reminder list --json
```

The reminder JSON includes the linked contact ID. The person is not messaged.

## Scenario 12: Reviewing outstanding commitments

```text
You:  What's left?
It:   Open tasks: draft the brief. Active goal: finish the report.
      Shopping has two items. Linden launch has two follow-ups.
      One active reminder for the dentist.

You:  Cancel the brief — it's covered elsewhere. Mark the room as booked.
It:   Cancelled the task. The project still has one open item: send invites.
```

*Example conversation.* The review is identity-wide: tasks, goals, checklists, project follow-ups and reminders. Completed and cancelled records leave the view but remain readable.

**Verify.**

```sh
hc whats-left
hc list tasks
```

Run the review again after closing items; the list should shrink by exactly what you closed.

## Scenario 13: What happens after a failed action

```text
You:  Remind me at 18:00 to call the plumber.
It:   I couldn't save that reminder: the model request failed. Nothing was scheduled.
```

*Example conversation.* An honest failure is part of the design: a failed write, failed model request or uncertain delivery must be reported, not presented as success, along with what to do next.

**Verify.**

```sh
hc reminder list
hc gateway receipts
```

No reminder means nothing was scheduled. If the failure happened during a delivery, the receipt may say `failed` or `uncertain`; check the chat before retrying. Acknowledging the failure and retrying once is reasonable; repeating an uncertain send without checking is not.

## Multi-day scenario: preference, use, misunderstanding, correction

```text
Day 1
You:  I plan in the morning, so default to short agenda bullets when I ask
      about my day.
It:   I'll use short agenda bullets for day planning.

Day 3
You:  What's on today?
It:   • 09:00 — review the brief
      • 11:00 — supplier call
      • 15:00 — dentist

Day 5
You:  This isn't the format I meant. I want numbered items with one
      time each, not bullets.
It:   Understood — numbered items with one time each for day plans.
      I've replaced the earlier preference.

Day 6
You:  What's on today?
It:   1. 09:00 — review the brief
      2. 11:00 — supplier call
      3. 15:00 — dentist
```

*Example conversation. This is the intended shape of learning, not guaranteed wording.* The correction is not a reset. The assistant replaces the standing preference, keeps the source record updated and applies the new format later. If it corrects the memory but leaves the profile bullet unchanged, the profile and memory disagree; `hc profile review` exposes that, and the next correction should fix it.

**Verify.**

```sh
hc profile review
hc list facts
hc recall "agenda bullets"
```

Ask which record the preference came from, then `hc show ID --json` to see its body and provenance. If the profile bullet still shows the old format, correct the profile item with a fresh revision.

These examples share two rules: continuity is record-based, and the assistant's reply is only a report — `hc list`, `hc show`, `hc whats-left` and `hc reminder receipts` are the evidence. No example promises exact behaviour; a model can misread a request, a channel can be offline, and a file can be damaged.

## Related

- [Personality and preferences](personality.md) — how standing preferences are reviewed and corrected.
- [Memory](memory.md) — records, provenance, correction and forgetting.
- [Reminders](reminders.md) — schedules, delivery and receipts.
- [Tasks and lists](tasks-and-lists.md) — commitments, checklists and reviews.
- [Research and files](research-and-files.md) — sources, knowledge and documents.
- [Obsidian](obsidian.md) — browse the records these scenarios create.