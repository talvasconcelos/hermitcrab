# Development

This page takes you from a fresh checkout to a working local build, a disposable test workspace, and the checks a change must pass. It is for contributors who work on HermitCrab itself. It does not cover installing the product for daily use; that is in [installation](../getting-started/installation.md).

## Requirements

| Requirement | Why | Check |
| --- | --- | --- |
| Linux | The runtime uses Linux process locking and Unix sockets. macOS and Windows are not supported. | `uname -s` |
| Node.js 22.19 or newer | The package declares `engines.node >= 22.19.0`; the source checkout and tests need a supported Node.js (the installer supplies a private copy when it is missing). | `node --version` |
| npm | Installs dependencies and creates the local `hc` link. | `npm --version` |
| util-linux `flock` | Enforces one writer per workspace. | `command -v flock` |
| Bubblewrap (optional) | Runs the offline installer test in an isolated network namespace; the test skips if unavailable. | `command -v bwrap` |
| Python 3 | Only needed for the pseudo-terminal tests; those tests skip when it is missing. | `python3 --version` |

Both Node.js and npm must be on `PATH`; confirm them with `node --version` and `npm --version` before the first build. Distribution packages of Node can be older than the required 22.19, so install a current Node.js from its official download site or a version manager, then confirm both commands.

A desktop session is not required. A container or server can work as long as it can bind a Unix socket and create the temporary directories under `$TMPDIR`.

## Set up a checkout

All commands on this page run from the **package directory**: the directory that contains `package.json` and `src/`. In this beta tree that directory is a subdirectory of the repository, not the repository root, so change into it before running any command below. The repository root is not the package: npm, the compiler and the test runner all need the package directory as their working directory.

```sh
git clone https://github.com/talvasconcelos/hermitcrab.git
cd hermitcrab/v2
npm ci
npm run build
npm_config_prefix="$HOME/.local" npm link
export PATH="$HOME/.local/bin:$PATH"
hc --help
```

`npm ci` installs exactly the versions in `package-lock.json`. `npm run build` compiles TypeScript into `dist/` and writes the build stamp. `npm link` uses the npm global prefix, which is usually root-owned; setting `npm_config_prefix` to a directory you own avoids a permission error, and npm links the `hc` binary into `$HOME/.local/bin`. Add that directory to `PATH` for the current shell and in your shell profile if you want `hc` everywhere.

If you prefer not to link, every command works as `node --disable-warning=ExperimentalWarning dist/cli.js ...` from the package directory.

## Run from source

The linked `hc` and the built `dist/cli.js` are the same program. The CLI selects the default workspace `~/.hermitcrab` and identity `owner` unless you pass flags:

```sh
hc --workspace /tmp/hc-dev/ws status
hc --workspace /tmp/hc-dev/ws chat
```

The workspace directory must already exist. Create it with `mkdir -p` before pointing `--workspace` at it. A missing workspace path is refused instead of created, which prevents a typo from producing a second home.

For development, always work in a disposable home or an explicit `--workspace` directory. The default location is the owner's real data. To isolate the whole CLI, including its configuration and the gateway it starts:

```sh
dev_home=$(mktemp -d)
export HOME="$dev_home"
ws="$dev_home/ws"
mkdir -p "$ws"
hc --workspace "$ws" init
hc --workspace "$ws" doctor
hc --workspace "$ws" chat
```

`hc init` creates an empty owner workspace with profile files and memory categories. `hc chat` starts a local gateway automatically and connects the terminal to it. A fresh workspace with no model opens setup first, so the first conversational step is choosing a model, not failing a turn.

To use the default `~/.hermitcrab` layout under a disposable home instead of an explicit workspace, keep the `HOME` override and drop `--workspace`. The old shell-function recipe still works:

```sh
smoke_home=$(mktemp -d)
hc_bin=$(command -v hc)
hc() { HOME="$smoke_home" "$hc_bin" "$@"; }
hc setup
hc chat
```

When you are finished, exit chat with `/exit`, stop the gateway with `hc gateway stop` if you started one, and delete the disposable home. Never point a probe at `~/.hermitcrab` or at the owner's credentials.

## Build artifacts

`npm run typecheck` runs the compiler with `--noEmit` for both `src/` and `test/support/` and catches type errors only. `npm run build` cleans `dist/` and `dist-test/`, compiles production code to `dist/`, compiles the test-only scripted provider from `test/support/scripted.ts` to the ignored `dist-test/` directory for the offline suite, and then runs `scripts/stamp-build.mjs`, which writes `dist/build.json`. The stamp combines the package version, the short Git revision when metadata is available, and a hash of the compiled production JavaScript, for example:

```text
"0.2.0-beta.4+74b74243c01d+5d165ab8f158"
```

Debug audit rows and gateway diagnostics include that stamp, so a log from a built tree identifies the exact code. `dist/` is ignored by Git; do not commit it.

## Identify the running build

Run `hc --version` (or `hc version`) to print the installed build stamp; with `--json` it returns `{version, build}`. The stamp is also stored in `dist/build.json` in the package directory, which you can read directly:

```sh
cat dist/build.json
```

For an installed package, read the same file under the npm prefix; the default prefix is `~/.local`:

```sh
cat "$HOME/.local/lib/node_modules/hermitcrab/dist/build.json"
```

Adjust that path if the package was installed under `HERMITCRAB_INSTALL_PREFIX` or another npm prefix. The first field of the stamp is the version from `package.json`; read that file when you need the bare release number, and read the full stamp when you need to distinguish two builds of the same release. Use the stamp when reporting a problem or recording a rollback point; debug audit rows and gateway diagnostics carry the same value.

## Run tests

```sh
npm test
```

`npm test` builds first and then runs every `test/*.test.mjs` file with Node's test runner, capped at four concurrent files by default. The build step matters: the tests import from `dist/`, so a source edit is invisible to a test run until it is compiled. If you run a single file directly, build first:

```sh
npm run build
node --disable-warning=ExperimentalWarning --test --test-concurrency=2 test/proactivity.test.mjs
```

Use `--test-concurrency=1` if the machine is short of memory. The suite is offline and synthetic; see [testing](testing.md) for what each area covers, which tests skip without extra tools, and how to add a focused test.

## Debugging

Set `HERMITCRAB_DEBUG=1` on the process that runs the turn. For the gateway:

```sh
HERMITCRAB_DEBUG=1 hc serve
```

For a standalone CLI turn, put the variable on that command. Restart the gateway without the variable to turn tracing off. Debug mode adds diagnostic events and the build stamp to the audit trail; it never logs message bodies, raw tool arguments or credentials.

The audit trail is `system/hermitcrab/audit/audit.jsonl` inside the workspace. Read it through the CLI:

```sh
hc --workspace "$ws" audit list --limit 20
```

Representative rows look like this (values are synthetic):

```text
{"ts":"...","event":"owner.attempt","identity":"owner","command":"forget","id":"..."}
{"ts":"...","event":"memory.forgotten","identity":"owner","id":"...","rows":1}
{"ts":"...","event":"owner.result","identity":"owner","command":"forget","id":"...","status":"forgotten"}
```

In debug mode the same rows also carry `"build":"<stamp>"`. Gateway warnings include a timestamp and a run ID. External sends report the attempt count, duration and a fixed failure cause, plus Telegram's HTTP status when available.

For a quick state report use the commands that are safe while the gateway runs:

```sh
hc --workspace "$ws" status
hc --workspace "$ws" doctor
hc --workspace "$ws" channels status
hc --workspace "$ws" gateway status
hc --workspace "$ws" gateway receipts
hc --workspace "$ws" reminder receipts
```

`doctor` checks configuration, consent and whether credentials are present without sending a model request. It cannot tell you whether a provider will accept a live turn. Treat its output as configuration evidence, not a network test.

## Inspect Pi sessions

Conversation state lives in `system/hermitcrab/pi.sqlite`. Use the CLI rather than editing the database:

```sh
hc --workspace "$ws" session list
hc --workspace "$ws" session show REF
hc --workspace "$ws" session search TEXT
hc --workspace "$ws" session export REF
hc --workspace "$ws" history
```

A session reference identifies the workspace, identity and conversation; commands accept the same reference shape they print. `session failure` returns a redacted model failure for an interrupted turn. The SQLite schema and the conversation documents are owned by Pi Durable and are not a compatibility surface, so do not write to `pi.sqlite` and do not depend on table names in tooling.

## Package a release candidate

`npm pack` runs the build through the `prepack` script and produces a Linux package. It bundles the compiled CLI, the install script, the service unit and the installed production dependencies, so the recipient does not need a checkout or a dependency download. The test-only scripted provider and `dist-test/` are not packaged. A dry run lists the archive contents without leaving a file behind:

```sh
npm pack --dry-run --ignore-scripts
npm pack
```

The real archive is `hermitcrab-<version>.tgz`. Install it locally with:

```sh
bash install.sh "$PWD/hermitcrab-0.2.0-beta.4.tgz"
```

The installer verifies a sibling `SHA512SUMS` when present, requires `flock`, uses Node 22.19+ with npm when available or downloads a verified private runtime, installs under `$HERMITCRAB_INSTALL_PREFIX` (default `~/.local`), verifies `dist/cli.js` and the `hc` launcher, and then either opens `hc` or prints the next commands. Set `HERMITCRAB_NO_WIZARD=1` to keep it from opening the wizard in a terminal and `HERMITCRAB_NO_PATH_SETUP=1` to avoid profile edits.

> **Release copy:** the published `install.sh` embeds the pinned HTTPS archive URL and SHA-512 digest as defaults, so running it with no arguments downloads and verifies the release archive (or still prefers a sibling local archive). Generate that copy from `install.sh` after packing and recording the digest:
>
> ```sh
> node scripts/release-install.mjs https://github.com/talvasconcelos/hermitcrab/releases/download/v0.2.0-beta.4/hermitcrab-0.2.0-beta.4.tgz <128-char-sha512> /path/to/install.sh
> ```
>
> Explicit local archive paths and `HTTPS_URL EXPECTED_SHA512` remain supported.

Reinstalling replaces the program under the prefix. It does not touch the workspace, vault, model credentials or the assistant key. A package you built yourself is not signed; publish and verify the digest separately from the archive. The public beta supports Linux x86_64 and arm64 only and starts with a fresh workspace; there is no migration from the earlier Python product.

## Dependency baseline and upgrades

Dependencies are pinned exactly, with no ranges, and `package-lock.json` is committed:

| Group | Pinned versions |
| --- | --- |
| Pi family | `@earendil-works/pi-durable`, `pi-ai`, `pi-coding-agent`, `pi-mcp`, `pi-schema`, `pi-tui`, `chord` at `1.12.0` |
| Runtime libraries | `age-encryption` 0.3.1, `nostr-tools` 2.26.1, `tar` 7.5.24, `yaml` 2.9.1 |
| Development | `typescript` 7.0.2, `prettier` 3.10.1, `@types/node` 22.20.7 |

The Pi packages are upgraded together. They are one release train, and mixing versions makes the runtime seam and the provider catalog disagree. Pi Durable sends only changed prompt sections and tool declarations when a conversation already exists, and the terminal UI depends on the TUI release for transcript redraw behavior.

Upgrade in this order:

1. Stop the gateway, then make a private operational clone with `hc backup create PATH` using the current build.
2. Update the pinned versions in `package.json`, run `npm install` to refresh the lockfile, and read the upstream changelogs for the packages you bumped.
3. Run `npm run build`, the focused tests for the affected area, then the full check below.
4. Open an existing workspace with the new build only after the backup exists. Pi Durable migrates an older database when it opens it, so a database written by the new release is not meant to be opened by older Pi Durable builds.
5. If you need to roll back, restore the pre-upgrade backup with the previous executable instead of pointing the older build at the migrated database.

HermitCrab stores its own operational files next to `pi.sqlite`; keep them with the workspace when you copy or restore it.

## Verify changes

Run this from the package directory after the last edit:

```sh
npm run typecheck && npm test && npm run format:check && git diff --check
```

The command chains every gate, so the first failure stops the run:

- `typecheck` and `build` compile the whole source tree.
- The Node test run executes the installer tests first, then the remaining suite with four test-file workers by default. Set `HC_TEST_JOBS=1` if the machine is under memory pressure.
- `format:check` runs Prettier over `src/**/*.ts`, `test/*.mjs`, the README, `package.json`, `package-lock.json` and `tsconfig.json` and fails on any difference.
- `git diff --check` rejects whitespace errors.

Gateway tests need local Unix sockets. The offline installer test needs Bubblewrap and skips when it or unprivileged network namespaces are unavailable. Pseudo-terminal tests need Python 3 and skip when it is missing. A full run on a quiet Linux machine with the tools installed is the expected developer baseline. See [testing](testing.md) for the exact skip conditions.

## File and directory conventions

| Path | Convention |
| --- | --- |
| `src/` | One module per responsibility. Subdirectories group the Pi runtime integration (`src/pi/`) and memory (`src/memory/`). |
| `test/` | One test file per behavior area, shared helpers, fixture home, PTY drivers. |
| `scripts/` | Build-time helpers only. |
| `deploy/` | The optional systemd user unit. |
| `dist/` | Generated. Ignored by Git. |
| `docs/` | Published documentation. Changes to user-facing behavior update the linked page there. |

Keep generated state out of the tree. Tests and probes use temporary directories, and the default workspace stays under the real home only for actual use.

## Common pitfalls

- **Running commands from the repository root.** The TypeScript package is a subdirectory of the repository, not the repository root. Run `npm ci`, `npm run build` and the checks from the package directory that contains `package.json` and `src/`.
- **Testing a stale build.** Focused `node --test test/foo.test.mjs` runs do not rebuild. Run `npm run build` first.
- **Using the real home.** Every probe and every test must use a disposable home or an explicit `--workspace`. The default workspace holds owner data.
- **A missing workspace path.** `--workspace` requires an existing directory; create it with `mkdir -p`.
- **A busy workspace.** The gateway holds the writer lease. Read-only commands still work. For a mutation, stop the gateway with `hc gateway stop`; a few owner commands can also be forwarded to the running gateway.
- **Starting chat before a model exists.** A fresh home routes to setup. Pick a model there, or add one with `hc model add NAME PROVIDER MODEL`, then start chat again.
- **A read-only npm cache.** In a restricted container, npm may fail with `EROFS` when it cannot write under `~/.npm`. Point `npm_config_cache` at a writable temporary directory for that run.
- **Missing installer test tool.** Install `bwrap` to run the offline installer test.
- **Looking for a version command.** Run `hc --version` (or `hc version`), or read `dist/build.json` and `package.json` as described in [Identify the running build](#identify-the-running-build).
- **Second gateway for the same account.** A workspace lock prevents two gateways on one workspace, but it cannot stop a second workspace from using the same bot token or Nostr account. Keep one live account per delivery route.
- **Publishing internal notes.** Private planning notes, verification evidence and review reports are not product documentation. Keep them out of the published pages and do not link to them from user-facing content.

## Related

- [Architecture](architecture.md): modules, Pi boundaries and data flow.
- [Testing](testing.md): test areas, fixtures, acceptance scenarios and CI expectations.
- [Contributing](contributing.md): style, dependency and review expectations.
- [Operations: diagnostics](../operations/diagnostics.md) for production checks.
- [Operations: upgrades](../operations/upgrades.md) for user-facing upgrade guidance.
- [Reference: commands](../reference/commands.md) for the complete command list.
