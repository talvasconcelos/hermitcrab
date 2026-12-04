import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { parse } from 'yaml';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
// Everyday commands print human text; --json keeps the exact data for tests.
const dataCommand = (args) =>
  [
    'list',
    'show',
    'recall',
    'whats-left',
    'journal',
    'session',
    'store',
    'reminder',
    'save',
    'correct',
    'undo',
    'forget',
    'restore',
    'ingest',
    'tick',
  ].includes(args[0] ?? '') ||
  (args[0] === 'status' && args.length > 1);
const scripting = (args) => (dataCommand(args) ? [...args, '--json'] : args);

const run = (root, identity, args) => {
  const result = spawnSync(
    process.execPath,
    [cli, '--workspace', root, '--identity', identity, ...scripting(args)],
    {
      encoding: 'utf8',
      timeout: 15_000,
      env: {
        ...process.env,
        OPENROUTER_API_KEY: '',
        HERMITCRAB_TELEGRAM_TOKEN: '',
        HERMITCRAB_NOSTR_KEY_FILE: '',
        NODE_OPTIONS: '',
      },
    },
  );
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
};
const fixture = (t, empty = false) => {
  const root = mkdtempSync(join(tmpdir(), 'hc-m655c-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  if (!empty)
    cpSync(fileURLToPath(new URL('./fixture', import.meta.url)), root, {
      recursive: true,
    });
  return root;
};
let sequence = 0;
const chat = (root, identity, name, args, extra) => {
  const prompt = JSON.stringify({
    ...(extra ?? {}),
    call: { name, arguments: args },
  });
  const result = run(root, identity, [
    'turn',
    'scripted',
    'fixture',
    `step-${sequence++}`,
    prompt,
  ]);
  assert.equal(result.status, 'done');
  return { prompt, text: result.answer[0].content[0].text };
};
const resolved = (text) => JSON.parse(text);
const unresolved = (text) => {
  const prefix = 'Memory action refused: ';
  assert.ok(text.startsWith(prefix), text);
  const value = JSON.parse(text.slice(prefix.length));
  assert.equal(value.status, 'unresolved');
  return value.reason;
};
const provenance = (root, identity, id) =>
  parse(run(root, identity, ['show', id]).frontmatter).provenance.map(
    ({ source }) => source,
  );
const notePath = (root, identity) =>
  join(root, 'identities', identity, 'memory', 'facts', 'forged-note.md');

test('chat resolves the admitted source entry after restart and archive import', (t) => {
  const root = fixture(t);
  run(root, 'alpha', [
    'turn',
    'scripted',
    'fixture',
    'archive-marker',
    'Archive transcript marker: LINDEN-ARCHIVE.',
  ]);
  const capture = chat(root, 'alpha', 'memory_save', {
    category: 'facts',
    title: 'Desk color',
    body: 'The desk is green.',
  });
  const saved = JSON.parse(capture.text);
  const [source] = provenance(root, 'alpha', saved.id);
  assert.match(source, /^pi:/);
  // The lookup runs in a later process, after the capture turn settled.
  const first = resolved(
    chat(root, 'alpha', 'source_inspect', { id: saved.id }).text,
  );
  assert.deepEqual(first, {
    status: 'resolved',
    ref: source.slice(3),
    live: true,
    entry: capture.prompt,
  });
  assert.deepEqual(
    resolved(chat(root, 'alpha', 'source_inspect', { id: saved.id }).text),
    first,
  );

  const bundle = join(
    mkdtempSync(join(tmpdir(), 'hc-m655c-bundle-')),
    'archive.json',
  );
  t.after(() => rmSync(dirname(bundle), { recursive: true, force: true }));
  assert.equal(
    run(root, 'alpha', ['archive', 'export', bundle]).unresolvedReferences,
    0,
  );
  const target = fixture(t, true);
  run(target, 'alpha', ['init', '--empty']);
  run(target, 'alpha', ['archive', 'import', bundle]);
  assert.equal(
    run(target, 'alpha', ['archive', 'import', bundle]).status,
    'unchanged',
  );
  assert.deepEqual(
    resolved(chat(target, 'alpha', 'source_inspect', { id: saved.id }).text),
    { ...first, live: false },
  );
  const imported = resolved(
    chat(target, 'alpha', 'session_search', { query: 'LINDEN-ARCHIVE' }).text,
  );
  assert.equal(imported.length, 1);
  assert.equal(imported[0].live, false);
  assert.equal(
    imported[0].excerpts[0].text,
    'Archive transcript marker: LINDEN-ARCHIVE.',
  );
});

test('session_search gives bounded local transcript excerpts and honors reset and forget', (t) => {
  const root = fixture(t);
  const turn = (identity, request, input) =>
    run(root, identity, ['turn', 'scripted', 'fixture', request, input]);
  turn('alpha', 'before-reset', 'capsule PRE_RESET');
  const [{ ref }] = run(root, 'alpha', ['session', 'list']);
  run(root, 'alpha', ['session', 'reset', ref]);
  turn('alpha', 'after-reset', 'capsule RECENT');
  turn('beta', 'foreign', 'capsule FOREIGN_CANARY');
  const saved = resolved(
    chat(root, 'alpha', 'memory_save', {
      category: 'facts',
      title: 'A discarded capsule',
      body: 'capsule SUPPRESSED_CANARY',
    }).text,
  );
  run(root, 'alpha', ['forget', saved.id]);

  const recent = JSON.stringify(
    resolved(chat(root, 'alpha', 'session_search', { recent: true }).text),
  );
  assert.match(recent, /capsule RECENT/);
  assert.doesNotMatch(
    recent,
    /PRE_RESET|SUPPRESSED_CANARY|FOREIGN_CANARY|session_search/,
  );
  const result = resolved(
    chat(root, 'alpha', 'session_search', {
      query: 'capsule PRE_RESET',
      max_results: 1,
    }).text,
  );
  assert.equal(result.length, 1);
  assert.deepEqual(
    result[0].excerpts.map(({ text }) => text),
    ['capsule PRE_RESET'],
  );
  for (const query of [
    'SELF_MATCH_ONLY',
    'SUPPRESSED_CANARY',
    'FOREIGN_CANARY',
  ])
    assert.deepEqual(
      resolved(chat(root, 'alpha', 'session_search', { query }).text),
      [],
    );
  assert.match(
    chat(root, 'alpha', 'session_search', { recent: true, max_results: 0 })
      .text,
    /invalid session search result limit/,
  );
});

test('source lookup denies foreign, forged, ambiguous and suppressed sources without disclosure', (t) => {
  const root = fixture(t);
  const workspace = JSON.parse(
    readFileSync(join(root, 'workspace.json'), 'utf8'),
  ).id;
  const foreign = JSON.parse(
    chat(root, 'beta', 'memory_save', {
      category: 'facts',
      title: 'BETA_CANARY',
      body: 'BETA_PRIVATE_TEXT',
    }).text,
  );
  const foreignLookup = chat(root, 'alpha', 'source_inspect', {
    id: foreign.id,
  });
  assert.match(foreignLookup.text, /^Memory action refused: fact not found$/);
  assert.ok(!foreignLookup.text.includes('BETA'));

  const owned = run(root, 'alpha', [
    'save',
    'facts',
    'Owner note',
    'Owner body.',
  ]);
  assert.equal(
    unresolved(chat(root, 'alpha', 'source_inspect', { id: owned.id }).text),
    'no session source',
  );

  const forged = run(root, 'alpha', [
    'save',
    'facts',
    'Forged note',
    'Forged body.',
  ]);
  const file = notePath(root, 'alpha');
  const original = readFileSync(file, 'utf8');
  assert.match(original, /- source: owner:cli/);
  const rewrite = (source) =>
    writeFileSync(
      file,
      original.replace('- source: owner:cli', `- source: ${source}`),
    );
  for (const [source, reason] of [
    ['pi:malformed', 'malformed source'],
    [`pi:${workspace}:beta:1:1`, 'foreign source'],
    [`pi:${workspace}:alpha:1:999999`, 'source unavailable'],
  ]) {
    rewrite(source);
    const result = chat(root, 'alpha', 'source_inspect', { id: forged.id });
    assert.equal(unresolved(result.text), reason);
    assert.ok(!result.text.includes('BETA'));
  }

  chat(root, 'alpha', 'memory_save', {
    category: 'facts',
    title: 'Assistant canary',
    body: 'M655C_ASSISTANT_CANARY',
  });
  // Pi entry IDs are not contiguous: find the assistant entry by its known text.
  const [assistant] = run(root, 'alpha', [
    'session',
    'search',
    'assistant-canary',
  ]).filter(({ kind, live }) => kind === 'assistant' && live);
  assert.ok(assistant);
  assert.ok(assistant.text.includes('assistant-canary'));
  rewrite(`pi:${assistant.ref}`);
  const assistantLookup = chat(root, 'alpha', 'source_inspect', {
    id: forged.id,
  });
  assert.equal(unresolved(assistantLookup.text), 'source unavailable');
  assert.ok(!assistantLookup.text.includes('assistant-canary'));

  rewrite(`pi:${workspace}:alpha:1:1\n  - source: pi:${workspace}:alpha:1:3`);
  const ambiguous = chat(root, 'alpha', 'source_inspect', { id: forged.id });
  assert.equal(unresolved(ambiguous.text), 'ambiguous source');
  assert.ok(!ambiguous.text.includes('M655C_'));

  const secret = JSON.parse(
    chat(root, 'alpha', 'memory_save', {
      category: 'facts',
      title: 'Secret note',
      body: 'M655C_SECRET_TEXT',
    }).text,
  );
  const later = JSON.parse(
    chat(
      root,
      'alpha',
      'memory_save',
      { category: 'facts', title: 'Later note', body: 'Unrelated body.' },
      { note: 'x'.repeat(3010) + 'M655C_SECRET_TEXT' },
    ).text,
  );
  const before = resolved(
    chat(root, 'alpha', 'source_inspect', { id: later.id }).text,
  );
  assert.equal(before.status, 'resolved');
  assert.equal(before.truncated, true);
  assert.equal(before.entry.length, 3000);
  assert.ok(!before.entry.includes('M655C_SECRET_TEXT'));
  const [secretSource] = provenance(root, 'alpha', secret.id);
  rewrite(secretSource);
  const originalEntry = resolved(
    chat(root, 'alpha', 'source_inspect', { id: forged.id }).text,
  ).entry;
  assert.match(originalEntry, /M655C_SECRET_TEXT/);
  assert.doesNotMatch(originalEntry, /Body not present in the original source/);
  // Correct the forgotten record to text absent from its original turn.
  const inspected = run(root, 'alpha', ['show', secret.id]);
  run(root, 'alpha', [
    'correct',
    secret.id,
    inspected.revision,
    'Body not present in the original source.',
  ]);
  run(root, 'alpha', ['forget', secret.id]);
  assert.equal(
    unresolved(chat(root, 'alpha', 'source_inspect', { id: forged.id }).text),
    'suppressed source',
  );
  // Preserve the original quote test using a separate forgotten body.
  const quote = run(root, 'alpha', [
    'save',
    'facts',
    'Literal quote',
    'M655C_SECRET_TEXT',
  ]);
  run(root, 'alpha', ['forget', quote.id]);
  const suppressed = chat(root, 'alpha', 'source_inspect', { id: later.id });
  assert.equal(unresolved(suppressed.text), 'suppressed source');
  assert.ok(!suppressed.text.includes('M655C_SECRET_TEXT'));
  const removed = chat(root, 'alpha', 'source_inspect', { id: secret.id });
  assert.match(removed.text, /^Memory action refused: fact not found$/);
  assert.ok(!removed.text.includes('M655C_SECRET_TEXT'));
});
