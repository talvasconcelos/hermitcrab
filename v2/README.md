# HermitCrab v2 — M1 correction recovery

Standalone TypeScript slice for Linux, Node **22.19.0+**, and util-linux `flock` on a local filesystem. Pi Durable and its directly used companions are pinned to **1.5.2**. There is no Python runtime dependency and no default workspace. Use only a fresh disposable copy of the fixture; do not point this at existing HermitCrab or Pi data.

```sh
cd v2
npm ci
npm run typecheck
npm run build
npm test

workspace=$(mktemp -d)
cp -R test/fixture/. "$workspace/"
id=448cede0-ec61-42b1-83c0-95bd861533a4
hc() { node dist/cli.js --workspace "$workspace" --identity alpha "$@"; }
hc list
hc show "$id"
hc turn scripted fixture correction-1 '{"id":"448cede0-ec61-42b1-83c0-95bd861533a4","body":"ALPHA_PRIVATE prefers oolong tea. See [[fixture-note]].\n"}'
hc history
hc undo "$id"
hc forget "$id"
hc restore "$id"
```

Owner commands: `list`, `show ID`, `correct ID REVISION BODY`, `undo ID [VERSION]`, `forget ID`, `restore ID`. `history` views recent committed Pi entries (first 200 in transcript order for this slice). `turn PROVIDER MODEL REQUEST_ID PROMPT` prints a scoped submission token to stderr after admission. Use `resume PROVIDER MODEL SUBMISSION_TOKEN` with the same workspace, identity, and model. Request-ID deduplication is Pi-owned; recovery reacquires the original submission rather than submitting new input. A root conversation is bound to its first provider/model in M1; use a fresh fixture for a different one. The JSON `corrections` array is sourced from committed Pi results, not the assistant's explanation. A `done` answer can still contain an errored correction.

## Native fixture format

- `workspace.json`: `version: 2`, `disposable: true`, workspace UUID `id`, and an `identities` object keyed by slugs. An identity has `active` and `hosted: { enabled, models }`. Roots are derived as `identities/<slug>`; identity config cannot redirect them.
- `identities/<slug>/memory/facts/*.md`: UTF-8 Markdown with YAML frontmatter, a UUID `id`, and a nonblank `title`. Paths are rebuilt from embedded IDs. `show` reports frontmatter (including provenance) and the full-file SHA-256 revision. A correction replaces only the body; the entire frontmatter is preserved verbatim. The replacement body should retain any links still applicable to the corrected fact. A rename is fine when no write is pending; duplicate IDs instead block lookup and preserve both files.
- `memory/versions/<id>/<12-digit-order>.md`: exact pre-images. Undo uses the numeric order, never mtime or a prefix ID, and snapshots what it displaces. Fixture alpha starts with a Tea preference and one version plus an alpha-only Desk fact; beta has its own Tea preference with the same ID.
- `memory/forgotten.md`: Markdown wrapping a JSON array of tombstones (`id`, `name`, `revision`, `fingerprint`). Exact archived bytes live in `memory/forgotten/<id>.md`. Suppression matches the ID or SHA-256 of the body after NFKC, Unicode lowercase, trimming, and whitespace collapse. ` ＡＬＰＨＡ_PRIVATE\tPREFERS BLACK TEA. ` and `alpha_private prefers black tea.` match (with the same punctuation); `likes dark tea` is a paraphrase and does not match. Forget does not purge transcripts, snapshots, or backups. M1 does not implement extraction or new fact creation. Restore never overwrites a competing live file.
- `system/hermitcrab-v2/`: private operational state. One SQLite file uses per-identity Pi table namespaces: one writable harness at a time, isolated scheduling and transcripts. App-level writer exclusion uses a kernel lock on the workspace directory, held by the CLI until exit. Correction intents are keyed by Pi tool task ID within the workspace and identity; operational files contain private pre-/post-images. Do not print, publish or manually edit them. Unresolved corrections preserve the evidence and block further managed mutations to that fact pending review. Interrupted owner-only corrections may also require manual review.

The kill tests pause at filesystem boundaries, read Pi's committed state, send real `SIGKILL`, and reopen the original submission. This is process-crash evidence, not a power-loss guarantee or protection against concurrent arbitrary changes by an editor during rename. An interrupted exclusive publication can leave a temporary hard link; unsafe links are refused rather than followed. The app assumes a trusted local operator, no external changes to operational state, and secure filesystem permissions.

## Opt-in live OpenRouter smoke

Use a **fresh** fixture and an out-of-band dedicated, spend-limited `OPENROUTER_API_KEY`. Never reuse a production workspace, provider profile, or key. `openai/gpt-4.1-mini` is in the pinned Pi catalog. The checked-in fixture has consent disabled; make the following change **only in the disposable copy**. Run from `v2/` after building:

```sh
: "${OPENROUTER_API_KEY:?Supply a dedicated spend-limited smoke key out of band}"
workspace=$(mktemp -d)
cp -R test/fixture/. "$workspace/"
node --input-type=module -e '
  import { readFileSync, writeFileSync } from "node:fs";
  const file = process.argv[1];
  const config = JSON.parse(readFileSync(file));
  config.identities.alpha.hosted.enabled = true;
  writeFileSync(file, JSON.stringify(config));
' "$workspace/workspace.json"
id=448cede0-ec61-42b1-83c0-95bd861533a4
before="$workspace/identities/alpha/memory/facts/tea.md"
cp "$before" "$workspace/expected-preimage.md"
node dist/cli.js --workspace "$workspace" --identity alpha turn openrouter openai/gpt-4.1-mini smoke-m1-1 \
  "Inspect fact $id using memory_inspect. Then explicitly correct the same fact to: ALPHA_PRIVATE prefers oolong tea. See [[fixture-note]]. Use the inspected ID and revision. Report the outcome."
node dist/cli.js --workspace "$workspace" --identity alpha history
node dist/cli.js --workspace "$workspace" --identity alpha show "$id"
cmp "$workspace/expected-preimage.md" "$workspace/identities/alpha/memory/versions/$id/000000000002.md"
```

Require one successful inspect, one successful correction, a final reply, the same UUID and provenance, the requested replacement body and link, and exactly two snapshots total. Check the returned `usage` for reported tokens and cost. This smoke is not evidence of offline inference. The automated suite exercises the OpenRouter transport and hosted policy without network access or credentials.
