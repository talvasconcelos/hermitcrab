import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { tickBackground } from '../dist/background.js';
import { localSocket } from '../dist/channel.js';
import { connectLocal } from '../dist/local-client.js';
import { MemoryStore } from '../dist/memory/store.js';
import { overview, promptContext } from '../dist/overview.js';
import { openRuntime } from '../dist/pi/runtime.js';
import { scan } from '../dist/records.js';
import { Journal, RecordStore } from '../dist/stores.js';
import { Workspace } from '../dist/workspace.js';

const base = fileURLToPath(new URL('.', import.meta.url));
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const env = { ...process.env, NODE_OPTIONS: '', OPENROUTER_API_KEY: '' };
delete env.NODE_TEST_CONTEXT;
const state = (root) => new Workspace(root, 'alpha').state;
const system = (root) => new Workspace(root, 'alpha').system;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-hardening-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(join(base, 'fixture'), root, { recursive: true });
  return root;
}

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-hardening-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const init = spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      cli,
      '--workspace',
      root,
      '--identity',
      'alpha',
      'init',
    ],
    { encoding: 'utf8', env },
  );
  assert.equal(init.status, 0, init.stderr);
  const path = join(root, 'workspace.json');
  const value = JSON.parse(readFileSync(path, 'utf8'));
  value.identities.alpha.model = { provider: 'scripted', modelId: 'fixture' };
  delete value.identities.alpha.background;
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
  return root;
}

async function gateway(t, root) {
  const child = spawn(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      cli,
      '--workspace',
      root,
      '--identity',
      'alpha',
      'gateway',
    ],
    { env, stdio: ['ignore', 'ignore', 'pipe'] },
  );
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    const timeout = new AbortController();
    await Promise.race([
      exited,
      sleep(5_000, undefined, { signal: timeout.signal })
        .then(() => child.kill('SIGKILL'))
        .catch(() => {}),
    ]).finally(() => timeout.abort());
  });
  const socket = localSocket({ state: state(root) });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (
      existsSync(socket) &&
      existsSync(join(state(root), 'gateway', 'local.pid'))
    )
      return { child, socket, stderr: () => stderr };
    if (child.exitCode !== null) assert.fail(`gateway exited: ${stderr}`);
    await sleep(100);
  }
  assert.fail(`gateway did not start: ${stderr}`);
}

test('a hand-edited memory file is named and blocks writes, not reads', async (t) => {
  const root = fixture(t);
  const ws = new Workspace(root, 'alpha');
  const facts = join(ws.identityRoot, 'memory', 'facts');
  // A colon in an unquoted YAML scalar is what an Obsidian rename produces.
  writeFileSync(
    join(facts, 'bad-note.md'),
    '---\ntitle: Tea: preference\n---\nbody\n',
  );
  const store = new MemoryStore(ws);

  assert.deepEqual(
    store
      .list()
      .map(({ title }) => title)
      .sort(),
    ['Desk', 'Tea preference'],
  );

  const context = promptContext(store, () => Date.now());
  assert.match(context, /Some saved files cannot be read/);
  assert.match(context, /bad-note\.md/);
  assert.match(context, /do not save new memory/i);

  await assert.rejects(
    store.create({
      category: 'facts',
      title: 'Evening drink',
      body: 'I prefer water after dinner.',
      source: 'owner:cli',
    }),
    /unreadable memory files: .*bad-note\.md/,
  );
  assert.throws(() => scan(facts), /invalid fact frontmatter: bad-note\.md/);
});

test('a hand-edited everyday store file keeps the overview available', async (t) => {
  const root = fixture(t);
  const ws = new Workspace(root, 'alpha');
  const lists = join(ws.identityRoot, 'lists');
  mkdirSync(lists, { recursive: true });
  writeFileSync(
    join(lists, 'shopping.md'),
    '---\ntitle: Shopping\n---\n- [ ] milk\n',
  );
  const store = new MemoryStore(ws);

  const view = overview(store, () => Date.now());
  assert.equal(
    view.unreadable.some((name) => name.startsWith('lists/shopping.md')),
    true,
  );
  assert.doesNotThrow(() => promptContext(store, () => Date.now()));
  assert.throws(
    () =>
      new RecordStore(ws, 'lists').create({
        title: 'Errands',
        body: '- [ ] stamps',
        source: 'owner:cli',
      }),
    /unreadable lists files: lists\/shopping\.md/,
  );
});

test('journal day and daily job windows follow the identity timezone', async (t) => {
  const root = workspace(t);
  const path = join(root, 'workspace.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  config.identities.alpha.timezone = 'America/New_York';
  writeFileSync(path, JSON.stringify(config));
  const ws = new Workspace(root, 'alpha');
  let now = Date.parse('2026-03-09T02:00:00Z'); // 2026-03-08 22:00 local
  const journal = new Journal(ws, () => new Date(now));
  assert.equal(journal.append('Late local entry.').date, '2026-03-08');
  assert.equal(journal.show().date, '2026-03-08');
  assert.match(journal.show().body, /## 22:00 America\/New_York/);

  const store = new MemoryStore(ws, undefined, undefined, () => new Date(now));
  const fact = await store.create({
    category: 'facts',
    title: 'Late fact',
    body: 'Local day test.',
    source: 'owner:test',
  });
  const raw = readFileSync(
    join(ws.identityRoot, 'memory', 'facts', fact.name),
    'utf8',
  );
  assert.match(raw, /\[\[journal\/2026-03-08\]\]/);
  assert.doesNotMatch(raw, /2026-03-09/);

  new RecordStore(ws, 'knowledge', () => new Date(now)).create({
    title: 'Late note',
    body: 'Local journal link.',
    source: 'owner:test',
  });
  const note = readFileSync(
    join(ws.identityRoot, 'knowledge', 'notes', 'late-note.md'),
    'utf8',
  );
  assert.match(note, /\[\[2026-03-08\]\]/);
  assert.doesNotMatch(note, /2026-03-09/);

  now = Date.parse('2026-03-09T04:00:00Z'); // local midnight
  assert.equal(journal.append('After local midnight.').date, '2026-03-09');
  assert.equal(journal.show().date, '2026-03-09');

  config.identities.alpha.background = {
    sleep: true,
    reflection: true,
    journal: true,
  };
  writeFileSync(path, JSON.stringify(config));
  const model = () => ({ provider: 'scripted', modelId: 'fixture' });
  const seedTime = Date.parse('2026-03-09T03:00:00Z'); // local 2026-03-08 23:00
  const seed = new MemoryStore(
    ws,
    undefined,
    undefined,
    () => new Date(seedTime),
  );
  const runtime = await openRuntime(seed, model(), () => seedTime);
  await runtime.turn({
    request: 'window-seed',
    prompt: 'A quiet synthetic day for the Sleep window.',
  });
  await runtime.close();
  assert.deepEqual(
    await tickBackground(
      new MemoryStore(ws),
      () => Date.parse('2026-03-09T03:20:00Z'),
      model,
    ),
    { sleep: 'waiting' },
  );
  assert.deepEqual(
    await tickBackground(
      new MemoryStore(ws),
      () => Date.parse('2026-03-09T03:31:00Z'),
      model,
    ),
    { sleep: 'complete' },
  );
  assert.match(journal.show('2026-03-08').body, /A quiet day of settled work/);
  const secondTime = Date.parse('2026-03-09T04:00:00Z'); // local midnight
  const second = await openRuntime(
    new MemoryStore(ws),
    model(),
    () => secondTime,
  );
  await second.turn({
    request: 'window-seed-two',
    prompt: 'After midnight local evidence.',
  });
  await second.close();
  assert.deepEqual(
    await tickBackground(
      new MemoryStore(ws),
      () => Date.parse('2026-03-09T04:15:00Z'),
      model,
    ),
    { sleep: 'waiting' },
  );
  assert.deepEqual(
    await tickBackground(
      new MemoryStore(ws),
      () => Date.parse('2026-03-09T04:31:00Z'),
      model,
    ),
    { sleep: 'complete' },
  );
  const next = journal.show('2026-03-09');
  assert.match(next.body, /After local midnight\./);
  assert.match(next.body, /A quiet day of settled work/);
});

test('reads continue at the record cap while writes degrade and archive frees capacity', async (t) => {
  const root = workspace(t);
  const ws = new Workspace(root, 'alpha');
  const clock = () => new Date('2026-03-09T02:00:00Z');
  const store = new MemoryStore(ws, undefined, undefined, clock);
  const task = await store.create({
    category: 'tasks',
    title: 'Finished task',
    body: 'Task ready to archive.',
    source: 'owner:test',
  });
  await store.setStatus(task.id, 'done');
  const facts = join(ws.identityRoot, 'memory', 'facts');
  mkdirSync(facts, { recursive: true });
  for (let i = 1; i < 5000; i += 1) {
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    writeFileSync(
      join(facts, `seed-${i}.md`),
      `---\nid: ${id}\ntitle: Seed ${i}\ntype: facts\n---\nSeed body ${i}.\n`,
    );
  }
  assert.equal(store.list('facts').length, 4999);
  assert.equal(store.recall('4321').length, 1);
  await assert.rejects(
    store.create({
      category: 'facts',
      title: 'Overflow',
      body: 'One record too many.',
      source: 'owner:test',
    }),
    /5000 records.*hc memory archive/u,
  );

  const archived = spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      cli,
      '--workspace',
      root,
      '--identity',
      'alpha',
      'memory',
      'archive',
      '--json',
    ],
    { encoding: 'utf8', env },
  );
  assert.equal(archived.status, 0, archived.stderr);
  const result = JSON.parse(archived.stdout);
  assert.equal(result.status, 'archived');
  assert.equal(result.archived, 1);
  const moved = result.records[0].path;
  assert.match(
    moved,
    /^identities\/alpha\/memory\/archive\/\d{4}\/tasks\/finished-task-[0-9a-f-]{36}\.md$/u,
  );
  assert.equal(existsSync(join(root, moved)), true);
  assert.equal(
    existsSync(join(ws.identityRoot, 'memory', 'tasks', task.name)),
    false,
  );
  assert.equal(
    existsSync(
      join(state(root), 'memory', 'versions', task.id, '000000000001.md'),
    ),
    true,
  );
  assert.equal(store.list('facts').length, 4999);
  const created = await store.create({
    category: 'facts',
    title: 'After archive',
    body: 'Capacity was freed.',
    source: 'owner:test',
  });
  assert.equal(created.status, 'created');
});

test('archived records stay in native archive bundles', async (t) => {
  const root = workspace(t);
  const ws = new Workspace(root, 'alpha');
  const store = new MemoryStore(
    ws,
    undefined,
    undefined,
    () => new Date('2026-03-09T02:00:00Z'),
  );
  const task = await store.create({
    category: 'tasks',
    title: 'Bundled task',
    body: 'Archived before export.',
    source: 'owner:test',
  });
  await store.setStatus(task.id, 'done');
  const archived = store.archiveStale();
  assert.equal(archived.archived, 1);
  const bundleDir = mkdtempSync(join(tmpdir(), 'hc-hardening-archive-'));
  t.after(() => rmSync(bundleDir, { recursive: true, force: true }));
  const bundle = join(bundleDir, 'alpha.json');
  const run = (target, args) =>
    spawnSync(
      process.execPath,
      [
        '--disable-warning=ExperimentalWarning',
        cli,
        '--workspace',
        target,
        '--identity',
        'alpha',
        ...args,
      ],
      { encoding: 'utf8', env },
    );
  const exported = run(root, ['archive', 'export', bundle, '--json']);
  assert.equal(exported.status, 0, exported.stderr);
  const logical = archived.records[0].path.replace(
    /^identities\/alpha\/memory\//u,
    '',
  );
  assert.ok(
    JSON.parse(readFileSync(bundle, 'utf8')).memory.some(
      (row) => row.path === logical,
    ),
  );
  const target = mkdtempSync(join(tmpdir(), 'hc-hardening-import-'));
  t.after(() => rmSync(target, { recursive: true, force: true }));
  assert.equal(run(target, ['init', '--empty']).status, 0);
  const imported = run(target, ['archive', 'import', bundle, '--json']);
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(JSON.parse(imported.stdout).status, 'imported');
  assert.equal(
    existsSync(join(target, 'identities', 'alpha', 'memory', logical)),
    true,
  );
});

test('an unreadable gateway state file is quarantined and chat continues', async (t) => {
  const root = workspace(t);
  const ws = new Workspace(root, 'alpha');
  const outbox = join(state(root), 'gateway', 'reply-outbox');
  mkdirSync(outbox, { recursive: true });
  const poison = join(outbox, 'a'.repeat(64) + '.json');
  writeFileSync(poison, '{"garbage":true}\n');

  const running = await gateway(t, root);
  const deadline = Date.now() + 15_000;
  const quarantine = join(state(root), 'gateway', 'quarantine');
  let moved;
  while (Date.now() < deadline) {
    if (existsSync(quarantine)) {
      moved = readdirSync(quarantine).find((name) =>
        name.startsWith('a'.repeat(64)),
      );
      if (moved) break;
    }
    if (running.child.exitCode !== null)
      assert.fail(`gateway exited: ${running.stderr()}`);
    await sleep(100);
  }
  assert.ok(moved, `state file was not quarantined: ${running.stderr()}`);
  const stderrDeadline = Date.now() + 5_000;
  while (
    !/unreadable gateway state file/i.test(running.stderr()) &&
    Date.now() < stderrDeadline
  )
    await sleep(50);
  assert.match(running.stderr(), /unreadable gateway state file/i);
  assert.equal(existsSync(poison), false);
  assert.equal(running.child.exitCode, null);

  const ledger = join(system(root), 'audit', 'audit.jsonl');
  let recorded = false;
  const auditDeadline = Date.now() + 10_000;
  while (!recorded && Date.now() < auditDeadline) {
    recorded =
      existsSync(ledger) &&
      readFileSync(ledger, 'utf8')
        .split('\n')
        .filter(Boolean)
        .some((row) => row.includes('gateway.quarantined'));
    if (!recorded) await sleep(50);
  }
  assert.equal(
    recorded,
    true,
    'quarantine was not recorded in the audit ledger',
  );

  const client = await connectLocal(ws);
  t.after(() => client.close());
  const response = await client.turn(
    '30303030-3030-4030-8030-303030303030',
    'Hello',
    {},
    () => {},
  );
  assert.match(response.text, /No fixture action requested/);
});
