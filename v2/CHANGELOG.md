# Changelog

All notable changes to HermitCrab are recorded in this file. Run `hc --version`
to print the installed version and build stamp.

## 0.2.0-beta.4 — 2026-12-21

This private beta build starts with a new workspace. It does not import Python
data.

### Memory and edits

- Ordinary first saves, corrections, appends and profile updates use the
  assistant's own composed wording, including paraphrases, summaries and
  multi-sentence details. The host keeps checking identity, target, revision,
  provenance and suppression instead of matching proposed prose to your message.
- Content corrections to memory records, everyday store records, people and
  profiles require a short reason. `hc revisions ID` shows the stored reason,
  source, model and action when available, and `hc undo ID` restores the previous
  content exactly. Forget and restore keep that private history hidden; purge
  removes it with the record.
- Sensitive details you ask the assistant to remember are saved like other
  durable facts, with clear disclosure and the existing inspect, correct,
  forget, restore and purge controls.
- After reading a webpage, file, knowledge record or earlier transcript, the
  assistant can still save or correct useful details you asked for in its own
  words. Copied retrieved payloads, reminders, status changes and profile
  controls still require a clean direct message; quoted or fenced messages
  cannot authorize a write.
- Sleep composes atomic facts with source references, keeps unrelated facts from
  correction turns, skips candidates from turns that already made a correction,
  and preserves every source claim, source and pre-image when merging notes.

### Research and profiles

- Web research starts without an extra approval prompt. The assistant composes
  search terms from your request and can include relevant non-sensitive saved
  details, while recognizable credentials and sensitive or uncertain queries are
  blocked. Fetched URLs still come only from your message or that turn's actual
  search results.
- Assistant naming accepts the chosen name (and optional style) in the current
  unquoted message or `/name`; a full-sentence echo is not required. Profile
  creation and promotion also accept composed wording while keeping identity,
  field limits, provenance and review, reject, forget and restore controls.
- Interactive turns default to low reasoning effort when the model supports it,
  otherwise off. Explicit tuning overrides, Sleep and scheduled work keep their
  own settings.

## 0.2.0-beta.3 — 2026-12-21

This private beta build starts with a new workspace. It does not import Python
data.

### Installation and kit

- One copy-pasted command installs a beta kit: open a terminal in the kit folder
  and run `bash install.sh`. The installer finds the archive and verifies
  `SHA512SUMS` automatically.
- Node.js 22.19 or newer with npm is used when already present. When it is
  missing, the installer downloads a verified private copy of Node.js 24.16.0
  into the install prefix, so no root access or manual Node.js setup is needed.
- The installer adds the install prefix's `bin` directory to shell profiles when
  it is not already on `PATH`.
- Contributors can clone the repository and build from source instead; see
  `QUICKSTART.md`.
- The test-only scripted provider and `dist-test/` build output are not included
  in the installed package archive; the installed program refuses a `scripted`
  model reference as an unsupported provider.

### Assistant changes

- The Bash tool and its shell-effect approval command remain removed. File tools
  remain available.
- Ambiguous numeric dates ask which date is meant before creating a reminder or
  scheduled action.
- A supplied URL read offers the page-fetch tool directly for that message; a
  URL-only message causes no network request until the model calls it.
- The assistant gets explicit guidance about keeping schedules separate, leaving
  assignments open and avoiding guesses about missing personal details.
- Memory corrections can change a sentence inside a shared record. Check the
  result with `/memory` and use Undo after a mistaken forget.

## Before you start

Use a terminal on Linux. Read QUICKSTART.md before installation. Use a private
test account and synthetic examples first. Hosted requests send conversation and
relevant workspace content to your chosen provider and can cost money.

Keep your computer awake and the gateway running for reminders. Check important
dates, assignments and saved facts yourself. A model can still miss a detail or
give a wrong answer. Phone setup needs a terminal.

## Reporting problems

Send the person who invited you the output of hc --version, your channel, the
approximate time and time zone, what you tried, what you expected and what
happened. Reproduce with invented names where possible. Never send your
workspace, tokens, private keys, complete logs or unredacted screenshots.
