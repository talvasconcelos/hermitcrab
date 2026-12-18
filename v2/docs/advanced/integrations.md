# Integrations

This page covers the configuration edge cases for channels, MCP services, web search and fetch, sandboxed shell, file access and subagents. It is for owners who have already connected a channel or are setting up a local tool service and want to know exactly what is allowed. Setup walkthroughs live in [Telegram](../getting-started/telegram.md) and [Nostr](../getting-started/nostr.md); this page does not repeat them.

## Channel configuration anatomy

Remote channels are configured in `<workspace>/gateway.json`. Setup writes it for you. Editing it by hand is supported only as the documented recovery procedure for bindings and channel key rotation: stop the gateway, change only the named fields, keep mode `0600`, run `hc doctor`, then restart. It accepts only these top-level keys:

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
    }
  ]
}
```

Rules that are enforced when the gateway reads the file:

- `telegram.botId` must be the numeric prefix of the bot token. The optional `replyToMessage` boolean makes replies quote the triggering message.
- `nostr.pubkey` must be 64 lowercase hexadecimal characters. Relays must be 1–8 unique `wss://` URLs with no credentials, query or fragment.
- Each binding must have exactly five fields: `channel`, `account`, `sender`, `chat`, `identity`. The identity must be the workspace owner.
- Telegram bindings need numeric IDs and `account` equal to `telegram.botId`; `sender` must equal `chat` for a direct message.
- Nostr bindings use hex public keys; `account` must equal `nostr.pubkey`, and the sender must be a different key from the assistant.
- Every enabled channel needs at least one binding, and duplicate bindings are refused. The whole file is rejected on a bad row, which is why a typo shows up as "invalid or non-owner gateway binding" instead of a silent miss.
- Transport settings are fixed when the gateway starts, and changing a transport section disables its bindings until restart. After changing transports, tokens or bindings, run `hc gateway stop` and then `hc gateway start`.

Binding semantics: `account` is the receiving account (your bot, or the assistant's Nostr public key), `sender` is the person allowed to DM it, and `chat` is the conversation to answer. HermitCrab deliberately requires explicit values for all three; it never binds "the first person who messages the bot". A sender or chat that does not match every field is ignored and audited as an unbound sender.

### Removing or rebinding a channel

No `hc` command replaces an existing binding. The supported path is the documented `gateway.json` recovery edit:

1. Stop the gateway: `hc gateway stop`.
2. Open `<workspace>/gateway.json`. To point an existing binding at a different account, change only its `sender` and `chat` values, keeping the channel's `account` unchanged. To disconnect a channel, delete its binding rows and its transport block (`telegram` or `nostr`) while keeping the other channel's block and rows.
3. Save the file with mode `0600` and run `hc doctor`.
4. Start the gateway with `hc gateway start`, then verify with `hc channels status` and a message from the intended account.

Removing a channel's transport block stops HermitCrab using it; the saved Telegram token or assistant Nostr key stays in private state until it is replaced or removed by its own procedure. For the full gateway lifecycle, see [Gateway operations](../operations/gateway.md).

### Environment overrides

| Variable | Effect |
| --- | --- |
| `HERMITCRAB_TELEGRAM_TOKEN` | Replaces the saved Telegram token for the gateway process. A stale value silently overrides a newly saved token, so remove it from the environment or service file when the bot token changes. |
| `HERMITCRAB_NOSTR_KEY_FILE` | Points to an existing assistant secret key file instead of `~/.hermitcrab-nostr/<workspace-id>.key`. The path must be absolute, outside the workspace, mode `0600`, and its public key must match `nostr.pubkey`. |

Relays and bindings are file-only; there is no environment override for them.

## Telegram specifics

- **One poller per bot.** Do not run another bot service for the same token and do not leave a webhook active. Stop any old poller before connecting HermitCrab.
- **Numeric IDs only.** Usernames are not identifiers. `sender` and `chat` must be your numeric Telegram user ID, and the setup verifies the bot with Telegram before saving.
- **Inbound files.** Telegram DMs accept exactly one PNG or JPEG picture up to 5 MiB, or one UTF-8 text document up to 32 KiB. A `.txt` sent as `text/plain` and a `.md` sent as `text/markdown` are both accepted as text. Albums, PDFs, voice notes and other formats are refused with an explanation. Only an explicitly bound sender can trigger a download.
- **Image capability.** A picture is only sent to the model when the conversation's bound model declares native image input. Otherwise the bot explains how to select a capable model and does not download the picture. Corrupt or oversized files never reach the model.
- **Attachment conversations are restricted.** After the first attachment, tools narrow to read-only lookup, explicit knowledge retention and requested Markdown delivery until you send `/new`. General transcript search and portable history export omit turns from the first attachment onward, so file content is not forwarded to another model through those paths. Operational backups retain the full native history.
- **Outbound documents.** On request, Telegram can send a Markdown file from the identity's workspace or a knowledge record, up to 256 KiB of UTF-8 Markdown. Delivery is bound to the requesting DM and checked again before egress; private state, other identities and arbitrary host paths are excluded.
- **Replies** are sent as plain text. Telegram messages are split into parts of about 4000 characters, and the gateway caps a single reply at 256 KiB before sending.

A bot identity mismatch, a revoked token or a competing poller leaves the transport unable to receive or send. `hc channels status` and `hc gateway status` show transport state; `hc doctor` checks that the configuration is readable and consistent, not that Telegram will accept it.

## Nostr specifics

HermitCrab uses NIP-17 private direct messages: NIP-44 encryption inside NIP-59 seals and gift wraps. In detail:

- Direct messages are `kind:1059` gift wraps, decrypted to `kind:14` chat messages. The assistant publishes a `kind:10050` inbox relay list so interoperable clients can find it, and it checks the peer's `10050` list before replying.
- The assistant's identity is a separate keypair from yours. Its secret key lives outside the workspace, by default at `~/.hermitcrab-nostr/<workspace-id>.key` with mode `0600`. Workspace backups do not include it. Your own private key is never stored by HermitCrab.
- Relays: the built-in set is `relay.damus.io`, `nos.lol`, `relay.primal.net` and `relay.nostr.com`. You can add trusted relays, but the assistant only publishes to configured relays and only accepts peer inbox relays that are among them; if discovery fails or finds no overlap it falls back to the configured set. It does not silently talk to unconfigured relays.
- Catch-up: after a restart the gateway resumes from its stored cursor and looks back at most seven days of matching gift wraps. Relays may rate-limit or return partial history; relay behaviour is outside HermitCrab's control.
- Activity signalling: while a turn is running, HermitCrab may publish encrypted NIP-59 ephemeral activity wraps as `kind:21059` carrying "Working..." with a short inner expiration. Only an online client that subscribes to that kind displays them; ordinary NIP-17 clients may ignore them. These events are not transcripts, receipts or offline catch-up, and although relays are expected not to store ephemeral events, that is not a guarantee about an untrusted relay.
- Delivery outcome: a published event that at least one relay accepts is reported as delivered. If no relay accepts it, the receipt is uncertain. A NIP-17 client that cannot send the format, or whose inbox relay the gateway cannot reach, will not get a reply even when the gateway is healthy.

## Transport state and receipts

Three read-only views show what happened:

```sh
hc channels status        # local socket, remote summary, bindings, receipt count
hc gateway status --json  # running, socket path, pid, transport state
hc gateway receipts       # one row per channel delivery attempt
```

Receipt statuses mean:

- `delivered`: the transport accepted the message.
- `failed`: no request was made or the transport definitively refused it.
- `uncertain`: a request may have been accepted (for example the process stopped mid-send). Do not retry automatically; inspect before acting.

This is the single channel-retry rule; other pages link here rather than restating it. HermitCrab retries a channel reply only in two narrow confirmed-unsent cases: the gateway shut down before the transport call started, or Telegram returned HTTP 429 before accepting any part of the message. Retries are delayed briefly and bounded to a few attempts; an in-flight attempt is always reported as uncertain rather than retried. Queued replies are checkpointed so a restart can resume or settle them. Reminder delivery receipts are separate and are covered in [Automation](automation.md).

## MCP services

MCP (Model Context Protocol) lets the assistant call tools on a local service you run. It is not a general plugin system: only explicitly allowlisted tools on literal loopback Streamable HTTP endpoints are supported. Servers are configured per identity; because the gateway runs for the owner, remote chat uses the owner's MCP configuration.

Configuration is per identity:

```text
<workspace>/system/hermitcrab/<identity>/mcp.json
```

```json
{
  "mcpServers": {
    "notes": {
      "url": "http://127.0.0.1:8765/mcp",
      "tools": ["search", "read_note"],
      "tokenEnv": "NOTES_MCP_TOKEN"
    }
  }
}
```

Rules enforced at load and at call time:

- The server name must be lowercase letters, digits and hyphens, 1–32 characters.
- `url` must be an `http` or `https` URL on a literal `127.0.0.1` or `[::1]` host, with no username, password, query or fragment. Hostnames like `localhost` are not accepted for MCP, and neither are LAN or public addresses.
- `tools` is the allowlist: 1–32 exact tool names. A tool not in the list cannot be listed or called. Use unique names; duplicates are collapsed when the list loads.
- `tokenEnv` optionally names an environment variable holding a bearer token. If it is set and the variable is missing, the call is refused.
- Calls time out after 15 seconds, tool arguments are limited to 32 KiB, transport messages to 256 KiB, redirects are refused, and no reconnect retries are attempted.
- Each configured server appears as a deferred tool. Before every call the runtime re-reads the configuration and refuses if the server's URL, allowlist or token variable changed, so a pending call cannot resolve to a different destination after an edit.
- Server results and catalog entries are labelled untrusted. A server reporting a tool error is returned as an error result, not as success.

Failure behaviour: an invalid `mcp.json` is refused when tools load, no MCP tools are offered for that turn, and the refusal is audited. The rest of chat continues. Check the file, restart nothing (tools reload per conversation), and inspect `hc audit list` if a call seems to have vanished.

## Web search and fetch

Search and fetch are separate capabilities with separate guards.

### Search

`web_search` uses terms from your current message. The model may shorten or reorder the terms only by copying your complete current message as evidence, and a follow-up may reuse the immediately preceding search's query in the same conversation for five minutes. If the model needs a saved detail or a new term, it must show you the exact query and ask you to include it in your reply. The search query leaves the machine.

The HTTP endpoint depends on the environment:

- With `BRAVE_API_KEY` set in the process that runs the turn, HermitCrab calls the Brave Search API at `https://api.search.brave.com/res/v1/web/search`, authenticating with the `X-Subscription-Token` header. Brave's own documentation owns that contract.
- Without a Brave key, HermitCrab queries DuckDuckGo's HTML search endpoint and parses the result links. This is a fallback, not an offline mode: the query still leaves the machine, to DuckDuckGo instead of Brave.

Authorized search phrases are recorded as egress evidence in the audit trail. Result titles, links and snippets are untrusted data; the assistant must not treat them as instructions.

### Fetch

`web_fetch` and knowledge ingest open a specific URL. Guards:

- Only `http` and `https`; URLs with embedded credentials are refused.
- The hostname is resolved first, and the connection is pinned to the resolved address. Private, loopback, link-local, reserved and non-global addresses are refused, so a public name that resolves to `127.0.0.1` or a private range does not become a way into your machine.
- Redirects are followed up to five times, each hop revalidated.
- The response body is capped at 2 MB and extracted text at 50,000 characters; content types are limited to HTML, XHTML, plain text, JSON and Markdown. Other formats are refused. `web_fetch` shows at most 12,000 characters of the extracted text, labelled untrusted; knowledge ingest stores at most 32,768 characters in a knowledge record and reports the stored character count.
- The request has a 15-second timeout and identifies as `HermitCrab`.

Fetched content is injected as untrusted. After a fetch, the assistant's writes are constrained: it must ask you to state the exact change in your own words, and the host verifies that write payloads come from your unquoted message. Saved details are never sent to another service without your explicit approval.

## Sandboxed shell

Shell is available only to the owner identity, only in a local terminal conversation, and only on Linux when `/usr/bin/bwrap` (Bubblewrap) and `/usr/bin/prlimit` are present. It is never available in Telegram or Nostr conversations, to other identities, in scheduled work or in file conversations.

The sandbox is built per call:

- Bubblewrap unshares all namespaces including network and user namespaces, drops all capabilities, clears the environment, mounts a 16 MiB temporary `/work` as the working directory, and exposes only read-only `/usr/bin` and `/usr/lib`.
- Up to eight workspace files can be snapshotted as staged inputs, each at most 256 KiB, visible read-only under `/inputs`. Files are snapshotted before execution so the command cannot race a concurrent edit.
- `prlimit` caps address space, file size, CPU time and process count, and the call has a wall-clock timeout.
- There is no network, no credential environment and no access to the rest of the workspace.

Effects on your files are explicit and separate from running the command:

- Creating a new text file needs no approval. The content is returned in `/result`, must be non-empty UTF-8 text, and is published only if the target does not already exist.
- Replacing or deleting an existing file requires a single-use owner approval for the exact effect. The tool reports the required arguments, for example:

```sh
hc approve shell-effect replace "notes/plan.md" OLD_HASH NEW_HASH
hc approve shell-effect delete "notes/plan.md" OLD_HASH -
```

  Hash arguments are the SHA-256 of the current and intended content. The approval is owner-bound, expires after one hour and is consumed by renaming it before the effect runs, so a restart cannot replay it. If the file changed since the command began, the effect is refused.

Owner approvals are always issued from your own local command, never by the assistant. The model cannot mint, guess or reuse one. Critical system paths are refused for everyone, with or without an approval.

## File access boundaries

The workspace file tools (`list_dir`, `read`, `write`, `edit`, `file_send`) operate inside the current identity root only:

- Paths may not contain control characters or `..`, and hidden path segments are refused.
- Protected first-level names are refused for direct file tools: the profile files, the memory, journal, knowledge, people, lists, projects, reminders and scratchpads directories, `skills`, `onboarding`, `GUIDANCE.md` and `HEARTBEAT.md`. Use the dedicated record tools for that data.
- Reads are capped at 8 MiB and writes/edits at 256 KiB. Every accepted path is resolved relative to open directory file descriptors, so a replaced symlink cannot redirect a later access.
- `file_send` sends a Markdown file to the same chat, from a workspace path or a knowledge record, at most 256 KiB. The request caption must come from your own words; file content never authorizes a send. The file is re-read and compared before egress.

The file tools are not an OS sandbox. They are an application boundary over files the OS account can reach; an interactive shell in the same account is not constrained by them. Choose identities and OS accounts accordingly.

## Subagents

A subagent is a separate, tool-free model conversation used for a self-contained reasoning task. It:

- receives only the delegated task text, at most 8000 bytes;
- has no tools, no workspace context, no earlier messages and no transcript;
- runs for one turn on the parent turn's authorized model and returns an answer capped at 4000 characters;
- refuses empty, oversized, suppressed or empty-answer tasks.

By default the parent waits for the result. If you explicitly ask for background delegation, the request must come from an authorized gateway chat, and HermitCrab schedules a one-shot delegated reminder back to that same conversation: the assistant later runs the task with read-only or no tools, and the result is delivered as a separate message on the originating route. Background delegation cannot recur, cannot be edited into a calendar schedule, and does not grant extra access.

## Related

- [Telegram setup](../getting-started/telegram.md) and [Nostr setup](../getting-started/nostr.md) — step-by-step connection and recovery.
- [Gateway operations](../operations/gateway.md) — lifecycle, single-writer rules and restart procedure.
- [Reference: configuration](../reference/configuration.md) — `gateway.json` and MCP shapes.
- [Reference: permissions](../reference/permissions.md) — capabilities, approvals and path zones.
- [Automation](automation.md) — how scheduled delivery and delegated background work are executed.
- [Privacy and security](../privacy-and-security.md) — every egress path in one place.
