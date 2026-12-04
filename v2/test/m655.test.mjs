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
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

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
const turn = (root, identity, request, name, args = {}) => {
  const result = run(root, identity, [
    'turn',
    'scripted',
    'fixture',
    request,
    JSON.stringify({ call: { name, arguments: args } }),
  ]);
  assert.equal(result.status, 'done');
  return JSON.parse(result.answer[0].content[0].text);
};

test('chat lists every outstanding task/goal after restart, scoped and suppression-aware', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'hc-m655-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(fileURLToPath(new URL('./fixture', import.meta.url)), root, {
    recursive: true,
  });
  const expected = [];
  for (let i = 0; i < 13; i++) {
    const saved = turn(root, 'alpha', `capture-${i}`, 'memory_save', {
      category: 'tasks',
      title: `Commitment ${i}`,
      body: `Unique action ${i}.`,
    });
    expected.push(saved.id);
    if (i === 0) run(root, 'alpha', ['status', saved.id, 'in_progress']);
  }
  for (const [category, status] of [
    ['goals', 'active'],
    ['tasks', 'done'],
    ['tasks', 'deferred'],
    ['goals', 'achieved'],
    ['goals', 'abandoned'],
    ['decisions', 'active'],
  ]) {
    const { id } = turn(
      root,
      'alpha',
      `capture-${category}-${status}`,
      'memory_save',
      {
        category,
        title: `${category} ${status}`,
        body: `Record for ${category} ${status}.`,
      },
    );
    run(root, 'alpha', ['status', id, status]);
    if (category === 'goals' && status === 'active') expected.push(id);
  }
  const hidden = turn(root, 'alpha', 'capture-hidden', 'memory_save', {
    category: 'tasks',
    title: 'Hidden task',
    body: 'Suppressed task must stay hidden.',
  });
  const path = join(
    root,
    'identities',
    'alpha',
    'memory',
    'tasks',
    'hidden-task.md',
  );
  const raw = readFileSync(path, 'utf8');
  run(root, 'alpha', ['forget', hidden.id]);
  // A stale external copy must not bypass the existing suppression ledger.
  writeFileSync(path, raw);
  const foreign = turn(root, 'beta', 'capture-beta', 'memory_save', {
    category: 'tasks',
    title: 'BETA_CANARY',
    body: 'BETA_PRIVATE_ACTION',
  });
  const view = turn(root, 'alpha', 'list-after-restart', 'whats_left');
  assert.deepEqual(view.scope.tasks, ['open', 'in_progress']);
  assert.deepEqual(view.scope.goals, ['active']);
  assert.deepEqual(view.scope.excludes, [
    'done',
    'cancelled',
    'achieved',
    'abandoned',
  ]);
  const items = [...view.tasks, ...view.goals];
  const owner = run(root, 'alpha', ['whats-left']);
  assert.deepEqual(items, [...owner.tasks, ...owner.goals]);
  assert.deepEqual(items.map(({ id }) => id).sort(), expected.sort());
  assert.equal(items.length, 14);
  assert.ok(items.every(({ revision }) => /^[0-9a-f]{64}$/.test(revision)));
  assert.ok(!JSON.stringify(view).includes('BETA'));
  assert.ok(!JSON.stringify(view).includes(hidden.id));
  const beta = turn(root, 'beta', 'list-beta', 'whats_left');
  assert.deepEqual(
    beta.tasks.map(({ id }) => id),
    [foreign.id],
  );
  for (const id of expected)
    run(root, 'alpha', [
      'status',
      id,
      items.find((row) => row.id === id).category === 'tasks'
        ? 'done'
        : 'achieved',
    ]);
  const empty = turn(root, 'alpha', 'list-empty', 'whats_left');
  assert.deepEqual([...empty.tasks, ...empty.goals], []);
  const configPath = join(root, 'workspace.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  config.identities.alpha.active = false;
  writeFileSync(configPath, JSON.stringify(config));
  const denied = spawnSync(
    process.execPath,
    [
      cli,
      '--workspace',
      root,
      '--identity',
      'alpha',
      'turn',
      'scripted',
      'fixture',
      'list-revoked',
      JSON.stringify({ call: { name: 'whats_left', arguments: {} } }),
    ],
    { encoding: 'utf8', timeout: 15_000 },
  );
  assert.equal(denied.status, 1);
  assert.ok(!denied.stdout.includes('Commitment'));
  assert.ok(!denied.stderr.includes('BETA'));
});
