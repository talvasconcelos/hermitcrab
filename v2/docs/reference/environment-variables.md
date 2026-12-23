# Environment variables

This page lists every environment variable HermitCrab reads, what it changes, and how it interacts with credentials stored in the workspace. Use it when you run the gateway from a service manager, script the installer, or need to override one value for a single process.

HermitCrab reads a small, fixed set of variables. Anything else in the environment is ignored: there is no generic configuration prefix and no wildcard lookup. The one exception is an MCP server's own token variable, which you name explicitly in `mcp.json`.

## Supported variables

| Variable | Purpose | Read by | Default when unset |
| --- | --- | --- | --- |
| `HERMITCRAB_DEBUG` | Enable verbose diagnostics in logs and the audit trail. | Every process that runs turns, the gateway and background work | off |
| `HERMITCRAB_TELEGRAM_TOKEN` | Override the saved Telegram bot token. | Gateway startup and Telegram setup | the token stored in `auth.json` |
| `HERMITCRAB_NOSTR_KEY_FILE` | Point at the assistant's Nostr secret key instead of the default path. | Gateway startup and Nostr setup | `~/.hermitcrab-nostr/<workspace-id>.key` |
| `BRAVE_API_KEY` | Use Brave Search for web search. | Web search in a turn or Sleep pass | DuckDuckGo HTML search with Bing RSS fallback |
| `HERMITCRAB_<PROVIDER>_API_KEY` | Supply an API key to a headless provider login. | `hc provider login PROVIDER --api-key` with non-terminal input only | read one key line from standard input |
| `HERMITCRAB_INSTALL_PREFIX` | Choose the installer's npm prefix. | `install.sh` | `$HOME/.local` |
| `HERMITCRAB_NO_WIZARD` | Prevent the installer from starting the setup wizard. | `install.sh` | unset; a terminal install opens `hc` |
| `HERMITCRAB_NO_PATH_SETUP` | Skip adding `<prefix>/bin` to shell profile files. | `install.sh` | unset; the installer adds it when missing |
| `HOME` | Locate the default workspace and the assistant key directory. | CLI, gateway and installer | the process account's home; set by the operating system |
| `<name>` named in `tokenEnv` | Bearer token for one MCP server. | MCP tool calls | no token; the call refuses if the variable is configured but unset |

All variables are read from the process environment of the command you run. Setting one for a command affects only that process tree; to affect a service, set it in the service environment and restart the service.

## HERMITCRAB_DEBUG

Set exactly `HERMITCRAB_DEBUG=1` to enable verbose diagnostics. Any other value, including `true`, leaves debugging off. The variable is read when a turn, gateway loop, reminder delivery or background batch starts, so restart the process or start a new `hc` command after changing it.

With debugging on:

- Audit rows include the build identifier and extra deltas for tool calls, channel sends, gateway warnings and errors.
- Channel warnings include timestamps and a per-gateway run ID, and record HTTP status when a transport reports one.
- Reminder and background failures record their cause codes.
- Traces still exclude message bodies, raw tool arguments and credentials. Web-search egress records the authorised phrase in either mode.

Leave it off in normal use. Debug output is intended for diagnosing a stalled or failed turn with the [diagnostics runbook](../operations/diagnostics.md), not for routine operation.

## HERMITCRAB_TELEGRAM_TOKEN

Overrides the bot token saved privately for this identity. The gateway checks the value at startup: it must match the token format and its numeric prefix must equal the configured `telegram.botId`, otherwise Telegram is disabled with a message asking you to check the credential and restart.

- Read at gateway startup, and by `hc setup --telegram` when it verifies the bot.
- When unset, the gateway uses the token stored in `auth.json`, so a saved token survives restarts without this variable.
- On an existing workspace, re-running setup with a new token replaces the saved value for the same bot.
- A stale value in a service environment silently wins over the saved token. If Telegram stops replying after a token rotation, remove or correct the variable and restart the gateway.
- Never put the token in shell history, chat, screenshots or a support message. If it is exposed, revoke it with the bot's issuer and repeat setup with the new token.

## HERMITCRAB_NOSTR_KEY_FILE

Overrides the default assistant key path. The value must be an absolute path that stays outside the workspace; relative paths, paths inside the workspace and symlinked directories are refused.

The file must be a regular single-link file owned by the account running HermitCrab, with mode `0600`, at most 100 bytes, containing either 64 lowercase hex characters or an `nsec1...` secret key. These checks protect the assistant's identity from being replaced through a shared or writable path.

- Read at gateway startup and during `hc setup --nostr`.
- When unset, the default path is `~/.hermitcrab-nostr/<workspace-id>.key`; setup creates it with mode `0600` in an owner-only `0700` directory, and refuses if that directory or file has looser permissions.
- When set, setup uses the existing key and does not generate one. The key must match the configured assistant public key; a mismatch refuses with `Nostr key does not match the configured account`.
- Use it after moving to a different OS account or home directory, or to keep the key on removable private storage. Back it up separately from workspace backups; workspace backups do not include it.
- Nobody needs this variable to read the assistant's public address: `hc channels npub` needs only the configured public key.

## BRAVE_API_KEY

Supplies a Brave Search API key. Web search sends the query text off the machine in both modes:

- With a key, HermitCrab calls the Brave Search API and sends the key in the subscription header.
- Without a key, it falls back to DuckDuckGo's HTML search endpoint, then Bing's RSS search endpoint when DuckDuckGo returns no usable results. No account is required, but these fallbacks are web endpoints rather than documented APIs and can change without notice.

The variable is read when a search runs, so it can change between turns. Only the search query and result count leave the machine; memory, profile text and conversations are not included. Results and fetched pages are labelled untrusted and cannot authorise actions.

> **There is no per-identity switch for web search or fetch in this release.** Search and fetch are available to every active identity, and no configuration key grants or revokes that. Not setting `BRAVE_API_KEY` does **not** disable search: the query falls back to DuckDuckGo and then Bing. To prevent this egress, block the destinations at the network layer — `api.search.brave.com` for Brave and `html.duckduckgo.com` plus `www.bing.com` for the fallbacks — or do not use a workspace whose assistant is allowed to answer research requests. The user-facing privacy summary describes the data flow.

## HERMITCRAB_<PROVIDER>_API_KEY

This is a naming pattern, not a literal variable. For a headless provider login, HermitCrab derives the variable name from the provider ID: uppercase it and replace every character that is not `A-Z` or `0-9` with an underscore.

Examples:

| Provider ID | Variable |
| --- | --- |
| `openrouter` | `HERMITCRAB_OPENROUTER_API_KEY` |
| `deepseek` | `HERMITCRAB_DEEPSEEK_API_KEY` |
| `some-provider` | `HERMITCRAB_SOME_PROVIDER_API_KEY` |

Rules:

- Read only by `hc provider login PROVIDER --api-key` when standard input is not a terminal. In an interactive terminal, the hidden secret prompt is used instead.
- If the variable is unset or empty, the command reads one key line from standard input; if there is none, it refuses and names the expected variable.
- The value is trimmed and then stored through the normal credential path in `auth.json` for the current identity. The environment variable is not required after login and is not used for ordinary model calls.
- Login proves only that a credential exists. Selecting a model is separate (`hc model add`), and hosted consent is separate again (`hc config set hosted PROVIDER/MODEL`).
- Prefer piping the key from a secret manager into the command rather than exporting it in a shared shell. An exported value is visible to processes running as the same account.
- You can sign in or out while the gateway is running; the new credential is used for later requests. Restart the gateway afterwards if you want the change to take effect predictably.

## HERMITCRAB_INSTALL_PREFIX

> **Private beta:** the installer is distributed through the private beta. Treat the installer variables in this section as beta-only instructions that can be replaced when a public installation route exists.

`install.sh` installs the npm package into `$HERMITCRAB_INSTALL_PREFIX`, defaulting to `$HOME/.local`. The value must be an absolute path. The installer verifies the archive against `SHA512SUMS` when that file sits beside it, uses an existing Node.js 22.19+ or downloads a verified private runtime under `<prefix>/lib/hermitcrab/node`, creates `<prefix>/bin/hc` and reports or configures the `PATH` entry you need. Reinstalling replaces only the program under the prefix; the workspace, memory, keys and stored credentials are untouched.

## HERMITCRAB_NO_WIZARD

> **Private beta:** like the prefix variable, this applies to the private-beta installer.

Set any non-empty value to stop `install.sh` from starting `hc` at the end. The installer prints the two follow-up commands instead: `<prefix>/bin/hc setup` and `<prefix>/bin/hc chat`. The installer also skips the wizard automatically when its output is not a terminal, so this variable is for scripted or captured installs that still have a terminal available.

## HERMITCRAB_NO_PATH_SETUP

> **Private beta:** like the other installer variables, this applies to the private-beta installer.

Set any non-empty value to stop `install.sh` from adding `<prefix>/bin` to `~/.profile` and existing shell rc files (`~/.bashrc`, `~/.zshrc`, `~/.bash_profile`, `~/.bash_login`, `~/.zprofile`). The installer still prints the `PATH` line to add yourself. By default the entry is added once, with a marked block, when the directory is not already on `PATH`.

## HOME

`HOME` locates two things:

- The default workspace, `$HOME/.hermitcrab`, when you do not pass `--workspace`. The CLI resolves the real path of the home directory, so a symlinked home still points at one canonical location.
- The default assistant key directory, `$HOME/.hermitcrab-nostr/`, when `HERMITCRAB_NOSTR_KEY_FILE` is unset.

The installer uses `HOME` for the default prefix and the systemd user unit uses the account's home for its environment file. Changing `HOME` for a command changes which workspace it opens; it does not migrate anything. Use `--workspace` for per-command selection and keep `HOME` stable for the gateway.

## MCP token variables

`mcp.json` can name a variable in a server's `tokenEnv` field. HermitCrab reads that variable at call time and sends its value as a `Bearer` token to the literal loopback MCP endpoint. If `tokenEnv` is configured and the variable is empty or missing, the call refuses and the assistant is told the credential is missing.

This is the only user-defined variable name the app reads. Keep the value out of the workspace and out of `mcp.json` itself; the file names the variable, not the secret.

## Setting variables in practice

```sh
# One command only
HERMITCRAB_DEBUG=1 hc tick

# A headless provider login
printf '%s\n' "$PROVIDER_KEY" | hc provider login openrouter --api-key

# A service environment file, mode 0600, read by the optional user unit
# ~/.config/hermitcrab/gateway.env
# BRAVE_API_KEY=...
```

- For a foreground gateway, export the variables in the shell that starts it.
- For the optional systemd user unit, put them in `~/.config/hermitcrab/gateway.env` with mode `0600` and restart the unit. The unit reads that file but does not create it.
- After changing a variable that affects a transport or credentials, restart the gateway. Debug, Brave and MCP token variables are read at use time, but a restart keeps behaviour predictable.
- If a stored credential and an environment variable disagree, the environment variable wins for the Telegram token and provider login, and `HERMITCRAB_NOSTR_KEY_FILE` wins for the key location. Remove the variable to fall back to stored state.

## Choosing where to set a value

| Need | Where to set it | Survives a reboot | Seen by the gateway |
| --- | --- | --- | --- |
| A permanent credential or setting | `auth.json` through `hc provider login`, or `workspace.json` through `hc config set` | yes | yes |
| A one-off diagnostic | Prefix the `hc` command | no | for that process only |
| A value for service operation | `~/.config/hermitcrab/gateway.env` (mode `0600`) used by the systemd unit | yes | yes, after a restart |
| A secret for one MCP server | An environment variable named by `tokenEnv` | depends on where you set it | at call time |

An environment variable is never written into the workspace, so a value you set only in a shell disappears when that shell exits. Conversely, a value saved through `hc provider login` is not visible in the environment and does not appear in process listings.

## Variables HermitCrab does not read

HermitCrab does not read generic configuration variables such as `NODE_ENV`, `DEBUG`, `EDITOR`, proxy variables, or a `HERMITCRAB_*` prefix beyond the names listed above. Unknown variables have no effect, including misspelled variants of the supported names. This is deliberate: there is one documented way to configure each behaviour, and an unlisted variable cannot silently change a security decision such as hosted consent or a channel binding.

One platform-provided variable still matters implicitly: `HOME` locates the default workspace and assistant key. It is documented above.

## Related

- [Command reference](commands.md) — commands that read these variables.
- [Configuration reference](configuration.md) — files and defaults.
- [Permissions](permissions.md) — why credentials and approvals are kept private.
- [Workspace layout](workspace-layout.md) — key and credential locations.
- [Deployment](../operations/deployment.md) — service environment and uninstallation.
- [Diagnostics](../operations/diagnostics.md) — using debug mode safely.
