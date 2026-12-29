# Models and providers

This page explains how HermitCrab talks to a model: how providers and credentials are configured, how named models and per-identity selections work, how to tune reasoning and reply size, and what data leaves the workspace on each kind of request. It is for technically inclined owners who are comfortable with API keys, model catalogs and terminal commands. Exact command syntax is in the [Command reference](../reference/commands.md); the consolidated privacy story is in [Privacy and security](../privacy-and-security.md).

> **Public beta:** This Linux beta supports any model available through Pi. Model capabilities, tool reliability and costs vary, and hosted providers receive data you send them. This page assumes HermitCrab is installed. Never paste a provider key, bot token or private key into chat, a record, a screenshot or a support message.

## The moving parts

A model request needs four things:

- **A provider**: the service that runs models, such as OpenRouter, Anthropic, OpenAI or a local OpenAI-compatible server.
- **A provider credential**: an API key or an OAuth sign-in, stored per identity.
- **A model ID**: the exact identifier the provider publishes, for example `deepseek/deepseek-v4.1-flash`.
- **Hosted-data consent**, if the provider is remote: an explicit per-identity approval for that exact provider and model to receive conversation and workspace data.

HermitCrab separates credentials from data access on purpose. Signing in to a provider stores a credential but does not let it receive your conversations. Choosing a model and approving it as hosted are separate steps. You can sign in once, keep the credential, and approve or revoke access later without signing out.

## Provider and model catalog

The model catalog ships with the program, so you can inspect it offline. It contains many providers, but not every catalog entry is usable by HermitCrab: a provider is only offered when its request adapter can route through HermitCrab's egress guard. `hc provider list` makes this visible:

```sh
hc provider list
```

Each row shows a provider ID, whether it is `cloud` or `local`, whether it is `ready` for use, whether it supports OAuth, how many catalog models it has, and its endpoint. The lines under the table explain what is missing, for example:

```text
openrouter: run provider login openrouter (OAuth or API key)
google: Pi adapter does not support guarded transport
local: local, loopback only
```

A provider with no guarded transport is listed for completeness but cannot send workspace data, so `hc model add` refuses its models. This is a deliberate safety limit, not a configuration mistake.

To list exact model IDs and their declared limits:

```sh
hc provider models openrouter
```

The output includes the model ID, display name, declared context window and the catalog's maximum output tokens. Those are catalog values: some routes reject a reply budget as large as the catalog maximum, which is why HermitCrab uses a smaller default reply budget for OpenRouter routes (see [Tuning](#tuning-reasoning-and-reply-size)).

## Signing in, signing out, and headless credentials

Interactive sign-in:

```sh
hc provider login openrouter
```

Without a method flag, HermitCrab uses OAuth when the provider advertises it and API-key input otherwise. To be explicit, use `--oauth` or `--api-key`. Secrets are entered at a hidden prompt. Interactive OAuth may print a URL or a device code to open in a browser; the credential is then stored locally for this identity.

You can sign in or out while the gateway is running; the new credential is used for later requests. Restart the gateway afterwards if you want the change to take effect predictably. A successful sign-in prints `<provider>: signed in with oauth|api_key. Credentials are stored locally for this identity.`; confirm with `hc doctor` before relying on the credential.

Headless API-key sign-in, for a server or a script with no interactive terminal:

```sh
HERMITCRAB_OPENROUTER_API_KEY="$(cat /path/to/key)" hc provider login openrouter --api-key
```

The environment variable name is `HERMITCRAB_` + the provider ID uppercased with every non-alphanumeric character replaced by `_` + `_API_KEY`. For `openrouter` that is `HERMITCRAB_OPENROUTER_API_KEY`. With a real terminal, `--api-key` prompts for the key at a hidden prompt and the environment variable is not needed. Without a terminal, the key is read from that environment variable, or as one key line from standard input, which is convenient for `pass`, a secret manager or an `op read` pipe. The environment variable is a way to supply the key during sign-in; it is not consulted as a standing runtime override. After login the credential lives in the identity's private `auth.json`.

These checks stay local and do not make a model request:

```sh
hc model test my-model
hc doctor
```

`model test` validates the alias, provider, model ID, guarded transport and whether a credential or loopback provider is present. `doctor` additionally checks hosted consent for the selected model. Neither proves that the provider will accept a live request.

To remove a stored credential:

```sh
hc provider logout openrouter
```

This deletes the credential for this identity. Any conversation that depended on it will fail its next hosted request until you sign in again. To rotate a key, run `provider login --api-key` again: the new credential replaces the old one. As with sign-in, logout is safe while the gateway runs, and restarting it afterwards makes the change predictable.

Consent is separate from credentials and is granted to exact provider/model pairs. There is no command to remove one pair: clear the allowlist with `hc config set hosted off`, then re-grant the pairs you keep. See [Configuration](configuration.md#hosted-data-consent).

## Named models and per-identity selection

A named model is a short alias for one exact provider and model ID. Aliases keep commands readable and are what chat and settings refer to.

```sh
hc model add flavor openrouter deepseek/deepseek-v4.1-flash --default
hc model list
hc model show flavor
```

The provider and model ID must match the catalog exactly: the direct `deepseek` provider uses IDs such as `deepseek-flash`, while OpenRouter uses the fully qualified `deepseek/deepseek-v4.1-flash`.

`model add` validates that the provider exists in the catalog, that its adapter supports guarded transport, and that the exact model ID is in that provider's catalog. Adding a model does not select it unless you pass `--default`. This matters: after adding an alias without `--default`, `hc doctor` can still report `no model selected`.

Where a model is selected:

| Scope | Command | Effect |
| --- | --- | --- |
| Workspace default | `hc model set-default NAME` | New conversations for identities without an override. |
| Identity override | `hc users model SLUG NAME` | This identity uses this alias for new conversations. |
| Return to default | `hc users model SLUG --clear` | Removes the identity override. |
| Interactive menu | `hc settings` | Chat model scope, connections, Sleep model, time zone. |

The effective selection is resolved as: identity override, then workspace default, then none. `hc config show` reports `model` (the alias on the identity, if any) and `defaultModel` separately, and `hc model list` marks both the default and the selected alias.

Removing an alias with `hc model remove NAME` is refused while it is the workspace default or while any identity or Sleep selects it. Clear those references first.

Alias names must start with a lowercase letter and contain only lowercase letters, digits and hyphens. Model IDs may contain slashes and dots. One practical consequence: catalog IDs that begin with a punctuation character cannot be aliased, and `hc model add` reports them as an invalid model reference even though `provider models` lists them. Choose an ID that starts with a letter or digit.

A registry entry can also hold a context window, a maximum output token count and an adapter API, and an identity model can technically be stored as an inline provider/model pair. There is no supported `hc` command that sets those fields in this release: aliases inherit the catalog's values, and the supported per-request control is `hc model tune NAME output-tokens VALUE`. Local providers declared by hand in `models.json` are the exception; they declare their own limits (below).

## Tuning reasoning and reply size

Tuning applies to one provider and model pair, shared by every alias that points at it.

```sh
hc model tune flavor reasoning-effort low
hc model tune flavor output-tokens 4096
hc model show flavor
```

`reasoning-effort` accepts only a level that the model supports (for example `off`, `low`, `high` or `max`, depending on the model); HermitCrab checks the model's supported levels and refuses an unknown one. When no effort is set, interactive turns use `low` when the model supports it and otherwise `off`. An explicit override such as `off` or `high` is preserved. Sleep and scheduled work keep their own budgets, and a provider may interpret `off` in its own way.

`output-tokens` sets the total reply ceiling per model request, including requests after a tool call and including reasoning tokens on providers that count them toward output. It is validated against the model's catalog maximum. A useful mental model: tune the ceiling, not the prompt length; the request still fails if the model's real limit is lower than the catalog value.

Use `--clear` instead of a value to restore the default for that setting:

```sh
hc model tune flavor output-tokens --clear
```

Tuning applies from the next interactive turn, including in an existing conversation. It does not change background learning or scheduled-action budgets.

Two provider-level defaults are worth knowing:

- Online OpenRouter replies use at most 16,384 output tokens unless you tuned a different ceiling or the model's own maximum is lower. The catalog maximum is not used as the reply budget, because routed endpoints can reject very large budgets.
- Reflection jobs use at most 2048 output tokens and wait up to 90 seconds. See [Memory and learning](memory-and-learning.md).

## Choosing a model for a conversation

Model selection is conversational state. Every conversation stores the model it was created with, and normal turns keep using it even if the workspace default changes.

In terminal chat (`hc chat`):

- `/new` starts a fresh conversation with the effective default.
- `/new NAME` starts a fresh conversation with a named model.
- `/model NAME` starts a fresh conversation on that model.
- `/new` and `/model` preserve earlier history; they do not delete it.

In Telegram or Nostr chat, `/new` starts a fresh conversation on the effective default. `/model` lists the named models, marks the active one, and `/model NAME` moves the chat to a fresh conversation with that model. Changing the model remotely requires the owner identity.

From the command line, `hc chat --model NAME` starts a new conversation with that alias, and `hc session new [NAME | PROVIDER MODEL]` creates one directly. `hc turn PROVIDER MODEL REQUEST PROMPT` uses exactly the provider and model you pass, which is useful for a non-interactive check without touching an existing conversation.

A conversation cannot be rebound to a different model in place. Attempting to resume a conversation with a mismatched model is refused; start a fresh conversation instead.

## Sleep model

Sleep is configured per identity and starts off:

```sh
hc config set background.sleep --off
hc config set background.sleep flavor
hc config set background.sleep --default
```

- A **named model** pins Sleep to that model.
- `--default` follows the effective chat model when Sleep is admitted.
- `--off` disables Sleep (the default for fresh and existing identities).
- A hosted Sleep target shows a separate combined-evidence and cost disclosure in the setup wizard and in direct config. An interactive terminal presents numbered choices (`1. Yes`, `2. No`; default No); choosing No or pressing Enter leaves Sleep and consent unchanged. Headless/non-TTY direct config refuses unless `--yes` is passed (which prints the disclosure and proceeds). Choosing Yes adds that model to the identity's hosted consent, and `hc status` marks the destination local or online. `--off` and local models do not prompt.

An admitted Sleep request keeps its model until it completes or is refused when the route changed. A local pinned model never silently falls back to a hosted model if it fails; the run fails and saves nothing. Legacy extraction/reflection/journal settings are inert.

## Context windows, compaction and caching

Each model declares a context window in the catalog. Conversations can grow past it; when they do, the runtime compacts older history into a summary so the next request fits. HermitCrab uses the runtime's default compaction policy, except when the model's declared window is smaller than the reserve plus recent-context defaults: in that case it scales the reserve to about a third of the window and kept recent context to about a quarter, and completes compaction within the turn. Compaction is owned by the session runtime; it is not a configuration option and there are no recommended numbers to set.

Prompt caching is also provider-side behaviour. HermitCrab does not configure caches and has no cache setting. What you can inspect is the usage that comes back: `hc turn PROVIDER MODEL REQUEST PROMPT` returns per-message usage and cumulative counters under `usage.models`, with `input`, `output`, `cacheRead`, `cacheWrite`, `totalTokens` and a `cost` object. That command requires the gateway stopped and reports one turn. A cache hit appears as `cacheRead` on a later request; a first request may populate `cacheWrite`. Short prompts and some provider routes report no cache activity at all. Compare counters between two real turns rather than assuming caching from a single one.

HermitCrab does not keep an aggregate spend or token report; your provider's own dashboard is the authority for usage and charges. `hc status` has no token, cost or usage counters, and there is no spend cap or budget setting. The usage fields that appear in a turn response come from the provider response and catalog metadata, so treat them as informative rather than as a bill. HermitCrab does not publish prices and does not choose a model for you on cost grounds.

## Errors, retries and recovery

A failed model request becomes an unanswered turn, not a silent retry loop. What you see depends on the surface:

- Terminal chat reports the turn as failed and keeps the conversation usable; send a new message to try again.
- Channel chat replies with a short explanation that includes a private reporting command for model errors: `hc session failure SUBMISSION_REF`.
- `hc session failure` prints a bounded, redacted report: the submission and session references, a UUID correlation ID when available, the outcome, and the provider/model label that failed. It deliberately does not print request content, tool arguments or credentials.

Recovery order that usually finds the cause:

1. `hc doctor` — provider present, credentials present, hosted consent for the selected pair, identity active.
2. `hc model show NAME` and `hc provider list` — alias intact, provider not marked unusable.
3. `hc session failure REF` — which model failed and whether an answer was completed.
4. Re-authenticate with `hc provider login PROVIDER` if the credential expired, then ask again.

An interrupted accepted turn resumes with the original submission; do not resubmit a long request just because the terminal disconnected. Tool effects that already ran remain recorded.

## Local OpenAI-compatible endpoints

You can register a local OpenAI-compatible server through `<workspace>/models.json`. HermitCrab reads this file when it builds the model registry. The supported schema is deliberately narrow:

```json
{
  "providers": {
    "local": {
      "name": "Local Ollama",
      "api": "openai-completions",
      "baseUrl": "http://127.0.0.1:11434/v1",
      "apiKey": "local",
      "models": [
        {
          "id": "llama3",
          "contextWindow": 8192,
          "maxTokens": 2048
        }
      ]
    }
  }
}
```

Rules the loader enforces:

- `api` must be `openai-completions`; this is the only local adapter HermitCrab registers.
- `baseUrl` must be an `http` or `https` loopback URL: hostname `127.0.0.1`, `localhost` or `[::1]`, path `/`, `/v1` or `/v1/`, and no username, password, query or fragment.
- `apiKey` must be a literal value. It may not contain `$` and may not start with `!`, so the file cannot pull a secret from the environment.
- The provider ID must be lowercase and must not collide with a built-in provider; model IDs within one provider must be unique.
- Local models are registered with zero cost metadata and with the declared context window and maximum output tokens. If you omit them, conservative defaults are used, so declare the real allocation.

Using `hc settings` to add a local connection writes this file for you. Setup asks you to confirm that the server runs models locally without forwarding to a cloud service, and `hc doctor` checks what it can: for an Ollama server it reads the loaded allocation from `/api/ps` and warns when it differs from the declared context window. OpenAI-compatible requests do not set Ollama's `num_ctx`, so an allocation mismatch is a real risk to understand, not a number to tune by trial.

> **Caution:** a loopback address only proves where the request is sent. A local reverse proxy, a hosted gateway bound to localhost, or a desktop app that forwards requests can still send your data off the machine. Loopback alone is not proof of local inference, and local inference is not certified for every model or host. Verify with your server's own documentation and, if it matters, deny the server external network access.

A local model must also be able to run HermitCrab's tool-using loop: chat models only, with a compatible OpenAI-completions adapter. Image, embedding and classifier entries cannot run the assistant.

## What leaves the workspace

Local-first does not mean offline. These are the request types and what each one sends. [Privacy and security](../privacy-and-security.md) owns the consolidated data map.

| Request | What is sent | Where it goes |
| --- | --- | --- |
| Interactive turn | Conversation messages, the fixed guidance, profile projections, guidance and enabled skills, relevant memory snapshot, tool declarations, and tool results for calls in that turn. | The conversation's bound provider, if hosted consent covers it. |
| Background job batch | The settled user and assistant entries the batch references, relevant tool failures and corrections, and the job instruction. | The job's model — the pinned one, otherwise the effective chat model. |
| Scheduled action | The stored instruction or reminder body, plus results of read-only workspace tools it calls. | The scheduled action's pinned model. |
| Subagent | The delegated task text only; no workspace context or earlier messages. | The parent turn's authorized model. |
| Web search | The query string only. | Brave when `BRAVE_API_KEY` is set in the process running the turn, otherwise DuckDuckGo's HTML endpoint with Bing RSS fallback. |
| Page fetch or ingest | The URL and standard request headers. | That website. |
| File delivery | The requested Markdown file content. | The originating chat's channel (Telegram or Nostr). |
| MCP call | The tool name and arguments you or the assistant supplied. | The owner-configured local MCP service. |

No request includes your provider credential in its body, and tool arguments are not written to traces unless debug logging asks for them.

## Supported, available and experimental

| Configuration | Status |
| --- | --- |
| OpenRouter routes, including the flagship `deepseek/deepseek-v4.1-flash` and the smaller `thinkingmachines/inkling-2-mini` | Supported and documented for this release. Requires sign-in, an alias, hosted consent, and provider billing. |
| The direct `deepseek` provider route | Supported. Same steps: sign in, add an alias from `provider models deepseek`, grant consent. |
| Other providers and models present in the bundled catalog | Supported through Pi. End-to-end testing varies by model. Check `provider list`, `provider models`, `model test` and `doctor`; prefer a small synthetic first turn. |
| Local OpenAI-compatible loopback inference | Supported in code and offered by setup, but not certified on every host or model. Verify local inference yourself; see the caution above. |
| Multi-identity provider selections and hosted consent | Implemented; a partially verified configuration. Remote channels and the scheduler still run for the owner identity only. |

## Related

- [Command reference](../reference/commands.md) — `model`, `provider`, and `config` syntax.
- [Configuration reference](../reference/configuration.md) — `workspace.json` and `models.json` keys.
- [Choosing a model](../getting-started/choosing-a-model.md) — the first-run decision in plain language.
- [Configuration](configuration.md) — precedence, restarts and undo.
- [Memory and learning](memory-and-learning.md) — what Sleep sends and costs.
- [Integrations](integrations.md) — local MCP services, search egress and channel limits.
- [Privacy and security](../privacy-and-security.md) — the consolidated data map.
