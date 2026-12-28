# Nostr

Nostr is a second private channel: instead of a Telegram bot, the assistant has its own Nostr keypair and you reach it with a NIP-17 private message. The walkthrough explains the concepts, but it assumes you can install and configure a NIP-17 client. It covers accounts, keys, clients, relay choice, first contact, recovery and the protocol details behind what you see.

> **Who this page is for:** someone who already uses a NIP-17 Nostr client, or who has a technical helper. If you have never used Nostr, use [Telegram](telegram.md) instead: it is the shorter path to a private phone channel.

> **Before you begin:** you need a Nostr client that supports NIP-17 private messages, the computer running HermitCrab, and the gateway stopped. Nostr setup is done in a terminal. There is no way to recover a lost user private key.

## What Nostr is, and why choose it

Nostr is an open protocol for small signed events published to relays. A relay is a server that accepts and serves events. A client is an app that holds your keys and talks to relays. Your identity is a keypair, not a phone number or an account on a service.

People use Nostr because:

- **You control the identity.** The keypair is yours. There is no platform account to suspend.
- **Direct messages are encrypted.** NIP-17 wraps private messages so relays do not see the message text or the sender's identity, and timestamps are blurred. Relays can still see the recipient tag and traffic metadata.
- **Any compatible client can read them.** The same account can be used from more than one client, as long as each client implements the same private-message standard.
- **The assistant can be reached without another account service.** HermitCrab runs the assistant side and holds its own separate key.

Nostr is not anonymous magic. Relays can see that encrypted events exist, when they arrived and roughly how large they are, and they can see your network address. Public relays may drop events or disappear. Use relays you trust, and do not treat a relay acknowledgement as proof that a person read a message.

## Account, client and keys

An **account** is a secp256k1 keypair. The **public key** can be shared freely; it is how people find you and encrypt to you. The **private key** proves you are you and decrypts your messages; anyone who has it can read and send as you.

Nostr clients usually display keys in bech32 form, defined by NIP-19:

| Form | Meaning | Share it? |
| --- | --- | --- |
| `npub1...` | Public key | Yes |
| `nsec1...` | Private key | Never |
| 64 lowercase hexadecimal characters | The same public or private key in raw form | Only if you know which one it is. |

A **client** is the app on your phone or computer. It stores your private key and connects to relays. HermitCrab is not your client: it runs the assistant's own separate Nostr identity and the gateway that answers you.

### Protect the private key

Treat an `nsec` like the master password for that identity.

- Store it offline or in a password manager, not in a note, a screenshot, a chat message or a repository.
- Never paste it into HermitCrab, a support chat, a web page or a terminal that is being recorded.
- Back it up before you rely on the account. If you lose it, no one can recover it: old encrypted messages cannot be decrypted and the account cannot be recovered or proven yours.
- Prefer a private, unrecorded screen when a client shows it.

If the private key leaks, create a new account. There is no password reset in Nostr.

## Before you start

1. Install HermitCrab and configure a model, as described in [Installation](installation.md).
2. Install or open a Nostr client that supports NIP-17 private messages. The client needs to import an `nsec` if you create a new account, and it should be able to publish a kind 10050 inbox relay list or use a relay the gateway watches. This guide cannot guarantee any specific client's menu names or layout; state the protocol requirement to the client, not a screenshot.
3. Stop the gateway before setup with `hc gateway stop`.
4. Decide whether you will use an existing Nostr identity or create a new one for this assistant. Both work; the assistant always has its own separate identity either way.

## Option A: use an existing identity

If you already have a Nostr account and a NIP-17-capable client:

1. Open your client's account details and copy your **public** key as `npub1...` (or its 64-character lowercase hex form).
2. Never copy the private key for this step. HermitCrab never asks for it and cannot use it.
3. In setup, paste the public key at the prompt:

   ```text
   Your Nostr public key (npub or hex, never nsec; Enter to create a new account):
   ```

Setup binds only that public key as the authorised sender and chat. A message from any other Nostr account is ignored.

## Option B: create a new identity through setup

If you press Enter at the public-key prompt, setup can generate a new user account for you. This is the most sensitive step in the guide, because the private key is shown once and HermitCrab does not keep it.

1. Press Enter at the public key prompt.
2. Setup warns you and asks for confirmation:

   ```text
   Only continue on a private, unrecorded screen. Show your new secret now?
     1. Yes
     2. No
   Choose 1 or 2 [2]:
   ```

   Choose `1` only if nobody can see or record the screen. `2` or Enter cancels.
3. Setup prints the new public and private keys:

   ```text
   Your public key: npub1...
   Your private key: nsec1...
   ```

4. Immediately save the private key in a password manager or another safe offline place. Do not copy it into a chat, a document that syncs to a service, or a screenshot.
5. Import the private key into your NIP-17 client, then compare the public key the client shows with the one setup printed. They must match.
6. Return to setup and answer the confirmation:

   ```text
   Have you saved your private key?
     1. Yes
     2. No
   Choose 1 or 2 [2]:
   ```

7. Clear your terminal scrollback when you are done.

If you are interrupted, setup stops; the assistant can still be bound by entering the public key you saved. HermitCrab cannot recover the private key for you. If you choose `2` (or press Enter) at the confirmation, setup cancels rather than binding an account whose key you may lose.

The generated account is yours, not HermitCrab's. HermitCrab does not store the user private key, does not have a copy, and cannot decrypt your direct messages without your client's key.

## Bind the assistant with setup

With the gateway stopped, run:

```sh
hc setup --nostr
```

If no model is configured yet, the command first runs the normal model and time-zone questions. The Nostr part asks for the public key as shown above, or creates a key if you pressed Enter.

Then it asks for a relay:

```text
Trusted NIP-17 inbox relay (wss://...; Enter for relay.damus.io, nos.lol, relay.primal.net and relay.nostr.com):
```

Press Enter to accept the four built-in relays. To add your own trusted relay, enter a `wss://` URL with no embedded credentials, query string or fragment. Setup then asks:

```text
Also use the default relays (relay.damus.io, nos.lol, relay.primal.net, relay.nostr.com)?
  1. Yes
  2. No
Choose 1 or 2 [1]:
```

Choose `1` (or press Enter) to keep the built-ins as fallbacks, or `2` to use only your relay. Up to eight relays are supported. Use a relay you trust and that supports NIP-17 inbox delivery; a relay that rejects or drops gift-wrapped events will make the channel unreliable no matter how correct the keys are.

Setup writes the assistant public key and the relay list to `gateway.json`, writes a single binding for your public key, and prints the assistant's address:

```text
Message this assistant on Nostr: npub1...
Hex public key: <64 lowercase hex characters>
```

The assistant's identity is stable for this workspace. It is separate from your account: you message the assistant's public key, not your own.

## Start the gateway

```sh
hc gateway start
```

The output includes `nostrPubkey` and the transport state. For example:

```json
{"running":true,"socket":"/home/<user>/.hermitcrab/system/hermitcrab/owner/gateway/local.sock","pid":12345,"transports":[{"channel":"nostr","state":"configured"}],"nostrPubkey":"<64 hex characters>"}
```

With Telegram also configured, the transports array gains a Telegram entry. The gateway logs a line such as `Nostr assistant public key: <hex>` when it starts. It subscribes to kind 1059 gift wraps addressed to the assistant, announces its inbox relay list, and marks the relay state in warnings when a relay is unavailable.

## Send your first private message

1. In your NIP-17 client, start a **new private message** to the assistant's public key printed by setup (or by `hc channels npub`), not to your own account.
2. Send `/start`.
3. Send `/help` to see the command list.

The first reply is the connection guide, which confirms that the gateway can reach this chat, states the reminder time zone, lists the commands and invites a reminder test. A typing or "Working..." indicator depends on the client; not every NIP-17 client displays it.

The binding authorises exactly the public key you entered. Another Nostr account that messages the assistant's key receives no reply and no indicator. That is expected; change the binding if you want a different account.

## Find the assistant address later

You do not have to save the setup output. Run `hc channels npub` for the `npub` form (add `--json` for `{"npub":"npub1..."}`), or `hc channels status` for the hex public key and configured bindings. The assistant's address is also mentioned in the owner's terminal chat context, so you can ask for it there.

## Verify a reply and a reminder

Send:

```text
Reply exactly READY.
```

Any answer proves the whole path: your client published a NIP-17 message to a relay, the gateway unwrapped it, a model answered, and the reply was published back. Check the local evidence:

```sh
hc gateway receipts
```

The receipts are JSON records with a status. On Nostr, `delivered` means at least one relay acknowledged the published event; it does not prove a client received or displayed it. `uncertain` means the gateway could not get a relay acknowledgement. Check the client before resending.

For a reminder, send:

```text
Remind me in two minutes to check the Nostr connection.
```

Wait for it in the same conversation, then check:

```sh
hc reminder list
hc reminder receipts
```

The reminder is delivered only while the gateway is running. The gateway stores a cursor and catches up on messages that arrived while it was offline, bounded by relay retention and a seven-day catch-up window. If you were offline for longer than that, older messages may never arrive. Check the client and the gateway receipts before assuming a message was lost.

## Restart safely

Run `hc gateway stop` and then `hc gateway start`.

- One gateway per workspace. HermitCrab enforces a single writer.
- Do not delete the assistant key file. If it is missing, the gateway reports that the Nostr key is unavailable and cannot decrypt messages.
- If you moved the workspace or the key, point `HERMITCRAB_NOSTR_KEY_FILE` at the absolute path of the existing key file. The key must match the configured assistant public key.
- After a restart, the gateway catches up from its cursor and does not reply twice to the same message; delivery state and receipts are preserved.

## If a message does not arrive

| Symptom | Likely cause | Safe check and fix |
| --- | --- | --- |
| No reply at all | Gateway stopped, wrong recipient, wrong sender, or no shared relay | `hc gateway status`; `hc channels status`; send to the assistant key, from the bound account. |
| A second account gets nothing | Only the bound public key is authorised | Expected. Edit the binding if you want a different account. |
| Client says it cannot send | Client does not support NIP-17, or cannot find a usable inbox relay | Use a NIP-17-capable client; check that a configured relay is reachable. |
| Reply not visible | Your client sent or receives on different relays, or only supports NIP-04 | Check the client's relay list and protocol support; compare with `gateway.json`. |
| Gateway logs relay unavailable | Relay is down, blocked or refusing the connection | Wait for reconnection, or add a trusted relay in `gateway.json` (see below). |
| Assistant key unavailable | Key file missing, moved, wrong permissions, or not matching the configured public key | Restore it from your separate backup, or point `HERMITCRAB_NOSTR_KEY_FILE` at the correct absolute path. |
| No typing indicator | Client does not display NIP-59 activity events | Not a failure by itself; judge by the actual reply. |

## If the binding or relay list is wrong

Re-running `hc setup --nostr` preserves the assistant key and existing bindings; it does not replace a sender you have already bound. Correct the file directly when you need to change the sender or relays.

1. Stop the gateway:

   ```sh
   hc gateway stop
   ```

2. Open `~/.hermitcrab/gateway.json` (or `<workspace>/gateway.json`).
3. Use 64-character **lowercase hex** public keys in the bindings. Do not put an `npub`, an `nsec`, a token or any private key in this file. Keep `account` equal to `nostr.pubkey` (the assistant's key) and keep `identity` as `owner`.

```json
{
  "nostr": {
    "pubkey": "<assistant 64-character lowercase hex public key>",
    "relays": ["wss://relay.damus.io", "wss://nos.lol", "wss://relay.primal.net", "wss://relay.nostr.com"]
  },
  "bindings": [
    {
      "channel": "nostr",
      "account": "<assistant 64-character lowercase hex public key>",
      "sender": "<your 64-character lowercase hex public key>",
      "chat": "<your 64-character lowercase hex public key>",
      "identity": "owner"
    }
  ]
}
```

4. Save as UTF-8 with mode `0600` if your editor changed the permissions.
5. Run `hc doctor`, then `hc gateway start`, and send a new message from the corrected account.

To find your hex public key, open your client's account details and choose the hex form; most clients show both `npub` and hex. A wrong-case hex key, an `npub` in this file, or a private key is rejected or silently matches nothing, so copy carefully.

## Advanced: protocol, relays, keys and receipts

This section explains the machinery. It is optional for everyday use.

### NIP-17, NIP-44 and NIP-59

HermitCrab implements NIP-17 private direct messages:

- The message is a **rumor**: an unsigned kind 14 event.
- The rumor is encrypted with **NIP-44 version 2** and placed inside a **seal** (kind 13), signed by the sender's real key.
- The seal is encrypted again and placed inside a **gift wrap** (kind 1059), signed by a fresh one-time keypair for each message. The wrap carries a `p` tag for the recipient.
- Relays serve kind 1059 gift wraps. They should not see the text or the real participants. The recipient unwraps the seal and then the rumor with their private key.

NIP-59 defines the gift-wrap construction, including randomised timestamps to blur metadata. NIP-44 defines the versioned encryption format. NIP-19 defines the `npub` and `nsec` display forms; the protocol itself uses hex keys.

### The kind 10050 inbox relay list

NIP-17 defines an inbox relay list: a replaceable event of **kind 10050** whose `relay` tags name the relays where the user wants to receive direct messages. NIP-51 catalogues kind 10050 as a DM relay list. People often call it the "inbox relay list".

HermitCrab does two things with it:

1. On start, it publishes its own kind 10050 list containing the configured relays, so interoperable NIP-17 clients can discover where to send.
2. Before replying, it queries the recipient's kind 10050 list and prefers those relays when they are also configured. It uses only relays from its own configuration; it does not publish to arbitrary relays discovered from a list.

If no usable list is found, or the discovered relays do not overlap the configuration, it falls back to the configured relays. A strict client that requires a kind 10050 list before sending may still fail to reach the assistant if the gateway never successfully announced one; that is a relay problem, not a key problem. The gateway warns when the inbox announcement is not acknowledged.

### Relays: defaults, discovery and fallback

The built-in relays are:

```text
wss://relay.damus.io
wss://nos.lol
wss://relay.primal.net
wss://relay.nostr.com
```

You may add one trusted `wss://` relay in setup and choose whether to keep the defaults. Relay URLs must be `wss://`, with no username, password, query string or fragment. Up to eight relays are supported.

The gateway:

- listens for kind 1059 events addressed to the assistant on every configured relay;
- publishes its inbox list to the configured relays;
- publishes replies to relays from the recipient's kind 10050 list when possible, otherwise to the configured relays;
- reconnects with backoff after relay failures and warns in the gateway log;
- deduplicates by event id so a message seen on several relays produces one reply.

Relays normally store kind 1059 events for recipients, but NIP-59 allows a relay to decline to store gift wraps, and any relay can drop data, rate-limit or disappear. More relays improve reachability and also spread your metadata.

### Key storage

| Key | Where it lives | Backed up with the workspace? |
| --- | --- | --- |
| Your user private key | In your Nostr client; HermitCrab does not store it | Only if your client backs it up |
| Assistant key | `~/.hermitcrab-nostr/<workspace-id>.key` (mode `0600`) | No; back it up separately |
| Assistant public key | `gateway.json` and `hc channels status` | Yes, as configuration |

The assistant key directory must be owner-only (mode `0700`). The key file must be outside the workspace; HermitCrab refuses a path inside it. `HERMITCRAB_NOSTR_KEY_FILE` can point at an existing key on an absolute path with the same rules. If the key file is lost, restore it from your separate backup. If you cannot, the assistant identity changes and you must rebind your client to the new assistant public key; messages encrypted to the old key cannot be recovered.

### If the assistant key is compromised

A suspected key exposure needs a deliberate rotation. Deleting the key file is not enough: it changes the assistant's address without updating the binding, and it leaves the old key in whoever has it.

1. Stop the gateway: `hc gateway stop`.
2. Record the old assistant npub from `hc channels npub`; you will tell contacts what changed.
3. Open `gateway.json`. Remove the `nostr` transport object and its binding rows (keep Telegram rows and other settings). Save as UTF-8 with mode `0600`.
4. Move the old assistant key file out of the way. The default is `~/.hermitcrab-nostr/<workspace-id>.key`; if you use `HERMITCRAB_NOSTR_KEY_FILE`, move that file and unset the variable so setup can create a new key at the default path.
5. Run `hc setup --nostr`. Setup provisions a new assistant key and a new binding. Enter your own existing public key again: your account does not change, so the `sender` and `chat` side of the binding stays the same.
6. Keep the new key file private: owner-only directory (mode `0700`) and file (mode `0600`), outside the workspace.
7. Start the gateway: `hc gateway start`.
8. Verify with `hc channels npub`, `hc channels status` and `hc gateway status`. The new npub is the assistant's new address.
9. Give contacts the new npub and retire the old key deliberately. Keep the old npub only for recognising old messages; anyone who held the old key can decrypt messages encrypted to it.

Your own public key and its binding do not change; only the assistant identity is rotated. If you cannot complete the rotation, keep the gateway stopped and ask for help in the project issue tracker.

### Binding authorisation and restart behaviour

A Nostr message is accepted only when its sender public key and chat public key exactly match a binding row for the assistant's account and the owner identity. Everything else is ignored, with only the private audit trail recording a refusal. The sender and chat are the same public key in a one-to-one NIP-17 conversation.

The gateway persists a cursor and delivery receipt per event. On restart it catches up from the cursor, bounded to the last seven days and by relay retention. Duplicate events are dropped; the same inbound message does not trigger a second reply. Replies that may have been published before a crash are reported as uncertain rather than blindly resent.

During a turn, the gateway may publish a short-lived **kind 21059** ephemeral gift wrap containing an activity rumor such as `Working...`. NIP-59 defines kind 21059 as an ephemeral gift wrap that relays must not store. It exists so a client that subscribes to it can show that the assistant is working. Ordinary NIP-17 clients may ignore it, it is not a transcript, and it is not a delivery receipt. It does expose approximate activity time to relays.

### Receipts and their limits

`hc gateway receipts` reports stored receipt records. For Nostr:

- `delivered` means at least one relay accepted the published event. Relays acknowledge receipt, not human reading.
- `uncertain` means no relay acknowledgement was obtained, or the previous state was queued. The message may still have reached a client through a relay that answered later.
- `failed` means the publish did not succeed.

A relay can accept an event and later drop it. A client can receive it and never display it. Treat receipts as the best local evidence, not as proof of human delivery, and check the conversation before resending. This is also why HermitCrab prefers to report uncertainty instead of duplicating a message.

## Related

- [Telegram](telegram.md): the other private channel, with a bot token instead of keys.
- [Reminders](../user-guide/reminders.md): check that a reminder was scheduled and delivered.
- [Integrations](../advanced/integrations.md): channel configuration edge cases.
- [Gateway operations](../operations/gateway.md): lifecycle, single-writer rules and recovery.
- [Privacy and security](../privacy-and-security.md): what relays and model providers can see.
