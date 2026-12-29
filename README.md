# HermitCrab

HermitCrab is a local-first personal assistant with editable Markdown memory,
reminders, terminal chat, and Nostr and Telegram channels. Your workspace stays
on your machine; hosted models receive the data you send them.

## Linux public beta

This beta is for recent 64-bit Linux on x86_64 and arm64. Expect bugs. Use
noncritical data and verify important reminders. Choose your model through Pi;
model capabilities and costs vary.

The installer needs `curl`, util-linux `flock`, `tar`, `gzip`, and about 1 GB of
free disk space. It uses Node.js 22.19 or newer with npm, or installs a private
Node runtime if needed. macOS and Windows are not supported in this beta.

Once the prerelease is published, install with:

```sh
(f=$(mktemp) && trap 'rm -f "$f"' EXIT && curl -fsSL --proto '=https' --proto-redir '=https' https://github.com/talvasconcelos/hermitcrab/releases/download/v0.2.0-beta.4/install.sh -o "$f" && sh "$f")
```

See the [quickstart](v2/QUICKSTART.md) for setup, manual download and checksum
verification, and [known limitations](v2/docs/known-limitations.md) before relying
on the beta. Report problems on the [issue tracker](https://github.com/talvasconcelos/hermitcrab/issues).

## Coming from the Python release

Start fresh: there is no migration. Both versions use `~/.hermitcrab`. Stop the
old gateway and services, then rename that folder to an unused backup name (or
delete it only if you intend to lose its contents). Start setup with the original
path vacant. Never run both gateways on the same accounts.

To roll back, stop the beta, move its workspace aside, and restore the old folder
and Python service. The [Python release instructions](https://github.com/talvasconcelos/hermitcrab/blob/302de67098d003b04a78a142a285e571bc26db0a/README.md)
remain available at the preserved Python revision.

For source installation and development, see the [v2 README](v2/README.md).
