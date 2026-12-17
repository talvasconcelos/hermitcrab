# Configuration

This page explains how HermitCrab configuration is stored, which setting wins when two settings disagree, what takes effect immediately and what needs a restart, and how to inspect and safely undo a change. It is for technically inclined owners who want to control the assistant without reading the source code. Exact keys, defaults and accepted values live in [Configuration reference](../reference/configuration.md); exact command syntax lives in [Command reference](../reference/commands.md).

## The six places configuration lives

HermitCrab keeps configuration deliberately small and separates editable knowledge from private operational state. These are the places a setting can come from:

| Location | What it controls | Who edits it |
| --- | --- | --- |
| `<workspace>/workspace.json` | Owner and identity policy: selected models, the model registry, per-model tuning, hosted-data consent, reminder time zone, Sleep setting, interactive tool-round ceiling. | Only through `hc` commands. Read-only explanation below. |
| `<workspace>/gateway.json` | Remote channels (Telegram, Nostr) and the explicit owner DM bindings. | `hc setup --telegram` / `--nostr`; otherwise only the documented recovery procedure. |
| `<workspace>/models.json` | Optional local OpenAI-compatible model servers. | Hand-edited by you, with the loopback guard described below. |
| `system/hermitcrab/<identity>/mcp.json` | Allowlisted MCP servers and their tool lists. | Hand-edited by you. |
| `system/hermitcrab/<identity>/auth.json` | Provider credentials for that identity: API keys, OAuth tokens, the Telegram bot token. | `hc provider login`, `hc provider logout`, `hc setup`. |
| Environment variables | Service-level overrides for channel credentials, debug output and installer behaviour. | Your shell, terminal session or service environment. |

Two further layers are not "configuration" in this sense and are covered in [Customization](customization.md): the profile files (`IDENTITY.md`, `USER.md`, `GUIDANCE.md`) and your selected skills. The code baseline that ships with HermitCrab is not configurable at all.

The default workspace is `~/.hermitcrab` with identity `owner`. Pass `--workspace PATH` and `--identity ID` before the command to address another one, for example `hc --workspace ~/assistant --identity owner status`.

> **Private beta:** public download hosting and a general installer are not available yet. This page assumes HermitCrab is already installed and `hc` runs. Installation is covered separately.

## Precedence: which setting wins

Configuration is layered, and each layer has one job. When two layers disagree, the more specific one wins in the order below.

### Model selection

1. **An explicit identity model** (`hc users model SLUG NAME`, or the `This identity` scope in `hc settings`) wins over the workspace default. `hc config set default-model` sets the workspace default; it is not identity-specific.
2. **The workspace default** (`hc model set-default NAME` or `hc config set default-model NAME`) applies to identities that do not carry their own model.
3. **Nothing** means there is no model. Commands that need one refuse with a message such as `no model configured; run model add NAME PROVIDER MODEL or model set-default NAME`.

An existing conversation is a fourth layer: it stays bound to the model it was created with. Changing the default or the identity model does not rebind it. Use `/new` in chat, `hc session new`, or a new terminal chat to pick up the effective default; use `/new NAME` or `/model NAME` to switch deliberately. This is why editing model settings is safe while you are chatting.

### Sleep model selection

Sleep is off for every fresh identity. It resolves its model in this order:

1. A named model (`hc config set background.sleep NAME`).
2. `--default`, which follows the effective chat model when Sleep is admitted.
3. `--off` (the default), which disables Sleep.

Sleep runs at most once per identity per local day after 30 idle minutes, makes at most one model request, and keeps an admitted route pinned until it finishes or is refused. Hosted use requires separate combined-evidence and cost disclosure and consent for the combined chat, tool failures and relevant notes. Interactive `hc config set background.sleep` and `hc settings` present numbered choices (`1. Yes`, `2. No`; default No); headless direct config requires `--yes`, which prints the disclosure and proceeds. Choosing No or pressing Enter leaves Sleep unchanged. `--off` and local models do not prompt. Legacy `background.extraction`, `background.reflection` and `background.journal` keys stay readable for rollback but are inert and never enable Sleep. See [Automation](automation.md).

### Hosted-data consent

Hosted access is granted per identity as an allowlist of exact `provider/modelId` pairs, and it is additive: `hc config set hosted PROVIDER/MODEL` adds a pair to the identity's allowlist, while `hc config set hosted off` clears the whole list. Consent is checked again at the moment a request is about to leave the machine, for interactive turns, background jobs, scheduled actions, subagents and file delivery. A model without consent refuses with a message that includes the exact command to grant it.

Granting consent for one pair never authorises the same model ID through a different provider. This matters for names such as `openrouter/<model>`: the pair is compared literally and the stored string may include a slash inside the model ID.

There is no command that removes one pair from the allowlist. To prune it, clear the whole list and re-grant only the pairs you still want:

```sh
hc config set hosted off
hc config set hosted openrouter/deepseek/deepseek-v4.1-flash
```

The first command revokes hosted access immediately. Requests fail until you add the pairs you keep; nothing is uninstalled and no credential is deleted.

### Channel credentials

Channel credentials resolve in this order for Telegram:

1. `HERMITCRAB_TELEGRAM_TOKEN` in the environment of the gateway process.
2. The saved token in `auth.json`, written by `hc setup --telegram`.

For Nostr, `HERMITCRAB_NOSTR_KEY_FILE` replaces the default assistant key path. The file must be an absolute path outside the workspace with mode `0600` and must not be a symlink; the public key must match the configured account. Relays and bindings are not environment-configurable.

### Profile layers versus the code baseline

Profiles never outrank the code baseline. The fixed assistant guidance, capability checks, path zones, approvals and data-egress guards are part of the program and cannot be edited from the workspace. The single canonical order for the editable layers — `GUIDANCE.md`, `IDENTITY.md`, `USER.md` and the current-turn request — is published in [Customization](customization.md#precedence-and-authority). Use that order rather than reconstructing it from another page. In particular, a language or tone requested for the current turn applies to that turn only; the file layers resume afterwards.

### Local model providers

`models.json` adds local OpenAI-compatible providers alongside the built-in model catalog. A local provider must use a fresh provider ID that is not already a built-in provider; it cannot shadow or replace a built-in provider, and duplicate model IDs within one provider are rejected.

## What `hc settings` changes

`hc settings` is a guided front end over the same operations the other commands use. It can:

- choose the chat model for the workspace default, for this identity as an explicit override, or return this identity to following the workspace default;
- add a new model connection (local or online), including sign-in;
- choose one Sleep model: off, follow the effective chat model, or a named model;
- set the reminder time zone.

It does not grant hosted consent silently: when a chosen model is hosted and not yet approved, settings shows what would leave the machine and asks for approval first. It also never rebinds an existing conversation; it changes what new conversations use. When it finishes, run `hc status` to confirm the effective model, consent state and background destinations for new conversations. The interactive model chooser inside `hc setup` runs during initial setup or when no model is selected yet; after that, use `hc settings` for model, provider and job changes, and `hc setup --telegram` or `hc setup --nostr` for channel setup.

## What takes effect when

| Change | Applies | Restart needed |
| --- | --- | --- |
| `model add`, `model set-default`, `users model` | New conversations, or `/new` in an existing chat. Existing conversations keep their bound model. | No |
| `model tune reasoning-effort` / `output-tokens` | The next interactive turn using that provider and model, including an existing conversation. | No |
| `config set interactive-max-turns N` | The next user-initiated request, including a reopened conversation. Scheduled and maintenance work keep their own budgets. | No |
| `config set hosted ...` / `config set hosted off` | The next request that would leave the machine. Revocation is immediate. | No |
| `config set timezone TZ` | New and rescheduled reminders for this identity. Existing reminders keep the time zone stored with them. | No |
| `config set background.sleep ...` | The next Sleep admission. Admitted work keeps its model until it resumes or is refused. | No |
| `models.json` edit | The next command or turn that opens the model registry; restart the gateway if a long-running process does not pick it up. | No |
| `system/hermitcrab/<identity>/mcp.json` edit | The next conversation that loads tools; a pending tool call revalidates its server binding before executing. | No, but end the current turn cleanly |
| `gateway.json` edit, Telegram token change, relay change | New messages and deliveries after the gateway restarts its transports. A stale `HERMITCRAB_TELEGRAM_TOKEN` overrides the saved token, so remove or correct it before restarting. | Yes: `hc gateway stop`, then start again |
| Provider OAuth token or API key change via `provider login` / `provider logout` | The next model request. You can sign in or out while the gateway is running; the new credential is used for later requests. | No; restarting the gateway afterwards is recommended so the next turn is predictable |
| `workspace.json` identity status (`users suspend/resume/archive/restore`) | The next command or request for that identity. | No |

> **Stop the gateway before channel setup and direct workspace administration.** One writer per workspace is enforced by a lock; reads and provider sign-in still work while it runs, but transport changes, backups, restores and record mutations are safest with the gateway stopped. Use `hc gateway stop`.

## Inspecting the effective configuration

Four commands answer "what is actually in force?", and none of them sends a model request.

Run `hc status` with no arguments for the report; two arguments switch it to a record-status mutation, so keep the read-only form unambiguous in scripts. `hc config show` prints the resolved policy for the current identity, including which values came from defaults:

```text
{
  "id": "f9c20cca-bb82-4781-b900-d66f90ce966a",
  "owner": "owner",
  "identity": "owner",
  "active": true,
  "archived": false,
  "timezone": "UTC",
  "model": null,
  "defaultModel": "smoke",
  "interactiveMaxTurns": 20,
  "models": { "smoke": { "provider": "openrouter", "modelId": "aion-labs/aion-2.0" } },
  "modelTuning": { "openrouter/aion-labs/aion-2.0": { "reasoningEffort": "low", "outputTokens": 4096 } },
  "hosted": { "enabled": true, "models": ["openrouter/aion-labs/aion-2.0"] },
  "background": { "sleep": false },
  "paths": { "root": "...", "identity": "...", "system": "...", "database": "..." }
}
```

`hc status` is the short operational view. It reports the workspace, identity, root, model and where the model came from, chat memory availability and the Sleep destination separately, the last Sleep diagnosis and next eligibility, sessions, reminder count and next due time, gateway bindings, and receipt count. Its Sleep section includes the last provider-reported usage for that admission, but HermitCrab keeps no aggregate spend or token report; your provider's own dashboard is the authority for usage and charges. The debug `hc turn ...` command requires the gateway stopped and reports one turn, not a history.

`hc doctor` validates the pieces a local check can prove: valid `workspace.json`, owner present, a selected model that exists in the catalog, guarded transport support, credentials present, hosted consent for a hosted model, identity active, gateway configuration readable, queued channel send state, database and audit presence, plus a vault tidiness scan. It explicitly cannot confirm that a provider will accept a real request.

`hc model show NAME` reports one alias plus its tuning. `hc model list` shows every alias, the workspace default and the identity selection. `hc provider list` shows provider readiness and endpoint. `hc channels status` and `hc gateway status` cover transports. Add `--json` where you need to script the output.

## Configuration safety

Configuration and knowledge have different risk profiles. Treat the following as rules:

- **Do not hand-edit `workspace.json`.** It is validated as a whole document before any read or write: invalid types, unknown identities in a reference and unsupported values are refused, and model entries reject unknown fields. A bad edit can lock the workspace out of normal commands. Change it through `hc` commands. The field meanings below are for understanding only.
- **`gateway.json` is edited only by the documented recovery procedures.** That means bindings repair and channel key rotation: stop the gateway, change only the named fields, keep mode `0600`, run `hc doctor`, then restart. `models.json` is a separate documented file for local model servers; it is read when a command or turn builds the model registry, so it can change while HermitCrab runs, but keep a copy of the old file before editing. A malformed file is reported by `hc doctor` or `hc channels status`, not silently ignored.
- **`mcp.json` is per identity and private.** It lives under `system/hermitcrab/<identity>/`, not in the editable vault.
- **Credentials are operational state, not notes.** `auth.json`, the assistant Nostr key outside the workspace, `gateway.env` for a service, and any provider key must stay private: never paste them into chat, a record, a screenshot, a support message or a public service.
- **Audit retention is short and metadata-only.** The audit trail is append-only JSONL, rotated at 256 KiB per file into at most five archives; older archives are deleted. It records metadata, not message bodies or credentials, although web-search phrases and some reminder title/body text can appear in rows. Consent and configuration changes are not currently audited. Copy `system/hermitcrab/audit/` with your backups if you need longer evidence.
- **Use file modes.** Workspace directories are created with mode `0700` and HermitCrab-written files with `0600`. If you create or copy files yourself, match that: `chmod 700` the workspace directory and `chmod 600` the configuration files. The application does not encrypt the live workspace.
- **Keep only one gateway per workspace and one poller per bot.** The writer lock stops two gateways in the same directory, but it cannot stop two copies of a workspace or two different installs from using the same bot or Nostr account.
- **Back up before a structural change.** `hc backup create PATH` takes a private operational clone, including live session state, schedules and credentials. Restore with `hc backup restore PATH` into an empty directory. Copying only the vault does not preserve suppression state, pending jobs or delivery receipts. See [Backup and recovery](../operations/backup-and-recovery.md).

The private state under `system/hermitcrab/` is not part of the Obsidian vault. Never delete locks, receipts, resolution markers or correction intents as a first troubleshooting step: they are what lets HermitCrab finish an interrupted change safely. Use [Troubleshooting](../troubleshooting.md).

## Reading `workspace.json` without editing it

The file is a single JSON document with `version` and `disposable` fixed to the current format. Its fields, in plain language:

- `id`: the workspace identity used in bindings and receipts.
- `owner`: the identity slug with administrative rights.
- `identities`: one entry per identity, each with `active`, optional `archived`, `hosted` (`enabled` plus an allowlist of exact hosted model references), optional `model` (an alias name or an inline provider/model pair), optional `timezone`, and optional `background.sleep` (a boolean or a model alias). Legacy extraction/reflection/journal keys remain validated but inert.
- `models`: the named model registry used by aliases. At most 64 entries. A registry entry can also carry `contextWindow`, `maxTokens` and `api`, and an identity model may technically be written as an inline provider/model pair, but there is no supported `hc` command that sets those fields in this release: aliases registered with `hc model add` inherit the provider catalog's values. Do not rely on them as configurable options. Local providers in `models.json` are a separate, hand-edited route and do declare their own limits.
- `modelTuning`: optional per-model overrides keyed by `provider/modelId`.
- `defaultModel`: the workspace default model alias, or absent.
- `interactiveMaxTurns`: the interactive tool-round ceiling; absent means 20.

If you need the exact validation limits, use the [Configuration reference](../reference/configuration.md). If the file is already broken, `hc doctor` reports `workspace.json` as failed and suggests repairing it or restoring a backup.

## Change and undo patterns

Every important setting has a reverse:

| Action | Reverse |
| --- | --- |
| `hc config set timezone Europe/Lisbon` | `hc config set timezone --clear` returns this identity to UTC. |
| `hc model set-default NAME` | `hc model set-default --clear` removes the workspace default. Existing conversations keep their model. |
| `hc config set default-model NAME` | `hc config set default-model --clear`. |
| `hc users model SLUG NAME` | `hc users model SLUG --clear` returns the identity to the workspace default. |
| `hc config set interactive-max-turns 50` | `hc config set interactive-max-turns --clear` restores 20. |
| `hc model tune NAME output-tokens 4096` | `hc model tune NAME output-tokens --clear`. Same for `reasoning-effort`. |
| `hc config set hosted PROVIDER/MODEL` | There is no per-pair removal. `hc config set hosted off` clears all hosted consent for this identity, then re-grant the pairs you still want. Nothing is uninstalled. |
| `hc config set background.sleep --off` | `hc config set background.sleep --default` re-enables it following the effective chat model, or use `background.sleep NAME`. Hosted targets prompt for the separate Sleep disclosure; headless scripts use `--yes`. |
| `hc model add NAME ...` | `hc model remove NAME`. This is refused while the model is the default or is selected by an identity or Sleep. |
| `hc users suspend SLUG` | `hc users resume SLUG`. Archive and restore are the reversible variants for finished work. |

A destructive change (removing a model or identity policy, restoring over a workspace) has no in-place undo. Take a backup first, and read the confirmation output. Owner mutations are recorded in the audit trail under `system/hermitcrab/audit/audit.jsonl`, which you can inspect with `hc audit list`; see the retention note under [Configuration safety](#configuration-safety).

## Related

- [Configuration reference](../reference/configuration.md) — every key, default and accepted value.
- [Command reference](../reference/commands.md) — exact arguments and flags.
- [Environment variables](../reference/environment-variables.md) — the supported variables and their effects.
- [Models and providers](models-and-providers.md) — auth, aliases, tuning and background model choices.
- [Workspaces and identities](workspace.md) — the files, the owner model and isolation limits.
- [Customization](customization.md) — profile layers and their precedence.
- [Privacy and security](../privacy-and-security.md) — what leaves the workspace and when.
