# Choosing a model

HermitCrab needs a language model to think and write replies, but the model is not HermitCrab. This page explains the difference, how to pick a first model, what an API key is, what consent means, and how to change models later without losing your workspace.

## What a language model is

A language model is a program trained on large amounts of text to predict a useful continuation. Modern chat models can answer questions, summarise, plan, write code and call tools when the surrounding application offers them. The model itself has no access to your disk, your calendar or your memory; it only sees what HermitCrab sends in a request.

That is why HermitCrab exists. HermitCrab keeps your workspace, memory, reminders and channel bindings, decides which information is relevant, gives the model tools for saving and recalling facts, and records what happened. The model supplies language and reasoning; HermitCrab supplies continuity, access control and storage.

## HermitCrab and your model provider

| | HermitCrab | A model provider |
| --- | --- | --- |
| What it is | The local application on your computer | A company or server that runs a model |
| What it keeps | Workspace, Markdown memory, transcripts, credentials, delivery receipts | Whatever its own terms and logs allow |
| What you pay | Nothing to install or keep a workspace | Possibly per token, request, subscription or free allowance |
| What it decides | Which data may be sent, to which approved model | Model quality, limits, price and retention |

You can use HermitCrab without a HermitCrab account. A provider account or API key is only needed when you choose hosted inference.

## Local or hosted inference

### Hosted inference

Hosted inference means the model runs on a provider's servers. HermitCrab sends the request over the network and receives the answer. This is the supported release configuration, and setup guides you through choosing a provider, signing in and approving one exact model.

Hosted use has two consequences:

- Conversation text and relevant workspace context leave your computer for that provider.
- The provider may charge you for the request.

Both are covered by the consent step described below.

### Local inference

Local inference means a model server on the same computer, or on a machine you control, answers the request. HermitCrab supports OpenAI-compatible servers over an HTTP(S) loopback address. In setup, choose **On this computer**, accept the suggested address or enter your own loopback URL, confirm that the server does not forward requests to a cloud service, and pick one of the models it lists.

**Choosing On this computer does not install a model.** You must already have a local model server installed and running with a chat model; HermitCrab only connects to it and lists the models the server reports.

Local inference is supported in code but is not certified on this platform. Setup warns about this and `hc doctor` reports what it can verify. Two cautions matter:

- A loopback address alone does not prove local inference. A local proxy can forward requests to a hosted service.
- HermitCrab does not install models or change your server's context allocation. Install and run the model in your own local server first.

Fully offline inference is not certified. Treat it as a configuration to test yourself, not as a promise in this release.

## What an API key is

An API key is a secret string that identifies your account to a model provider and authorises requests, which the provider may bill to you. Some providers also offer an account sign-in (OAuth) instead of an API key; `hc provider list` shows which methods a provider advertises.

HermitCrab never asks you to paste a key into a conversation with the assistant. A key is entered only at a hidden terminal prompt, through an environment variable, or on one line of standard input.

### Recommended online path: OpenRouter

The supported release configuration uses OpenRouter. Follow this path if you want a hosted model and do not already have a provider.

1. Create an OpenRouter account at `https://openrouter.ai`.
2. Add credits at `https://openrouter.ai/settings/credits`. OpenRouter deducts the cost of each request from that balance.
3. Create an API key at `https://openrouter.ai/keys`.
4. Copy the key once and store it in a password manager. An OpenRouter API key begins with `sk-or-v1-` followed by 64 lowercase hexadecimal characters, 73 characters in total. Do not add spaces or quotes.
5. Enter it at the hidden prompt:

   ```sh
   hc provider login openrouter --api-key
   ```

   In `hc setup` or `hc settings`, choose **Online → OpenRouter → Enter a provider API key** instead.
6. What success looks like. The command prints:

   ```text
   openrouter: signed in with api_key. Credentials are stored locally for this identity.
   ```

   In the wizard, the corresponding line is "Sign-in saved locally. If you cancel, setup can reuse it next time." Then `hc doctor` should report `ok provider-auth` with a detail that OpenRouter auth is present, and, after you choose the model and consent, `ok hosted-consent`.
7. Choose the model. In setup, pick `deepseek/deepseek-v4.1-flash` when the list appears; setup records consent. To add it later:

   ```sh
   hc model add crab openrouter deepseek/deepseek-v4.1-flash --default
   hc config set hosted openrouter/deepseek/deepseek-v4.1-flash
   ```

   The second command is the consent step; `hc doctor` confirms it.

You can sign in or out while the gateway is running; the new credential is used for later requests. Restart the gateway afterwards if you want the change to take effect predictably.

If the key is rejected, check that it is an OpenRouter key (`sk-or-v1-...`), that it has not expired, and that it was copied without whitespace. The provider's dashboard is the authority for key status and credit balance.

### Where credentials are entered

| Situation | What to run |
| --- | --- |
| First setup, online path | `hc setup`, then **Online → OpenRouter**; choose **Enter a provider API key** and paste the key at the hidden prompt. |
| Change or add a connection later | `hc settings`, then **Sign in to a provider**. |
| Interactive terminal sign-in | `hc provider login openrouter` (OAuth is used by default when the provider offers it). |
| API key at a terminal | `hc provider login openrouter --api-key` |
| Headless or scripted | `HERMITCRAB_OPENROUTER_API_KEY=... hc provider login openrouter --api-key`, or pipe one key line on standard input. |
| Remove a stored credential | `hc provider logout openrouter` |

The environment variable name is `HERMITCRAB_<PROVIDER>_API_KEY`, with the provider id uppercased and every non-alphanumeric character replaced by an underscore. For example, `openrouter` becomes `HERMITCRAB_OPENROUTER_API_KEY` and `github-copilot` becomes `HERMITCRAB_GITHUB_COPILOT_API_KEY`.

A successful `provider login` stores the credential privately in `system/hermitcrab/<identity>/auth.json` with owner-only permissions. The file is included in operational backups, so protect backups too. It is not part of the editable Markdown vault. Signing in only stores a credential; it does not select a model and does not grant permission to send conversation data.

## What consent means

Selecting a hosted model in setup shows this warning before the model can receive anything:

```text
<provider>/<model> runs online and may charge for usage.
Conversation data and relevant workspace context would leave this computer.
Learning during chat uses the chat model separately from Sleep.
Sleep is configured separately and stays off until you select its model; hosted Sleep asks separately before sending combined chat, tool failures and relevant notes.
```

Then it presents `Allow this model to receive that data?` with numbered choices `1. Yes` and `2. No`. Choosing `2`, pressing Enter for the default, or entering anything else leaves no model selected. Choosing `1` records consent for that exact provider and model, which you can inspect with `hc config show` and revoke with:

```sh
hc config set hosted off
```

With consent in place, a hosted model can receive:

- the messages in the current conversation;
- relevant profile and memory text that HermitCrab decides to include;
- results of tools the assistant uses, such as a web search result or a reminder it created;
- an image or text document you deliberately send to a channel, if the model supports it and the channel accepted it.

It does not receive your whole workspace by default, your credentials, or other identities' files. Sleep is off by default; if you select a hosted model for it, setup and `hc settings` disclose the combined chat, tool failures and relevant notes and ask for separate consent. `hc settings` can pin Sleep to another model or turn it off. Web search sends queries to the search provider, and fetching a URL contacts that site. Telegram and Nostr also involve their own services. The consolidated account is in [Privacy and security](../privacy-and-security.md).

Changing to another hosted model needs consent for that model too. Consent is per provider and model, not a blanket "online" switch. A pinned local Sleep model never falls back to a hosted model on failure; an admitted Sleep request keeps its model until it finishes or is refused.

## Cost basics

HermitCrab does not set model prices, and this documentation deliberately avoids hard-coded rates because providers change them. What you should understand:

- Providers commonly bill by tokens: input text, output text, and sometimes reasoning tokens or cached reads.
- A longer conversation, a larger attached document or a higher reasoning effort usually means a larger request.
- Some providers offer free credits, free routes or a subscription; do not assume a route is free because the model name looks small.
- Provider dashboards show the authoritative price, usage and limits. Check them before a long session.
- HermitCrab does not keep an aggregate spend or token report; your provider's own dashboard is the authority for usage and charges. The terminal status line may show tokens the provider reports for the current conversation, but it is not a bill.
- To stop hosted spending, revoke consent and remove the credential: `hc config set hosted off` and `hc provider logout <provider>`. Reminders, local chat history and memory continue to work without a hosted model, though replies need a model.

The smaller model is usually the cheaper option, but only the provider's current rates decide that. Check before relying on it.

## Choosing your first model

The published release configuration is OpenRouter with two models:

| Choice | Model | When it makes sense |
| --- | --- | --- |
| Flagship | `openrouter/deepseek/deepseek-v4.1-flash` | The default recommendation for a first setup: the stronger model for reasoning, longer tasks and tool use. |
| Smaller | `openrouter/thinkingmachines/inkling-2-mini` | When you want a smaller model for lighter work, or as a named model for Sleep. |

Both are registered as named models in HermitCrab, for example:

```sh
hc model add crab openrouter deepseek/deepseek-v4.1-flash --default
hc model add small openrouter thinkingmachines/inkling-2-mini
```

The current catalog, including context and output limits, is visible without a model request:

```sh
hc provider models openrouter
```

That command prints columns for the model id, display name, context window and maximum output tokens. The catalog is bundled with the program and can change between releases; use the exact ids it lists rather than copying ids from an old article.

### What to compare

| Criterion | Why it matters | Where to see it |
| --- | --- | --- |
| Tool support | Memory, reminders, lists and search are tools. A chat model that cannot call tools will not use them reliably. | Choose from the provider's chat models; setup lists chat models only and does not certify tool quality. |
| Context window | How much conversation, memory and document text can be considered in one request. | `hc provider models <provider>`, `context` column. |
| Output limit | How long a single answer can be before it is cut off as incomplete. | `hc provider models <provider>`, `maxTokens` column. |
| Supported release models | DeepSeek V4.1 Flash and Inkling 2 Mini are marked `supported` in the catalog, model list and setup search; the rest of the catalog stays configurable and searchable. | `hc provider models openrouter`, `hc model list`. |
| Reasoning effort | Some models trade speed and cost for deeper reasoning. | `hc model tune <name> reasoning-effort VALUE` with VALUE off, low, high or max |
| Cost and rate limits | A long task on a large model can cost more and hit limits sooner. | The provider's dashboard. |
| Language quality | Models differ in style and non-English quality. | Your own short trials. |

Reasoning effort is optional. The supported values are `off`, `low`, `high` and `max`; `--clear` restores the model or provider default. Higher effort can help a hard problem and can increase latency and cost. Not every model or route supports reasoning control.

A simple starting rule: use the flagship for the first week. If you find yourself mostly asking for short answers and drafts, add the smaller model as a second name and move a new conversation to it with `/new small`. Do not switch models merely to avoid learning the difference between memory and model; the model is not where your memory lives.

## Support status

| Status | What it means in practice |
| --- | --- |
| Supported and verified | Hosted inference through OpenRouter with the two models above. Setup, consent, doctor, terminal chat and channel use follow the documented flow. |
| Available but unverified | Other providers and models in the upstream catalog; OAuth-based sign-in variants; local OpenAI-compatible loopback servers. They can be configured, but their tool behaviour, quality and limits have not been certified here. Local inference is supported in code but not certified on this platform. |
| Not supported or not certified | macOS and Windows installations; Docker installations; fully offline certification; any provider or model not offered by the setup catalog. A model without tool support is not suitable for everyday HermitCrab use. |

If a provider or model is not in the catalog, HermitCrab refuses to add it. Use `hc provider models <provider>` to see exact ids.

## Changing models later

You do not reinstall to change models. Sign in, add a named model, decide which conversations should use it, then start a new conversation.

```sh
hc settings                       # guided menu: chat model, connection, Sleep, sign-in, time zone
hc provider login openrouter --api-key
hc model add small openrouter thinkingmachines/inkling-2-mini
hc model set-default small        # workspace default for new conversations
hc users model owner crab         # explicit override for this identity
hc users model owner --clear      # return this identity to the workspace default
```

`hc model set-default` affects new conversations only. An identity override wins over the workspace default, and changing the workspace default preserves existing identity overrides. Existing conversations keep the model they started with; use `/new` for the effective default, or `/new NAME` for a specific named model without deleting history.

In a chat, `/model` lists the named models and marks the active one. In terminal chat it also switches the current conversation to a fresh conversation with another model. On Telegram or Nostr, `/model` shows the same list; use `/model NAME` to move that chat to a fresh conversation with the named model, keeping earlier history saved.

### Inspect the effective settings

| Command | What it shows |
| --- | --- |
| `hc status` | The effective model and whether it comes from the identity or the workspace default, memory job models, session count and gateway state. |
| `hc config show` | The resolved JSON configuration: named models, workspace default, identity model, hosted consent, time zone. |
| `hc model list` | A table of named models with provider, exact model id, default and selected flags. |
| `hc model show NAME` | One named model with its reasoning-effort and output-token overrides. |
| `hc doctor` | Whether a model is selected, credentials are present, and consent covers that model, without a live request. |
| `hc model test NAME` | Configuration and credential presence for a named model; it does not send a model request. |

Example status line after a successful setup:

```text
Model      openrouter deepseek/deepseek-v4.1-flash (crab) [workspace default]
```

If the line says `[none]`, no model is selected yet. If `hc doctor` reports `provider-auth: openrouter credentials missing`, run `hc provider login openrouter` or set the environment variable described above.

## When a provider is unavailable

A model outage or a rejected credential produces an unanswered turn rather than a fabricated answer. In terminal chat you see an error and the turn ends; on Telegram or Nostr you receive a message such as:

```text
Turn unanswered (model_error). For a private report, run: hc session failure <submission>
```

The report identifies the model and states that no answer was completed; tool effects already recorded remain. Check the model connection and provider sign-in before starting a new turn. HermitCrab does not silently retry an unanswered model turn, because retrying can duplicate actions. Local reminders and local history continue while the gateway runs; a Telegram authentication outage is backgrounded so it cannot stop local chat, local reminders or Nostr. See [Troubleshooting](../troubleshooting.md) for symptoms and safe checks.

## Related

- [Advanced models and providers](../advanced/models-and-providers.md): aliases, tuning, background models, provider details and limits.
- [Privacy and security](../privacy-and-security.md): exactly what leaves the machine and what stays.
- [Configuration](../advanced/configuration.md): precedence and safe changes.
- [Installation](installation.md): finish setup and open the first conversation.
