Review partially complete: 78 finding(s); 2 of 73 selected item(s) failed.

─── v2/src/audit.ts:37-37 ───
[maintainability · low] String fields are silently truncated to 200 chars with no marker. For an
evidence trail this stores identifiers/digests in an altered form without any indication, which can
mask the very value being recorded. Prefer rejecting over-limit values, or append an explicit
truncation marker.



─── v2/src/policy.ts:15-15 ───
[style · low] The capability allow-list is named `identity`, which collides with the identity/owner
concept used throughout this module and reads confusingly in `permitted`
(`identity.includes(capability)` looks like a per-identity check). Rename to something like
`identityCapabilities` to avoid future misuse.

- const identity: Capability[] = [
+ const identityCapabilities: Capability[] = [


─── .github/workflows/ci.yml:33-33 ───
[other · low] 15 minutes looks tight for what this job does: `npm ci` (bundled production deps),
`tsc` twice (typecheck + build inside `npm test`), then ~67 `test/*.test.mjs` files at
`--test-concurrency=2` on a 2-vCPU runner. Several tests spawn child processes with 15–30 s internal
timeouts, and `test/install.test.mjs` allows up to 180 s for `npm pack` alone. If the budget is
exceeded the job reports as a timeout/cancellation rather than a test failure, which reads as an
infrastructure flake. Consider 25–30 minutes.

-     timeout-minutes: 15
+     timeout-minutes: 30


─── v2/.gitignore:3-3 ───
[maintainability · low] The documented packaging flow (`npm pack --ignore-scripts` from `v2/`, see
README) writes `hermitcrab-v2-<version>.tgz` into `v2/`, which is currently untracked but not
ignored — an easy accidental commit of a multi-megabyte bundled archive. Adding `*.tgz` (or
`hermitcrab-v2-*.tgz`) covers it.

  *.sqlite*
+ *.tgz


─── v2/src/channel-transport.ts:441-445 ───
[bug · low] `realpathSync(homedir())` can throw a raw `ENOENT` if HOME is unset or points to a
missing directory, before any `keyGuidance` refusal. This runs merely resolving the default key path
(reached from gateway startup / `ensureGateway`), so an unusual environment crashes with an
unhandled `Error` instead of the friendly refusal. Guard it with try/catch and throw `Refusal`.

-     join(
-       realpathSync(homedir()),
-       '.hermitcrab-v2-nostr',
-       ws.binding.workspace + '.key',
-     )
+ export function nostrKeyPath(ws: Workspace) {
+   if (process.env.HERMITCRAB_NOSTR_KEY_FILE !== undefined)
+     return process.env.HERMITCRAB_NOSTR_KEY_FILE;
+   let home: string;
+   try {
+     home = realpathSync(homedir());
+   } catch {
+     return refuse(keyGuidance);
+   }
+   return join(home, '.hermitcrab-v2-nostr', ws.binding.workspace + '.key');
+ }


─── v2/src/provider-auth.ts:77-78 ───
[maintainability · low] The `select` branch writes option lines to `process.stdout`, while prompts
(`ask`/`secret`) go through the injected `output`. `setup.ts`/`backup.ts` call
`interaction(process.stderr)`, so if `select` is ever used there the options would split across
streams (or pollute stdout in `--json` mode). Route them through `output` for consistency.

            for (const [index, option] of options.entries())
-             process.stdout.write(
+             output.write(


─── v2/src/operator.ts:754-754 ───
[maintainability · low] The `label` parameter is never read inside `walk`; it is only forwarded in
the recursive call (`walk(path, left - 1, label)`). It is dead/misleading state that suggests an
intended label distinction that does not exist. Drop it and call `walk(root, depth)`.

-   const walk = (at: string, left: number, label: string) => {
+   const walk = (at: string, left: number) => {


─── v2/src/background.ts:731-731 ───
[maintainability · low] The inner `check` guards its own `JSON.parse` with try/catch, but the
top-level `JSON.parse(body)` is unguarded. If `body` is a string that is not valid JSON (e.g. a
non-JSON fetch body), this throws a raw `SyntaxError` instead of the domain `Refusal` used
everywhere else in this module, which can surface as an unexpected crash. Wrap the top-level parse
and `refuse` on failure.

-     check(JSON.parse(body));
+     let parsed: unknown;
+     try {
+       parsed = JSON.parse(body);
+     } catch {
+       refuse('invalid background request');
+     }
+     check(parsed);


─── v2/src/operator.ts:842-842 ───
[maintainability · low] `ws.config()` on the previous line already read and validated
`workspace.json`, so this second read is guarded in practice, but it re-reads the file and relies on
a non-null assertion (`!`). If the file were replaced between the two reads (TOCTOU), `bytes()`
would return `undefined` and this would throw a raw `TypeError` instead of a `Refusal`. Consider
replacing the `!` with an explicit null check and reusing a single validated read.



─── v2/src/pi/files.ts:472-473 ───
[bug · low] `utf8` is created with `{ fatal: true }`, so `utf8.decode(next)` throws a `TypeError` on
a non-UTF-8 `/result` instead of returning falsy; the intended `refuse('shell result must be
nonempty UTF-8 text')` is never reached and the failure surfaces as a generic tool error. The buffer
is also decoded twice. Wrap the decode in try/catch and validate with a single decode.

-         if (writesResult && (!next || !utf8.decode(next) || next.includes(0)))
+         let validResult = false;
+         if (writesResult && next?.length && !next.includes(0)) {
+           try {
+             utf8.decode(next);
+             validResult = true;
+           } catch {
+             validResult = false;
+           }
+         }
+         if (writesResult && !validResult)
            refuse('shell result must be nonempty UTF-8 text');


─── v2/src/pi/guidance.ts:109-110 ───
[style · low] This is a nested ternary chain (`tier === 'full' ? … : tier === 'brief' ? … : ''`).
The project guideline disallows nested ternaries; prefer a small `if/else`/lookup to keep the
onboarding logic readable.



─── v2/test/local.test.mjs:1756-1757 ───
[maintainability · low] Duplicate assertion: `assert.equal(init.redirect, 'error');` is repeated on
adjacent lines. The second line is dead/redundant and misleadingly suggests a second property is
being validated. Keep a single assertion.

-     assert.equal(init.redirect, 'error');
      assert.equal(init.redirect, 'error');


─── v2/test/local.test.mjs:943-943 ───
[maintainability · low] The mapped callbacks in this `Promise.all` return nothing, so `chats` is
always `[undefined, undefined]` and `assert.equal(chats.length, 2)` is tautological — it does not
confirm both chats ran (the inner assertions do). Either have the callbacks return a value (e.g. the
stdout) and assert on it, or drop the unused `chats` variable/assertion.



─── v2/test/followup.test.mjs:4-6 ───
[maintainability · low] `readFileSync` is imported from `node:fs` but never used anywhere in this
file. Remove the unused import to avoid lint/unused-import failures and reader confusion.

    mkdtempSync,
-   readFileSync,
    rmSync,


─── v2/test/web.test.mjs:379-384 ───
[style · low] This three-level nested ternary for `summary` violates the project's "nested ternary
expressions are not allowed" rule and is hard to read. The same pattern recurs in the `prompt` on
line 411. Consider a lookup array/object keyed by `current` instead.

-     const summary =
-       current === 0
-         ? `Arkade Assets adds issued assets to Arkade. The article says offchain operations use signer validation without an external asset indexer; onchain asset transitions require indexers. [ArkLabs](${pages[0].url})`
-         : current === 1
-           ? `A VTXO is a virtual Bitcoin output, distinct from issued assets. Unilateral exit requires transaction data, broadcasting and confirmations, fees and timelocks, before batch expiry. The documented presigned BTC-only helper excludes asset-bearing VTXOs. [SDK](${pages[1].url})`
-           : `Mix dry leaves and vegetable scraps, keep the pile moist and exclude meat scraps. [Garden guidance](${pages[2].url})`;
+     const summaries = [
+       `Arkade Assets adds issued assets to Arkade. The article says offchain operations use signer validation without an external asset indexer; onchain asset transitions require indexers. [ArkLabs](${pages[0].url})`,
+       `A VTXO is a virtual Bitcoin output, distinct from issued assets. Unilateral exit requires transaction data, broadcasting and confirmations, fees and timelocks, before batch expiry. The documented presigned BTC-only helper excludes asset-bearing VTXOs. [SDK](${pages[1].url})`,
+       `Mix dry leaves and vegetable scraps, keep the pile moist and exclude meat scraps. [Garden guidance](${pages[2].url})`,
+     ];
+     const summary = summaries[current];


─── v2/src/cli.ts:96-96 ───
[documentation · low] The second column of the `usage` template mixes descriptions with additional
command syntax, so `hc --help` is ambiguous: `show ID` / `whats-left` on the `recall` line read as
descriptions of `recall`. The same pattern repeats (`journal list|show|append    reminder
add|list|...`, `channels status|npub    audit list [--limit N]`, `gateway start|status|stop|receipts
tick`, `archive export|import    approve ACTION ARGS | purge ...`), and several of those commands
end up with no description at all. Column alignment is also inconsistent (`index rebuild` is padded
far wider than `save CATEGORY TITLE BODY`). Since `commandHelp` already documents each of these,
consider keeping one command per line here with a consistently aligned description column (or move
these groups entirely to the `commandHelp` map) so the printed help describes the commands rather
than listing them ambiguously.



─── v2/src/cli.ts:359-359 ───
[bug · low] The `login` → `provider login` alias is expanded *after* the help block above, and
`commandHelp` has no `login` entry, so `hc login --help` falls into `helpTopic = ['login']`, finds
nothing and refuses with `unknown help topic; run help`. Move the alias expansion above the help
resolution (then `hc login --help` resolves `provider login` help via the `commandGroup` branch), or
add a `login` entry to `commandHelp`.



─── v2/src/cli.ts:249-250 ───
[maintainability · low] Classifying the whole `provider` group as read-only means the mutating
subcommands `provider login` / `provider logout` (which persist credentials and write audit rows,
see operator.ts:1138-1181) bypass both the writer lease and the `idle()` pending-turn guard, while
`model`/`config` achieve the same no-lease behavior explicitly through `settingsOnly`. The
credential file is separately `flock`-serialized so there is no corruption today, but the group-wide
rule silently exempts any future mutating `provider` subcommand. Prefer narrowing this to `provider
list|models` and adding `provider` to `settingsOnly` (so login/logout still work while a gateway
holds the runtime lease) — that keeps behavior but states the intent.



─── v2/test/pty_driver.py:94-98 ───
[test · low] The default (non-`bare`, non-`cancel`) path never reaps the child nor checks its exit
status, unlike the two branches above — it closes the fd and returns 0 unconditionally. The tests
that use this mode (`local.test.mjs` "a real pseudo-terminal pastes multiple lines as one message"
and the `/status` reminder test) assert `result.status === 0`, so that assertion can never fail: a
CLI that crashes or hangs after `/exit` still reports success, and the child is left unreaped.
Either wait for the child like the other branches, or use a bounded `waitpid(..., WNOHANG)` loop and
return a non-zero code if it hasn't exited.

      try:
          os.close(fd)
      except OSError:
          pass
-     return 0
+     _, status = os.waitpid(pid, 0)
+     return os.waitstatus_to_exitcode(status)


─── v2/test/backup.test.mjs:204-204 ───
[test · low] This alternation is so broad it would pass on almost any error mentioning "backup"
(including usage/argument errors). The source refuses with `invalid backup manifest`, so assert that
specific message to make the negative test meaningful.

-   assert.match(bad.stderr, /manifest|backup/);
+   assert.match(bad.stderr, /invalid backup manifest/);


─── v2/test/m655.test.mjs:179-179 ───
[maintainability · low] This `spawnSync` omits the environment scrubbing that the `run` helper above
applies (`OPENROUTER_API_KEY`, `HERMITCRAB_TELEGRAM_TOKEN`, `HERMITCRAB_NOSTR_KEY_FILE`,
`NODE_OPTIONS`). The revoked-identity assertions about "no leak" could therefore be affected by
ambient credentials or injected `NODE_OPTIONS` on the developer/CI machine, unlike every other
subprocess in this suite. Reuse `run` (or replicate the same env) for consistency.



─── v2/test/m5.test.mjs:46-46 ───
[maintainability · low] The `dataCommand`/`scripting` helpers (plus `run`/`json`) are copy-pasted
verbatim into `m65`, `m655`, `m655c`, `m655d` and `m7`, and the copies have already drifted (e.g.
different spawn flags, env handling, and timeout shape). A future change to which CLI commands emit
`--json` now requires synchronized edits in six files. Consider extracting these into a shared test
helper module so all suites stay consistent.



─── v2/test/m5.test.mjs:163-167 ───
[style · low] This is a nested ternary (`remove ? … : tick ? … : …`), which the project style rules
disallow. It appears again for `query` (lines 155-159) and makes the mock branching hard to read.
Consider replacing with an if/else or lookup.



─── v2/test/m3-stores.test.mjs:409-415 ───
[maintainability · low] This `refused(...)` call is duplicated verbatim from the block immediately
above it (same command, same token, same expected reason). It re-asserts nothing, which suggests a
copy-paste leftover — most likely the second call was meant to exercise a different token/condition
(e.g. an approval issued for another identity or fact). Either remove the duplicate or assert the
intended distinct case.



─── v2/test/m2.test.mjs:135-135 ───
[maintainability · low] The `input` parameter is dead: every call site (`pause(t, root,
'rename'|'forget-ledger'|'archive-staged'|'fetch', args)`) passes at most four arguments, so `if
(input) child.stdin.write(input)` never runs. Remove the parameter and the branch, or actually use
it (closing/writing stdin matters for any paused command that reads input, since the pipe is
otherwise left open).

    if (input) child.stdin.write(input);
+   child.stdin.end();


─── v2/test/m1.test.mjs:733-746 ───
[style · low] Three-level nested ternary for selecting the next scripted tool call — this is the
least readable part of the mock and is easy to get wrong when a request is inserted. A lookup array
keyed by request index expresses the same intent directly and keeps the call sequence visible.

-     const call =
-       requests.length === 1
-         ? {
+     const calls = [
+       {
-             name: 'tool_search',
+         name: 'tool_search',
-             arguments: { query: 'memory_inspect', limit: 1 },
+         arguments: { query: 'memory_inspect', limit: 1 },
-           }
-         : requests.length === 2
-           ? { name: 'memory_inspect', arguments: { id } }
-           : requests.length === 3
-             ? {
+       },
+       { name: 'memory_inspect', arguments: { id } },
+       {
-                 name: 'memory_correct',
+         name: 'memory_correct',
-                 arguments: { id, revision: inspected.revision, body },
+         arguments: { id, revision: inspected.revision, body },
-               }
-             : undefined;
+       },
+     ];
+     const call = calls[requests.length - 1];


─── v2/test/m1.test.mjs:601-606 ───
[style · low] Nested ternary mapping the corruption mode to the mutated base64 payload. A lookup
table makes the three intended mutations (prefix garbage, trailing newline, trailing padding)
explicit and avoids the indentation ladder.

-       intent.data[field] =
-         encoding === 'invalid-character'
-           ? `!${canonical}`
-           : encoding === 'whitespace'
-             ? `${canonical}\n`
-             : `${canonical}=`;
+       const corrupt = {
+         'invalid-character': `!${canonical}`,
+         whitespace: `${canonical}\n`,
+         'excess-padding': `${canonical}=`,
+       };
+       intent.data[field] = corrupt[encoding];


─── v2/src/archive.ts:403-407 ───
[style · low] This nested ternary is disallowed by the project style and makes an already dense
conflict block harder to read. Extract the counterpart mapping into a small helper (and the ternary
disappears).

-       const other = key.startsWith('fact:')
-         ? `forgotten:${key.slice(5)}`
-         : key.startsWith('forgotten:')
-           ? `fact:${key.slice(10)}`
-           : undefined;
+       const other = suppressionCounterpart(key);


─── v2/test/privacy-gate.test.mjs:171-171 ───
[bug · low] If `turn.lines` is empty (e.g. a CLI run that produced no JSON line), `turn.lines[0]` is
`undefined` and `line.answer` throws a `TypeError: Cannot read properties of undefined` before the
friendly assertion message is shown, obscuring the real failure. Guard the access.

-   assert.ok(line.answer, turn.error || 'missing CLI answer');
+   assert.ok(line?.answer, turn.error || 'missing CLI answer');


─── v2/src/setup.ts:205-210 ───
[style · low] Nested ternary expression; the project rules disallow nested conditionals. Flatten
into an if/else for readability.

-           const model =
-             scope === 'inherit'
-               ? defaultName
-                 ? configured[defaultName]
-                 : undefined
-               : configured[name];
+           let model;
+           if (scope === 'inherit') {
+             model = defaultName ? configured[defaultName] : undefined;
+           } else {
+             model = configured[name];
+           }


─── v2/src/setup.ts:290-297 ───
[style · low] Nested ternary expression; flatten into an if/else chain per the nested-conditional
rule.

-           const provider = local.size
-             ? local.size === 1 && !editSettings
-               ? [...local][0]
-               : await choose('Local connection', [
+           let provider: string;
+           if (local.size === 1 && !editSettings) {
+             provider = [...local][0];
+           } else if (local.size) {
+             provider = await choose('Local connection', [
-                   ...[...local].map((id) => ({ id, label: id })),
+               ...[...local].map((id) => ({ id, label: id })),
-                   { id: '--add', label: 'Connect another local server' },
+               { id: '--add', label: 'Connect another local server' },
-                 ])
-             : '--add';
+             ]);
+           } else {
+             provider = '--add';
+           }


─── v2/src/onboarding.ts:210-210 ───
[maintainability · low] This duplicates the identical `digest` regex already exported from
`workspace.ts`. Importing the shared constant avoids the two definitions drifting out of sync.



─── v2/src/workspace.ts:54-54 ───
[security · low] Unlike `boundedBytes()`, `bytes()` only lstat-checks the path and then calls
`readFileSync`, leaving a TOCTOU window (a swapped symlink can be followed) and no size cap. It is
used for owner-controlled files such as workspace.json/models.json, so a large or re-linked file can
consume memory or bypass the symlink refusal. Read through an fd opened with `O_NOFOLLOW` and
enforce a size limit as `boundedBytes()` does.



─── v2/src/onboarding.ts:382-382 ───
[bug · low] The suppression ledger is decoded with an unguarded `JSON.parse`; a corrupted or
zero-byte file throws a raw `SyntaxError` instead of the intended `Refusal`, surfacing as a generic
"workspace operation failed". `recover()` has the same issue with its `.unresolved` intent
(`JSON.parse(raw.toString())`). Wrap both parses so malformed input becomes `refuse(...)` like
`state()` does.

-     const rows: unknown = JSON.parse(raw.toString());
+     let rows: unknown;
+     try {
+       rows = JSON.parse(raw.toString());
+     } catch {
+       refuse('invalid profile suppression ledger');
+     }


─── v2/test/parity.test.mjs:1269-1269 ───
[test · low] If the MCP tool-ID format changes or the tool is not exposed, `match(...)` returns
`null` and this throws a generic `TypeError` before the intended boundary assertions run. Assert the
match is non-null and report a useful message.

-   const name = (await search(alpha)).match(/mcp__notes__tools_[a-f0-9]+/)[0];
+   const match = (await search(alpha)).match(/mcp__notes__tools_[a-f0-9]+/);
+   assert.ok(match, 'MCP notes tool was not exposed');
+   const name = match[0];


─── v2/test/m72-profiles.test.mjs:358-358 ───
[test · low] Building a regex from fixture prose is fragile: the recipes contain `.`, which matches
any character, and any future metacharacter would throw or match unintended text. Since these are
fixed literal sentences, use a plain substring check (e.g.
`assert.ok(!unrelated.fixed.includes(recipe))`) or escape the string before constructing the RegExp.



─── v2/src/policy.ts:64-65 ───
[bug · medium] `startsWith('..')` is a loose containment check: a path legitimately inside the root
whose relative name begins with `..` (e.g. `..foo`) yields `relative()` = `'..foo'`, which is
wrongly treated as outside. This misclassifies such inside paths (fail-closed for non-owners, or
downgraded from `identity` to `workspace` for owners). Check for the exact `..` segment instead. The
same fix should be applied to the `outer` check below (`outer.startsWith('..')`).

    const inner = relative(ws.identityRoot, target);
-   if (!inner.startsWith('..') && !isAbsolute(inner)) return 'identity';
+   if (inner !== '..' && !inner.startsWith('..' + sep) && !isAbsolute(inner))
+     return 'identity';


─── v2/src/approvals.ts:121-121 ───
[maintainability · medium] Consumed tokens are only renamed to `*.used`, and expired/never-consumed
`*.json` tokens are never removed. Nothing in the codebase prunes `ws.system/approvals`, so the
directory grows without bound, leaving stale secrets/evidence on disk and slowing scans. Consider
deleting the `.used` file (or pruning expired/`.used` entries) after consumption.



─── .github/workflows/ci.yml:11-12 ───
[other · medium] Two behaviors worth tightening here:

1. `github.ref` differs between the `push` run (`refs/heads/x`) and the `pull_request` run
(`refs/pull/N/merge`) for the same branch, so every branch with an open PR runs the full suite twice
— including the new 2-node-version `typescript` job. Using `github.head_ref || github.ref`
deduplicates them.
2. With `cancel-in-progress: true`, a push to the default branch cancels any in-flight run of the
same ref, so the tip commit can end up with a `cancelled` required check instead of a real result.
Scoping cancellation to PRs avoids that.

-   group: ${{ github.workflow }}-${{ github.ref }}
-   cancel-in-progress: true
+   group: ${{ github.workflow }}-${{ github.head_ref || github.ref }}
+   cancel-in-progress: ${{ github.event_name == 'pull_request' }}


─── v2/package.json:23-23 ───
[bug · medium] The package ships `dist/` and exposes `bin.hc = dist/cli.js`, but there is no
`prepack`/`prepare` hook invoking the build. Anyone running `npm pack`/`npm publish` on a clean tree
(fresh clone, no local build) silently produces an archive without `dist/`, and `install.sh` would
then install an `hc` binary that does not exist. The README compensates by telling users to build
first and pass `--ignore-scripts`; a `prepack` hook makes it deterministic and lets
`--ignore-scripts` be dropped.

-     "test": "npm run build && node --disable-warning=ExperimentalWarning --test --test-concurrency=2 test/*.test.mjs"
+     "test": "npm run build && node --disable-warning=ExperimentalWarning --test --test-concurrency=2 test/*.test.mjs",
+     "prepack": "npm run build"


─── v2/install.sh:23-23 ───
[security · medium] The `https://` branch installs whatever the remote serves with no integrity
check: `npm install --global` gives the package the invoking user's privileges, and
`--ignore-scripts` only suppresses lifecycle hooks, not the packaged code. Unlike a registry install
(which uses lockfile `integrity` metadata) or a locally distributed archive, there is no way for the
caller to detect a substituted/truncated download. Consider accepting an optional expected digest
and verifying it before installing, e.g. download the archive into a temp file, check it with
`sha512sum -c`, then install from that file. (Same flow would also let you set
`npm_config_allow_remote=root` only for that invocation, since npm ≥11 rejects remote URLs
otherwise.)

-   https://*) package=$1 ;;
+   https://*)
+     # download to a temp file, verify an expected sha512, then install locally
+     package=$1 ;;


─── v2/src/web.ts:389-389 ───
[bug · medium] `decodeURIComponent(wrapped)` throws `URIError` on malformed percent-encoding.
`wrapped` is taken from attacker-controlled HTML (the `uddg=` value of a result link), and this call
sits outside the surrounding `try` (which only wraps `new URL`). A page containing e.g. `uddg=%zz`
aborts the entire search instead of skipping the bad result. Wrap the decode in a try/catch (falling
back to `target`) or validate before decoding.

-       url: wrapped ? decodeURIComponent(wrapped) : target,
+       url: wrapped ? safeDecode(wrapped, target) : target,


─── v2/src/web.ts:335-337 ───
[bug · medium] This Brave branch re-implements the request already provided by `once()` and diverges
from it: it never checks `res.statusCode` (a 4xx/5xx body is fed straight to `JSON.parse` and
surfaces as the misleading `invalid search response`), and it registers no `res.on('error', ...)`.
If the response stream aborts mid-flight, Node emits `error` on the `IncomingMessage`; with no
listener that becomes an uncaught exception and can take down the gateway. Add the error handler and
reject non-2xx statuses explicitly.

                res.on('end', () =>
                  resolve(Buffer.concat(chunks).toString('utf8')),
                );
+               res.on('error', reject);


─── v2/src/channel.ts:948-952 ───
[maintainability · medium] This nested ternary chain is hard to audit for precedence:
`live.run`/pending inbox first, then `runFailure.reason === 'aborted'`, then `runFailure`, then
`incomplete`. Nested ternaries are disallowed by the style guide and `incomplete` is a `boolean |
undefined` whose truthiness drives the final branch. Refactor to an `if/else` (or a small helper)
that assigns `state` so the ordering is explicit and reviewable.



─── v2/src/channel-transport.ts:143-147 ───
[maintainability · medium] Nested ternary obscures the three-way bot authentication outcome. Use an
if/else so the distinct messages (verified / identity mismatch / service unreachable) are explicit.

-     unavailable = verified
-       ? ''
-       : object(bot)
-         ? 'Telegram disabled: bot identity mismatch; check credentials and restart the gateway.'
-         : 'Telegram unavailable: bot authentication could not reach the service; retrying automatically.';
+     if (verified) unavailable = '';
+     else if (object(bot))
+       unavailable =
+         'Telegram disabled: bot identity mismatch; check credentials and restart the gateway.';
+     else
+       unavailable =
+         'Telegram unavailable: bot authentication could not reach the service; retrying automatically.';


─── v2/src/channel-transport.ts:230-235 ───
[maintainability · medium] Nested ternary maps a Telegram update to the candidate file — the
security-relevant path deciding what content reaches admission. The nested form makes the
`photo`/`document` branches hard to verify. Prefer an if/else (a single remaining ternary is fine).

-               const candidate =
-                 attachment.length === 1 && !msg.media_group_id
-                   ? Array.isArray(msg.photo)
+               let candidate;
+               if (attachment.length === 1 && !msg.media_group_id)
+                 candidate = Array.isArray(msg.photo)
-                     ? msg.photo.at(-1)
+                   ? msg.photo.at(-1)
-                     : msg.document
-                   : undefined;
+                   : msg.document;


─── v2/src/models.ts:51-53 ───
[bug · medium] `config.models` is a plain object, so names such as `__proto__`, `constructor`, or
`toString` resolve to inherited `Object.prototype` members instead of `undefined`. The `!spec` guard
therefore passes and `modelRef` returns `{ provider: undefined, modelId: undefined }` rather than
refusing. This is reachable from user input (e.g. `chat --model __proto__` or a channel `/new
__proto__`). Use an own-property check.

-   const spec = config.models[name];
-   if (!spec) refuse(`unknown model name ${name}; run model list`);
-   return modelRef(spec);
+   if (!Object.hasOwn(config.models, name))
+     refuse(`unknown model name ${name}; run model list`);
+   return modelRef(config.models[name]);


─── v2/src/background.ts:125-127 ───
[bug · medium] This archive/completion loop treats every non-`pending` state as completed, including
`unanswered`. `runBatch` persists `state: 'unanswered'` when the model turn is aborted/timed
out/failed or the review output is unusable, but this loop then writes `consumed(...)` markers for
the batch refs (and for reflection the last ref / journal+reflection window) before archiving and
unlinking the batch. On the next tick those inputs are permanently skipped, so a transient model
failure silently drops memory extraction, journal and reflection work with no retry path. This also
contradicts the `consumed()` comment ('completed batches'). Consider treating `unanswered` as
retryable (reload it as a pending batch / re-derive inputs) rather than marking it consumed.



─── v2/src/pi/runtime.ts:696-696 ───
[bug · medium] `record_status` guards on the enum value (`done`, `in_progress`, …), but that value
is no longer arbitrary content: `setStatus` already validates it against the category's lifecycle
(`store.ts`). After any untrusted read, a natural instruction like "mark it finished" or "this is
complete" will not contain the literal `done`, so the status change is refused. Since the payload is
a constrained enum rather than copied content, it should not be treated as a text payload (e.g. map
it to `() => []`), leaving `memory_save`/`memory_correct` as the body-carrying guards.



─── v2/src/pi/runtime.ts:2315-2315 ───
[maintainability · medium] `workspaceMcpTools()` calls `routes()` eagerly, and `routes()` uses
`refuse()` (which throws) for invalid JSON, non-loopback URLs, extra keys, or bad allowlists.
Because this runs unconditionally during `openRuntime`, a single malformed `mcp.json` aborts
construction of the whole runtime (and thus every turn), disabling all tools rather than just MCP.
Consider catching parse/validation errors here and returning `[]` (with an audit/log entry) so an
invalid MCP config only disables MCP.



─── v2/src/pi/sessions.ts:218-218 ───
[maintainability · medium] This `refuse` sits inside the per-conversation loop, so the existence of
one forked conversation makes `histories()` throw for the entire identity — breaking
`sessionView('list'|'search'|'export')` and `searchTranscript`. Since forked rows are not the owner
transcript (like `row.owner`), they should be skipped (`continue`) rather than aborting the whole
view.

-     if (row.parent) refuse('unsupported Pi conversation fork');
+     if (row.parent) continue;


─── v2/test/local.test.mjs:293-295 ───
[bug · medium] This PTY test spawns `python3` without the `ENOENT` skip guard used by the other PTY
tests (e.g. the `a real pseudo-terminal...` and `local cancellation...` tests). On any environment
lacking python3, `once(child, 'close')` yields `status === null`, so this fails with
`assert.equal(status, 0, ...)` instead of skipping — producing red CI for environmental reasons. Add
the same guard before spawning.

+   if (spawnSync('python3', ['--version']).error?.code === 'ENOENT') {
+     t.skip('python3 is not available for the pseudo-terminal test');
+     return;
+   }
    const child = spawn(
      'python3',
      [pty, process.execPath, cli, root, 'alpha', 'bare', url, 'Help me start.'],


─── v2/test/local.test.mjs:2024-2026 ───
[bug · medium] This `spawnSync('python3', ...)` also lacks the `ENOENT` skip guard. If python3 is
absent, `result.status` is `null` and `assert.equal(result.status, 0, ...)` fails rather than
skipping the test. Add the same guard used in the other PTY tests before asserting the exit status.

+   if (spawnSync('python3', ['--version']).error?.code === 'ENOENT') {
+     t.skip('python3 is not available for the pseudo-terminal test');
+     return;
+   }
    const result = spawnSync(
      'python3',
      [pty, process.execPath, cli, root, 'alpha', '/status'],


─── v2/src/overview.ts:19-21 ───
[performance · medium] `checklistRecord(row.id)` resolves through `RecordStore.named()` → `scan()`,
which re-reads and hashes every file in the lists directory. Because it is called inside `flatMap`,
`overview()` performs one full directory scan per list record (N+1 scans, O(n²) file reads), and
`overview()`/`promptContext()` run on every interactive turn (guidance.ts:137). Hoist a single
`RecordStore` instance and, better, extend `list()` for the `lists` store to include the open item
texts (it already computes `checklistView(item.body)`) so the bodies are read once.

-   const lists = new RecordStore(store.ws, 'lists').list().flatMap((row) => {
+   const listsStore = new RecordStore(store.ws, 'lists');
+   const lists = listsStore.list().flatMap((row) => {
      if (!('remainingCount' in row) || !row.remainingCount) return [];
-     const record = new RecordStore(store.ws, 'lists').checklistRecord(row.id);
+     const record = listsStore.checklistRecord(row.id);


─── v2/test/backup.test.mjs:225-227 ───
[test · medium] The encrypted-backup test invokes `python3` (whose `pty` module is Unix-only)
without a guard. On hosts without Python the `spawnSync` fails with `status === null`, producing an
opaque `null == 0` assertion failure rather than a skip. Other suites (e.g. `local.test.mjs`)
already skip when `python3` is unavailable; mirror that here.

+   if (spawnSync('python3', ['--version']).error?.code === 'ENOENT') {
+     t.skip('python3 is not available for the encrypted backup test');
+     return;
+   }
    const runSecret = (workspace, action) => {
      const result = spawnSync(
        'python3',


─── v2/test/backup.test.mjs:237-237 ───
[test · medium] `readdirSync` returns entries in filesystem/insertion order, which is not guaranteed
to be sorted (notably on ext4 hash directories and tmpfs). Since `restored/` is created before
`bundle.tar.age`, this assertion can flake. Compare a sorted listing (same issue applies to the
second identical assertion after the failed restore).

-   assert.deepEqual(readdirSync(out), ['bundle.tar.age', 'restored']);
+   assert.deepEqual(readdirSync(out).sort(), ['bundle.tar.age', 'restored']);


─── v2/test/terminal-cutover.test.mjs:109-110 ───
[test · medium] Both tests in this file shell out to `python3` via `terminal_workflow.py` (Unix-only
`pty`) with no availability guard, so they hard-fail on hosts without Python. Add the same skip
guard used in `local.test.mjs` at the start of each test body (also in the second test before `const
f = await fixture(t)`).

+     if (spawnSync('python3', ['--version']).error?.code === 'ENOENT') {
+       t.skip('python3 is not available for the terminal test');
+       return;
+     }
      const f = await fixture(t);
      const shown = f.terminal([


─── v2/test/terminal-cutover.test.mjs:77-86 ───
[test · medium] The readiness loop exits silently when the gateway never creates `local.sock` after
~10s. In that case the test proceeds and fails later with an opaque Python `Missing screen marker`
error instead of a clear readiness diagnostic. Assert the socket exists (with the captured `error`)
after the loop.

    for (let count = 0; count < 100; count++) {
      if (
        existsSync(
          join(root, 'system', 'hermitcrab-v2', 'alpha', 'gateway', 'local.sock'),
        )
      )
        break;
      assert.equal(gateway.exitCode, null, error);
      await sleep(100);
    }
+   assert.equal(
+     existsSync(
+       join(root, 'system', 'hermitcrab-v2', 'alpha', 'gateway', 'local.sock'),
+     ),
+     true,
+     `gateway did not create its socket: ${error}`,
+   );


─── v2/test/install.test.mjs:42-45 ───
[security · medium] The bwrap sandbox only isolates the network but bind-mounts the host root
read-write. `install.sh`, `hc setup` and `hc gateway` then run with write access to the entire host
filesystem. A regression that writes outside the temporary `HOME` (e.g. to `/usr`, `$XDG_*`, or a
service path) would silently mutate the CI/developer machine rather than being caught. Confine
writes to the temp home while keeping the rest of the root read-only (and provide a writable tmpdir
if needed).



─── v2/test/m7.test.mjs:206-206 ───
[test · medium] `mockModel(t, interactive)` only accepts two parameters, yet several call sites
(e.g. lines 451-458, 508-517, 1335-1350) pass a third callback such as `() => assert.fail('paused
learning must not extract')`. That argument is silently dropped, so the intended guarantee "paused
learning/onboarding must never trigger a provider call" is never asserted. `mockModel` only rejects
prompts matching `^Extract only explicitly stated`, so an extraction/reflection request starting
with e.g. "Extract only durable" firing while paused would be forwarded to `interactive` and could
pass unnoticed. Either accept and invoke the guard for maintenance prompts, or remove the unused
third argument.



─── v2/test/m3-stores.test.mjs:704-710 ───
[bug · medium] This assertion is vacuous: no record titled `Buried` is ever created. The test only
creates the empty directory `knowledge/notes/deeper`, so `list` can never return a `Buried` row and
the check passes regardless of whether records nested below a collection are properly excluded. The
fixture does not contain such a record either (`Buried` only appears here).

Write an actual record into the nested directory before asserting it stays out of view.

+   writeFileSync(
+     join(identity(root), 'knowledge', 'notes', 'deeper', 'buried.md'),
+     `---\nid: 448cede0-ec61-42b1-83c0-95bd861533c2\ntitle: Buried\n---\n\nBURIED_481 body.\n`,
+   );
- assert.equal(
+   assert.equal(
      ok(root, 'alpha', ['store', 'knowledge', 'list']).some(
        (row) => row.title === 'Buried',
      ),
-     false,
-     'a record below a collection stays out of view',
-   );


─── v2/test/m3-stores.test.mjs:183-183 ───
[test · medium] The spawned `flock` has no `'error'` listener. If the binary is missing
(macOS/Windows/a stripped CI image), Node emits an asynchronous `'error'` event on the child with no
handler, which surfaces as an opaque unhandled exception instead of a readable failure.
`src/workspace.ts` (`lockWorkspace`) already turns a missing `flock` into a clear "requires
util-linux flock" error — this test should degrade similarly. Capture the error and fail with a
descriptive message inside the retry loop.

    const holder = spawn('flock', [root, 'sleep', '5'], { stdio: 'ignore' });
+   let holderError;
+   holder.on('error', (error) => {
+     holderError = error;
+   });


─── v2/test/m1.test.mjs:149-149 ───
[maintainability · medium] This helper diverges from the near-identical `pause` in `m2.test.mjs` in
a behaviourally relevant way: m1 spreads `args` as-is, while m2 routes them through `argv()` which
applies `scripting()` and appends `--json` to everyday commands. Today the divergence is masked only
because the child is SIGKILLed before it prints, but the two helpers now encode different contracts
while looking interchangeable, which invites a copy-paste bug (e.g. adding `['undo', id]` here would
silently run in human-output mode). Given the same scaffolding (`dataCommand`, `scripting`, `run`,
`json`/`ok`/`refused`, `fixture`, `manifest`, `tokenFor`) is duplicated across
m1/m2/m3/m3-stores/m4-e2e, consider extracting one shared test-harness module and using it from all
suites so the `--json` rule and kill/timeout semantics live in one place.



─── v2/src/stores.ts:562-562 ───
[bug · medium] For a knowledge record, `item.name` includes the collection folder (e.g.
`notes/runbook.md`, from `scan`'s prefix handling). Interpolating it into the trash filename
produces `knowledge-<id>-notes/runbook.md`, whose parent directory is never created, so `renameSync`
fails with ENOENT and `store knowledge remove <id>` cannot remove any filed knowledge record.
Flatten the name before building the trash path.

-     renameSync(item.path, join(trash, `${this.name}-${id}-${item.name}`));
+     renameSync(
+       item.path,
+       join(trash, `${this.name}-${id}-${item.name.replaceAll('/', '-')}`),
+     );


─── v2/test/privacy-gate.test.mjs:338-340 ───
[test · medium] This assertion is effectively vacuous. Gateway session filenames are `p.route +
'.json'` where `route` is `routeKey(ws, binding)` = `sha('...')`, i.e. a 64-char hex digest (see
`channel.ts`). A hex hash never contains `beta` ('t' is not hex), so the `.some(...)` check always
passes and does not actually prove that no session was created for the unbound sender. Assert the
number of session files instead (the authorized sender produces exactly one), or compute the
expected hash route explicitly.

-     !readdirSync(join(f.ws().state, 'gateway', 'chats')).some((name) =>
-       /321|beta/.test(name),
-     ),
+     readdirSync(join(f.ws().state, 'gateway', 'chats')).length === 1,


─── v2/test/smoke-policy.test.mjs:61-65 ───
[style · medium] The project checklist forbids nested ternary expressions, and this fixture uses
them in several places: the `delta.content` branch below, the `arguments` mapping in `ask`
(`assistant_name ? ... : web_search ? ... : args`), the scenario `prompt` chain, and the `target`
selection. Please replace these with `if`/lookup maps or small helper functions to keep the fixtures
readable and maintainable.



─── v2/src/onboarding.ts:464-464 ───
[bug · medium] When the first `cap + 1` bytes contain no newline, `lastIndexOf(10)` is `-1`, so
`size` becomes `0` and `projection()` decodes an empty buffer. A profile whose first line is longer
than the cap will therefore vanish entirely from the prompt (all user/identity context is lost),
which contradicts the "bounded prefix" intent. Fall back to a byte-safe clip of the bounded prefix
instead of returning empty.

-           size = prefix.lastIndexOf(10) + 1;
+           const at = prefix.lastIndexOf(10);
+           // A first line longer than the cap must not blank out the profile.
+           size = at >= 0 ? at + 1 : cap;
+           while (size > 0 && (prefix[size] & 0xc0) === 0x80) size--;


─── v2/src/setup.ts:340-340 ───
[maintainability · medium] Every discovered local model is written with a hardcoded 8192-token
context and 2048-token output budget, while the provider registry default is 128000/16384. A model
that actually supports a larger window will be silently truncated to 8K, and the doctor check
explicitly warns when the declared window does not match the server allocation. Prefer deriving
these from server metadata (or expose them as configurable values) rather than baking in a fixed
business number.



─── v2/src/onboarding.ts:408-408 ───
[performance · medium] `visibleLine()` constructs a fresh `MemoryStore` for every memory-tagged
line, and `show()` performs a full `scan()` of all memory files each call. Because `projection()`
(and `filterPrompt()` per prompt composition) invokes this per sourced line, prompt assembly becomes
O(tagged lines × total facts) file reads. Reuse a single store and look up all needed ids from one
scan instead of rescanning per line.



─── v2/test/parity.test.mjs:1383-1390 ───
[test · medium] `Onboarding.settle(conversation, submission)` takes only two parameters (see
`onboarding.ts`), so the four trailing callbacks are silently ignored. The `assert.fail('unexpected
extraction' / 'unexpected model call')` guards therefore never execute and the test gives false
assurance that settle does not trigger extraction/model work. Remove the extra arguments, or verify
that behavior through the API that actually invokes those callbacks.

-   await new Onboarding(ws, clock).settle(
-     '1',
-     1,
-     async () => assert.fail('unexpected extraction'),
-     async () => true,
-     async () => assert.fail('unexpected model call'),
-     () => true,
-   );
+   await new Onboarding(ws, clock).settle('1', 1);


─── v2/test/providers.test.mjs:715-717 ───
[test · medium] This can hang the whole suite: if the child fails during module import or workspace
startup it exits without writing `waiting`, and `once(child.stdout, 'data')` never resolves (the
test has no `{ timeout }`, and node:test's default timeout is unbounded). Race the readiness wait
against `childClosed`/a timer, and drop the fixed `sleep(30)` (the child logs `waiting` before
calling `modify`, so the extra delay is not synchronization).



─── v2/test/parity.test.mjs:786-786 ───
[test · medium] `reminder_create` is a core tool, so the description contract should be asserted
unconditionally here. Wrapping the assertions in `if (reminderTool)` means a regression where the
tool stops being offered passes silently instead of failing. Assert `reminderTool` is defined first,
then check its description.

-     if (reminderTool) {
+     assert.ok(reminderTool, 'reminder_create should be offered');
+     assert.match(
+       reminderTool.function.description,
+       /ordinary reminder.*omit exactBody/,
+     );
+     assert.match(
+       reminderTool.function.description,
+       /fix the invalid field before retrying/,
+     );


─── v2/src/audit.ts:69-69 ───
[bug · high] When the archive count is below `maxArchives`, `names.length - this.maxArchives` is
negative, so `slice(0, -K)` returns the first `length - K` elements and those oldest archives get
deleted. E.g. 4 archives with `maxArchives = 5` deletes 3 of them (leaving only the newest),
destroying audit evidence well before the retention cap is reached. Clamp the end index to 0.

-     for (const name of names.slice(0, names.length - this.maxArchives))
+     for (const name of names.slice(
+       0,
+       Math.max(0, names.length - this.maxArchives),
+     ))


─── v2/src/web.ts:168-169 ───
[bug · high] `String.fromCodePoint` throws `RangeError` for values above `U+10FFFF`, but
`Number.isSafeInteger` accepts anything up to 2^53. A hostile page containing e.g. `&#x110000;` (or
`&#1114112;`) in its title/body makes `decode()` throw while extracting readable text, so fetching
or searching an otherwise valid page fails as a generic tool error (`call()` maps it to `memory
operation failed`) instead of a controlled refusal. Guard the code-point range before calling it,
and apply the same fix to the decimal branch just below.

        const value = Number.parseInt(code.slice(2), 16);
-       return Number.isSafeInteger(value) ? String.fromCodePoint(value) : match;
+       return Number.isSafeInteger(value) && value >= 0 && value <= 0x10ffff
+         ? String.fromCodePoint(value)
+         : match;


─── v2/src/models.ts:182-184 ───
[security · high] `slug` is not validated before indexing `identities`. For `slug = "__proto__"`
(reachable from `users model __proto__ NAME`, where the operator passes the raw arg),
`identities['__proto__']` resolves to `Object.prototype`, which passes `object()`, so
`identity.model = name` mutates the global `Object.prototype.model`. Because `validateWorkspace`
iterates own entries only, this pollution is not caught and silently changes model resolution for
every identity in a long-lived gateway process. Guard with `Object.hasOwn` (and ideally validate the
slug format) before accessing.

      const identities = (value.identities ?? {}) as Record<string, unknown>;
-     const identity = identities[slug];
-     if (!object(identity)) refuse('unknown identity');
+     if (!Object.hasOwn(identities, slug) || !object(identities[slug]))
+       refuse('unknown identity');
+     const identity = identities[slug] as Record<string, unknown>;


─── v2/src/operator.ts:1373-1373 ───
[bug · high] `providerRows(ws)` is `async`, and everywhere else it is awaited (see the `provider`
handler: `await providerRows(ws)`). Here the Promise is stored directly into `value.providers`. In
`--json` mode a Promise serializes to `{}`, so the provider list is silently lost, and because the
promise is never awaited or `.catch`-ed any rejection inside `providerRows` becomes an unhandled
rejection that can terminate the CLI process.

-     const rows = providerRows(ws);
+     const rows = await providerRows(ws);


─── v2/src/pi/runtime.ts:690-693 ───
[security · high] The comment above claims that once a turn reads untrusted content "a
content-bearing write must quote the current user message before it can persist", but
`writePayloads` only covers `memory_save`, `memory_correct` and `record_status`. Store/journal
writes (`store_save`, `store_correct`, `list_add`, `journal_append`, `scratchpad`, and
`person_profile` notes) are additionally listed in `safeResults`, so they neither taint the turn nor
get guarded. After a `web_fetch`/`knowledge_keep`/`person_profile` read, injected text can therefore
be persisted as a record via `store_save` without any provenance check. Either extend the guard to
these body-carrying tools or narrow the comment to reflect the actual (memory-only) guarantee.



─── v2/src/memory/store.ts:985-985 ───
[bug · high] `validateMemory` stores the suppression ledger under `keys` but never registers a path
for it. `archive()`'s merge branch iterates every key and does `const file = paths.get(key)!`
(v2/src/archive.ts:459), then `memoryPath(root, state, file)`. For the `ledger` key `paths.get`
returns `undefined`, so `path.join(root, undefined)` throws a `TypeError`: importing a bundle that
contains `forgotten.md` into a non-empty destination without one crashes instead of merging (and the
ledger is never written). Register the logical path alongside the key.

        keys.set('ledger', raw);
+       paths.set('ledger', 'forgotten.md');

[ocr] WARNING [review_limit_reached] v2/test/m71-turns.test.mjs,v2/test/m72-profiles.test.mjs,v2/test/operator.test.mjs,v2/test/parity.test.mjs,v2/test/providers.test.mjs: reached the maximum tool-request rounds without finishing; the grace round did not complete the task