# Developer runbook for the Pi port

Use the relevant section to exercise a disposable workspace. The [project README](../README.md) covers the released application.

## Runtime boundaries

- Pi Durable owns turns, transcripts, compaction, and recovery. Pi supplies models, tool primitives, and the terminal UI. HermitCrab owns authorization, workspaces, Markdown records, delivery, and operational backups.
- Derive capabilities from the authenticated identity and route. Treat external and retrieved content as untrusted. After retrieved content is read, memory saves, corrections and status changes must use the current user’s own words; otherwise the host refuses the write and the assistant asks for the exact change. Chat searches current unquoted phrases; explicit follow-ups can repeat the immediately preceding turn's successful query in the same conversation within five minutes. Reset, intervening input, expiry and revocation deny reuse. Fetch accepts current URLs or URLs from that turn's search. Quotes/fences grant no web permission. Research continues across usable sources; explain a refusal when it limits the result.
- Memories and preferences preserve provenance and suppression. Fresh workspaces enable extraction, reflection, and journal synthesis. Reflection can recover grounded facts, save a behavior lesson, and promote standing preferences to the profile.
- A reminder delivers stored text. A scheduled action performs read-only workspace work with its pinned model and sends the result to its originating chat. The gateway handles both. Inspect receipts before retrying an uncertain delivery.
- Document and MCP tools are scoped per identity. MCP uses allowlisted tools on literal loopback Streamable HTTP endpoints, configured in `system/hermitcrab-v2/<identity>/mcp.json`. Bash requires Linux Bubblewrap and `prlimit`, stages explicit inputs, and runs offline. File replacement and deletion require a single-use approval for the exact effect. Issue it with the `hc approve shell-effect` arguments returned by chat. Subagents use the parent's authorized model, receive only the delegated task, and run tool-free. Ask for background delegation to get the result on the originating route after the current turn; `hc reminder list` and `hc reminder receipts` show the work and outcome. The gateway runs one model job at a time.

## Knowledge vault and private state

Open `identities/<identity>/` as an Obsidian vault. It contains editable Markdown profiles, memories, records, reminders and journals—not runtime logs or audit files.

Private bookkeeping lives under `system/hermitcrab-v2/<identity>/`: onboarding state, snapshots, suppression/recovery metadata, imported history, background jobs, credentials and delivery receipts. Pi owns live transcripts and scheduled execution in `system/hermitcrab-v2/pi.sqlite`; identity table prefixes isolate access. The admin audit trail lives under `system/hermitcrab-v2/audit/`. These are application boundaries, not an OS sandbox.

Back up the whole workspace for recovery; copying only the vault does not preserve suppressed records, history or pending jobs. Native record archives retain their logical bundle paths while imports keep internal files outside the vault. This unreleased v2 layout replaces development fixtures directly; there is no owner-operated migration or compatibility reader for the previous on-disk layout.

## Install and open your first chat

Use Linux with Node 22.19.0+ and util-linux `flock`. From `v2/` in a checkout:

```sh
npm ci
npm run build
npm_config_prefix="$HOME/.local" npm link
export PATH="$HOME/.local/bin:$PATH"
hc setup
hc chat
```

`hc chat` starts the gateway automatically. No service installation is needed. The linked command uses this checkout. To make a standalone Linux distribution, run `npm pack`. It builds the CLI and bundles the installed production dependencies so the recipient needs no checkout or dependency downloads. Distribute it together with `install.sh`; install with `sh install.sh /absolute/path/hermitcrab-v2-0.1.0.tgz`, then run `~/.local/bin/hc setup` and `~/.local/bin/hc chat`. `HERMITCRAB_INSTALL_PREFIX` selects an alternative absolute prefix. For a remote archive, use `sh install.sh HTTPS_URL EXPECTED_SHA512` with the 128-character digest provided by the release. The installer uses `curl` and `sha512sum` to verify the downloaded archive before npm installs it. To publish the digest for an archive you built, run `sha512sum PACKAGE.tgz`. Public download hosting is not configured; no public one-line download URL is advertised. macOS and Windows gateway installation are unverified.

- **On this computer:** start a trusted local OpenAI-compatible server with a chat model already installed. Setup lists its models and asks you to confirm the server does not forward requests. For Ollama, use an offline daemon and a local model, not a cloud model. A loopback address alone does not prove local inference. Setup does not install models or change the server’s context allocation; `hc doctor` reports what it can verify.
- **Online:** choose an available provider, sign in if needed, then pick a model. Enter a number or type part of a provider or model name to search. Nothing is sent to the model during setup. Online use requires your explicit approval for that exact model to receive conversation and relevant workspace data, and may incur provider charges. Requests identify as HermitCrab using Pi’s native client identity: OpenRouter app attribution (the project URL and productivity/agent categories), NVIDIA/OpenCode attribution where supported, and a HermitCrab user agent. Codex requests also use the HermitCrab originator; login already supplies HermitCrab as the agent name. Provider-required fixed identities (for example Anthropic OAuth and Copilot) are preserved. A provider’s dashboard decides how or whether to display these fields.

Press Ctrl+C to cancel and run `hc setup` again. A completed sign-in is saved privately and can be reused; it does not grant access to conversation data. `hc doctor` checks configuration, consent and whether credentials are present, not whether the provider will accept a live request.

Run `hc settings` to choose another chat model, add a local or online connection, sign in, or assign models to memory jobs—even while the gateway runs. Chat selection can change the workspace default, explicitly override this identity, or return it to following the workspace default. Changing the workspace default preserves existing identity overrides. Existing conversations keep their bound model; use `/new` for the effective default.

Fresh workspaces enable distillation (extraction), reflection and journal synthesis using the effective chat model. With hosted chat, these jobs can send conversation evidence online too; setup discloses this before consent. Settings can pin each job to a named connection or turn it off. A pinned local job never falls back to a hosted model on failure; already admitted work keeps its model. Learning during chat still uses the chat model separately. `hc status` shows effective scope, job models and local/online destinations. The scriptable equivalent is `hc config set background.extraction NAME` (also `background.reflection` and `background.journal`); `--default` inherits and `--off` disables. No background default policy has changed.

Chat learns through `remember`: it stores one complete sentence from the current user message with provenance before the reply. There is no periodic after-reply model call. The separately configured extraction job still runs independently.

Reflection reviews a bounded slice of the latest eligible settled session: user messages, final replies, tool failures and corrections. It can save one behaviour lesson with the exact cited sentence and recover missed durable facts by selecting sentences the host copies verbatim. The latest relevant lesson appears in turn context as an assistant observation, not as the user's instruction. Use `hc list reflections`, `hc show ID` and `hc forget ID` to inspect or forget it. `hc tick` runs enabled jobs when the gateway is stopped; reflection reviews at most one batch per UTC day. Provider failure, timeout or invalid review output saves nothing. Reflection uses at most 2,048 output tokens and waits up to 90 seconds.

Reflection can also add a standing cross-topic preference to `USER.md` or an enduring voice preference to `IDENTITY.md`. It keeps the original sentence in memory and links the profile item to that record. Each file accepts at most one addition per review and six managed items within its prompt budget. A full profile or a section that needs manual review leaves the preference in memory. Run `hc profile review` to see learned items, their source records and the current revisions. Use `hc profile correct|reject|forget|restore TARGET ID REVISION` for the item, with the replacement text for `correct`. Rejected items are removed and their source memory is suppressed. Forgotten items can be restored.

Interactive turns use a core tool set and discover additional tools through `tool_search`. When a recalled memory informs an answer, the assistant can name it in a short “Memory used” note with its record ID. Use `hc show ID` to inspect that record. Naming an assistant is a separate, explicit user action: `assistant_name` verifies an exact sentence from the current request and reads the `IDENTITY.md` write back before reporting success. Legacy `/name NAME` (optionally `| STYLE`) still works.

Later platform work: add macOS and Windows installers after porting and verifying OS locking, local IPC, process lifecycle, private-file permissions and sandbox capabilities. Each platform must pass installed setup, chat, gateway restart, backup/restore and permission-denial checks on that actual OS. Linux is the only currently verified target; no cross-platform runtime shim or dependency is added now.

The default workspace is `~/.hermitcrab` with identity `owner`. Setup refuses to initialize a non-empty legacy workspace; it does not migrate or overwrite v1. For a disposable evaluation, use a fresh home for `hc`:

```sh
smoke_home=$(mktemp -d)
workspace="$smoke_home/.hermitcrab"
hc_bin=$(command -v hc)
hc() { HOME="$smoke_home" "$hc_bin" "$@"; }
hc setup
hc chat
```

Use the original provider and model IDs to resume older local sessions. Existing sessions keep their model; use `/new` for the current default or `/new NAME` for a specific model without deleting history.

The terminal client uses Pi message components and a fullscreen editor. Enter sends and Alt+Enter inserts a line. Verify Shift+Enter in COSMIC before advertising it. Exercise cancellation both before and after admission. `/exit` restores the previous terminal screen; the gateway stays up for reconnects and delivery. Use `hc help` for the command reference or `hc model add --help`, `hc provider login --help`, and `hc config set hosted --help` for specific workflows. Pass `--json` for scriptable output.

The workspace owner can tune an exact provider/model pair through its registered name. For example, run `hc model tune inkling reasoning-effort low` and `hc model tune inkling output-tokens 8192`. `hc model show inkling` shows the overrides. Use `--clear` in place of a value to restore that setting's default. Changes apply on the next interactive turn, including in an existing session. The output limit applies per model request, including requests after a tool call. It includes reasoning on routes that count it toward output. Learning and scheduled work keep their separate budgets.

An interactive turn gets 20 tool rounds by default. For coding or other long tasks, raise the workspace-wide ceiling with `hc config set interactive-max-turns 50`; `--clear` restores 20. The value applies to the next user-initiated request, including in reopened conversations, and `hc config show` reports the effective number. Scheduled actions and maintenance jobs keep their own budgets, and cancellation still ends a turn immediately.

Stop the gateway for direct workspace administration. An operational clone made with `hc backup create PATH` includes live Pi state, schedules, and credentials. Add `--encrypt` for a passphrase-protected archive. Restore with `backup restore PATH` into an empty workspace. Keep clones private. Use `archive export` for portable records and history.

## Connect a channel

For Nostr, run `hc setup --nostr` with the gateway stopped. Supply your own `npub` (or hex public key) and a trusted NIP-17 inbox relay. Setup provisions a stable assistant key, authorizes only your DMs, and prints the assistant's `npub` to message. Run `hc channels npub` to print the assistant's `npub` for copying into your Nostr client (`--json` returns `{ "npub": "npub1..." }`). This read-only command also works while the gateway runs and does not need the secret key or a relay connection. The assistant also receives this configured public address in the owner's chat context; it is the gateway account serving that owner, not a separate key per conversation. `hc channels status` shows its hex public key. The generated secret lives at `~/.hermitcrab-v2-nostr/<workspace-id>.key` (mode 0600), outside the workspace and its backups. Back it up separately if you want to preserve that Nostr identity when restoring to another host. Start the service under the same OS account/home, or set `HERMITCRAB_NOSTR_KEY_FILE` to the existing key's absolute path.

For Telegram, stop the gateway and run `hc setup --telegram`. Create a dedicated bot with Telegram’s verified **@BotFather**, enter your own numeric Telegram user ID (not your username), then paste the bot token at the hidden prompt. Use a trusted ID lookup to find your numeric ID. Setup authenticates the bot and binds only that explicitly entered account; it never claims the first person to message it. The token is stored in the owner identity’s private `auth.json`, so `hc chat` or `hc gateway start` can restart without exporting it again. `HERMITCRAB_TELEGRAM_TOKEN` still overrides the saved token. Do not use a bot with another poller or active webhook. Existing channel bindings are preserved; setup will not silently replace a configured bot or owner binding.

New Nostr setup offers Faro's public relay defaults (`relay.damus.io`, `nos.lol`, `relay.primal.net`, `relay.nostr.com`) alongside your inbox relay. Answer `no` to use only your relay. Existing configurations are preserved. External chat `/model` returns local selection help; use `hc settings` locally and `/new` remotely for the effective default. It does not switch a running conversation or grant remote administrative access.

Start with `hc chat` or `hc gateway start`, open your bot in Telegram, and send a private message. While your authorized turn runs, Telegram receives its native typing indicator (refreshed until the answer or failure). Unbound accounts get neither replies nor activity indicators. After restarting the gateway, send another DM and check `hc gateway receipts`. Test a second unbound account before trusting the route.

Nostr activity is wired as encrypted NIP-59 ephemeral gift wraps (`kind:21059`) carrying `Working...`, refreshed while working with a ten-second inner expiration. Only an online client subscribing to that kind can display it; ordinary NIP-17 clients may ignore it. Display integration is deferred. These events are not transcripts, receipts or offline catch-up; regular DMs stay `kind:1059`. Relays are required not to store ephemeral events, but this is not a promise about an untrusted relay’s behavior.

For manual setup, create a private `gateway.json` in the workspace. Use your own IDs and keep only the transports you intend to enable.

```json
{
  "telegram": { "botId": "123456789" },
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

- **Telegram.** Set `HERMITCRAB_TELEGRAM_TOKEN` in the service environment. Use the token's numeric prefix for `botId` and `account` and your numeric Telegram user ID for `sender` and `chat`. Stop any existing poller and remove its webhook before reusing a bot.
- **Nostr (manual).** Set `HERMITCRAB_NOSTR_KEY_FILE` to an existing secret key on an absolute path outside the workspace with owner-only mode 0600. The key must match the configured assistant public key. Use lowercase hex public keys in the bindings and trusted relays that support NIP-17 inbox delivery. Include a recipient inbox relay.

Run `hc serve` or use the optional [systemd user unit](deploy/hermitcrab-v2.service) for the default workspace and `~/.local` install prefix. Node must be on the user service manager's `PATH`. Check `hc channels status` and `hc reminder receipts`. Restart after changing transport settings or credentials. Telegram authenticates in the background so an outage cannot stop local chat, local reminders or Nostr. It retries network failures automatically; a bot identity mismatch remains unable to receive or send messages. `hc gateway status --json` and terminal `/status` show transport state. After correcting credentials, restart the gateway. Telegram DMs accept one PNG/JPEG picture (up to 5 MiB) or one UTF-8 text document — `.txt` sent as `text/plain` or `.md` as `text/markdown`, up to 32 KiB. Only explicitly bound senders can trigger a download. Pictures require the conversation’s bound model to advertise native image input; otherwise the bot explains how to select a capable model without downloading the picture. Corrupt files and files exceeding these limits never reach the model. Albums, PDF, voice and other formats remain unsupported.

Accepted content is retained in private Pi Durable conversation history and operational backups until explicitly removed, not in a separate media cache. Pi decodes pictures and may orient, resize or re-encode them to the model’s native limits before storing them. Text is decoded strictly as UTF-8. The original chat and bound model are reauthorized at download, replay and provider egress. Online models receive the content under existing hosted consent; local models use the approved loopback connection. Read/analyze is the default: uploads do not automatically create knowledge records. An explicit keep/save/ingest request, in the caption or a later turn in that conversation, saves the latest upload as editable Markdown in this identity’s `knowledge/` store. Text is preserved verbatim; pictures save a model-written transcription/description, not the image binary. Repeated keeps preserve the existing record. File conversations allow scoped read-only lookup, explicit retention and requested Markdown delivery; general actions and automatic journal/extraction remain disabled. Send `/new` for normal tools. Explicitly retained records follow ordinary knowledge access and model-consent rules. General transcript search and portable history export omit turns from the first attachment onward so neither file content nor later paraphrases can be forwarded to another model. Earlier text and saved-memory evidence remain available; operational backups retain the complete native history. On request, Telegram can send a Markdown attachment from the identity’s ordinary workspace files or a knowledge record, including files created weeks earlier. The limit is 256 KiB of UTF-8 Markdown. Delivery is bound to the requesting authorized DM, with identity, resource and route checks before network egress. Private operational state, other identities, unsafe links and arbitrary host paths are excluded; protected records use their dedicated tools rather than raw workspace-file access. `hc gateway receipts` includes attachment outcomes; uncertain sends are not retried automatically. No live Telegram-client file smoke has been certified yet.

## Release scenarios

These are acceptance scenarios. Use synthetic content and check actual records and receipts. Live hosted models, OAuth and external channels require scoped authorization. The commands below are developer controls. Separately prove the ordinary user can complete setup, use a channel and manage their knowledge through conversation.

1. **Terminal setup and first reply.** Use the disposable `hc` function above. For release acceptance on this host, select **Online** and use a hosted model, route and budget approved for this run. For an optional offline inference check, start Ollama with an installed tool-capable local model and deny external network access to the daemon. Select **On this computer** and connect to the running loopback endpoint (`http://127.0.0.1:11434/v1`). In chat, confirm a clean fullscreen screen, ask `Reply with exactly SMOKE-OK`, then check that `/exit` restores the terminal and `hc gateway status` still reports running.
2. **Capture and continuity.** Paste three separate tasks: `Draft the Linden brief`, `Book the synthetic demo`, and `Review the Linden budget`. Ask the assistant to save them as open tasks and remember the preference `I prefer short agenda bullets`. Check `hc list tasks`, `hc list facts`, and `hc session search Linden`. Exit, stop and restart the gateway, then use `/new` and ask what remains for Linden and how to format an agenda. Check that it recalls the saved state rather than making up an answer. With the gateway stopped, use `hc show ID` for the fact's current revision, `hc correct ID REVISION 'I prefer numbered agenda bullets'`, then `hc forget ID` and `hc restore ID`; check recall after each operation.
3. **Research.** In chat ask for a web search for `IANA example domains` and ingest `https://www.iana.org/help/example-domains`. Check the citation and `hc store knowledge list`. Ask it to fetch `http://127.0.0.1/` and confirm the private address is refused. Do not send real workspace text to external services.
4. **Delivery after restart.** Ask for a one-time reminder about five minutes ahead. Supply `TUNE THE LINDEN CLOCK.` in a single fenced `text` block and ask to use it verbatim; HermitCrab can then copy the body directly from your message. Separately ask the assistant to _read the current open tasks at that time and send a report_, not just notify you to check. Run `hc reminder list`; verify the stored reminder body and that the second item has `scheduled_action`. Exit, stop and restart before the due time, and reconnect with `hc chat`. Confirm the exact reminder body and the actual task report arrive once; check `hc reminder receipts`. Restart again to check there is no duplicate. Try Esc during a slow turn and check the next turn works without resubmitting the cancelled action.
5. **Contacts and delegation.** Ask the assistant to create a synthetic contact with a role, timezone and alias; make it primary, log an interaction, find it by its alias, and list the interaction. Ask for a private follow-up reminder about that contact and verify its `person_id` in `hc reminder list`. Ask it to delegate a self-contained question in the background; verify the acknowledgement, then the separate report. Neither workflow should contact the person.
6. **OAuth-backed hosted turn.** Stop the gateway. Run `hc provider login PROVIDER --oauth`, `hc provider models PROVIDER`, `hc model add smoke-hosted PROVIDER MODEL --default`, then explicitly authorize the exact pair with `hc config set hosted PROVIDER/MODEL`. Check `hc doctor`; start chat and use `/new smoke-hosted` to avoid the old session’s bound model. Send only synthetic content, starting with the exact reply check above. This step uses your own provider credentials and quota. To inspect cache reporting, stop the gateway and run `hc turn PROVIDER MODEL cache-check-1 'Reply exactly CACHE-ONE.'` and `hc turn PROVIDER MODEL cache-check-2 'Reply exactly CACHE-TWO.'` in the disposable workspace. Compare the model's cumulative `usage.models` counters between the two outputs; `cacheRead` and `cacheWrite` are separate from uncached `input`. Short prompts and some provider routes may not produce reported hits. OpenRouter replies default to at most 2,048 output tokens (or the model's lower ceiling); the catalog's maximum is not used as a reply budget. To turn hosted access off again, run `hc config set hosted off`.
7. **Telegram.** Use a dedicated test bot, not a production bot. Stop the gateway, run `hc setup --telegram`, enter your numeric user ID and hidden BotFather token, then run `hc gateway start`. Send a DM from the bound account, check its typing indicator and answer, schedule a reminder there, restart, then verify the exact DM reply, reminder and receipts. The saved token should work without an environment variable. A second unbound Telegram account should get neither a reply nor a typing indicator. Check `hc gateway receipts`; do not paste the bot token in chat or records.
8. **Nostr.** With the gateway stopped, run `hc setup --nostr` and enter your disposable public key and trusted NIP-17 inbox relay. Start the gateway. From a NIP-17 client, send a DM to the printed assistant `npub`; stop and send another DM while offline, then restart and verify catch-up without duplicate replies. Optionally send from an unbound disposable key and check it gets no reply. Check `hc gateway receipts`. Local relay verification does not establish interoperability with your real relay or client.
9. **Backup and finish.** Stop the gateway. Use `hc backup create "$smoke_home/clone.tar"`, set `restore_dir=$(mktemp -d)`, then run `hc --workspace "$restore_dir" backup restore "$smoke_home/clone.tar"`. Verify records and schedules with `hc --workspace "$restore_dir"` before starting any restored gateway. Do not run two copies against the same bot, Nostr account or pending deliveries. Stop any test gateway and remove the disposable home only when you no longer need the evidence.

## Dependency baseline

V2 pins the Pi family, including Durable, to 1.8.0. Pi AI now retries OpenRouter upstream stream failures and narrows retries for empty stop responses to `MALFORMED_RESPONSE`. Pi Durable updates conversation observation and SQLite storage. See the [Pi AI changelog](https://github.com/earendil-works/pi/blob/v1.8.0/packages/ai/CHANGELOG.md), [Durable changelog](https://github.com/earendil-works/pi/blob/v1.8.0/packages/durable/CHANGELOG.md) and [coding-agent changelog](https://github.com/earendil-works/pi/blob/v1.8.0/packages/coding-agent/CHANGELOG.md).

Pi Durable 1.8.0 upgrades an existing SQLite database to schema 3 when opened. To roll back a workspace to Pi 1.7.0, restore a backup taken before the upgrade. Create one with `hc backup create PATH` on the old build before opening an existing workspace. The dependency checks use disposable synthetic workspaces. Live providers, channel clients and terminal visuals require separate checks. Node 22.19.0 or newer is required.

## Recover an interrupted turn or manage memory

The gateway resumes an accepted terminal turn after a crash using its original
Pi submission. The terminal points to the original session when the reply is
ready or recovery stops for review. In channel chat, confirmed unsent replies
may retry after a shutdown before send or a Telegram rate limit. If a reply
may already have been delivered, the next reply tells you about the uncertainty.

Use `hc forget ID` to hide a record from recall and learning, or `hc restore ID`
to recover it. The local owner can run either command while the gateway runs.
Use `hc profile review` to inspect sourced profile entries. In chat, ask for
the original wording of an earlier answer to read the stored transcript.

Web search can shorten and reorder terms directly from your message. If the
assistant needs a detail you didn't include, it shows the query so you can
approve it by including the exact query in your reply.

## Debugging

Set `HERMITCRAB_DEBUG=1` on the process that runs the turn. Use
`HERMITCRAB_DEBUG=1 hc serve` to trace CLI, Telegram, and Nostr through the
gateway. For a standalone CLI turn, set the same variable on that command.
Restart the gateway without the variable to turn tracing off.

Read `system/hermitcrab-v2/audit/audit.jsonl` inside the workspace. In debug
mode, `turn.result`, `tool.result`, and `channel.*` identify the build and
carry transcript entry IDs when available. External sends report the gateway
attempt count, duration and a fixed failure cause, plus Telegram's HTTP status
when available. Gateway warnings have timestamps and a run ID. Traces exclude
message bodies, raw tool arguments and credentials. Authorized web-search
phrases are recorded as web egress evidence in either mode.

## Verify changes

For a code change, run these from `v2/` after the last edit. Use at most two test-file workers on this host; `npm test` uses the same cap. Reduce to `--test-concurrency=1` if the machine is under memory pressure. Gateway tests need local sockets. Shell tests need Bubblewrap and `prlimit`. The offline installer test also uses Bubblewrap to deny external network access with an empty npm cache; packaging has its own measured 180-second deadline, and failures identify the step and subprocess error.

```sh
npm run typecheck && npm run build && node --disable-warning=ExperimentalWarning --test --test-concurrency=2 test/*.test.mjs && npm run format:check && git diff --check
```
