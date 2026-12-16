# Contributing

This page describes how changes to HermitCrab are expected to look: the code style, the tests, the documentation, the dependency policy and the review bar. It is for anyone sending a patch or proposing a change, and it is honest about the shape of the project: a single-owner product with a deliberate, narrow release scope rather than a general platform open to every direction.

## Project shape and decision making

HermitCrab is maintained by one owner. The release scope is intentionally small and fixed, and the tool surface is part of the product design, not a place to add features opportunistically. In practice:

- **Small fixes and documentation corrections are welcome** and can usually be reviewed as-is.
- **Behavior changes need agreement first**: a new command or flag, a new tool, a new configuration key, a change to consent or permission rules, a change to delivery semantics, storage format, or anything that could lose or expose data. Open an issue or start the discussion before writing a large patch.
- **Large surface additions are likely to be deferred** even if technically sound. The product prefers a small, dependable set of workflows over breadth.
- **Keep one change to one concern.** Do not mix a behavior fix with a rename, a reformat or an unrelated cleanup. Drive-by refactors make review harder and are usually rejected.

If a decision would change permissions, data retention, compatibility or provider behavior, stop and ask rather than guessing. A silent behavior change is a defect even when the code is clean.

## Language and style

The source is TypeScript compiled to ES modules for Node.

- **Compiler settings are strict.** `strict`, `noUnusedLocals` and `noUnusedParameters` are on. All source is ES modules with `NodeNext` resolution, so relative imports carry the `.js` extension even in `.ts` files.
- **Formatting is Prettier with single quotes**, run through the package scripts. There is no separate configuration file; the flags live in `package.json`. `npm run format` rewrites the files the project formats, and `npm run format:check` is the gate.
- **Keep the existing layering.** Workspace validation and path safety belong in `src/workspace.ts`; capabilities and path zones in `src/policy.ts`; record formats in `src/records.ts`; the Pi runtime integration in `src/pi/`. If a rule already exists, extend it instead of adding a second copy.
- **Expected refusals are typed.** Use the `refuse()` helper or a `Refusal` with a stable code for a case the user should understand. Reserve generic errors for genuine failures. Never put a credential, a token or private message content in an error message.
- **Comments should explain why**, especially at a security or replay boundary. Do not narrate code that is already clear.
- **Do not add a library for something the project already does**, and do not patch `node_modules`. A local workaround for an upstream problem is a signal to discuss the upstream fix.

Style is judged by the checks, not by taste. Run `npm run format:check` before sending a patch.

## Tests

Every behavior change needs a test in the area file that covers it, and the test should fail on the old code. The details are in [testing](testing.md); the expectations are:

- Use a disposable fixture workspace and synthetic content. Never read `~/.hermitcrab` or a real credential.
- Inject time when the behavior depends on it; do not assert against the current instant.
- Assert on state: saved files, receipts, markers, audit rows, exit codes and the absence of a side effect. Do not test only the wording of a log line.
- Prefer the risky path (denial, empty input, interrupted turn, restart, rollback) over a second happy-path test.
- Clean up children, sockets and temporary directories in `t.after`.
- Run the focused file first, then the full verification command after the last edit.

A scripted green run proves wiring under synthetic conditions. Do not describe it as live verification; say which provider, channel or terminal check was not run.

## Documentation expectations

HermitCrab's documentation is part of the product, and user-facing behavior that is not documented is incomplete.

- **Update the page that owns the behavior.** The published documentation lives in the package's `docs/` directory; the index and task-based entry points are in [docs/README.md](../README.md). Cross-link pages instead of duplicating an explanation.
- **Keep the page contract.** Each page opens with its purpose, audience and outcome, and ends with a Next or Related section. Use relative links only. Do not invent commands, flags, menu names, URLs or screenshots.
- **Label private-beta-only instructions** and keep them isolated in a blockquote so they can be removed at public release.
- **Do not publish internal history**, private machine details or an unreleased plan. Public pages describe the product as it is.
- **Check the links you touch.** Every relative target must exist. If you add a page, add it to the documentation index and confirm the final page map still links it.
- **Unpublished notes stay unpublished.** Verification notes and internal fact files are not part of the product documentation, and public pages must not link to them.

A user-facing feature change without its documentation update is not ready to merge. A purely internal refactor normally needs no page change, but it may need a note in the developer guide if it changes setup, structure or verification.

## Reporting bugs and security issues

For an ordinary bug, include a minimal reproduction that uses a disposable workspace, the exact command or chat text, the actual result, the expected result, the platform, and the build stamp from `dist/build.json` or `hc --json status`. Remove message bodies, tokens, keys and workspace identifiers that could identify the reporter's data.

For a security issue, do not open a public issue. Report it privately as described in the repository's `SECURITY.md`, including the affected behavior, the impact, a reproduction that does not contain real personal data, and the version. Never include a live credential, private key or channel token in a report, a screenshot or a log excerpt.

## Dependencies

The dependency baseline is deliberately small and pinned exactly. Adding a dependency needs a reason:

1. The platform standard library or an existing dependency cannot do the job with a reasonable amount of code.
2. The package is actively maintained, has a compatible license, and does not duplicate something already present.
3. The exact version is pinned in `package.json` and the lockfile is updated in the same change.
4. The effect on the packaged archive is understood: production dependencies are bundled into the release archive.

Never add a dependency that exists only to support a test when a built-in can do it. Never change the Pi pins independently; the Pi packages are upgraded as one release train, with a backup and the verification command.

Prefer an upstream Pi fix to a custom bridge. If a bridge is unavoidable, record the exact upstream version and API, the demonstrated gap, and the remaining product responsibility, and get the owner's agreement before adding it. Do not start a second runtime, mirror authoritative conversation state, or enable generic execution to work around a gap.

## Review expectations

Before a change is ready for review:

- The full verification command from [development](development.md) passes on the final revision.
- The diff contains only the intended change, with tests and documentation for user-facing behavior.
- No secrets, real data, build output or generated state are added to the tree.
- Any change to an access, replay or egress path explains what was checked, including the denial cases.
- Repeated edits to the same spot are a sign to stop and describe the problem rather than rewriting again.

Commit messages in this repository use a short conventional prefix and an imperative summary:

```text
fix: keep a refused reminder from being delivered
feat: add lead-time reminders
docs: explain the backup restore order
```

An optional scope in parentheses may name the affected area, for example `fix(channels): ...`. The body should say why the change is needed and what risk it carries; the subject should be readable on its own. Keep the subject short and do not put internal evidence, ticket drama or unrelated changes in the message.

## What to expect

Review is single-owner and may take time. A patch is easiest to accept when it is small, focused, covered by a failing-then-passing test, documented where users will look, and explicit about what was not verified. A feature outside the current release scope may be postponed even when it works; that is a scope decision, not a judgment of the patch.

## A practical workflow

A typical change goes through these steps:

1. **Agree on the behavior.** For anything beyond a small fix, open an issue or contact the maintainer first. Describe the user-visible problem, not a preferred implementation.
2. **Find the owning module.** Read the existing code and tests for that area before writing. If the behavior belongs to the Pi runtime seam, read the pinned upstream API first.
3. **Add the failing test.** Use the fixture home and a synthetic scenario. Confirm the test fails for the right reason on the current code.
4. **Make the smallest change that passes it.** Extend an existing rule or helper instead of creating a parallel one.
5. **Run the focused test, then the full verification command** from [development](development.md).
6. **Update the documentation page that owns the behavior**, and check that its relative links resolve.
7. **Review your own diff.** Remove debug output, temporary files and unrelated formatting changes.

If you cannot explain why a change is safe on the access, replay and egress paths it touches, it is not ready.

## TypeScript details worth knowing

- **Async code is the default.** Storage, workspace and network operations are asynchronous. Do not block the event loop with synchronous filesystem work inside a model turn unless the operation is small and bounded; the project uses synchronous calls deliberately for small, fully validated state files.
- **Validate documents before writing them.** Workspace, profile and record writes are validated and then published, so an invalid update leaves the previous file intact. Follow the same pattern for a new file format: validate, write to a temporary path, publish with the right permissions.
- **Use the path helpers.** `src/workspace.ts` contains the safe read, bounded read, publish and stat helpers. Do not build an ad-hoc path check in a new module; use the policy zone and the identity root.
- **Respect file permissions.** Mode `0600` for private files and `0700` for private directories is the norm for operational state. Tests check it.
- **Keep Node imports explicit** (`node:fs`, `node:path`, `node:crypto`) and use ESM `import` only. Do not use `require`.
- **Prefer a typed union or a small schema over loose objects** for a new argument or configuration shape. The project uses Pi Schema for tool parameters and configured files.
- **Name after behavior, not after a plan.** A function such as `changeSuppression` describes what it does; avoid names that reveal an internal work item.

## Working with the Pi runtime seam

Most risky changes touch the boundary between HermitCrab and Pi Durable. Before editing there:

- Read the pinned Pi version's public API and the version-matched example, not a newer release on the main branch.
- Prove the seam with a focused offline test or a small probe before building on it.
- Keep HermitCrab's responsibility on its side of the boundary: identity, consent, paths, Markdown records, delivery and audit. Do not reimplement turns, transcripts, compaction, scheduling or recovery.
- If a hook or extension point is missing, prefer an upstream change. A custom bridge needs a recorded gap, the exact version and API, and the owner's agreement.
- Never start a second runner, mirror authoritative conversation state, or open a generic execution path to make a test pass.

## Scope discipline in practice

Scope is the most common reason a patch is postponed. These are the signs that a change needs a decision before code:

- It adds a new assistant tool, command, configuration key or documented concept.
- It changes what a model can see or where data can go.
- It changes the on-disk format, the backup format or a migration.
- It changes the default model, the consent model or the retry/delivery rules.
- It adds a background job, a scheduled action or an automatic model call.
- It adds a dependency or changes a pinned Pi version.

Small, contained improvements to an existing behavior are the opposite: they need a test, a documentation touch-up when the behavior is user-visible, and nothing else. When in doubt, ask with a one-paragraph description and let the maintainer decide.

## Documentation map for contributors

The published documentation has one owner page per topic. Before writing, find the owner in [docs/README.md](../README.md) and edit that page rather than adding a second explanation:

- Getting started owns installation, model choice, first conversation and the two channel walkthroughs.
- User guide owns everyday workflows: memory, reminders, tasks, research and files.
- Advanced owns configuration, models, customization, workspace, memory implementation, integrations and automation.
- Operations owns deployment, gateway, backup/recovery, upgrades and diagnostics.
- Reference owns the complete command, configuration, environment-variable, tool, workspace-layout and permission tables.
- Developer guide owns architecture, development, testing and this page.
- Privacy and security, troubleshooting, known limitations and FAQ own their cross-cutting stories.

If a change needs a new page, propose it before creating it. The page map is intentionally fixed so that one concept has one home.

## Review checklist

A reviewer should be able to answer yes to each of these:

- Does the diff do one thing, and is that thing the one described?
- Is there a test that fails on the old code and passes now?
- Are the risky paths covered: denial, empty input, interruption, restart, rollback?
- Are secrets, real data, build output and generated state absent from the change?
- Is every user-visible behavior documented on its owning page?
- Do the relative links resolve, and does the page still end with a Related section?
- Does the full verification command pass on the final revision?
- Is anything unverified stated plainly instead of implied?

If a patch cannot meet one of these, say so in the review rather than merging on intent.

## Related

- [Development](development.md): setup, build, debug and verification commands.
- [Testing](testing.md): test strategy, fixtures and acceptance scenarios.
- [Architecture](architecture.md): module boundaries and upstream responsibilities.
- [Privacy and security](../privacy-and-security.md): the user-facing security model.
- [Reference: permissions](../reference/permissions.md): capabilities and approvals.
