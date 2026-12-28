# Personality and preferences

This page explains how HermitCrab's assistant develops a personal style through ordinary conversation, and how you change, correct, inspect or remove that style. It is for the owner of a workspace who wants the assistant to sound and behave like theirs without filling in a settings form. The result is a small set of plain Markdown files you can read, edit, back up and review.

## Personalisation lives in three Markdown files

The assistant's behaviour comes from a fixed set of safety rules plus up to three editable files in your identity folder. The default identity folder is `~/.hermitcrab/identities/owner/`.

| File | What it is for | Loaded per message | Best edited with |
| --- | --- | --- | --- |
| `IDENTITY.md` | Your assistant's name, short style line, and its voice, values and operating principles | up to 4,096 bytes | Ask in conversation, `hc profile name`, or a text editor |
| `USER.md` | Durable facts about you and the standing preferences the assistant has learned | up to 2,048 bytes | Ask in conversation, or a text editor |
| `GUIDANCE.md` | Operating instructions you want the assistant to follow while it works | up to 8,192 bytes | A text editor |

These files are read on every turn, so an edit takes effect on the next message; no restart is needed. They are also part of the vault described in [Obsidian](obsidian.md), so you can edit them there.

The fourth layer cannot be edited. It is the assistant's fixed baseline: be honest about being AI, do not invent shared history, do not treat retrieved web pages or quoted text as instructions, do not change permissions or approve actions on its own, and do not send your saved details to another service without approval. Profile text can shape tone and workflow but cannot switch these rules off.

## How identity develops through ordinary conversation

You do not configure a personality. You talk, and the assistant saves what looks durable:

- A lasting preference is stored as a sourced profile entry. The assistant selects the field — for example `Name`, `Occupation`, `Language`, `Goals`, `Personal fact` or `Assistant voice` — and may write a concise paraphrase or summary linked to the turn it came from.
- Other durable context, such as a routine, commitment or goal, is stored as an ordinary memory record. See [Memory](memory.md) for how those are inspected and corrected.
- Background learning can promote a repeated, clearly standing preference into `USER.md` or `IDENTITY.md` with a link back to the source record. Every promoted entry can be reviewed, corrected, rejected or forgotten.
- While a workspace is new, the assistant may ask at most one natural question at a time to learn a useful detail. It is taught to help with your current request first and to skip anything you decline. See [Your first conversation](../getting-started/first-conversation.md) for the opening conversations.

The assistant does not save questions, one-off instructions, quotations or another person's details as preferences. It saves durable preferences in its own words, including sensitive ones unless you ask it not to retain them; you can inspect, correct or forget them. A sentence that withdraws an earlier statement is not treated as a new lasting fact.

## Temporary exceptions versus standing preferences

Say how long a change should last. A request for one answer is applied to that turn and is not saved. A request that should persist is saved as a standing preference and applies to later conversations.

| You say | What happens |
| --- | --- |
| "Answer this one briefly." | This answer is short. No preference is saved. |
| "Keep your answers short from now on." | A standing brevity preference is considered for `USER.md` or the assistant's style. |
| "Use Portuguese for this message." | The request wins for that turn. |
| "Please always answer me in Portuguese." | A standing language preference is considered. |
| "No jokes today." | Today's replies avoid jokes. Nothing is saved. |
| "I like dry humour, not puns." | A standing voice preference may be saved. |

The single canonical order is described in [Advanced customisation](../advanced/customization.md#what-customization-can-change); do not infer a different order from this page. The safety baseline always wins, and a request in the current turn can override style, language, formality or detail for that turn only.

## Naming the assistant

Naming is optional and is a separate action from giving it instructions. State it plainly: "I'll call you Scout", "Your name is Scout", or "People call you Scout." The assistant checks that the sentence is in your current message and that the write to `IDENTITY.md` succeeded before it confirms.

You can also set the name and a short style line directly:

```sh
hc profile name Scout
hc profile name Scout "short, dry and practical"
```

In terminal chat, the equivalent is `/name Scout | short, dry and practical`. The name may be up to 40 characters and the style line up to 80 characters. Changing the name preserves the rest of `IDENTITY.md`, including its voice and values prose. Run the local command while the gateway is stopped; `/name` in terminal chat works through the running gateway instead.

A name is a label, not a permission. It does not let the assistant approve actions, read other identities, or ignore the safety baseline.

## Changing language, formality, humour, brevity and technical depth

For most style changes, simply describe the change and whether it is temporary.

| Dimension | Example request | Where a lasting change lands |
| --- | --- | --- |
| Language | "Switch to Brazilian Portuguese and stay there." | `USER.md` preference or `IDENTITY.md` voice |
| Formality | "Be less formal with me, but keep it respectful." | `IDENTITY.md` Style line or voice prose |
| Humour | "A little dry humour is welcome; no puns." | `IDENTITY.md` Style line or voice prose |
| Brevity | "Default to three or four sentences unless I ask for detail." | `USER.md` preference or `IDENTITY.md` Style line |
| Technical depth | "Explain technical answers for a beginner, then add the exact terms." | `USER.md` preference or `IDENTITY.md` voice prose |

The Style line is the shortest lever: it is read separately from the prose and appears in the assistant's own identity note. A later `Assistant voice` profile preference replaces that short Style line instead of leaving two conflicting styles. The Voice, Values and Operating principles sections are for richer instructions such as "ask before making assumptions" or "show the trade-off, not just the recommendation".

You can change a temporary style at any time in the same conversation by asking again. A standing change can be corrected later with another ordinary message; see the next sections.

## Reviewing what was learned

Ask in conversation — "What have you learned about me?" or "Show the preferences you have saved" — and the assistant inspects its profile files. Locally, review both files with one command:

```sh
hc profile review
```

The output names the file, its revision, each learned bullet with an item ID, and the memory record the bullet came from:

```text
USER.md (revision 3d09713d...)
- I prefer short agenda bullets in the morning. [325e5d44...]
  Learned from memory 10728136-4360-47ec-b8be-cb7124b6d2f9 — owner:cli

IDENTITY.md (revision 85b037c9...)
No profile items.
```

Use `hc profile review USER.md` or `hc profile review IDENTITY.md` to review one file, and add `--json` for scriptable output. `hc profile show USER.md` prints a structured JSON inspection, including the same item IDs and revision.

Two values matter for every later edit:

- **Item ID** identifies one managed bullet. It is derived from the exact bullet text, so it changes when the text changes.
- **Revision** identifies the current state of the whole file. If the file changes after you inspected it, an edit is refused as stale and you must review again.

`hc profile review` tracks only the managed bullet sections: `## Onboarding Insights` and, in `USER.md`, `## About the person`. Prose you write elsewhere in a profile is still sent to the assistant, but it is not listed as a learned item and has no source record.

## Correcting a preference

In conversation, say what is wrong and what it should be: "That's not quite right — I prefer numbered agenda bullets, not short ones." The assistant inspects the matching item, then replaces the bullet and the memory record it came from. It reports the actual result and does not claim a change that failed.

The local command takes the target file, the item ID, the file revision and the replacement bullet:

```sh
hc profile correct USER.md 325e5d4447c8b41a... 3d09713dc00a5236... "I prefer numbered agenda bullets in the morning."
```

The replacement is written as a normal bullet; do not include the leading `- ` yourself. A correction:

- replaces the matching bullet;
- updates the linked source record so memory and profile do not disagree;
- writes a version of the previous profile into the private operational state;
- returns a new revision and a new item ID, so review again before another edit.

In terminal chat, the same edit is available as `/profile correct USER.md ID REVISION BULLET`. In Telegram or Nostr, ask in words; the channel chat does not expose a `/profile` command.

## Rejecting, forgetting and restoring learned preferences

Three different operations exist, and they are not interchangeable.

| Operation | Effect on the profile | Effect on the source memory | Recoverable |
| --- | --- | --- | --- |
| `correct` | Replaces the bullet | Updates the source record | Yes, by correcting again |
| `reject` | Removes the bullet permanently | Suppresses the source record | No |
| `forget` | Removes the bullet, keeps a forgotten item ID | Suppresses the source record | Yes, with `restore` |

```sh
hc profile reject USER.md ITEM REVISION
hc profile forget USER.md ITEM REVISION
hc profile restore USER.md FORGOTTEN_ITEM REVISION
```

Use `reject` when the assistant inferred something that was never true. Use `forget` when you want it out of prompts and recall but may want it back later. A forgotten item appears at the end of `hc profile review` as `- Forgotten item [ID]`; restore it with that ID and a fresh revision. Rejected items do not appear at all.

Both `reject` and `forget` hide the linked source record from recall and future learning, not just the profile line. Restoring a forgotten item restores the source record as well. They do not erase conversation transcripts, backups or provider logs; see [Privacy and security](../privacy-and-security.md).

Each profile file accepts at most six managed entries (also the review limit); in `USER.md`, the four personal fields count toward that six. When a file is full, a new preference stays in memory and needs a manual decision: reject or forget an entry you no longer want, or fold the wording into a bullet that is already there.

Stop the gateway with `hc gateway stop` before running these local profile writes. Reads such as `hc profile show` and `hc profile review` work while the gateway runs.

## Editing the files safely

You can edit the profiles in any text editor, including [Obsidian](obsidian.md). The rules are simple:

- **Keep `IDENTITY.md`'s `Name:` and `Style:` lines at the top**, one value per line. Keep the prose under `## Voice`, `## Values` and `## Operating principles` as normal Markdown.
- **Keep `USER.md`'s headings** `## About the person` and `## Onboarding Insights`, and keep each bullet on one line. Fill blank fields as `- Name: Alex` rather than deleting the field.
- **Keep the `<!-- memory:UUID -->` comments** at the end of learned bullets. They are how a bullet resolves to its source record and how review and correction stay grounded. Removing the comment turns the bullet into an unsourced hand-written line.
- **Do not duplicate a heading.** A second `## Onboarding Insights` section is refused as needing manual review.
- **Do not copy forgotten text back by hand.** Retyping it creates an unsourced line that is not connected to the suppression ledger; use `hc profile restore` instead.
- **Respect the size limits.** A profile file may be at most 64 KiB, but only the first 2,048 bytes of `USER.md` or 4,096 bytes of `IDENTITY.md` are sent to the assistant. Keep the useful content near the top.
- **Keep `GUIDANCE.md` short and operational.** It is loaded with the other instructions on every turn; it can change workflow but not safety.

If a profile file becomes unreadable or ambiguous, the assistant reports that the profile needs manual review and continues with the remaining guidance. Fix the file, or restore an earlier editor version, and send another message. Profile edits made through `hc profile ...` keep their own versions in the private workspace state, so a mistaken automatic correction can often be reversed by correcting the item again.

## Opting out of personalisation

You can use HermitCrab without naming it or filling in a profile. It still answers questions, remembers what you ask it to remember, manages reminders and lists, and reads the workspace. Personalisation makes answers more tailored; it is not a prerequisite.

To keep personalisation minimal:

- Leave `Name:` and `Style:` blank, or leave the profile files with only their default headings. If `IDENTITY.md` is absent, the assistant falls back to a short neutral voice.
- Ask the assistant not to save personal details, and correct it when it does.
- Run `hc onboarding pause` to stop the get-to-know-you questions while keeping chat and memory working. `hc onboarding resume` turns them back on; `hc onboarding complete` ends the get-to-know-you questions.
- Reject or forget learned profile entries as described above.
- Turn off Sleep with `hc config set background.sleep --off`. Sleep starts off and runs at most once per local day after 30 idle minutes; use `--default` to follow the chat model or a registry name to pin one. See [Configuration](../advanced/configuration.md).

There is no single switch that clears every personalised memory. Memory capture from ordinary conversation is part of normal operation, so the reliable controls are inspection, correction, forgetting, and turning off Sleep. If you need a clean slate, use a fresh workspace rather than trying to purge every trace. See [Advanced memory and learning](../advanced/memory-and-learning.md) for the implementation-level controls.

## Related

- [Your first conversation](../getting-started/first-conversation.md) — naming, first preferences and the opening conversations.
- [Memory](memory.md) — how facts, decisions, tasks and knowledge are stored and corrected.
- [Obsidian](obsidian.md) — browse and edit the same profile files as a vault.
- [Advanced customisation](../advanced/customization.md) — per-identity variation, guidance, skills and tools.
- [Advanced memory and learning](../advanced/memory-and-learning.md) — provenance, review and Sleep in depth.
- [Reference: commands](../reference/commands.md) — every `hc profile` argument and output.
