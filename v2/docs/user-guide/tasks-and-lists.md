# Tasks and lists

This page explains how HermitCrab records tasks, goals, decisions, projects and checklists, how to create and update them from conversation or the local commands, and how to verify that a change actually happened. It is for the owner of a workspace who wants a reliable account of what is still open. The outcome is that commitments stop living in chat history and become reviewable records you can close, correct or remove.

## The record types

Tasks, goals and decisions are memory categories with a lifecycle status. Projects and lists are everyday stores. They share the same Markdown format but not every operation applies to every type.

| Type | Where | Statuses | Created in conversation | Created locally |
| --- | --- | --- | --- | --- |
| Task | `memory/tasks/` | `open`, `in_progress`, `done`, `deferred`, `cancelled` | "Save that as a task due Friday" | `hc save tasks TITLE BODY --due DATE` |
| Goal | `memory/goals/` | `active`, `achieved`, `abandoned` | "That's a goal, not a task" | `hc save goals TITLE BODY` |
| Decision | `memory/decisions/` | `active`, `superseded` | "Remember that decision" | `hc save decisions TITLE BODY` |
| Project | `projects/` | No lifecycle status | "Create a project called Linden" | `hc store projects save TITLE BODY` |
| List | `lists/` | No lifecycle status; items are done or not done | "Add milk to my shopping list" | Create the list, then `hc list add` |
| Reflection | `memory/reflections/` | No lifecycle status | Written by Sleep | Not a normal manual record |

A reminder is not a task. If you ask only for a reminder, the assistant creates a reminder and no task record. If you ask for both, say so explicitly: "Add a task to call the dentist tomorrow, and remind me at 09:00."

## Creating records in conversation

Talk about outcomes and let the assistant choose the record type. A few reliable patterns:

```text
You:  Save these three tasks: draft the Linden brief, book the demo room, and review the budget.
It:   I've saved three open tasks.

You:  The Linden report is a goal for this quarter.
It:   Saved as a goal.

You:  We decided to go with the smaller supplier for the first run.
It:   Saved that decision.

You:  Create a project called Linden launch with a checklist: draft the brief, book the room, pick a date.
It:   Created the project and its checklist.

You:  Add milk and bread to my shopping list.
It:   Added two items to your shopping list.
```

*Example conversations. The assistant's wording and the created records will vary.*

Details worth including when you create a task:

- **Due date.** "Due Friday" is resolved against today; an explicit date such as 2027-01-08 is stored exactly.
- **Priority.** Optional structured priorities are `p1` (high), `p2` (normal) and `p3` (low). Unset and older free-text values are displayed unchanged and order as normal priority. The outstanding view orders `p1` first, then normal/unset/legacy values by due date and ID, then `p3`.
- **Project context.** For a project, put the project name in the task body: "Draft the Linden brief for the Linden launch."
- **Linkage.** Related records and a related goal are only linked when you explicitly connect them.

If the assistant is unsure whether something is a task, a goal or a project, it asks instead of inventing a hierarchy. Restating an open task reuses that record when the wording and schedule match, or asks instead of creating a duplicate copy.

## Creating records with the CLI

> **If a local command is refused:** if the output says `workspace already has a writer`, the gateway holds the workspace. Run `hc gateway stop`, repeat the command, then `hc gateway start`. Read-only commands and `hc forget`/`hc restore` work while the gateway runs.

The local commands are direct and predictable:

```sh
hc save tasks "Draft the brief" "Draft the Linden brief by Friday." --due 2027-01-08 --priority p1
hc save goals "Finish the Linden report" "Finish the report this quarter."
hc save decisions "Use the smaller supplier" "We chose the smaller supplier for the first run."
hc store projects save "Linden launch" "Checklist for the launch."
```

Each command prints the title and new record ID:

```text
Saved tasks "Draft the brief".
  7c38e22b-f335-45fd-835c-b6a6f2499838
```

`--due` and `--priority` apply only to tasks and goals. A prose deadline is preserved as words; use `YYYY-MM-DD` when you want a date that sorts and counts as overdue. New priority values must be `p1`, `p2` or `p3`; older free-text values in existing files remain readable and are not rewritten. The record body is Markdown, so a project body can be a checklist:

```sh
hc store projects save "Linden launch" "$(printf 'Launch checklist\n- [ ] Draft the brief\n- [ ] Book the room\n- [x] Pick a date')"
```

Creating a list from the CLI takes two steps, because `hc list add` appends to an existing checklist and refuses an unknown name:

```sh
hc store lists save "Shopping" "Weekly groceries."
hc list add "Shopping" "Milk"
hc list add "Shopping" "Bread"
```

If you run `hc list add` first, the command fails with `checklist not found`. In conversation this is not a problem: the assistant's list tool creates a named checklist when it does not exist. Create the checklist locally first, or just ask in chat.

## Statuses

Use `hc status ID VALUE` locally or ask in conversation. The status names are fixed.

```sh
hc status 7c38e22b-f335-45fd-835c-b6a6f2499838 done
hc status 7c38e22b-f335-45fd-835c-b6a6f2499838 open
```

```text
7c38e22b-f335-45fd-835c-b6a6f2499838: status done.
7c38e22b-f335-45fd-835c-b6a6f2499838: status open.
```

- **Tasks:** `open`, `in_progress`, `done`, `deferred`, `cancelled`. `done` and `cancelled` leave the outstanding view.
- **Goals:** `active`, `achieved`, `abandoned`. Only active goals appear in the outstanding view.
- **Decisions:** `active`, `superseded`. A superseded decision stays readable.
- **Facts and reflections** have no lifecycle status; `hc status` refuses with `record category has no lifecycle status`.

Cancellation is a status change, not a deletion. The record stays readable and can be reopened. In chat, ask to correct a task's wording, due date or priority; the assistant updates the body and scheduling metadata together on the same record, or asks when the task is ambiguous. Locally, `hc correct ID REVISION BODY --due DATE --priority p1|p2|p3` can revise a task body and metadata together.

## Finding and reviewing records

```sh
hc list
hc list tasks
hc list goals
hc list decisions
hc recall "Linden" tasks
hc show ID
hc whats-left
```

`hc list` shows every memory record. `hc list tasks` shows one category. `hc recall` searches titles and bodies with the same lexical ranking as memory.

A typical task view:

```text
1 record

Draft the brief
  tasks · open · due 2027-01-08 · priority p1
  d0335ce0-d58f-45da-a2f1-145b22fa4a99
```

`hc show ID --json` adds the exact revision, frontmatter and provenance. Use it before any local correction.

## The outstanding-work view

`hc whats-left` is the review command. In conversation, ask "What's left?" or "What am I still committed to?"

```text
Outstanding tasks (1)
- Draft the brief (open · due 2027-01-08)

Active goals (1)
- Finish the Linden report (active)

Checklists with remaining items (1)
- Shopping (2 remaining): Milk; Bread

Project follow-ups (1)
- Linden launch (2 remaining): Draft the brief; Book the room

Scheduled reminders (1)
- Call the dentist (active · next 2027-01-01 09:00:00 UTC)
```

The view is identity-wide, not filtered by project. It includes open and in-progress tasks, active goals, checklists with unticked items, unticked project items and active or paused reminders. It excludes done, cancelled, achieved and abandoned records. If a checklist cannot be parsed, the view reports `invalidSources` instead of silently hiding it.

Use the output as a weekly review: close what is done, cancel what no longer matters, and move any commitment that was really a reminder into a reminder. Then run it again to confirm the change.

## Goals and decisions

Goals are outcomes that can stay active across many tasks. Create them as goals and attach tasks to them only when you explicitly ask. Mark a goal `achieved` when it is done; mark it `abandoned` when you stop pursuing it. Both leave the outstanding view but remain readable.

Decisions are a lightweight record of choices. Keep the decision body factual — what was decided and why — and mark it `superseded` when a later decision replaces it. Do not delete an old decision just because it changed; the history is useful.

```sh
hc save decisions "Use the smaller supplier" "We chose the smaller supplier for the first run."
hc status DECISION_ID superseded
```

## Projects and follow-ups

A project holds context and a checklist in one record. Its unticked checklist items are follow-ups. In conversation, ask "What follow-ups do I have on the Linden launch?" and the assistant reads the project checklists. `hc whats-left` shows the same open items.

Locally, inspect a project with:

```sh
hc store projects list
hc store projects show PROJECT_ID
```

The local CLI has no command that ticks a project checklist item. To update a project locally, edit its Markdown file and change `- [ ]` to `- [x]` (keep everything else intact), or ask the assistant in chat. This is a limitation of the current local command set, not a missing record.

## Checklists

Checklists live in the `lists` store. Items are Markdown task-list lines outside fenced code blocks; every other byte of the file is preserved when one item changes.

From conversation:

- "Add milk, bread and coffee to my shopping list." — creates the list if needed.
- "What's on my shopping list?" — reads it.
- "Check off the milk." — marks one item done.
- "Remove the bread." — removes one item.
- "Undo that list change." — restores the previous checklist body.

From the CLI:

```sh
hc store lists save "Shopping" "Weekly groceries."
hc list add "Shopping" "Milk"
hc list add "Shopping" "Bread"
hc list show "Shopping"
hc list check "Shopping" "Milk"
hc list uncheck "Shopping" "Milk"
hc list remove "Shopping" "Bread"
hc list undo "Shopping"
```

`hc list show` prints the parsed items:

```text
Shopping
  c08e4af0-d91b-420e-a1fb-ba89b3bfdcb4

[ ] Milk
[ ] Bread
[ ] Coffee beans
```

Item matching is exact first, then a substring match only when exactly one item matches. An ambiguous phrase refuses with `ambiguous checklist item; use its full unique text`. A missing item refuses with `checklist item not found`.

Every checklist edit keeps the previous body as a version, so `hc list undo` can restore the last change without a second copy of the list. Optionally pass a snapshot number: `hc list undo "Shopping" 2`. The version numbers are private bookkeeping; you do not need them for ordinary undo.

## Closing, correcting and recovering

When the assistant misunderstands, the fix depends on what went wrong:

| Problem | What to do | How to verify |
| --- | --- | --- |
| Wrong status | Ask for the correct status, or `hc status ID VALUE` | `hc list tasks` shows the new status |
| Wrong task wording or due date | Ask for the correction in chat, or `hc correct ID REVISION BODY --due DATE` locally | `hc show ID` shows the new body and due date |
| A task was really a reminder | Create the reminder, then close the task with `done` or `cancelled` | `hc reminder list` and `hc list tasks` |
| Wrong category (task instead of goal) | Create the correct record, then close the wrong one; there is no automatic conversion | Both IDs in `hc list` |
| Duplicate task | Keep one, close the other with `cancelled`; do not delete the file unless you are sure | `hc list tasks` shows one open record |
| Record should be hidden | `hc forget ID` (reversible with `hc restore ID`) | The record disappears from `hc list`; `hc restore` brings it back |
| Accidental local correction | `hc undo ID [VERSION]` (memory, project or contact) | `hc revisions ID` and `hc show ID` or `hc store STORE show ID` show the earlier body |
| Checklist item change went wrong | `hc list undo REF` | `hc list show REF` shows the earlier items |

A few recovery rules keep this safe:

- Do not hand-edit a record's `id:` in the frontmatter. It is the record's identity.
- Do not edit scheduling fields in a reminder record; use [Reminders](reminders.md).
- The writer callout above applies to every local status or correction command on this page.
- If a correction returns `stale revision`, inspect the record again and retry with the new revision. Do not force a write against an unknown state.

Closing a task is not a moral judgement. Use `cancelled` when the commitment no longer applies, `done` when it is complete, and `deferred` when it is intentionally postponed. Reopen with `open` if it comes back.

## Verifying that a change happened

After any task or list action, confirm the stored state:

```sh
hc list tasks
hc show ID --json
hc whats-left
hc list show "Shopping"
```

Also open the record file in the identity folder, or in [Obsidian](obsidian.md), and check the frontmatter status or the checklist marks. The conversation reply is a report about the change; the record is the evidence. If they disagree, trust the record and correct the difference.

## Reminders linked to tasks

A one-time reminder can complete a task when a confirmed delivery arrives in a Telegram or Nostr chat, or cancel a task when you cancel the reminder in any chat conversation. Ask the assistant in the conversation where you create the reminder. The host previews the task, reminder, destination, schedule and exact effect, then requires a single-use `/confirm <opaque-id>` command in that chat within five minutes; `/cancel` discards the proposal and nothing changes before confirmation.

Completion is applied only after a confirmed delivery, cancellation only when the reminder is cancelled, and in both cases the task must still match the revision you approved. There is no CLI equivalent for creating the link. See [Reminders](reminders.md).

## Related

- [Memory](memory.md) — how facts, decisions and goals are stored, corrected and forgotten.
- [Reminders](reminders.md) — one-time and recurring reminders, delivery receipts and task links.
- [Everyday examples](everyday-examples.md) — longer scenarios covering planning a day and reviewing commitments.
- [Obsidian](obsidian.md) — edit project checklists and task records as a vault.
- [Automation](../advanced/automation.md) — scheduled actions and follow-up work.
- [Reference: commands](../reference/commands.md) — exact `hc list` and `hc status` syntax.
