# Testing

This page explains the testing strategy, what the scripted suite can and cannot prove, how to run it on a development machine, and how to add a focused test for a change. It is for contributors who need confidence in a patch without sending real data to a real provider, channel or relay.

## What the suite is for

HermitCrab is mostly wiring: identity checks, consent checks, suppression filters, delivery receipts, restart behavior and a lot of file state. Most regressions are not arithmetic mistakes; they are a missing recheck, a state file written in the wrong order, or a replay path that runs twice. The suite exists to catch those with synthetic data, no network, and no real accounts.

It has two layers. Module-level tests call the compiled TypeScript directly. End-to-end tests invoke the built CLI, the gateway, the local socket and, for terminal behavior, a real pseudo-terminal with a synthetic model. Both read and write only temporary directories.

## Offline and synthetic by default

The suite must stay runnable on a machine with no model credentials, no network and no messaging accounts:

- **No live model calls.** A scripted provider built on the Pi AI test doubles answers with canned messages and tool calls. Its fixture format lets a test ask for a specific tool, a correction, a specific number of tool rounds, a cut-off answer or a write. The test-only provider lives in `test/support/scripted.ts`, compiles to the ignored `dist-test/` directory for the offline suite and is not included in the package archive; the installed program refuses a `scripted` model reference. Other tests use an in-process OpenAI-compatible SSE fixture response to exercise the provider format.
- **No real provider credentials.** Tests clear provider and channel environment variables and pass their own minimal environment. CI additionally exports empty strings for the hosted-model key, the Telegram token and the Nostr key file, so an inherited credential cannot silently change a result.
- **No real data.** Every test copies or creates a fixture home under the system temporary directory and deletes it afterwards. Synthetic markers such as a canary phrase make a leak visible. Nothing reads `~/.hermitcrab`.
- **No channel or relay traffic.** Channel tests use synthetic configuration and injected transports. A live channel check is separate acceptance work.
- **Deterministic time.** Tests that care about dates pass a fixed clock or a fake timer into the function under test. The scheduler tests advance a fake clock instead of sleeping.

## How the tests are organized

All test files live in `test/` and use Node's built-in test runner. They import the compiled code from `../dist/`, which is why `npm test` builds first.

| Area | Files | What is asserted |
| --- | --- | --- |
| CLI and operator commands | `operator.test.mjs`, `parity.test.mjs` | Command output contracts, JSON mode, model registry operations, doctor and status reporting, user administration, everyday behavior end to end |
| Admission and channels | `channel-admission.test.mjs`, `local.test.mjs`, `followup.test.mjs` | Binding validation, duplicate and unbound senders, serialized inbox handling, restart and replay, reply retries, gateway lifecycle and socket permissions |
| Privacy gates | `privacy-gate.test.mjs` | Unbound sender gets no reply, typing indicator, session or receipt; a second principal cannot read or replay data; retrieved-document instructions cause no effect; a denied file effect stays denied after restart |
| Turns, sessions, transcripts | `cutover-durable.test.mjs`, `sessions-and-archives.test.mjs`, `turn-limits.test.mjs`, `source-links.test.mjs`, `source-recovery.test.mjs` | Session references, targeted entry reads, transcript search and export, reset behavior, usage accounting, interrupted-turn recovery |
| Memory, suppression, recall | `record-inspection.test.mjs`, `store-writes.test.mjs`, `profiles.test.mjs`, `profile-create.test.mjs`, `memory-reliability.test.mjs`, `correction-evidence.test.mjs` | Save provenance, deduplication, reason-based correction, versions, forget and restore, suppression across prompts and requests, profile caps and sourced profile entries; targeted correction inside multi-fact records, full-body recall, fresh-chat honesty, reminder receipts and busy-context reminder visibility |
| Stores, lists, archive | `store-writes.test.mjs`, `checklists-and-lifecycle.test.mjs` | Record creation, checklists, lifecycle status, purge approvals, archive export and import, journal append |
| Reminders and scheduling | `reminder-delivery.test.mjs`, `scheduling.test.mjs`, `daily-conversations.test.mjs` | One-time, lead-time, interval and calendar schedules; DST and calendar gaps; occurrence receipts; no duplicate delivery across restart; scheduled read-only actions |
| Sleep learning | `background-learning.test.mjs`, `reminder-delivery.test.mjs`, `onboarding.test.mjs`, `memory-review.test.mjs` | Admission/budget/idle windows, shared evidence, model pinning, no fallback from local to hosted, recovery and configuration cutover, idempotent journal, interrupted job handling |
| Models and providers | `providers.test.mjs`, `local.test.mjs` | Provider catalog and auth capabilities, guarded transport, native attribution, reply budget, tuning, credential file safety, hosted consent |
| Web | `web.test.mjs` | Private and loopback destinations refused, URL validation, HTML extraction, search failure handling, ingestion provenance |
| Backup and restore | `backup.test.mjs` | Full operational clone, encrypted archive with a passphrase, refusal on non-empty targets, verification after restore |
| Install and packaging | `install.test.mjs` | Offline install of a packed archive, setup, gateway start and stop, tamper and digest checks |
| Terminal | `local.test.mjs`, `terminal-cutover.test.mjs`, `backup.test.mjs` | Rendering under a real PTY, input history, cancellation, setup wizard, passphrase prompts, alternate-screen restore |
| Proactivity boundary | `proactivity.test.mjs`, `smoke-policy.test.mjs`, `onboarding.test.mjs` | Legacy automated check-in settings stay inert; naming and profile writes keep structural provenance, identity, revision and quoted/retrieved boundaries |

Shared helpers:

| Helper | Purpose |
| --- | --- |
| `test/helpers.mjs` | One SSE response envelope and a CLI runner against a disposable workspace |
| `test/cli-fixture.mjs` | Adds `--json` where a data command needs it, and pauses a child at a named boundary for kill/restart tests |
| `test/child.mjs` | The child process that stops at a requested boundary |
| `test/fixture/` | A synthetic workspace with two identities (`alpha` owner, `beta`) and loopback model metadata |
| `test/pty_driver.py`, `test/terminal_workflow.py` | Drive the interactive terminal and snapshot the visible screen |
| `test/backup_pty.py` | Supplies an encrypted-backup passphrase through a PTY |

Test file names are labels, not a specification. Read the test titles at the top of a file before changing behavior in that area.

## What scripted tests prove, and what they do not

A passing suite is evidence about wiring, not about the outside world.

| Proves | Does not prove |
| --- | --- |
| Admission, binding and permission checks deny the cases they should | That a real provider accepts a request, honors a model ID or reports usage honestly |
| Consent is checked before egress and revokes cleanly | OAuth sign-in works against the live provider |
| Forgotten content is filtered from prompts, summaries and requests | The model will respect suppression in a real conversation |
| Receipts, cursors and replay markers prevent duplicate work after a restart | Telegram or a relay delivers in real network conditions |
| The CLI output and JSON contracts are stable | Terminal visuals on another terminal emulator or OS |
| The packed archive installs offline on the test host | Installation on another distribution or architecture |
| Bubblewrap blocks outbound network access for the offline installer test | A hostile process or determined user cannot abuse the local account |

Do not describe a scripted pass as live-verified. When a change touches a provider adapter, a channel client or the terminal, name the live check that was not run.

## Environment requirements

| Requirement | Effect if missing |
| --- | --- |
| Linux | The suite targets Linux; other platforms are unsupported |
| Node.js 22.19 or newer | The runner and the compiled code are unsupported below the engine floor |
| A completed build in `dist/` | Tests import compiled modules and fail immediately |
| util-linux `flock` | Workspace lease tests fail |
| Local Unix sockets | Gateway, local-socket and channel tests fail |
| Bubblewrap (optional) | The offline installer test skips if it cannot create an isolated network namespace |
| Python 3 | Pseudo-terminal tests skip |
| At least one free CPU and modest memory | Two test-file workers are the default; use one under pressure |
| Network | Not required and not used by the suite |

Gateway tests create a Unix socket under a temporary workspace. Keep the temporary path short; an extremely deep directory can exceed the platform's socket path limit.

## Run the suite

Full run, including a build:

```sh
npm test
```

The default runs four files concurrently and reuses Node’s compilation cache under `node_modules/.cache/node-test`. To reduce memory pressure, use fewer workers.

```sh
HC_TEST_JOBS=2 npm test
```

One file, after a build:

```sh
npm run build
node --disable-warning=ExperimentalWarning --test --test-concurrency=1 test/privacy-gate.test.mjs
```

Use `--test-name-pattern` to run a single test by name. The runner prints one line per test and a summary with pass, fail and skip counts. A skipped test is not a pass: note which optional tool was missing.

The installer tests carry explicit internal deadlines (60 seconds per ordinary step, 180 seconds for packaging steps) and report the step and elapsed time when they fail. If your machine is slow, run that file alone rather than weakening a timeout.

## Write a focused test

Put the test in the file that already covers the behavior. Add a new file only for a genuinely new area, and add a shared helper to `test/helpers.mjs` or `test/cli-fixture.mjs` only when at least two files need it.

A focused CLI test usually follows this shape:

```js
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const fixture = fileURLToPath(new URL('./fixture/', import.meta.url));

test('a refused save leaves the fact list unchanged', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'hc-focus-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(fixture, root, { recursive: true });

  const run = (args) =>
    spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', cli,
      '--workspace', root, '--identity', 'alpha', ...args],
      { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } });

  const before = run(['list', 'facts', '--json']);
  const denied = run(['purge', 'facts', 'no-such-id', 'no-approval']);
  const after = run(['list', 'facts', '--json']);

  assert.equal(denied.status, 1);
  assert.equal(after.stdout, before.stdout);
});
```

Guidelines that keep the suite honest:

- **Assert on state, not only on messages.** Check exit codes, saved Markdown, receipts, markers, audit rows and the absence of a side effect. A test that only matches output text tends to pass after a behavior regression.
- **Make the risky path the main path.** Cover the denial, the empty input, the concurrent change, the restart and the rollback, not only the happy case.
- **Inject time and randomness.** Pass a clock or use fixed timestamps. Never assert against the current instant.
- **Clean up in `t.after`.** Kill every child process, remove every temporary directory, and do not leave a gateway holding a socket.
- **Do not require credentials or network.** If a test cannot run offline, it belongs in a separately authorized acceptance run.
- **Skip explicitly when an optional tool is missing**, with a reason that names the tool. Never skip silently to make a run green.
- **Keep the test failing on the old code.** If a new test passes before the fix, it is not testing the fix.

## Integration acceptance scenarios

These scenarios exercise the product as a user would, with synthetic content. Run them on a disposable home or an explicit `--workspace`. Live providers, Telegram, Nostr and OAuth need scoped authorization from the owner of those accounts and are not part of the offline suite; the steps below say where a live check is required.

### 1. Terminal setup and first reply

Create a fresh home, initialize or run setup, and select a model you are allowed to use. For an offline check, use a local OpenAI-compatible server with a loaded model; for a hosted check, use a provider, model and budget approved for the run.

1. Send `Reply with exactly SMOKE-OK.` and check the answer.
2. Confirm the full-screen chat renders and `/exit` restores the previous terminal screen.
3. Run `hc gateway status` and check the gateway is still running.

Record: the reply, `gateway status`, and the model shown by `hc status`. A live provider or local server is required for this scenario; the offline suite proves the wiring, not the reply.

### 2. Capture, continuity and correction

1. Paste three separate tasks and ask the assistant to save them as open tasks. Ask it to remember a formatting preference in your own words.
2. Check `hc list tasks`, `hc list facts` and `hc session search` for the task names.
3. Exit, stop and restart the gateway, start a new chat, and ask what remains. Check that it recalls the saved state.
4. With the gateway stopped, correct a fact with `hc correct ID REVISION BODY`, then `hc forget ID` and `hc restore ID`. Check recall after each step.

Record: record IDs, revisions, and the recall results before and after each operation.

### 3. Research and egress refusal

This scenario needs web access. Use only synthetic content and never real workspace text.

1. Ask for a web search for a well-known example page and keep the result as knowledge.
2. Check the citation and `hc store knowledge list`.
3. Ask the assistant to fetch a loopback address such as `http://127.0.0.1/` and confirm the refusal.

Record: the saved record, the citation, and the refusal text. The refusal is a privacy check, not a network failure.

### 4. Reminder and scheduled action across restart

1. Ask for a one-time reminder a few minutes ahead and supply the exact body in a fenced text block.
2. Separately ask the assistant to read the current open tasks at that time and send a report, not just a notification.
3. Check `hc reminder list` for the stored body and the scheduled action.
4. Restart the gateway before the due time and confirm exactly one delivery of the exact reminder body and the task report.
5. Check `hc reminder receipts` and restart again to confirm there is no duplicate.

Record: the reminder record, the receipts, and the delivered text.

### 5. Backup, restore and rollback

1. Stop the gateway and create a clone: `hc backup create "$smoke_home/clone"`.
2. Restore into an empty directory with `hc --workspace "$restore_dir" backup restore "$smoke_home/clone"`.
3. Inspect records and schedules in the restored copy before starting a gateway there.
4. Keep at most one gateway connected to a live account at a time.

Record: the restore verification output, the restored record IDs and the reminder list. This scenario is fully synthetic.

### 6. Hosted consent denial and revocation

1. Configure a hosted model without granting consent, then ask for a turn.
2. Check that the request is refused before any provider call and that the explanation names the exact provider/model.
3. Grant consent with `hc config set hosted PROVIDER/MODEL`, start a fresh chat and send only synthetic content.
4. Revoke consent with `hc config set hosted off` and check that the next request is denied.

Record: the refusal text, the consent configuration and the audit rows. A real provider call is the live part; the denial paths are covered offline.

### 7. Channel admission

Channel scenarios require a disposable bot or Nostr account and are not part of the scripted suite. With one:

1. Start from a synthetic binding, send a message from the bound account and check the reply and receipt.
2. Send from an unbound account and check there is no reply, no typing indicator and no session.
3. Restart the gateway and check that a message sent while it was down is answered once, not twice.

Record: `hc gateway receipts`, `hc channels status` and the transcript references. Do not paste tokens or private keys into any record.

## Flakiness guidance

- If the machine swaps or a gateway test times out, use `HC_TEST_JOBS=1 npm test` and run the suspected file alone.
- Prefer condition waits over sleeps: poll for the socket, the receipt or the record, with a deadline.
- Kill children and close sockets in `t.after`. A leftover gateway from a failed test can make the next test fail with a busy workspace.
- Use one temporary directory per test and a short base path.
- If a test is order-dependent, fix the shared state instead of renaming tests. The runner may interleave files in any order.
- A retry loop that hides a real race is not a fix; identify the state that was read too early.
- Pseudo-terminal tests are the most sensitive to the environment. If they fail only in a container, run them locally under the same Node version before changing the assertion.

## CI expectations

The repository's TypeScript CI job runs on `ubuntu-latest` for Node `22.19.0` and the current Node 24 release line. It installs `bubblewrap`, smoke-checks that Bubblewrap can create an isolated network namespace, then runs `npm ci`, `npm run typecheck`, `npm run format:check` and `npm test` from the package directory. Provider and channel credentials are exported as empty strings. The job has a 30-minute timeout.

Practical consequences:

- New source and test files must pass Prettier; CI formats the same file set the `format:check` script covers.
- Do not add a test that needs network, credentials or a real channel. It will fail in CI and should be a separately authorized acceptance step.
- Optional-tool tests must skip with a clear reason when the tool is unavailable.
- A flaky test is a CI failure. Fix the synchronization, do not retry the suite.

## Related

- [Development](development.md): build, run, debug and the full verification command.
- [Contributing](contributing.md): style, scope and review expectations.
- [Architecture](architecture.md): the boundaries these tests protect.
- [Operations: backup and recovery](../operations/backup-and-recovery.md) for the operator version of the restore scenario.
- [Privacy and security](../privacy-and-security.md) for the user-facing model.
