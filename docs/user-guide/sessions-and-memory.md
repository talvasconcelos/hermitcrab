# Sessions And Memory

How HermitCrab remembers what matters across conversations.

## Sessions

Every conversation is a session. Sessions track messages, tool usage, and metadata.

### Session Lifecycle

1. You start chatting; a new session opens or a prior one resumes.
2. Messages accumulate with tool calls and responses.
3. Session ends when you exit or after inactivity.
4. Session is archived to `identities/<name>/sessions/archive/`.
5. Background cognition runs: journal synthesis, optional distillation, and reflection.

### Session Keys

Sessions are identified by keys:

| Channel | Key format |
|---------|------------|
| CLI | `cli:direct` or `cli:<session-name>` |
| Nostr | `nostr:<identity>:<sender_pubkey>` |
| Telegram | `telegram:<chat_id>` |
| Email | `email:<sender_address>` |

### Resume Sessions

```bash
hermitcrab agent -s "cli:my-project"
```

### Session Storage

Sessions are stored as JSONL files in `~/.hermitcrab/identities/<name>/sessions/`. They are
primarily for debugging and recall, not the knowledge base.

## Memory

HermitCrab's memory is deterministic, file-based, and human-readable. Every memory item is an atomic
Markdown file with YAML frontmatter.

### Memory Categories

| Category | Purpose | Example |
|----------|---------|---------|
| `facts` | Preferences, attributes, persistent truths | "User lives in Lisbon" |
| `decisions` | Choices and reasoning | "Chose Flask over FastAPI because..." |
| `goals` | Long-term objectives | "Run 3x per week" |
| `tasks` | Actionable items with status and deadlines | "File taxes by April 30" |
| `reflections` | Self-analysis and pattern recognition | "I tend to over-explain technical concepts" |

### Storage Layout

```text
~/.hermitcrab/identities/owner/memory/
├── facts/
│   ├── versions/          # prior values saved before a correction overwrote them
│   └── forgotten/         # forgotten facts, kept on disk but hidden from every read
├── decisions/
├── goals/
├── tasks/
├── reflections/
└── forgotten.md           # tombstone ledger: what you asked the assistant to forget
```

## Knowledge

The knowledge library stores reference material:

```text
~/.hermitcrab/identities/owner/knowledge/
├── articles/
├── books/
├── docs/
└── notes/
```

## Scratchpads

Every session has a scratchpad at `identities/<name>/scratchpads/<session>.md`. Scratchpads are
archived on session end and excluded from distillation.

## People

People profiles live under the identity root:

```text
~/.hermitcrab/identities/owner/people/
├── profiles/
└── interactions/
```

## Inspecting And Correcting Memory

Memory files are plain Markdown, and HermitCrab reads filesystem state on future turns. Prefer the
commands below over editing files by hand: they keep the version snapshots and the forgotten ledger
consistent.

1. **Inspect** what is stored before changing it.

   ```bash
   hermitcrab memory list            # all items, newest update first
   hermitcrab memory list facts      # one category
   hermitcrab memory show <id>       # title, provenance, version count, content
   ```

2. **Correct** through the assistant: when you contradict a fact, it passes the fact id as the
   correction target. The prior value is copied to `facts/versions/` before the file is rewritten.

3. **Undo** a correction when the new value was wrong.

   ```bash
   hermitcrab memory undo <id>       # restores the most recent saved version
   ```

4. **Forget** something the assistant should not use. Forgotten facts are hidden from every read
   path (context injection, reflection, distillation, `read_memory`, `search_memory`, `list`), and the
   assistant refuses to write that content again.

   ```bash
   hermitcrab memory forget <id>
   ```

5. **Restore** a forgotten fact.

   ```bash
   hermitcrab memory restore <id>
   ```

### What Forget Does Not Remove

Forget **suppresses**; it does not purge. The fact's file is moved to `facts/forgotten/` and a row is
added to `memory/forgotten.md`. The content is still on disk and still present in:

- session histories and session checkpoints,
- journals and reflections already written,
- backups and exports taken earlier.

Deleting a row from `memory/forgotten.md` re-enables that content; the file itself is not
re-created. Only `facts` can be forgotten: decisions are immutable, reflections are append-only, and
completed tasks and achieved goals keep their archive behavior. Restoring a forgotten fact returns it
with the same id.

## Privacy

Memory lives in your HermitCrab root. It is human-readable, editable, and not encrypted at rest. Use
filesystem encryption if you need at-rest protection.
