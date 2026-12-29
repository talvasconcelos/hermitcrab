# Customization

This page explains how to shape the assistant's identity, voice, standing rules and skills without weakening its security boundaries, and how tool availability changes by surface. It is for owners who are comfortable editing Markdown and want to understand what the assistant actually receives. The everyday version is in [Personality and preferences](../user-guide/personality.md); the exact file list is in [Workspace layout](../reference/workspace-layout.md).

## What customization can change

Customization is layered, and each layer has a different job. The program carries a fixed baseline of safety and behaviour rules; everything you edit sits inside it.

| Layer                | File or setting                     | What it means                                                              | Prompt budget         |
| -------------------- | ----------------------------------- | -------------------------------------------------------------------------- | --------------------- |
| Code baseline        | Built in                            | Immutable guardrails: honesty, privacy, untrusted content, permissions.    | Part of every request |
| Operational guidance | `identities/<identity>/GUIDANCE.md` | Your workflow rules, followed within the guardrails.                       | 8192 bytes            |
| Identity             | `identities/<identity>/IDENTITY.md` | Name, style and voice. Style is trusted presentation, never authorization. | 4096 bytes            |
| Person facts         | `identities/<identity>/USER.md`     | Who you are and what you prefer.                                           | 2048 bytes            |

Owner-selected skills are a separate instruction layer loaded from `skills/enabled.json` and `skills/<name>/SKILL.md` (at most 8 skills, 4096 bytes each).

Files may be larger than the prompt budget; the projection is a bounded prefix, truncated on a line boundary. Truncation is recorded privately so it is visible in the operational audit, not silently forgotten. Profile files are read and written within a 64 KiB bound: a file larger than that is treated as unreadable, which means the profile is not projected at all, so keep the files well under the bound.

## Precedence and authority

One order applies everywhere. The immutable baselines always win: the code guardrails, permissions, approvals and identity boundaries cannot be overridden by any file or message. Within those baselines, normal operation resolves the editable layers in this order:

1. `GUIDANCE.md` operational rules.
2. `IDENTITY.md` voice, tone and values.
3. `USER.md` facts and context.
4. The current-turn request. It may override style, language, formality or level of detail for that turn only. A temporary request never overrides the guardrails, permissions or operational safety.

Owner-selected skills are injected as owner-selected guidance; they do not create a new precedence layer. When another page and this one seem to disagree about order, this list is the canonical one.

## IDENTITY.md

`IDENTITY.md` is the assistant's identity in conversation. A fresh workspace seeds it with a short template; you can rewrite the prose freely. The first lines are machine-read labels:

```markdown
# Identity

Name: HermitCrab
Style: warm and direct

## Voice

Just answer. Skip praise openings and corporate filler...

## Values

Care about accuracy, transparency, privacy...

## Operating principles

Help first. Be calm, curious, and honest...
```

- `Name:` is capped at 40 characters. The assistant uses it when referring to itself.
- `Style:` is capped at 80 characters and is injected as a standing presentation preference.
- Everything below is injected as identity prose. The `## Voice`, `## Values` and `## Operating principles` headings are conventional, not required. Keep the file truthful: it describes a voice, it does not grant permissions or change tools.

The label lines and the prose are treated differently on purpose. The labels become "the user calls you X" and "style preference Y"; the prose becomes "who you are, set by the user" and is explicitly annotated as naming you, not authorizing actions. Nothing in `IDENTITY.md` can widen access, approve a purge or import, or send data to a provider.

## USER.md

`USER.md` holds what the assistant knows about you. The template has a managed section with four personal fields:

```markdown
# User

## About the person

- Name:
- Occupation:
- Language:
- Goals:
```

The four fields are optional. They are used to decide which onboarding questions are still useful and to keep the profile tidy; enter a value only if you want it remembered. Additional facts can live in ordinary bullets or prose. Facts that the assistant learns are usually saved as memory records first, then a small number are promoted into `USER.md` with provenance.

## GUIDANCE.md

`GUIDANCE.md` is the operational rulebook: how you want routine work handled. Examples: prefer short bullet summaries, ask before scheduling recurring work, use metric units, flag when a source is older than a year. It is loaded up to 8192 bytes and injected after the fixed baseline.

Keep guidance operational rather than aspirational. A rule that conflicts with the guardrails is ignored or worked around by the assistant, and it cannot authorize actions. For example, "always purge records without asking" has no effect: a purge needs a separate owner approval the assistant cannot mint.

## Managed profile entries and provenance

Learned preferences are not free-floating text. When a Sleep response proposes a profile promotion and the host accepts it for `USER.md` or `IDENTITY.md`, it adds a bullet with a trailing HTML comment that links to the source memory record:

```markdown
- I prefer numbered agenda bullets. <!-- memory:4a930081-e350-4ccf-8f3a-c7d1897a9fa2 -->
```

That tag is provenance, not decoration. On every projection HermitCrab checks whether the referenced memory record still exists, still supports that entry and has not been forgotten; if the source no longer matches, the bullet is hidden instead of being treated as fact. Keep the tags intact when you edit around them.

Learned entries live in a managed section:

- `IDENTITY.md`: `## Onboarding Insights`
- `USER.md`: `## Onboarding Insights` (general preferences) and `## About the person` (personal fields)

Caps that keep the profile reviewable:

- At most 6 managed entries per target file; on `USER.md` the four personal fields count toward that six.
- At most one profile promotion per file per review.
- A promoted entry must fit the target's prompt budget.
- A personal field already filled blocks a second value for the same field; correct it instead.

If the profile is full, a section has ambiguous formatting, or a pending change is unresolved, the assistant leaves the preference in memory and asks you to review rather than forcing an edit.

## Reviewing, correcting and undoing profile changes

```sh
hc profile review
hc profile review USER.md
hc profile show USER.md
```

`review` lists each managed bullet with its item ID, the source memory record and the current file revision. `show` inspects one target as structured JSON. Mutations need the current revision, so inspect first:

```sh
hc profile correct USER.md ITEM_ID REVISION "I prefer numbered agenda bullets."
hc profile reject USER.md ITEM_ID REVISION
hc profile forget USER.md ITEM_ID REVISION
hc profile restore USER.md ITEM_ID REVISION
```

- `correct` replaces the bullet and, when the bullet is sourced, records the corrected text and reason in private revision history.
- `reject` removes the bullet and suppresses its source memory, so the same claim is not promoted again.
- `forget` removes the bullet and keeps a recoverable record.
- `restore` brings a forgotten item back, if the file still has room and the linked source is intact.

Rejected and forgotten IDs are tracked in private state, not in the prompt. A stale revision is refused rather than overwriting a newer edit. The assistant itself can inspect, correct, reject, forget and restore only within the limits of its `profile_manage` tool and the approval rules; it cannot rewrite the whole file.

## Changing the assistant's name

Naming is an explicit user action with three equivalent routes:

- In chat, state a name naturally. The assistant saves it to `IDENTITY.md` only when it can quote a short complete sentence from your message that establishes it, then confirms after the write.
- In terminal chat, `/name NAME` or `/name NAME | STYLE`.
- Locally, `hc profile name NAME [STYLE]`.

The first two update the label lines and keep the rest of the file. A name change does not move you to another identity or change permissions. If you want to undo it, edit the `Name:` line or run `hc profile name` again.

## Skills you select

Skills are local instruction files that you explicitly enable. There is no marketplace, no downloading and no runtime discovery: the assistant receives exactly what `enabled.json` names, nothing else.

```text
identities/<identity>/skills/
  enabled.json
  weekly-review/
    SKILL.md
```

`enabled.json` is a JSON array of skill names:

```json
["weekly-review", "meeting-notes"]
```

Rules enforced at load time:

- At most 8 names, unique, each matching lowercase letters, digits and hyphens.
- Each name must have a `SKILL.md` under its own folder in the same `skills/` directory.
- Each `SKILL.md` must be non-blank UTF-8 and at most 4096 bytes.
- Each skill is injected as "Owner-selected skill (name):" followed by its text.

If one skill is missing, blank or unreadable, chat continues with the remaining guidance and reports that it could not load the skill. Skills are instructions, not code: they cannot add tools, call the network, change permissions or run shell commands. Write only material you are comfortable sending to the conversation's model on every turn in which it is projected.

## Tool discovery and availability

The assistant does not receive every tool in the first request. A small everyday set is visible immediately; the rest are discoverable with `tool_search`, which searches tool names and descriptions, not your files or the web. This keeps the first request smaller and gives you an auditable record of which tool was used for what.

In this release the first request carries these tools, subject to surface and identity:

| Tool              | Purpose                                                                                                               |
| ----------------- | --------------------------------------------------------------------------------------------------------------------- |
| `remember`        | Save one durable detail in the model's own words, with provenance from the current turn.                              |
| `memory_recall`   | Find relevant saved memory records.                                                                                   |
| `memory_save`     | Save an explicit task, goal, decision or reflection.                                                                  |
| `memory_correct`  | Correct a saved record by ID and revision with a short reason; the host stores reason and source for review and undo. |
| `reminder_create` | Create a one-time, interval or calendar reminder for this chat.                                                       |
| `list_add`        | Add an item to a named checklist.                                                                                     |
| `list_items`      | Read a checklist with its items and counts.                                                                           |
| `list_check`      | Mark one checklist item done.                                                                                         |
| `list_uncheck`    | Mark one checklist item not done.                                                                                     |
| `reminder_list`   | Inspect active, paused and completed reminders and their delivery status.                                             |
| `whats_left`      | Show open tasks, active goals, checklist work, project follow-ups and active reminders.                               |
| `session_read`    | Read an earlier conversation entry, including correction history.                                                     |
| `web_search`      | Search the web using terms from the current message.                                                                  |
| `memory_inspect`  | Inspect one saved record by exact ID before correcting it.                                                            |

Every core tool description opens with one short example. Routing rules belong to the tool description that performs the work, so the shared guidance does not repeat them. Additional tools are deferred and discovered on demand: record status, store and knowledge operations, journal append, contact profiles, profile management, checklist removal, project follow-ups, reminder changes, conversation history search, `web_fetch`, `file_send`, workspace file read/write/edit, MCP tools and subagents. Exact names, inputs and side effects are in the [Tools reference](../reference/tools.md).

Availability varies by situation:

- **Chat conversations** (terminal chat, Telegram and Nostr): the first request carries the same core set plus `profile_manage`, `record_status` and `tool_search`. No core tool is removed on a channel, and shell is never offered. `profile_manage` and `record_status` stay available on every chat surface; the standalone `hc turn` command line carries only the core set (plus `tool_search`).
- **Other identities**: their own stores and memory, but no owner administration and no remote channel. Application-level isolation applies; see [Workspaces and identities](workspace.md).
- **File conversations**: after you send a supported attachment, tools narrow to read-only lookup, explicit knowledge retention and requested Markdown delivery until you start a normal conversation with `/new`.
- **Scheduled work**: only a read-only subset is offered (outstanding work, memory inspection and recall, store listing and reading, checklist items, project follow-ups). No writes, no shell, no web search, no MCP. Scheduled model actions can be created from terminal chat, Telegram or Nostr, never from the `hc` command line; see [Automation](automation.md#creating-scheduled-work).
- **Sleep**: the single background pass is tool-free and returns one structured JSON envelope; legacy extraction/reflection/journal tool shortcuts are retired. narrative text. None can write arbitrary records.
- **Subagents**: tool-free, one turn, no workspace context.

The runtime also removes a tool when the identity lacks the capability it needs, so asking for a write in a read-only context fails cleanly instead of half-working.

## What you cannot customize

Some behaviour is fixed by the program, not by profiles or settings:

- **The code baseline.** Honesty about being AI, treating retrieved content as untrusted, refusing to claim actions it did not take, and filtering forgotten details from prompts and egress are not prompt text you can edit.
- **Capabilities and path zones.** An identity's readable and writable roots come from trusted bindings. No profile line, skill or skill-like instruction can widen them.
- **Approvals.** Actions such as importing an archive or purging a record require a single-use owner approval issued from your local command. The assistant cannot create, guess or reuse a token, and a profile rule asking it to skip the approval has no effect.
- **Hosted-data consent.** Approving a hosted model and revoking that approval are owner configuration actions. Editing a profile cannot grant a provider access to data.
- **Identity boundaries.** A conversation, request or channel binding decides which identity is acting. Text in a profile cannot switch identity or impersonate the owner.

If a customization depends on one of these, it will not work. The supported alternative is to change the actual setting with the documented command, and to report the limitation instead of working around the guardrail.

## Safe customization examples

These changes stay inside the guardrails:

- **Voice without loss of honesty.** In `IDENTITY.md`, keep the honesty sentences and add a concrete style rule: "Use short paragraphs. Ask one clarifying question only when the answer changes the plan." Avoid rules that claim certainty or feelings.
- **One operational rule.** In `GUIDANCE.md`: "When I ask what to do next, suggest one concrete step for today and one for this week." Keep it a preference, not a permission.
- **A repeating checklist format.** Add `skills/weekly-review/SKILL.md` with headings and questions, then list `"weekly-review"` in `enabled.json`. The skill runs as instructions; it cannot fetch or write anything by itself.
- **Per-identity tone.** Create another identity with `hc users add`, give it its own `IDENTITY.md` and `USER.md`, and select a model and hosted consent for it. Its memory and profile stay separate.

Avoid these patterns: adding rules that try to bypass approvals, embedding API keys or tokens in a profile or skill, instructing the assistant to save every message verbatim, or relying on a profile to isolate people who do not trust each other. Profile files are read by the model; they are not a security boundary.

## Related

- [Personality and preferences](../user-guide/personality.md) — the everyday guide.
- [Memory and learning](memory-and-learning.md) — how learned preferences are sourced and promoted.
- [Workspaces and identities](workspace.md) — profiles per identity and isolation limits.
- [Reference: tools](../reference/tools.md) — every tool and its arguments.
- [Reference: permissions](../reference/permissions.md) — capabilities and approvals.
- [Configuration](configuration.md) — model and hosted-access settings.
