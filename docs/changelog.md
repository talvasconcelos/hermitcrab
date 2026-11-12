# Changelog

All notable changes to HermitCrab.

## [Unreleased]

### Added

- **Memory governance** — `hermitcrab memory list|show|undo|forget|restore` lets you see what the assistant stored, where each fact came from, and what changed. A correction now snapshots the previous value into `memory/facts/versions/` before overwriting, so `memory undo` restores it byte-for-byte. `memory forget` moves a fact to `memory/facts/forgotten/` and records a tombstone in `memory/forgotten.md`; forgotten facts stop reaching context injection, reflection, distillation, and both memory read tools, and `write_fact` refuses to re-create the same normalized content. Forget suppresses rather than purges — see [Known limitations](known-limitations.md).
- **Fact provenance** — `read_memory`/`search_memory` output and injected memory context now include a fact's source, evidence, correction target, and last update date.

### Fixed

- **Exec approvals** — quoted metacharacters (`"*.md"`, `?` in URLs) no longer count as shell syntax, and plain `|`, `;`, `&&`, and `||` pipelines run as argv without a shell, so ordinary agent commands no longer prompt for approval. Redirects, substitutions, expansions, globs, and destructive commands still require approval. A blocked command that differs from an already-approved exact command now reports the approved command so the model can retry it in the same turn.
- **Memory verification** — the memory-authority classifier reads a leading YES/NO and treats verbose or empty answers as NO, so read-only turns no longer end with the false "could not verify or update that memory authoritatively" failure.
- **Cron** — creating a job reports the resolved schedule timezone and next run so the agent can echo them back accurately.
- **Find safety** — `find -delete`, `find -exec`, and `find -ok` are classified destructive and require approval.

## [0.1.1b6] — 2026-10-22

### Fixed

- **OpenRouter/LiteLLM fresh installs** — declare LiteLLM's MCP integration requirements and require MCP 2.2+ so tool-calling requests can import `CacheableResult`. Adapt HermitCrab's MCP tool schemas and HTTP transport to the MCP 2 SDK.
- **Provider retries** — missing modules and incompatible imports are reported immediately instead of being retried as connection failures.
- **Release validation** — the real LiteLLM MCP bridge import no longer skips when FastAPI is installed. Added streaming/non-streaming SDK requests against a local HTTP endpoint and a real MCP subprocess tool round trip; verified the suite against both locked and freshly resolved dependencies.

## [0.1.0b6] — 2026-10-22

### Added

- **Context compaction** — DSH-style checkpoint summarization folds an older span into one `<compacted-summary>` message. The raw session log is kept intact, and the checkpoint is persisted in session metadata.
- **Durable inbound work** — channel events are recorded in a SQLite inbox before they are queued. Pending work is replayed after a restart; a turn interrupted by a crash is marked `uncertain` and is not repeated blindly.
- **Delivery ledger** — due reminders are recorded in a SQLite outbox with attempts, errors, and stable status (`queued`, `sending`, `sent`, `failed`, `uncertain`).
- **Known limitations** — [docs/known-limitations.md](known-limitations.md) states the exact Nostr offline catch-up and recovery bounds.

### Changed

- **Compaction trigger** measures the checkpoint plus uncovered history instead of the raw log, so follow-up turns do not re-summarize history a checkpoint already covers.
- **Compaction checkpoint template** emphasizes user intent, commitments, preferences, corrections, and open questions; technical detail is retained only when the work depends on it.
- **Nostr and agent logs** record event ids and message lengths instead of conversation content.
- **Fact corrections** require an explicit target (`write_fact(corrects=...)`); title or word overlap alone no longer rewrites a fact.
- Refreshed `uv.lock` for the beta6 dependency set and release metadata.

### Fixed

- **Memory** — distinct, negated, or reversed facts are preserved instead of being merged by token coverage. Fact confidence now survives a write/read round trip.
- **Reminders** — a reminder advances only after the target channel accepts the notification. Failed deliveries retry up to a bound and remain visible in frontmatter and logs.
- **Nostr** — receipt is acknowledged only after durable inbound storage; sending raises when no relay accepted the message.
- **Telegram/Nostr** — send failures are no longer swallowed.

## [0.1.0b5.post1] — 2026-09-04

### Fixed

- **OpenRouter**: added the missing `fastapi` + `orjson` dependencies and raised the `litellm` floor to `>=1.92.0`, fixing empty replies and "kept acknowledging" when using OpenRouter models.

## [0.1.0b5] — 2026-09-04

### Added

- **SQLite-backed session storage** — sessions now live in `sessions.sqlite3` with automatic one-time migration from legacy JSONL files (imported, backed up under `jsonl-migrated-backup/`, then marked complete). Faster listing, search, and export.
- **Onboarding state gate** — new identities run a guided onboarding mode; `hermitcrab onboarding` (status/pause/resume/complete) manages it. Existing identities are unaffected.
- **Configurable context window** — `agents.defaults.contextWindow` for an explicit override, or auto-derived from the model's known context length with a 20% buffer (fallback 32k). Per-model override via `providerOptions.num_ctx` or `model add --context-window`.
- **Deferred tool schemas** — rarely-needed tools (reminders, people, subagents, message, cron, URL ingest, MCP) are withheld behind a `tool_search` discovery tool, cutting per-turn tool-schema tokens ~30% while keeping every capability reachable.
- **Grounded reflection/distillation** — reflection and distillation decisions now require supporting evidence; low-value reflections are rejected.
- **CLI** — `model add --context-window` and a "Context" column in `model list`.

### Changed

- **Email channel decommissioned** — operational email code removed; an inert config tombstone keeps old configs parseable.
- **Ollama reasoning effort honored** — `reasoningEffort` now maps to Ollama's `think` parameter (previously ignored by the native provider).
- **DST-safe cron** — schedules resolve and persist the local IANA timezone (`tzlocal`).
- **CLI refactor** — commands split into focused modules; no user-facing behavior change.
- **Hardened fresh installation** and bootstrap edge cases.

### Fixed

- **Shell**: argv-based execution; shell metacharacters require a separately-approved shell mode (closes an operator bypass).
- **Web**: SSRF blocked (private/reserved IPs), redirects re-validated, and DNS rebinding closed by pinning to one validated address.
- **Knowledge**: URL-derived items are marked untrusted and sanitized with a warning at retrieval.
- **Nostr**: NIP-04 signatures verified before decrypt; relayed id must match the canonical id; nsec is never logged (npub only).
- **Telegram**: fail-closed allowlists; inbound logs carry metadata only (never transcription content); UUID media names.
- **Codex**: never downgrades TLS verification.
- **Sessions**: WAL + busy-timeout, a single UTC clock, and hardened filenames/heartbeat bounds.
- **Agent**: per-turn contextvars for send-tracking, destructive approval, and tool routing; subagent escalation validated against its profile.

## [0.1.0b4] — 2026-06-14

### Added

- Concise `/capabilities` diagnostics for operator-facing runtime visibility
- OpenRouter attribution headers for provider requests

### Changed

- Preserved recent session context more reliably across turns
- Reduced surprising progress/tool hint behavior during agent runs
- Improved partial reflection-output salvage so useful reflections are not discarded unnecessarily
- Refreshed release metadata and public setup examples for the beta4 line

## [0.1.0b3] — 2026-04-24

### Added

- Nostr NIP-17 direct-message support alongside legacy NIP-04 handling
- Owner-managed identity roots with Nostr pubkey routing
- `hermitcrab user` commands for listing, bootstrapping, and resolving routes
- Durable audit trail views via `hermitcrab audit`
- Expanded operator documentation for gateway operations, identity routing, observability, and recovery

### Changed

- Strengthened tool permission policy behavior with structured denial hints and audit events
- Improved runtime diagnostics surfaced through `status` and `doctor`
- Standardized runtime state under `system/` and `identities/<name>/`

## [0.1.0b2] — 2025

### Added

- One-command installer for a clean local setup under `~/.local/share/hermitcrab`
- Stronger onboarding and diagnostics for getting providers and runtime config working
- Filesystem-backed reminder artifacts and more reliable reminder delivery
- First `people` primitive with profiles, linked follow-ups, interaction history, primary-person handling, and duplicate guards
- Tighter prompt history, session cognition, and resume ordering for long-lived conversations
- Harder edges around destructive shell actions and other trust-sensitive flows

### Changed

- Improved session archival and scratchpad handling
- Refined tool permission policy enforcement with structured denial hints

## [0.1.0b1] — Initial beta

### Added

- Personal AI agent with local-first, memory-first architecture
- Deterministic Markdown-based memory system (facts, decisions, goals, tasks, reflections)
- Multi-channel support: Nostr (NIP-04), Telegram, email, CLI
- Multi-model routing: interactive replies, journal synthesis, distillation, reflection
- Tool system with permission levels and policy enforcement
- Subagent delegation with profile-based tool filtering
- Structured skill system with SKILL.md frontmatter
- Background cognition: journal synthesis, optional distillation, reflection
- Session lifecycle management with timeout detection
- Audit trail with auto-rotation
- Knowledge library for reference material
- Checklist/list management
- Web search (DuckDuckGo) and URL fetch with sanitization
- Shell execution with safety guards
- MCP server integration
- Docker support via Dockerfile and docker-compose.yml
- Typer-based CLI with interactive prompt_toolkit editing
- 20+ LLM provider support via LiteLLM
- Ollama dedicated provider
- OAuth-based providers: OpenAI Codex, Qwen, GitHub Copilot
- Custom OpenAI-compatible endpoint support
- Workspace bootstrap with template files
- Named model definitions with provider-specific options
- Model aliases with reasoning effort control
- Gateway service with cron, heartbeat, and reminder services
- Multi-workspace support with Nostr pubkey routing
- Session search across current and archived sessions
- People profiles with interaction history
