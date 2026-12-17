# Telegram

Telegram is the easiest way to reach HermitCrab from a phone: the assistant answers as a private bot, with the same memory and workspace as your terminal. This walkthrough assumes no Telegram bot experience. It takes you from creating a bot to sending a message, checking a reply and a reminder, recovering from a wrong binding, and reading the delivery evidence when something fails.

> **Before you begin:** Telegram setup is done on the computer that runs HermitCrab, in a terminal, with the gateway stopped. Have your phone or Telegram Desktop ready to create the bot and find your numeric user ID.

## What a Telegram bot is

A bot is a special Telegram account that is controlled by a program instead of a person. It has a name, a username and a token. Anyone with the token can control the bot, so the token is a password. Bots cannot start a conversation with you; you must message the bot first, and then it can reply.

HermitCrab uses one dedicated bot as a private door to your assistant. Telegram's servers carry the messages between your phone and the bot; HermitCrab polls Telegram for new private messages and sends replies through the Bot API.

## Why you need a dedicated bot

Use a bot created only for this HermitCrab workspace.

- **One consumer per token.** Telegram delivers each bot's updates to one poller. If two services poll the same bot, messages are split unpredictably between them.
- **No shared history.** A dedicated bot keeps the connection isolated from any other project or script.
- **Clean recovery.** If the token leaks, you rotate that bot's token without touching anything else.
- **Explicit binding.** HermitCrab binds exactly one numeric sender and chat to one identity. A dedicated bot makes that binding easy to reason about.

Do not reuse a production bot. Do not paste the token into chat, a note, a screenshot or a support message.

## Before you start

1. Finish [installation](installation.md) and have a working model configured. Telegram needs the model for replies; binding does not.
2. Stop the gateway before channel setup with `hc gateway stop`. If it was started by the optional systemd user unit, also stop that unit and leave only one method of running the gateway.
3. Keep the terminal you used for setup open. Setup asks for two values and hides the token.

If you run setup while the gateway is already using the workspace, HermitCrab refuses with a short message such as `workspace already has a writer`. Stop the gateway first. That message is terse; it means another process holds the workspace, not that your workspace is corrupt.

## Step 1: Create a dedicated bot

The official bot for creating bots is **@BotFather**. Find it from Telegram's own bot documentation or search for the exact handle `@BotFather`; use the account Telegram's documentation links to, not a lookalike with a similar name.

1. Open a private chat with @BotFather and send `/newbot`.
2. Give the bot a **name** shown to you, for example `Ana's HermitCrab`.
3. Give it a **username**. Telegram requires 5 to 32 characters, Latin letters, digits and underscores only, and the username must end in `bot`, for example `ana_hermitcrab_bot`. The username cannot be changed later.
4. @BotFather replies with a **token** that looks like a number, a colon and a long secret: `<digits>:<secret>`. Copy it once and keep it private. It is the bot password.

If the token is exposed, revoke or regenerate it with @BotFather's `/token` command and repeat channel setup with the new token. `/deletebot` deletes the bot and frees its username; it cannot be undone. Neither command changes your workspace or memories.

### Name versus username

| Value | Where you see it | Can it change? |
| --- | --- | --- |
| Bot name | Contact details and chat headers | Yes, with @BotFather. |
| Bot username | Search, mentions and `t.me` links | No; choose carefully. |
| Token | @BotFather, your private credential store, or a private service environment | Yes, by rotating it. |

## Step 2: Find your numeric Telegram user ID

HermitCrab needs **your numeric Telegram user ID**, not your @username, not the bot's ID and not a phone number. The ID is a positive integer issued by Telegram, for example `987654321`.

The safest local way to find it:

1. On a computer, open Telegram Desktop with your own account.
2. Open **Settings → Advanced → Export Telegram data**. The label has changed slightly across Telegram Desktop versions; look for the data export command.
3. Choose a JSON export. A full export can be large; you only need the account information inside it.
4. Open the exported `result.json` in a text editor and find `personal_information.user_id`. The value next to it is your numeric ID.
5. Keep the export on your own computer. Do not upload it, paste it into a chat, or send it to anyone. Delete it when you no longer need it.

The value is a plain number, for example `987654321`, not an `@username` and not a phone number. A username will not work in setup.

If you cannot find `result.json`, cannot open it, or the field is missing, ask the person who invited you to the beta to help you find your numeric ID. Do not post your ID, phone number, export or account details publicly, and do not paste your account into an unknown bot or website. The numeric ID is less sensitive than a token, but it identifies your account.

### Why the numeric ID is required

The binding stores `sender` and `chat` as the exact numeric account and private chat. HermitCrab then answers only messages from that account. A username can be changed and is not what Telegram includes as the sender identity in a private message. Binding the exact ID prevents another Telegram user from messaging your bot and reaching your assistant.

## Step 3: Bind the bot with setup

With the gateway stopped, run:

```sh
hc setup --telegram
```

The command may first run the normal model and time-zone questions if the workspace has no model yet. The Telegram part prints:

```text
Create a dedicated bot with @BotFather in Telegram and keep its token private.
Stop any other poller and remove any webhook for this bot.
Only the numeric user ID you enter here can DM this assistant; usernames are not IDs.
Find your own numeric ID with the Telegram Desktop export method in Step 2, or ask the person who invited you to the beta to help.
```

If this is your first bot, the poller and webhook lines do not apply yet; they matter only if you or another service has used this bot before.

Then it asks:

```text
Your numeric Telegram user ID:
```

Enter your numeric ID. It validates the value as a positive integer and refuses a username. Next, it asks for the token at a hidden prompt:

```text
BotFather token (hidden):
```

Paste the token. The characters are not echoed. Setup then:

1. checks that the token's numeric prefix matches the bot and that Telegram reports a bot with that ID;
2. stores the token privately in the identity's `auth.json`;
3. writes a binding in `gateway.json` for the sender and chat you entered; and
4. prints a confirmation and the setup summary.

```text
Telegram bot 123456789 is configured. Start the gateway, then send a private message from your bound Telegram account. A reply confirms the connection. The token is saved privately for gateway restarts.
```

Setup does not poll Telegram, does not send a message and does not claim the first person who messages the bot. Re-running setup preserves existing bindings; it will not replace a sender you have already bound. To correct a sender, see [If the binding is wrong](#if-the-binding-is-wrong).

If the token does not match the configured bot, setup refuses. A token for a different bot cannot be mixed into an existing configuration.

### Headless and service environments

For a service, the token can come from the environment instead of the private store:

```sh
export HERMITCRAB_TELEGRAM_TOKEN='<digits>:<secret>'
```

The environment value overrides any saved token. That is useful for a service manager and dangerous when it is stale: an old value in a shell profile or unit environment will keep overriding the good token. Never put the token in a world-readable file. The optional unit reads `~/.config/hermitcrab/gateway.env`, which must be private (mode `0600`).

Without a terminal, setup refuses rather than reading the token from a pipe:

```text
Telegram token requires a terminal or HERMITCRAB_TELEGRAM_TOKEN
```

Use a terminal for the first binding, or provide the environment variable and run the gateway under the same account.

## Step 4: Start the gateway and send /start

```sh
hc gateway start
```

A successful start prints JSON with the local socket and the transport state, for example:

```json
{"running":true,"socket":"/home/<user>/.hermitcrab/system/hermitcrab/owner/gateway/local.sock","pid":12345,"transports":[{"channel":"telegram","state":"connected"}]}
```

The exact socket path and process id differ on your machine. With Nostr also configured, the output includes its public key and an additional transport line.

On your phone, open a private chat with your bot by its username. Send:

```text
/start
```

The first `/start` returns a connection guide: it explains that memories are local, that a hosted model may receive the conversation and workspace context, invites you to test with a reminder, states the reminder time zone, and lists the available commands. Later `/start` messages return a short "I'm here" line. Send `/help` at any time for the command list:

```text
/start — Get started with HermitCrab
/help — Show available chat commands
/memory — Review saved facts and their sources
/forget — Choose a saved fact to forget by phrase
/new — Start a fresh conversation and keep your history
/model — List or switch approved chat models
```

A typing indicator means the gateway accepted the message and a turn is running. A different Telegram account that messages the same bot receives nothing: no reply and no typing indicator. That is the binding working, not a fault.

## Step 5: Check a reply and a reminder

### Check a reply

Send a message with a predictable outcome:

```text
Reply exactly READY.
```

You should receive `READY` (or the model's exact attempt; the wording is not guaranteed). Then inspect delivery evidence on the computer:

```sh
hc gateway receipts
hc channels status
```

`hc gateway receipts` prints a JSON array of delivery records. Each record includes the event id, route, status, submission reference and time. Statuses are `delivered`, `failed` or `uncertain`; a queued record is reported as `uncertain`. For Telegram, `delivered` means the Bot API accepted the message for that chat; it does not prove the person read it.

`hc channels status` shows the local gateway, the configured remote channels and the number of binding rows and receipts. It prints the assistant hex public key when Nostr is configured.

### Check a reminder

Send:

```text
Remind me in two minutes to check the Telegram connection.
```

Wait for the reminder in the same chat. The confirmation and the reminder prove the whole loop: channel input, model or tool use, stored reminder, scheduler and outbound delivery. On the computer:

```sh
hc reminder list
hc reminder receipts
```

The list includes each reminder's due time, status and id, for example:

```text
1 reminder

Check the Telegram connection
  at 2030-01-01 09:00:00 UTC · active · next 2030-01-01 09:00:00 UTC
  <uuid>
```

The reminder fires only while the gateway is running and the due time is reached. If you stop the gateway before the due time and start it later, the gateway processes due work on start; check `hc reminder receipts` before assuming it was lost.

## Step 6: Restart safely

Stop terminal chat with `/exit`. The gateway stays up so Telegram and reminders continue. To restart the gateway itself:

```sh
hc gateway stop
hc gateway start
```

Rules that prevent most channel trouble:

- Run **one** gateway per workspace. HermitCrab enforces one writer and refuses a second gateway or an administrative command that conflicts with a running one.
- Do not start the optional systemd unit and `hc gateway start` for the same workspace. Choose one.
- Restart after changing the token, the bound sender, relays or transport settings.
- Keep `~/.config/hermitcrab/gateway.env` private (mode `0600`) if the unit uses it.
- `hc chat` starts the gateway automatically if it is not already running, so you do not need a separate start command while working in the terminal.

## If the binding is wrong

Re-running `hc setup --telegram` preserves bindings and will not replace an existing sender. Correct the row directly, carefully.

1. Stop the gateway:

   ```sh
   hc gateway stop
   ```

2. Open `~/.hermitcrab/gateway.json` in a text editor. If you use a non-default workspace, open `<workspace>/gateway.json`.
3. Change only `sender` and `chat` in the affected Telegram row. Both are your numeric Telegram user ID and must be identical for a private chat. Keep `account` equal to `telegram.botId`, and keep `identity` as `owner` for the owner identity. Do not add a username or a token to this file.

```json
{
  "telegram": { "botId": "123456789" },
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

4. Save as plain UTF-8 with mode `0600` if your editor changed the permissions.
5. Run `hc doctor`, then `hc gateway start`, and send a new message from the corrected account.

The bot id is the numeric prefix of the token, not the token's secret. The sender is your own user ID, not the bot's. A row whose `sender` is wrong receives no replies; a row whose `chat` differs from its `sender` will not match a private message.

## When a message does not arrive

Work from local evidence outward. Do not delete operational state or the workspace as a first step.

| Symptom | Likely cause | Safe check and fix |
| --- | --- | --- |
| No reply and no typing indicator | Gateway stopped, wrong sender, wrong token or a competing poller | `hc gateway status`; `hc channels status`; check the binding and token; see the sections below. |
| A second Telegram account gets nothing | Only the bound sender is authorised | Expected. Edit the binding if you want a different account. |
| Replies stopped after a token change | Saved token no longer matches the bot | Rotate with @BotFather, stop the gateway, run `hc setup --telegram` with the new token. |
| "Telegram disabled: bot identity mismatch" | The token belongs to a different bot than `telegram.botId` | Use the token for the configured bot, or correct `gateway.json` and the saved token together. |
| "Telegram polling unavailable (check network and competing webhook/poller)" | Network failure, an active webhook, or another process polling the bot | Remove the webhook with the tool that set it, or stop the other poller; the gateway retries automatically. |
| Replies are delayed or some are missing | Telegram rate limiting or network trouble | Check `hc gateway receipts`; the gateway retries confirmed temporary failures and reports uncertainty instead of duplicating blindly. |
| A reminder never arrives in Telegram | Gateway not running at the due time; reminder time zone wrong | `hc reminder list`; `hc reminder receipts`; start the gateway; `hc config set timezone ...` |
| A file is rejected | Albums, PDFs and voice notes are unsupported; one PNG/JPEG up to 5 MiB or one UTF-8 text document up to 32 KiB | Send a single supported file. |

## Advanced troubleshooting

### Invalid credentials or the wrong token

The Bot API returns an error for a malformed or revoked token. HermitCrab refuses to start the channel with a message such as `Telegram bot authentication failed`, or disables Telegram in the gateway with a warning. Check:

```sh
hc gateway status
hc channels status
hc doctor
```

While the channel is running, the gateway's `transports` entry for Telegram reports `state: "connected"` or `state: "unavailable"` or `"disabled"` with a `detail` reason. A startup failure is printed by the gateway and the channel is left out of the array. A token is only valid for the bot named by its numeric prefix. If you are unsure, use @BotFather's `/token` flow for the same bot and re-enter the new value.

### Wrong sender ID

The sender must be your numeric user ID. A username, a bot ID, a group ID or a phone number will not match. The easiest check is the export described in Step 2. After fixing `sender` and `chat`, restart the gateway and send a **new** message; old messages are not replayed for a newly bound sender.

### Competing pollers and active webhooks

Telegram delivers updates either by polling or by webhook, not both. Telegram's own documentation says that while an outgoing webhook is set, `getUpdates` will not receive updates. HermitCrab polls and does not remove a webhook for you. Before binding a bot:

- stop any other script or service that polls the same bot;
- remove any webhook configured for that bot, using a tool you trust;
- keep only one HermitCrab gateway for the workspace.

The gateway warns and retries when polling is unavailable. If the warning repeats, the conflict is still present.

### Environment token override

`HERMITCRAB_TELEGRAM_TOKEN` overrides the saved token. A stale value in the service environment, shell profile or systemd unit produces confusing behaviour: setup can look correct while the gateway authenticates a different bot. Search the environment of the process that runs the gateway, remove or correct the override, and restart. Do not leave a real token in shell history.

### Gateway restarts

Order matters:

1. `hc gateway stop`
2. make the change
3. `hc gateway start`

If you use the optional systemd user unit instead, restart that unit and do not also run `hc gateway start`. Confirm the result with `hc gateway status`, `hc channels status` and a new private message. A gateway restart does not delete receipts, reminders or conversation history.

### Permission failures

- Run setup and the gateway as the **same Linux user**. A token saved under one account is not visible to a gateway running under another.
- The workspace and its private state are owner-only. If you copied a workspace or restored a backup as another user, permissions will not match; fix ownership rather than making the directory world-readable.
- The optional unit's `gateway.env` must be mode `0600`. It is read by the service user.
- Telegram-side blocks also look like failures: if you blocked the bot, unblock it in Telegram before retrying.
- Never run the gateway with `sudo`.

### Delivery failures and receipts

Receipts are the evidence of what the gateway attempted. Read the status, then look at the actual Telegram chat before resending.

- `delivered`: the Bot API accepted the message for the bound chat. It is not a read receipt.
- `failed`: the send did not complete and can be retried after the cause is fixed.
- `uncertain`: the gateway cannot prove whether the message left. It prefers a visible uncertainty over a duplicate. Check the chat first.
- `queued` is shown as `uncertain`; a pending outbox item is not proof of delivery.

Receipts, reminders and conversation state live in the workspace's private `system/hermitcrab/` area. Do not paste them into chat; they can contain IDs and message references. For deeper tracing, see [Diagnostics](../operations/diagnostics.md) and [Troubleshooting](../troubleshooting.md).

## Related

- [Nostr](nostr.md): the other private channel, with its own keys and relays.
- [Reminders](../user-guide/reminders.md): reminder types, delivery and receipts.
- [Integrations](../advanced/integrations.md): channel configuration edge cases.
- [Gateway operations](../operations/gateway.md): service lifecycle, single-writer rules and recovery.
- [Privacy and security](../privacy-and-security.md): what Telegram and your model provider can see.
