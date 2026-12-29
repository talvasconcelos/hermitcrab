import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { Audit } from '../dist/audit.js';
import { sha } from '../dist/workspace.js';

const base = fileURLToPath(new URL('.', import.meta.url));
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const id = '448cede0-ec61-42b1-83c0-95bd861533a4';
const body = 'ALPHA_PRIVATE prefers oolong tea. See [[fixture-note]]';
const trail = (root) =>
  join(root, 'system', 'hermitcrab', 'audit', 'audit.jsonl');
const env = {
  ...process.env,
  OPENROUTER_API_KEY: '',
  NODE_OPTIONS: '',
};
const fixture = (t) => {
  const root = mkdtempSync(join(tmpdir(), 'hc-tool-audit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(join(base, 'fixture'), root, { recursive: true });
  return root;
};
const fact = (root, identity = 'alpha') =>
  join(root, 'identities', identity, 'memory', 'facts', 'tea.md');
const run = (root, identity, args) =>
  spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      cli,
      '--workspace',
      root,
      '--identity',
      identity,
      ...args,
    ],
    { encoding: 'utf8', timeout: 15000, env },
  );
const rows = (root) =>
  readFileSync(trail(root), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));

test('model tool calls are audited without record content', (t) => {
  const root = fixture(t);
  const result = run(root, 'alpha', [
    'turn',
    'scripted',
    'fixture',
    'audit-1',
    JSON.stringify({
      id,
      body,
      replace: 'ALPHA_PRIVATE prefers black tea.',
      reason: 'Audit correction.',
    }),
  ]);
  assert.equal(result.status, 0, result.stderr);
  const events = rows(root);
  const inspect = events.find(
    (row) => row.event === 'tool.result' && row.tool === 'memory_inspect',
  );
  const correct = events.find(
    (row) => row.event === 'tool.result' && row.tool === 'memory_correct',
  );
  assert.equal(inspect?.status, 'ok');
  assert.equal(correct?.status, 'ok');
  assert.equal(correct.identity, 'alpha');
  assert.equal(correct.fact, id);
  assert.match(correct.args, /^[a-f0-9]{16}$/);
  assert.match(correct.conversation, /^[a-f0-9]{16}$/);
  assert.ok(
    events.some(
      (row) => row.event === 'tool.attempt' && row.tool === 'memory_correct',
    ),
  );
  const text = readFileSync(trail(root), 'utf8');
  assert.doesNotMatch(
    text,
    /ALPHA_PRIVATE|oolong|fixture-note|revision|provenance|keep-me/,
  );
  assert.equal(statSync(trail(root)).mode & 0o777, 0o600);
});

test('owner mutations record an attempt and a result', (t) => {
  const root = fixture(t);
  const revision = sha(readFileSync(fact(root)));
  const result = run(root, 'alpha', [
    'correct',
    id,
    revision,
    'ALPHA_PRIVATE prefers green tea.\n',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const events = rows(root);
  const attempt = events.find((row) => row.event === 'owner.attempt');
  const done = events.find((row) => row.event === 'owner.result');
  assert.equal(attempt.command, 'correct');
  assert.equal(attempt.identity, 'alpha');
  assert.equal(done.status, 'corrected');
  assert.equal(done.id, id);
  assert.match(done.revision, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(readFileSync(trail(root), 'utf8'), /green tea/);
});

test('a refused owner mutation is audited and changes nothing', (t) => {
  const root = fixture(t);
  const before = readFileSync(fact(root));
  const result = run(root, 'alpha', [
    'correct',
    id,
    sha('stale'),
    'ALPHA_PRIVATE prefers green tea.\n',
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /stale revision/);
  assert.deepEqual(readFileSync(fact(root)), before);
  const events = rows(root);
  const refused = events.filter((row) => row.event === 'owner.refused');
  assert.equal(refused.length, 1);
  assert.equal(refused[0].reason, 'stale revision');
  assert.equal(refused[0].command, 'correct');
  assert.equal(refused[0].identity, 'alpha');
  assert.equal(events.filter((row) => row.event === 'owner.result').length, 0);
});

test('audit rows carry only the acting identity', (t) => {
  const root = fixture(t);
  for (const identity of ['alpha', 'beta']) {
    const revision = sha(readFileSync(fact(root, identity)));
    const result = run(root, identity, [
      'correct',
      id,
      revision,
      `${identity.toUpperCase()}_PRIVATE prefers rooibos tea.\n`,
    ]);
    assert.equal(result.status, 0, result.stderr);
  }
  const events = rows(root);
  const beta = events.filter((row) => row.identity === 'beta');
  assert.ok(beta.length >= 2);
  assert.ok(beta.every((row) => row.id === undefined || row.id === id));
  assert.doesNotMatch(JSON.stringify(beta), /ALPHA_PRIVATE|black tea/);
  assert.ok(events.some((row) => row.identity === 'alpha'));
});

test('an unavailable audit trail blocks the mutation', (t) => {
  const root = fixture(t);
  const before = readFileSync(fact(root));
  mkdirSync(join(root, 'system', 'hermitcrab'), { recursive: true });
  writeFileSync(join(root, 'system', 'hermitcrab', 'audit'), 'not a dir');
  const result = run(root, 'alpha', [
    'correct',
    id,
    sha(before),
    'ALPHA_PRIVATE prefers green tea.\n',
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /audit trail unavailable/);
  assert.deepEqual(readFileSync(fact(root)), before);
});

test('audit rotation stays bounded and rejects unsafe rows', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 9) });
  const root = mkdtempSync(join(tmpdir(), 'hc-tool-audit-audit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const retention = new Audit(join(root, 'retention'), 100, 5);
  for (let index = 0; index < 5; index++)
    retention.record('test.row', { index });
  const archive = join(retention.dir, 'archive');
  assert.deepEqual(
    readdirSync(archive)
      .map(
        (name) => JSON.parse(readFileSync(join(archive, name), 'utf8')).index,
      )
      .sort(),
    [0, 1, 2, 3],
  );
  const audit = new Audit(join(root, 'audit'), 240, 2);
  for (let index = 0; index < 40; index++) audit.record('test.row', { index });
  assert.equal(
    readdirSync(join(root, 'audit', 'archive')).filter((name) =>
      /^audit-.*\.jsonl$/u.test(name),
    ).length,
    2,
  );
  assert.equal(
    statSync(join(root, 'audit', 'audit.jsonl')).mode & 0o777,
    0o600,
  );
  assert.throws(() => audit.record('Bad Event'), /invalid audit event/);
  assert.throws(
    () => audit.record('test.row', { 'bad-key': 1 }),
    /invalid audit field/,
  );
  assert.throws(
    () => audit.record('test.row', { note: 'line\nbreak' }),
    /invalid audit value/,
  );
  assert.throws(
    () => audit.record('test.row', { note: { nested: 1 } }),
    /invalid audit value/,
  );
  assert.throws(
    () =>
      audit.record(
        'test.wide',
        Object.fromEntries(
          Array.from({ length: 40 }, (_, index) => [`f${index}`, index]),
        ),
      ),
    /audit row exceeds the trail size limit/,
  );
  const roomy = new Audit(join(root, 'roomy'), 4096, 2);
  roomy.record('test.long', { note: 'x'.repeat(500) });
  const last = readFileSync(join(root, 'roomy', 'audit.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .at(-1);
  assert.equal(JSON.parse(last).note.length, 200);
});
