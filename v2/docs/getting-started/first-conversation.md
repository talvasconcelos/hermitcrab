# Your first conversation

This page is about meeting the assistant for the first time: what it will and will not ask, how to name it, how to describe how you like to be spoken to, and where those choices are stored. It ends with a compact explanation of the three profile files so you can change them deliberately instead of guessing.

The transcripts below are examples. The assistant's exact wording depends on the model and on what you say; treat them as illustrations, not scripts.

## Meeting your assistant

On the first meeting, your assistant helps first. If you arrive with a task, it starts on the task and skips the introductions. If you arrive without one, it greets you briefly, asks at most one natural question and does not walk you through a feature tour. If you have not named it and have not declined a name, it may offer one optional invitation: keep the name HermitCrab, or give it a name of your own. If you ignore or decline that invitation, it should not ask again.

```text
Example

You: Hi.
Assistant: Hello. I'm HermitCrab — I just hatched. You can keep that name or give me one of your own.
You: I'll call you Nautilus.
Assistant: Nautilus it is. I'll use that from now on.
```

That is enough to establish a name. A statement is treated as a standing fact, not a command; you do not need a special phrase.

## Naming is optional

Your assistant works with its default name. Naming it is a preference, not a requirement, and nothing in setup depends on it.

| What you want | Say or run |
| --- | --- |
| Give it a name in conversation | "I'll call you Nautilus." |
| Give it a name from terminal chat | `/name Nautilus` |
| Give a name and a style | `/name` with the name and style (shown below) |
| Give a name from the command line | `hc profile name Nautilus "warm and brief"` |
| Keep the default name | Say "No name needed" or simply skip it. |

To set both from terminal chat, separate the name and the style with a vertical bar:

```text
/name Nautilus | warm and brief
```

The command prints a confirmation:

```text
Assistant name: Nautilus; style: warm and brief.
```

You can change the name later with the same commands. The name is stored in `IDENTITY.md`; it is not a separate account and does not change the workspace or identity slug.

## Start with a task if that is what you need

You do not have to introduce yourself before asking for help. A first message can be a real request.

```text
Example

You: I have three errands tomorrow and I keep forgetting one. Help me keep them straight.
Assistant: Tell me the three and I'll save them as tasks. If you want, I can also remind you at a time you choose.
You: School run at 8, dentist at 11, pick up the parcel before 6.
Assistant: Saved as open tasks. Do you want a reminder for the parcel, which is the one with a hard deadline?
```

The assistant may save durable facts as you talk. It does not need a separate "profile setup" conversation, and it should not repeat a question you have already answered or declined.

## Introduce yourself naturally

You can explain who you are in ordinary language:

```text
Example

You: I'm a secondary-school teacher in Lisbon, and I usually work in Portuguese but think about work in English.
Assistant: Good to know. I'll keep that in mind: Portuguese for everyday conversation, English when you are working through a problem.
You: Exactly. And call me Ana, not "the user".
Assistant: Ana it is.
```

An explicit name, job title, standing language preference or goal can become a sourced profile item. Describing an activity can create a memory without filling in a job title. Use `hc profile review` for profile sources and `hc list facts` for ordinary memories. The assistant links each entry to the conversation record it came from, so you can later inspect where a belief came from instead of trusting an ungrounded summary.

## Set how you want to be spoken to

Preferences can be stated once and reused, or stated for a single turn.

| Preference | Something you can say |
| --- | --- |
| Language | "Answer in Portuguese from now on." |
| Formality | "Use informal `tu` with me, not the formal form." |
| Humour | "A little dry humour is welcome; no puns." |
| Brevity | "Keep replies short unless I ask for detail." |
| Technical depth | "Assume I know the terms; skip the basics." |
| Formatting | "Use short bullets for plans and full sentences for explanations." |
| Spelling | "Use British spelling." |

Standing preferences are saved and used when relevant. The assistant follows the language and tone you use, so you do not have to announce a language rule unless you want to change the default. A request made for one turn is applied to that turn and is not saved. The instruction order is: a tone or language requested for this turn first, then your standing preference, then the language of the conversation.

```text
Example

You: For this reply only, give me the technical version with no simplification. I'm comparing implementations.
Assistant: Understood — technical version for this answer.
You: And normally keep it short for me.
Assistant: I'll keep standing replies short.
```

The first request is temporary; the second is a durable preference. If the assistant ever mixes the two up, say so plainly.

## Correct a misunderstood preference

Corrections are normal conversation. A useful correction says what was wrong and what you want instead, in one message.

```text
Example

You: When I said short, I meant two or three sentences. Yesterday's one-word answer was too terse.
Assistant: Understood. Two or three sentences is the new default, and I'll ask if a task seems to need more.
```

Corrections update the saved preference with a short stored reason and keep the previous version for inspection and undo. You can inspect and edit the result from the command line:

```sh
hc profile show USER.md
hc profile show IDENTITY.md
hc profile review
hc profile correct USER.md ITEM_ID REVISION "Prefer two or three sentences by default."
hc profile reject USER.md ITEM_ID REVISION
hc profile forget USER.md ITEM_ID REVISION
hc profile restore USER.md ITEM_ID REVISION
```

> **If you see `workspace already has a writer`:** the gateway is using the workspace. Run `hc gateway stop`, repeat the command, then `hc gateway start`. Read-only commands such as `hc show` and `hc profile show` work while the gateway runs.

`hc profile review` shows learned items with the memory record each came from. Rejecting an item removes it and suppresses its source; forgetting is reversible; restoring brings an item back. Corrections in chat use the same stored items, so you do not have to choose between talking and using commands.

If a correction is ambiguous, the assistant should ask which meaning you intend rather than save a guess. If a fact changed, say the new value; an old record is not silently rewritten.

## Return after a restart

Your workspace persists. Conversations, memory, reminders and profile files are stored on disk, so closing the terminal does not lose them.

Running `hc` or `hc chat` without a session reference starts a new conversation. Earlier conversations remain stored. To continue a specific earlier conversation, list the stored conversations and pass the reference:

```sh
hc session list
hc chat <SESSION_REF>
hc session search kitchen
```

In an interactive terminal, `/new` starts a fresh conversation and keeps the old history saved; `/resume` finishes an interrupted turn in the current conversation. The assistant can search earlier conversations when a request needs the original wording, and it can use saved memory directly.

```text
Example

You: What did we decide about the kitchen renovation?
Assistant: On 4 March you decided to keep the existing cabinets and spend the difference on the countertop. That is saved as a decision. Do you want the exact note?
```

When a recalled memory shapes an answer, the assistant may include a short "Memory used" note with the record id. Run `hc show ID` to read the body. Add `--json` to include the record id, category, title, revision hash, frontmatter and provenance: `hc show ID --json`. Replace `ID` with the value printed when the memory was saved or by `hc list`. Plain `hc show` does not print the revision or source.

Leaving terminal chat with `/exit` restores the previous screen; the gateway keeps running so reminders and channel deliveries continue. If you stop the gateway with `hc gateway stop`, the next `hc chat` starts it again.

## Start a new conversation

A new conversation is a clean working context, not a memory reset.

| Action | Effect |
| --- | --- |
| `/new` in chat | Start a fresh conversation with the effective default model; earlier history stays saved. |
| `/new NAME` | Start a fresh conversation with a named model. |
| `hc session new` | Create a conversation from the command line. |
| `/new` on Telegram or Nostr | Start a fresh conversation for that chat; saved memory and profile remain shared. |

If you want the assistant to forget something rather than start over, use memory controls instead. Starting a new conversation does not delete memories, reminders or transcripts.

## Continue through Telegram or Nostr

The terminal is one surface, not a separate brain. When you bind Telegram or Nostr, the assistant keeps the same identity, workspace, memory and profile, while each chat has its own conversation session.

- On Telegram, send `/start` privately to your bot, then `/help` for the command list.
- On Nostr, send a NIP-17 direct message to the assistant's public key.
- `/memory` lists saved facts and sources.
- `/forget` followed by a distinctive phrase reviews one fact for confirmation; `/undo` restores it within five minutes.
- `/new` starts a fresh conversation, and `/model` lists the configured models.

Setup for each channel is in [Telegram](telegram.md) and [Nostr](nostr.md). You can use both, or neither.

## What is remembered, and where

These layers are easy to confuse. They have different lifetimes and different controls.

| Layer | What it is | Example | Where it lives | How to change it |
| --- | --- | --- | --- | --- |
| Assistant identity | Its name, style and voice | "Call me Nautilus; be warm and brief." | `IDENTITY.md` | Conversation, `/name`, `hc profile name` |
| Information about you | Durable facts about the person | "Ana; teacher; prefers Portuguese." | `USER.md` | Conversation, `hc profile` commands |
| Operational guidance | Rules for how it should work | "Suggest one concrete next step." | `GUIDANCE.md` | Edit the file (see the advanced section below) |
| Temporary instruction | A one-turn style or scope request | "Give me the technical version only for this reply." | The current message | Nothing to clear; it is not saved |
| Durable preference | A standing wish about behaviour | "Keep replies short by default." | `USER.md` or `IDENTITY.md`, with a source record | Conversation or `hc profile` |
| Conversation history | What was said, in order | "What did we decide last Tuesday?" | Conversation database in `system/hermitcrab/` | New conversations, export, reset tools |
| Stored memories | Editable records with provenance | Facts, decisions, goals, tasks, reflections | `memory/` as Markdown | `hc forget`, `hc restore`, `hc correct` |

A temporary instruction is not a preference. If you say "be blunt for this one reply", the assistant should not become blunt permanently. If you say "from now on, be blunt", that is a durable preference and should be saved with its source.

## How the assistant gets to know you

Your assistant is useful from the first minute, and it becomes more personal through ordinary use:

- When a request arrives, it checks whether relevant saved memory helps. It uses the facts it has rather than pretending to know more.
- Durable facts and standing preferences can be captured during conversation, with the originating turn kept as provenance and model edits reviewable and reversible.
- Optional [Sleep](../advanced/memory-and-learning.md#sleep-one-background-learning-job) can promote a missed durable preference after 30 idle minutes. It starts disabled. Ordinary conversation can update the profile immediately, even with Sleep off.
- Corrections are applied to the specific record or item, not by rewriting everything around it.
- Learned profile items remain linked to the memory record they came from, and you can review, correct, reject, forget or restore them.

This is bounded, deliberate learning. The assistant does not absorb every detail, does not open arbitrary files unless a tool request authorises it, and does not guarantee perfect recall. It is a program, not a person: it has no feelings to hurt and no need for attention. It also remains useful if you never personalize it — the baseline behaviour is to help first, be honest about being AI, and use plain language. The profile files are seeded with a usable voice rather than a blank slate.

## Advanced: IDENTITY.md, USER.md and GUIDANCE.md

### What each file is for

```text
IDENTITY.md   who the assistant is in conversation: name, style, voice, values, operating principles
USER.md       durable facts about you: name, occupation, language, goals, personal facts
GUIDANCE.md   operational rules for how the assistant should work in this workspace
```

The seeded `IDENTITY.md` contains a `Name:` line, a `Style:` line and prose under `## Voice`, `## Values` and `## Operating principles`. The seeded `USER.md` contains `## About the person` with `Name`, `Occupation`, `Language` and `Goals` fields. The seeded `GUIDANCE.md` contains one short operational rule. The files are plain Markdown with YAML-free structure; do not convert them to frontmatter.

### Precedence

The canonical layered order, and how a current-turn request interacts with `GUIDANCE.md`, `IDENTITY.md` and `USER.md`, is documented once in [Customization](../advanced/customization.md). Read that page before changing more than one layer.

Whatever the files say, the code guardrails, permissions and approvals are immutable. No profile text can authorise an action, approve an effect, widen file access or change an identity boundary.

### Caps and limits

| Item | Limit |
| --- | --- |
| `USER.md` text projected into the prompt | 2,048 bytes |
| `IDENTITY.md` text projected into the prompt | 4,096 bytes |
| `GUIDANCE.md` loaded into the prompt | 8,192 bytes |
| `USER.md` or `IDENTITY.md` file size | 64 KiB |
| Assistant name | 40 characters |
| Assistant style | 80 characters |
| Learned items shown per profile review target | 6 |

These are limits, not targets. Keep the files shorter than the cap so the most useful content survives. Text beyond a prompt cap is projected as a bounded prefix, so later sections may not reach the model. A GUIDANCE.md larger than its loaded limit produces a chat warning and is not loaded. A profile that cannot be read safely is skipped rather than guessed. Malformed or non-printable lines are skipped. Use plain UTF-8 and keep the headings and field prefixes intact.

### Provenance

Learned profile bullets carry a hidden link to the memory record they came from. The link is not shown in the prompt, so it does not clutter conversation, but `hc profile review` displays the source. This is how you can answer "why does it think that?" with a record instead of a guess.

- `hc profile show USER.md` shows the profile without the hidden source markers.
- `hc profile review` shows learned items, their ids, revisions and source records.
- `hc profile correct TARGET ID REVISION "new text"` replaces an item's wording.
- `hc profile reject TARGET ID REVISION` removes the item and suppresses its source memory.
- `hc profile forget TARGET ID REVISION` hides the item but keeps it recoverable.
- `hc profile restore TARGET ID REVISION` brings back a forgotten item.
- If the file changed since you inspected it, the command refuses the stale revision; inspect again.

### Safe editing

The supported way to change identity, facts and preferences is conversation or `hc profile`. If you edit the files directly:

- Use a plain UTF-8 editor and do not add a byte-order mark, null bytes or unusual control characters.
- Keep the existing headings and the `Name:` and `Style:` line prefixes; the parser relies on them.
- Do not replace the files with symbolic links or place them outside the identity directory.
- Changes are read at the start of the next turn; there is no live reload mid-turn.
- Stop the gateway before administrative changes that touch operational state, and take an operational backup before large edits.
- Never put API keys, bot tokens, private Nostr keys or other secrets in a profile file. Profile text is sent to the model when relevant.

No profile text can grant a permission, approve a risky action, change an allowlist or override the immutable safety boundaries. If you want to change what the assistant is allowed to do, use the documented configuration and approval workflow, not a sentence in `IDENTITY.md`.

For the deeper treatment of identity, corrections and per-identity variation, read [Personality and preferences](../user-guide/personality.md) and [Customization](../advanced/customization.md).

## Related

- [Personality and preferences](../user-guide/personality.md): the everyday guide to names, style and corrections.
- [Memory](../user-guide/memory.md): recall, inspect, forget and restore.
- [Reminders](../user-guide/reminders.md): ask for one and check its delivery.
- [Telegram](telegram.md) and [Nostr](nostr.md): continue the same assistant on your phone.
- [Installation](installation.md): if you have not installed yet.
