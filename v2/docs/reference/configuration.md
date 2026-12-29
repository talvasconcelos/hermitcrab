# Configuration reference

This page is the complete reference for HermitCrab's configuration files: the workspace document, the channel gateway, local model connections and MCP servers. It lists each field's type, default, scope, when a change takes effect and how to make the change safely, so use it when you need to know exactly what a setting does rather than how to start.

Configuration is split between two kinds of state. Settings you choose are stored in small JSON files at the top of the workspace and are validated before every write. Operational state — credentials, transcripts, receipts, queues and version snapshots — lives in private subdirectories and is not meant for hand editing. The workspace layout reference shows both.

## Where configuration lives

| File | Location | Purpose | How to change it |
| --- | --- | --- | --- |
| Workspace document | `<workspace>/workspace.json` | Workspace identity, owner, identities, named models, model tuning, default model and interactive turn budget. | `hc config set`, `hc model ...`, `hc users ...` |
| Channel gateway | `<workspace>/gateway.json` | Enabled Telegram or Nostr transports and the explicit owner DM bindings. | `hc setup --telegram` / `--nostr`; hand edit only through the documented binding-repair and key-rotation recovery procedure |
| Local model connections | `<workspace>/models.json` | Optional OpenAI-compatible loopback providers and their models. | Setup's "On this computer" flow, or a hand edit |
| MCP servers | `<workspace>/system/hermitcrab/<identity>/mcp.json` | Allowlisted tools on literal loopback Streamable HTTP servers for one identity. | Hand edit only |
| Provider credentials | `<workspace>/system/hermitcrab/<identity>/auth.json` | Stored API keys and OAuth credentials for one identity. | `hc provider login` / `hc provider logout` only |
| Service environment | `~/.config/hermitcrab/gateway.env` | Optional variables for the systemd user unit, such as `BRAVE_API_KEY`. | Hand edit, mode `0600` |
| Assistant Nostr key | `~/.hermitcrab-nostr/<workspace-id>.key` | Secret key for the assistant's Nostr identity. | `hc setup --nostr`; back it up separately |

The default workspace is `~/.hermitcrab` and the default identity is `owner`. The app creates its directories with mode `0700` and its files with mode `0600`; keep those modes if you edit a file by hand. The live workspace is plaintext JSON, Markdown and SQLite, so protect the operating-system account and the disk.

### What to edit with `hc`

- Use `hc config set` for `workspace.json` settings. It validates the complete document before writing and publishes the new file atomically, so a bad change leaves the previous settings in place.
- Use `hc model add`, `hc model tune`, `hc model remove` and `hc model set-default` for the model registry.
- Use `hc users ...` to administer other identities and `hc provider login` / `logout` for stored credentials.
- Hand-editing `workspace.json` is not supported: a typo can make the workspace unreadable. The fields below are documented so you can inspect the file and understand what the CLI wrote.
- `gateway.json`, `models.json` and `mcp.json` are deliberately small, explicit files. Editing `gateway.json` by hand is supported only as the documented recovery procedure for repairing a binding or rotating a channel key — not as a general way to configure channels. `models.json` and `mcp.json` are configured by hand. Keep the file private.

### What never to hand-edit

- `auth.json` and the assistant key file: credentials must be written by the app so permissions and validation stay consistent.
- `system/hermitcrab/pi.sqlite` and its `-wal`/`-shm` files: conversation, compaction and recovery state owned by the durable runtime.
- Receipts, outbox, pending queue, approval tokens, suppression ledger, review markers and version snapshots under `system/hermitcrab/`. Changing them can break delivery, recovery or forgetting semantics. Use the commands described in the command reference and operations pages.

## workspace.json

`workspace.json` is required. It has schema version `2` and must declare `"disposable": true`; the reader refuses any other version or value. Paths are derived from identity slugs, never stored.

### Top-level fields

| Field | Type | Required | Default | Scope | Meaning and when it takes effect |
| --- | --- | --- | --- | --- | --- |
| `version` | number, exactly `2` | yes | — | workspace | Schema version. Read on every command. |
| `disposable` | boolean, exactly `true` | yes | — | workspace | Marks this on-disk format as disposable. Read on every command. |
| `id` | UUID string | yes | generated at init | workspace | Workspace identifier. It is copied to `system/hermitcrab/workspace-id`; if the two differ, commands refuse with `workspace binding changed`. |
| `owner` | identity slug | no | first configured identity when absent | workspace | The identity allowed to run owner administration and remote channels. Must name a configured identity. |
| `identities` | object of identity records | yes | one entry after init | workspace | Isolated identities. Keys are slugs matching `^[a-z][a-z0-9_]{0,31}$`. |
| `models` | object, up to 64 entries | no | `{}` | workspace | Named model registry. Keys match `^[a-z][a-z0-9-]{0,31}$`; see below. |
| `modelTuning` | object, up to 64 entries | no | absent | workspace | Per provider/model overrides, keyed `provider/modelId`. See below. |
| `defaultModel` | registry name | no | absent | workspace | Model for new sessions when an identity has no override. Must name a key in `models`. |
| `interactiveMaxTurns` | positive integer | no | `20` | workspace | Tool rounds a user-initiated turn may take. Applies to the next request, including in an existing conversation; scheduled and maintenance work keep their own budgets. |

### Identity fields

Each value under `identities` is an object:

| Field | Type | Required | Default | Scope | Meaning |
| --- | --- | --- | --- | --- | --- |
| `active` | boolean | yes | `true` | identity | Whether the identity may run. A suspended or archived identity refuses with `identity disabled`. |
| `archived` | boolean | no | absent | identity | Archived identities stay on disk but cannot run. Restoring clears the flag. |
| `hosted` | object | yes | `{"enabled":false,"models":[]}` | identity | Hosted-data consent. `enabled` is a boolean; `models` is a list of `provider/model` strings, each matching at least one slash and safe characters. Consent is required before any hosted model call for this identity. |
| `model` | registry name | no | absent | identity | Model override for this identity. Set it with `hc users model SLUG NAME`; an override wins over `defaultModel`, and existing sessions keep their bound model. The schema also validates an inline ref for hand-written files, but no supported command writes one. |
| `timezone` | IANA time-zone string | no | `UTC` | identity | Used for reminder schedules, the local date supplied to the assistant and displayed reminder times. Validated with the platform's time-zone database. |
| `background` | object | no | absent (Sleep off) for fresh and existing identities | identity | `sleep` is the single active setting: `true` follows the effective chat model, `false` is off, or a registry model name pins it. A pinned local model never falls back to hosted. Legacy `extraction`, `reflection`, `journal` and boolean `heartbeat` remain readable but inert. Unknown keys are refused. |

Notes on model resolution:

1. An identity's `model` is used when present.
2. Otherwise the workspace `defaultModel` is used.
3. If neither exists, the identity has no model and chat refuses with `no model configured`.
4. `/new` and new channel conversations pick the effective default; an existing session keeps the model it was created with.

### Model registry entries

Each `models.NAME` value is a model reference:

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `provider` | string | yes | Provider ID in the Pi catalog or a local provider ID from `models.json`. Matches `^[a-z][a-z0-9-]{0,31}$`. |
| `modelId` | string | yes | Exact provider model ID, up to 256 characters from letters, digits, `._:/` and hyphen; first character alphanumeric. |
| `contextWindow` | integer 256–10,000,000 | no | Schema field only; no supported command sets it. The alias inherits the catalog context window, which is used for compaction decisions. |
| `maxTokens` | integer 256–10,000,000 | no | Schema field only; no supported command sets it. The alias inherits the catalog limit, and a tuned `outputTokens` value may not exceed it. |
| `api` | `openai-completions` or `anthropic-messages` | no | Schema field only; no supported command sets it. See the note below. |

Unknown fields in a model reference are refused, so a typo is never silently ignored. Registry names are unique; `hc model add` rejects a duplicate, and `hc model remove` refuses to remove a name that is the default or is used by an identity model or Sleep.

`contextWindow`, `maxTokens` and `api` have no supported setter in this release. `hc model add NAME PROVIDER MODEL` registers only the provider and model ID, and the alias inherits the catalog values for the rest. The schema accepts the fields for a hand-written file and refuses invalid values, but hand-editing `workspace.json` is not a supported workflow, so treat these fields as read-only in practice. To limit a reply, use `hc model tune NAME output-tokens N`; that setting is separate from the model's `maxTokens` catalog limit.

### Model tuning entries

`modelTuning` is keyed by the exact `provider/modelId` pair, not by registry name, so two names for the same model share tuning:

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `reasoningEffort` | supported thinking level | low when supported, otherwise off | One of the reasoning levels the model advertises. Interactive turns default to low when supported and off otherwise; an explicit value such as off is preserved. `hc model tune NAME reasoning-effort --clear` removes the override. |
| `outputTokens` | positive integer | model/catalog default | Total reply token ceiling per model request, including requests after tool calls. It includes reasoning on routes that count it toward output. |

Tuning applies to the next interactive turn for that exact provider and model, including an existing conversation. The CLI validates the level against the catalog and the token ceiling against the model's maximum. Learning and scheduled work keep their separate budgets.

## gateway.json

`gateway.json` enables the remote channels. The local terminal channel needs no file: without `gateway.json`, `hc chat` still starts a local-only gateway.

```json
{
  "telegram": { "botId": "123456789", "replyToMessage": true },
  "nostr": {
    "pubkey": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "relays": ["wss://relay.example/"]
  },
  "bindings": [
    {
      "channel": "telegram",
      "account": "123456789",
      "sender": "987654321",
      "chat": "987654321",
      "identity": "owner"
    },
    {
      "channel": "nostr",
      "account": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "sender": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "chat": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "identity": "owner"
    }
  ]
}
```

| Field | Type | Required | Rules and meaning |
| --- | --- | --- | --- |
| `telegram` | object | no | Present only when Telegram is enabled. |
| `telegram.botId` | numeric string | yes with `telegram` | Numeric bot ID from the bot token's prefix. Only digits, no leading zero. |
| `telegram.replyToMessage` | boolean | no | When true, replies are sent as Telegram replies to the triggering message. |
| `nostr` | object | no | Present only when Nostr is enabled. |
| `nostr.pubkey` | 64-character lowercase hex | yes with `nostr` | The assistant's public key. The secret key must match it. |
| `nostr.relays` | array of 1–8 strings | yes with `nostr` | `wss://` URLs without credentials, query or fragment, up to 512 characters each. Duplicates are removed. Include a reachable inbox relay. |
| `bindings` | array of 1–100 objects | yes | Explicit owner DM bindings. Each object must have exactly five keys. |

Binding rules, all enforced before the gateway accepts events:

- `channel` is `telegram` or `nostr`; `identity` must equal the workspace owner.
- `sender` must equal `chat`: the one conversation the binding authorises.
- For Telegram, `account` must equal `telegram.botId` and `sender` is your numeric Telegram user ID. A username is not accepted.
- For Nostr, `account` must equal `nostr.pubkey`, `sender` is the user's 64-character lowercase hex public key, and it must differ from the assistant's key.
- Each enabled transport needs at least one binding; a transport without a binding is refused.
- Duplicate `channel/account/sender/chat` combinations are refused as ambiguous.

There is no fallback to the owner: a sender without a matching binding is ignored with no reply and no typing indicator. Re-running setup preserves existing bindings. After changing this file, restart the gateway: a running gateway compares current transport settings with those it started with and treats a changed transport as no bindings for delivery.

Keep `gateway.json` mode `0600`. Its contents are not secrets, but they name the exact conversations allowed to talk to the assistant.

Editing `gateway.json` by hand is supported only as the recovery procedure described in the channel guides: stop the gateway, change only the named binding rows or the transport key fields, keep mode `0600`, run `hc doctor`, then restart the gateway and verify with `hc channels status`. Use the setup flow for normal channel changes. Do not hand-edit `workspace.json`: use `hc` commands so validation and atomic writes stay in force.

## models.json

`models.json` is the optional list of local OpenAI-compatible providers. Setup's "On this computer" flow appends entries to it. Each provider must be loopback-only: HermitCrab refuses any other address, because a local connection is treated as not sending data off the machine.

```json
{
  "providers": {
    "local": {
      "name": "Local server",
      "api": "openai-completions",
      "baseUrl": "http://127.0.0.1:11434/v1",
      "apiKey": "local",
      "models": [
        { "id": "qwen3:8b", "name": "Qwen3 8B", "contextWindow": 32768, "maxTokens": 8192 }
      ]
    }
  }
}
```

| Field | Type | Required | Rules and defaults |
| --- | --- | --- | --- |
| `$schema` | string | no | Accepted for editor tooling and ignored. |
| `providers` | object | yes | Map of provider ID to provider. The file is limited to 256 KiB. |
| provider ID (key) | string | yes | Matches `^[a-z][a-z0-9-]{0,31}$`, must not be `scripted` and must not collide with a built-in provider ID. |
| `name` | non-empty string | no | Display name; defaults to the provider ID. |
| `api` | literal `openai-completions` | yes | Only the OpenAI-compatible API is accepted. |
| `baseUrl` | URL string | yes | `http` or `https` loopback: hostname exactly `127.0.0.1`, `localhost` or `[::1]`; pathname `/`, `/v1` or `/v1/`; no credentials, query or fragment. |
| `apiKey` | printable string, 1–4096 bytes | yes | A literal local value. It must not contain `$` or start with `!`, so a file can never trigger variable expansion or command execution. |
| `compat` | object | no | OpenAI-compatible compatibility overrides, merged into every model in this provider. |
| `models` | array, at least one | yes | Model entries with unique `id` values. |
| `models[].id` | non-empty string | yes | Exact model ID as the local server names it. |
| `models[].name` | non-empty string | no | Display name; defaults to the ID. |
| `models[].contextWindow` | integer ≥ 1 | no | Default `128000`. Match the server's actual allocation; `hc doctor` warns when Ollama reports a different loaded context. |
| `models[].maxTokens` | integer ≥ 1 | no | Default `16384`. |
| `models[].input` | array of modalities | no | Default `["text"]`. |
| `models[].reasoning` | boolean | no | Default `false`. |
| `models[].thinkingLevelMap` | object | no | Optional mapping for models that expose reasoning levels. |
| `models[].compat` | object | no | Per-model compatibility overrides. |

Local providers need no login. They appear in `hc provider list` as `local` and in setup as existing connections. An invalid file refuses with `invalid models.json; expected Pi OpenAI-compatible loopback configuration` and no model from it is registered. Changes apply to new turns; restart the gateway if a running process does not pick one up.

## mcp.json

`mcp.json` configures Model Context Protocol servers for one identity. It is intentionally narrow: literal loopback Streamable HTTP endpoints with an explicit tool allowlist, not a general plugin system.

```json
{
  "mcpServers": {
    "notes": {
      "url": "http://127.0.0.1:8788/mcp",
      "tools": ["search_notes", "read_note"],
      "tokenEnv": "LOCAL_MCP_TOKEN"
    }
  }
}
```

| Field | Type | Required | Rules |
| --- | --- | --- | --- |
| `mcpServers` | object | yes | Map of server name to server config. The file is limited to 32 KiB. |
| server name (key) | string | yes | Matches `^[a-z][a-z0-9-]{0,31}$`. |
| `url` | URL string | yes | `http` or `https` with hostname exactly `127.0.0.1` or `[::1]`; no credentials, query or fragment. |
| `tools` | array of 1–32 strings | yes | Allowlisted tool names from the server's catalog; each matches `^[a-zA-Z0-9_.-]{1,128}$`. Duplicates are allowed in the file and removed when the allowlist is built. |
| `tokenEnv` | environment variable name | no | Matches `^[A-Z_][A-Z_0-9]*$`; its value is sent as a `Bearer` token. If configured but unset, the tool refuses. |

Only these keys are accepted. The server is exposed to the assistant as a deferred tool named `mcp__<server>__tools_<binding>`, where non-alphanumeric characters become `_` and the binding changes when the URL, allowlist or token variable changes. The tool has two actions: `list` returns the allowed catalog and `call` invokes one allowed tool. Every call rechecks the current file, so a stale conversation cannot use a server that was removed or changed. Calls have a 15-second timeout, arguments are limited to 32 KiB and responses are bounded to 256 KiB. Server data is labelled untrusted.

## config set keys

`hc config set` accepts exactly these keys:

| Key | Values | Scope | Default after `--clear` | Effect |
| --- | --- | --- | --- | --- |
| `timezone` | IANA time zone, or `--clear` | current identity | `UTC` | Sets the identity time zone for reminders and the supplied local date. Takes effect for schedules created or advanced afterwards. |
| `default-model` | registry name, or `--clear` | workspace | none | Sets `defaultModel`; affects new sessions only. Existing sessions keep their bound model. |
| `hosted` | `PROVIDER/MODEL` or `off` | current identity | consent off | Adds one exact provider/model pair to the identity's hosted consent list, or revokes all consent with `off`. Include the provider even when the model ID contains a slash. Takes effect for the next model call. |
| `background.sleep` | registry name, `--default` or `--off` | current identity | off | Select Sleep's model, follow the effective chat model, or disable Sleep. At most one request per local day after 30 idle minutes; input ≤24,000 chars, output ≤16,384 (see Sleep limits below) tokens, timeout 240s. Hosted use also requires hosted consent for combined chat, tool failures and relevant notes. Legacy extraction/reflection/journal keys are inert. |
| `interactive-max-turns` | positive integer, or `--clear` | workspace | `20` | Tool rounds per user-initiated turn, applied to the next request. Scheduled and maintenance work keep their own budgets. |

`hc users hosted SLUG MODEL|off` and `hc users model SLUG NAME|--clear` make the same identity-level changes for another identity. `hc users add` creates an identity with hosted access disabled.

There is no command that removes one pair from the hosted consent allowlist. To prune it, clear everything and re-grant what you still want:

```sh
hc config set hosted off
hc config set hosted openrouter/deepseek/deepseek-v4.1-flash
```

The same rule applies per identity with `hc users hosted SLUG off` followed by `hc users hosted SLUG PROVIDER/MODEL`. `hc config set hosted off` is immediate for later model calls; a turn that is already running keeps its admitted model.

## Defaults and limits

| Item | Default or limit |
| --- | --- |
| Workspace | `~/.hermitcrab`; identity `owner` |
| Interactive tool rounds | 20 per user-initiated turn |
| Named models | up to 64 in `workspace.json` |
| Model tuning entries | up to 64 pairs |
| Sleep | off for every fresh and existing identity until explicitly configured; at most one attempt per identity per local day after 30 idle minutes; ≤24,000 input chars, ≤16,384 (see Sleep limits below) output tokens, 240s timeout |
| Hosted consent | off for every identity and model until granted |
| Identity time zone | `UTC` when unset |
| Gateway bindings | 1–100 |
| Nostr relays | 1–8 per configured transport |
| `models.json` | 256 KiB maximum; at least one model per provider |
| `mcp.json` | 32 KiB maximum; 1–32 allowlisted tools per server |
| Files and directories | `0600` and `0700`; keep them private |

**Sleep limits** include reasoning and the final answer. Sleep requests low reasoning when supported. Lower model limits still apply.

## Keeping this reference accurate

The field rules above mirror the validation code in `src/workspace.ts`, `src/providers.ts`, `src/channel.ts` and `src/pi/mcp.ts`, and the help text of `hc config set`. There is no generated document: this page, the schema checks and the CLI help change in the same change. `hc config show` reports the effective values after defaults and identity overrides, so use it to confirm what the assistant will actually use.

## Related

- [Command reference](commands.md) — every command that reads or writes these files.
- [Environment variables](environment-variables.md) — variables read at runtime and when they override stored credentials.
- [Tools reference](tools.md) — how MCP tools appear to the assistant.
- [Workspace layout](workspace-layout.md) — authoritative, generated and private files.
- [Permissions](permissions.md) — how consent, bindings and approvals interact.
- [Models and providers](../advanced/models-and-providers.md) — choosing, signing in and tuning.
- [Gateway](../operations/gateway.md) — restarting and running the gateway.
