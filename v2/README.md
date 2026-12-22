# HermitCrab

**A personal AI assistant that lives on your computer, remembers what matters, and gets to know you over time.**

HermitCrab is a local-first assistant you run for yourself. You talk to it in a
terminal, or from your phone through Telegram or Nostr. It keeps its memory in
plain Markdown files on your machine, so you can read, search, correct and back up
what it knows. It can set reminders, keep track of tasks and lists, research
subjects, work with documents, and hold a conversation that continues from one day
to the next.

Most AI chats start from scratch. HermitCrab is built around continuity: the
things you tell it about yourself, your projects and the way you like to be helped
stay available, and you remain in control of them.

> HermitCrab is in a private beta. It runs on Linux and is installed from a
> kit supplied to testers with one copy-pasted command. There is no public
> download link yet. See [Getting started](#getting-started).

## What it feels like

You do not fill in a profile form or configure a personality wizard. You simply
talk, and the assistant learns the durable parts through ordinary conversation.
For example:

```text
You:  I'm working on the Linden project this month. Keep agenda updates short.
      Also remind me to call Marta tomorrow at 9.

HermitCrab: Done. I'll remind you to call Marta tomorrow at 09:00, and I'll keep
      agenda updates short.

You:  What's on my plate today?

HermitCrab: Three Linden items: draft the brief, book the demo, and review the
      budget. Want me to turn any of these into reminders?
```

Days later, after a restart and a new conversation:

```text
You:  Where did I leave the Linden work?

HermitCrab: You have three open Linden items: draft the brief, book the demo,
      and review the budget. You prefer short agenda bullets, so here they are:

      - Brief: draft due first
      - Demo: needs booking
      - Budget: review last

      Want me to turn any of these into a reminder?
```

Those exchanges are illustrative, not scripts. The assistant composes its own
wording, and it can ask a clarifying question when a request is ambiguous. What
persists is the information and the preference, not a memorised script.

## What it can help with

- **Remembering what matters.** Preferences, people, projects, decisions,
  commitments and the threads you do not want to lose between conversations.
- **Reminders that arrive.** One-time, recurring, and lead-time reminders such as
  "30 minutes before my meeting", delivered in the chat where you asked.
- **Tasks, lists and follow-through.** Open tasks, goals, shopping lists,
  checklists and a review of what is still outstanding.
- **Research you can keep.** Web search and page reading with citations, saved
  into a knowledge library in Markdown instead of disappearing into chat history.
- **Documents and files.** Work with text and images you send it, save useful
  material into your vault, and receive Markdown files back on request.
- **A phone-sized assistant.** Continue the same relationship from Telegram or
  Nostr while the gateway runs on your computer or server.
- **A workspace you can read.** Everything durable lives in Markdown that opens
  in Obsidian and makes sense to a human.

## How it remembers

HermitCrab keeps several kinds of memory, and they are not all the same:

- **Facts and records** in `memory/` are small Markdown files with an ID, a
  source and a revision history. They can be listed, inspected, corrected,
  forgotten and restored.
- **Your profile** in `USER.md` and the assistant's own identity in
  `IDENTITY.md` hold the durable picture of who you are and how it should talk
  to you. `GUIDANCE.md` holds operational preferences you choose to write down.
- **Journals, knowledge, people, lists, projects and reminders** are separate
  editable stores, linked together as a small knowledge graph.
- **Conversation transcripts** live in a local database and are used for
  continuity and search. Compaction keeps long conversations workable.
- **A generated `Index.md`** gives you a map of the vault. It is rebuilt from
  the records, not the other way around.

You can ask what it knows, ask why it knows something, correct it, forget a
detail, and undo a forget. Forgetting hides a record from future recall and
learning; it does not rewrite transcripts, earlier messages, backups or anything
a third-party provider may have retained. Memory is useful, not perfect: a
relevant detail can occasionally fail to be recalled.

[How memory works](docs/user-guide/memory.md) explains this in plain language.
[The learning implementation](docs/advanced/memory-and-learning.md) covers the
details.

## Your data

- **Local first.** The workspace, memory, delivery state and conversation history
  live on your machine under `~/.hermitcrab` by default. You can copy it, back it
  up and open it with ordinary tools. Stop the gateway before copying the
  workspace or using `hc backup create`, and follow the backup procedure rather
  than copying a live workspace.
- **Hosted models need your consent.** HermitCrab can use hosted model providers,
  which means conversation content and relevant workspace material are sent to
  the provider you choose. Setup asks for explicit approval for the exact
  provider and model, and you can revoke that consent.
- **Some things leave the machine by design.** Web searches go to a search
  provider; fetched pages are requested from their sites; Telegram messages pass
  through Telegram; Nostr messages pass through relays as encrypted events. Each
  channel has its own metadata exposure.
- **Nothing is encrypted just by sitting in the workspace.** Workspace files are
  plaintext Markdown and operational state for you to own. Use disk encryption and
  operating-system permissions, and encrypt backups if they leave your control.
- **No absolute privacy guarantee.** Local-first is not the same as fully
  offline, and application-level isolation is not an operating-system sandbox.

Read [Privacy and security](docs/privacy-and-security.md) before putting sensitive
information into any assistant.

## What you need

- **Linux.** HermitCrab currently supports Linux. macOS and Windows are not
  supported yet.
- **The standard `flock` utility** from util-linux, present on normal Linux
  systems.
- **Node.js 22.19 or newer with `npm`** if you install from source. From the
  beta kit, the installer uses an existing Node.js 22.19+ or downloads a
  verified private copy for you, so no manual Node.js setup is needed.
- **A model provider.** The supported and tested setup is a hosted provider with
  an API key. You can also point HermitCrab at a local OpenAI-compatible server,
  but local inference is not yet certified on this platform.
- **Optionally, Telegram or Nostr** if you want to talk to it from your phone.
  Both need a small amount of setup.

The application itself is free and open source. Hosted model usage is billed by
the provider you choose, and web search may require its own key. Setup shows which
requests can cost money; nothing is sent to a model before you approve it.

## Getting started

### Easy install (recommended)

Put the beta kit files in one folder, open a terminal in that folder, and
copy-paste this line:

```bash
bash install.sh
```

The installer verifies the archive against `SHA512SUMS`, sets up a private
Node.js runtime if one is not already available, installs HermitCrab under
`~/.local`, adds it to your shell profile when needed, and opens the setup
wizard. The full walkthrough is in
[Installation](docs/getting-started/installation.md).

### From source (advanced users and contributors)

If you already have Git, Node.js 22.19 or newer and `npm`:

```bash
git clone https://github.com/talvasconcelos/hermitcrab.git
cd hermitcrab/v2
npm ci && npm run build
npm_config_prefix="$HOME/.local" npm link
export PATH="$HOME/.local/bin:$PATH"
hc
```

The [development guide](docs/developer-guide/development.md) has the complete
contributor setup and test commands.

### First run

`hc` opens a short setup wizard for the model, hosted data consent and reminder
time zone, then continues into your first chat. Say hello, give it something
real to do, and ask it to remember a preference.
[Your first conversation](docs/getting-started/first-conversation.md) walks
through the experience. Optional: connect
[Telegram](docs/getting-started/telegram.md) or
[Nostr](docs/getting-started/nostr.md) to reach the same assistant from your
phone.

The [Quickstart](QUICKSTART.md) is the shortest path to a useful first
conversation. The [documentation index](docs/README.md) has routes for everyday
use, customization, operations and development.

### Try it offline without a model

After installing, one command runs the reliability demo in a disposable
workspace with synthetic family data and no network traffic:

```sh
hc-demo
```

It shows a one-sentence correction that keeps the other family facts, a refused
unsafe edit, full-record recall, a missing-detail check and a reminder delivered
once with a receipt.

## What it is not

HermitCrab is honest about its limits:

- It is **not conscious**, does not have feelings you need to manage, and does not
  guarantee perfect recall.
- It **cannot work without a model**. If your provider is unavailable, replies
  wait until it returns.
- It is **not a multi-user service**. One owner per workspace is the supported
  model; the multi-identity features are for one person's separate contexts.
- It **does not reach out on its own**. There is no automatic heartbeat or
  unprompted messaging; it acts on reminders, scheduled actions and follow-ups
  you asked for.
- It is **not a secure vault**. Forgetting is suppression, not cryptographic
  erasure, and anyone with access to your operating-system account can read the
  workspace.
- The **private beta is not yet publicly hosted**. Installing still needs the
  beta kit from your inviter; there is no public download URL, no guided pairing
  for phones and no macOS or Windows installer.
- **Live model behaviour varies between providers and runs.** The repository's
  scripted checks and `hc-demo` prove the host rules, tool contracts and prompt
  content. Check important dates and assignments, and confirm saved details with
  `/memory` before relying on them.

The full list is in [Known limitations](docs/known-limitations.md).

## Learn more

- [Documentation index and glossary](docs/README.md)
- [Quickstart](QUICKSTART.md)
- [Everyday user guide](docs/user-guide/everyday-examples.md)
- [Configuration and reference](docs/reference/commands.md)
- [Changelog](CHANGELOG.md)
- [Privacy and security](docs/privacy-and-security.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Developer guide](docs/developer-guide/architecture.md)

## Status

HermitCrab is under active development. The documentation describes the current
implementation, including features that are implemented but not yet verified with
live accounts or on every platform. Limitations are labelled as limitations
rather than promised as future releases.
