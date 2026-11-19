import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  cpSync,
  existsSync,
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
import { main } from '../dist/cli.js';
import { record } from '../dist/records.js';
import {
  addItems,
  checklist,
  checklistView,
  editItem,
} from '../dist/stores.js';

const model = 'lfm3:1.7b';
const self = fileURLToPath(import.meta.url);
const source = fileURLToPath(new URL('./fixture', import.meta.url));
const env = { ...process.env, OPENROUTER_API_KEY: '', NODE_OPTIONS: '' };
// A child that inherits the runner context is re-run as a test file: never do that.
delete env.NODE_TEST_CONTEXT;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-m5-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(source, root, { recursive: true });
  return root;
}
const identity = (root, slug = 'alpha') => join(root, 'identities', slug);
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
// Ordinary commands run the built CLI. Only a mocked chat turn needs this file as
// the child, so a mis-set argument can never re-enter the test blocks below.
const run = (root, slug, args, options = {}) =>
  spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      ...(options.child ? [self, '--m5-child'] : [cli]),
      '--workspace',
      root,
      '--identity',
      slug,
      ...args,
    ],
    { encoding: 'utf8', timeout: 20_000, env: { ...env, ...options.env } },
  );
const ok = (root, slug, args, options) => {
  const result = run(root, slug, args, options);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
};
const refused = (root, slug, args, pattern) => {
  const result = run(root, slug, args);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, pattern);
  return result;
};
const audit = (root) =>
  readFileSync(
    join(root, 'system', 'hermitcrab-v2', 'audit', 'audit.jsonl'),
    'utf8',
  )
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
const versions = (root, store, id) =>
  join(identity(root), store, 'versions', id);

function mockProvider(path) {
  globalThis.fetch = async (url, options) => {
    assert.equal(new URL(String(url)).hostname, 'localhost');
    const request = JSON.parse(options.body);
    appendFileSync(path, JSON.stringify(request) + '\n');
    const user = request.messages.findLast(({ role }) => role === 'user');
    const results = request.messages.filter(({ role }) => role === 'tool');
    const tick = user.content.includes('mark eggs');
    const calls = [];
    if (tick) {
      if (results.length === 0)
        calls.push({ name: 'list_items', args: { list: 'Groceries' } });
      else if (results.length === 1)
        calls.push({
          name: 'list_check',
          args: { list: 'Groceries', item: 'eggs' },
        });
    } else if (results.length === 0)
      calls.push({
        name: 'store_save',
        args: { store: 'lists', title: 'Groceries', body: 'Kitchen restock.' },
      });
    else if (results.length === 1)
      calls.push({
        name: 'list_add',
        args: { list: 'Groceries', items: ['milk', 'eggs', 'bread'] },
      });
    const answer = tick
      ? 'Eggs bought. Remaining: milk, bread.'
      : 'Added milk, eggs and bread to Groceries.';
    const delta = calls.length
      ? {
          role: 'assistant',
          tool_calls: calls.map(({ name, args }, index) => ({
            index,
            id: `m5_${index}`,
            type: 'function',
            function: { name, arguments: JSON.stringify(args) },
          })),
        }
      : { role: 'assistant', content: answer };
    const chunk = {
      id: 'chatcmpl-m5',
      object: 'chat.completion.chunk',
      created: 0,
      model,
      choices: [
        {
          index: 0,
          delta,
          finish_reason: calls.length ? 'tool_calls' : 'stop',
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  };
}

if (process.argv[2] === '--m5-child') {
  // Only a mocked chat turn runs this file as a child; ordinary commands use the
  // built CLI, so a stray argument can never re-enter the test blocks below.
  if (!process.env.M5_MOCK) process.exit(2);
  mockProvider(process.env.M5_MOCK);
  process.exitCode = await main(process.argv.slice(3));
} else {
  test('checklist bodies are parsed by item grammar without touching other lines', () => {
    const body = [
      'Kitchen restock',
      '- [ ] milk',
      '- [x] eggs',
      '- Bullet prose',
      '* [ ] starred',
      'milk chocolate',
      '- [ ] chocolate',
      '```md',
      '- [ ] fenced',
      '```',
      '- [ ] milk',
      '',
    ].join('\n');
    const items = checklist(body);
    assert.deepEqual(
      items.map((item) => [item.text, item.done]),
      [
        ['milk', false],
        ['eggs', true],
        ['starred', false],
        ['chocolate', false],
        ['milk', false],
      ],
    );
    const view = checklistView(body);
    assert.equal(view.remainingCount, 4);
    assert.equal(view.completedCount, 1);

    const added = addItems(body, ['milk', 'Bread', 'bread']);
    assert.equal(added.endsWith('- [ ] Bread\n'), true);
    assert.equal(added.match(/- \[ \] milk/g).length, 2);
    assert.equal(addItems(body, ['MILK']), body, 'duplicates are skipped');

    const mixed = 'Intro\r\n- [ ] milk\r\n- [ ] bread\r\nTail without newline';
    const checked = editItem(mixed, 'check', 'milk');
    assert.equal(
      checked,
      'Intro\r\n- [x] milk\r\n- [ ] bread\r\nTail without newline',
    );
    assert.equal(
      editItem(checked, 'check', 'milk'),
      checked,
      'a repeat toggle is a no-op',
    );
    assert.equal(
      editItem(mixed, 'remove', 'bread'),
      'Intro\r\n- [ ] milk\r\nTail without newline',
    );
    const twin = 'Intro\n- [ ] milk\n- [ ] milk chocolate\n';
    assert.throws(() => editItem(twin, 'check', 'mil'), /ambiguous/);
    assert.equal(
      editItem(twin, 'check', 'milk'),
      'Intro\n- [x] milk\n- [ ] milk chocolate\n',
      'an exact match wins over a longer item',
    );
    assert.throws(() => addItems(mixed, []), /1–20/);
    assert.throws(() => checklist('- [] missing space'), /malformed/);
    assert.throws(() => checklist('- [ ]'), /malformed/);
    assert.throws(() => checklist('```\n- [ ] open\n'), /unclosed/);
  });

  test('owner checklist commands keep pre-images, audit rows and refuse ambiguity', (t) => {
    const root = fixture(t);
    const created = ok(root, 'alpha', [
      'store',
      'lists',
      'save',
      'Groceries',
      'Kitchen restock.',
    ]);
    const id = created.id;
    const snaps = () =>
      existsSync(versions(root, 'lists', id))
        ? readdirSync(versions(root, 'lists', id)).length
        : 0;
    const file = join(identity(root), 'lists', 'groceries.md');
    assert.equal(snaps(), 0);

    assert.equal(
      ok(root, 'alpha', ['list', 'add', 'Groceries', 'milk']).status,
      'updated',
    );
    assert.equal(snaps(), 1);
    ok(root, 'alpha', ['list', 'add', 'Groceries', 'eggs']);
    ok(root, 'alpha', ['list', 'add', 'Groceries', 'milk chocolate']);
    assert.equal(snaps(), 3);
    assert.equal(
      ok(root, 'alpha', ['list', 'add', 'Groceries', 'milk']).status,
      'unchanged',
    );
    assert.equal(snaps(), 3, 'a skipped duplicate writes no pre-image');

    const shown = ok(root, 'alpha', ['list', 'show', id]);
    assert.deepEqual(shown.remaining, ['milk', 'eggs', 'milk chocolate']);
    assert.equal(shown.completedCount, 0);

    assert.equal(
      ok(root, 'alpha', ['list', 'check', id, 'milk']).status,
      'updated',
    );
    assert.equal(snaps(), 4);
    const checked = readFileSync(file, 'utf8');
    assert.match(checked, /^- \[x\] milk$/mu);
    assert.match(checked, /^- \[ \] milk chocolate$/mu);
    assert.equal(
      ok(root, 'alpha', ['list', 'check', id, 'milk']).status,
      'unchanged',
    );
    assert.equal(snaps(), 4);

    const before = readFileSync(file);
    refused(root, 'alpha', ['list', 'check', id, 'mil'], /ambiguous/);
    refused(root, 'alpha', ['list', 'check', id, 'butter'], /not found/);
    assert.deepEqual(readFileSync(file), before);
    assert.equal(snaps(), 4, 'a refused match writes nothing');

    assert.equal(
      ok(root, 'alpha', ['list', 'uncheck', id, 'milk']).status,
      'updated',
    );
    assert.equal(
      ok(root, 'alpha', ['list', 'remove', id, 'eggs']).status,
      'updated',
    );
    assert.doesNotMatch(readFileSync(file, 'utf8'), /eggs/u);
    assert.equal(ok(root, 'alpha', ['list', 'undo', id]).status, 'updated');
    assert.match(readFileSync(file, 'utf8'), /^- \[ \] eggs$/mu);

    const stored = ok(root, 'alpha', ['store', 'lists', 'list'])[0];
    assert.equal(stored.remainingCount, 3);
    assert.equal(stored.completedCount, 0);
    assert.equal(stored.invalidChecklist, undefined);

    const events = audit(root).map((row) => row.event);
    assert.equal(events.filter((name) => name === 'tool.attempt').length, 0);
    for (let n = 0; n < 2; n++) assert.ok(events.includes('owner.attempt'));
    refused(root, 'beta', ['list', 'show', 'Groceries'], /not found/);
  });

  test('record lifecycle changes only frontmatter and never moves a record', (t) => {
    const root = fixture(t);
    const { id } = ok(root, 'alpha', [
      'save',
      'tasks',
      'Ship v2',
      'Notes for the release.',
    ]);
    const file = join(identity(root), 'memory', 'tasks', 'ship-v2.md');
    const raw = readFileSync(file, 'utf8').replace(
      '---\n',
      '---\ncustom: keep-me\n',
    );
    writeFileSync(file, raw);
    const body = record(Buffer.from(raw)).body;

    assert.equal(ok(root, 'alpha', ['list', 'tasks'])[0].status, 'open');
    assert.equal(
      ok(root, 'alpha', ['status', id, 'in_progress']).status,
      'corrected',
    );
    const updated = readFileSync(file, 'utf8');
    assert.match(updated, /^status: in_progress$/mu);
    assert.match(updated, /^custom: keep-me$/mu);
    assert.equal(record(Buffer.from(updated)).body, body);
    assert.equal(ok(root, 'alpha', ['show', id]).status, 'in_progress');
    assert.equal(ok(root, 'alpha', ['whats-left']).length, 1);
    assert.equal(ok(root, 'alpha', ['list', 'tasks'])[0].status, 'in_progress');

    refused(root, 'alpha', ['status', id, 'shipped'], /invalid status/);
    refused(root, 'alpha', ['status', id, 'deferred '], /invalid status/);
    assert.equal(readFileSync(file, 'utf8'), updated);

    assert.equal(ok(root, 'alpha', ['status', id, 'done']).status, 'corrected');
    // Status never moves a record: the file stays put, only the open-work views change.
    assert.equal(readFileSync(file, 'utf8').startsWith('---\n'), true);
    assert.deepEqual(readdirSync(join(identity(root), 'memory', 'tasks')), [
      'ship-v2.md',
    ]);
    assert.deepEqual(ok(root, 'alpha', ['whats-left']), []);
    const done = ok(root, 'alpha', ['show', id]);
    assert.equal(done.status, 'done');
    assert.match(done.frontmatter, /custom: keep-me/u);
    assert.equal(record(Buffer.from(readFileSync(file))).body, body);
    assert.equal(ok(root, 'alpha', ['recall', 'ship']).length, 1);
    assert.equal(ok(root, 'alpha', ['list', 'tasks'])[0].status, 'done');

    refused(root, 'alpha', ['status', id, 'open '], /invalid status/);
    assert.equal(ok(root, 'alpha', ['status', id, 'open']).status, 'corrected');
    assert.equal(ok(root, 'alpha', ['show', id]).status, 'open');

    assert.equal(
      ok(root, 'alpha', ['status', id, 'deferred']).status,
      'corrected',
    );
    assert.deepEqual(ok(root, 'alpha', ['whats-left']), []);
    assert.equal(ok(root, 'alpha', ['list', 'tasks'])[0].status, 'deferred');

    const goal = ok(root, 'alpha', [
      'save',
      'goals',
      'Ship v2 goal',
      'Finish it.',
    ]);
    assert.equal(
      ok(root, 'alpha', ['status', goal.id, 'achieved']).status,
      'corrected',
    );
    refused(root, 'alpha', ['status', goal.id, 'done'], /invalid status/);
    const decision = ok(root, 'alpha', [
      'save',
      'decisions',
      'Use Node',
      'Pinned.',
    ]);
    assert.equal(
      ok(root, 'alpha', ['status', decision.id, 'superseded']).status,
      'corrected',
    );
    refused(
      root,
      'alpha',
      ['status', decision.id, 'abandoned'],
      /invalid status/,
    );
    refused(root, 'alpha', ['status', goal.id, 'active '], /invalid status/);
  });

  test('status is refused outside the lifecycle categories and across identities', (t) => {
    const root = fixture(t);
    const fact = ok(root, 'alpha', ['save', 'facts', 'Tea', 'Black tea.']);
    refused(root, 'alpha', ['status', fact.id, 'open'], /no lifecycle status/);
    const task = ok(root, 'alpha', ['save', 'tasks', 'Alpha only', 'Private.']);
    assert.deepEqual(ok(root, 'beta', ['whats-left']), []);
    refused(root, 'beta', ['status', task.id, 'done'], /fact not found/);
    refused(root, 'beta', ['show', task.id], /fact not found/);
    const own = ok(root, 'beta', ['save', 'tasks', 'Beta only', 'Private.']);
    assert.deepEqual(
      ok(root, 'beta', ['whats-left']).map((row) => row.id),
      [own.id],
    );
  });

  test('a checklist and a task survive the archive round trip', async (t) => {
    const root = fixture(t);
    const list = ok(root, 'alpha', [
      'store',
      'lists',
      'save',
      'Groceries',
      'Kitchen restock.',
    ]);
    ok(root, 'alpha', ['list', 'add', 'Groceries', 'milk']);
    ok(root, 'alpha', ['list', 'check', 'Groceries', 'milk']);
    const task = ok(root, 'alpha', ['save', 'tasks', 'Ship v2', 'Notes.']);
    ok(root, 'alpha', ['status', task.id, 'in_progress']);
    const bundleDir = mkdtempSync(join(tmpdir(), 'hc-m5-bundle-'));
    const bundle = join(bundleDir, 'identity.json');
    t.after(() => rmSync(bundleDir, { recursive: true, force: true }));
    assert.equal(
      ok(root, 'alpha', ['archive', 'export', bundle]).status,
      'exported',
    );

    const copy = mkdtempSync(join(tmpdir(), 'hc-m5-import-'));
    t.after(() => rmSync(copy, { recursive: true, force: true }));
    ok(copy, 'alpha', ['init', '--empty']);
    assert.equal(
      ok(copy, 'alpha', ['archive', 'import', bundle]).status,
      'imported',
    );
    assert.deepEqual(
      readFileSync(join(identity(copy), 'lists', 'groceries.md')),
      readFileSync(join(identity(root), 'lists', 'groceries.md')),
    );
    const imported = ok(copy, 'alpha', ['show', task.id]);
    assert.equal(imported.status, 'in_progress');
    assert.equal(imported.body, 'Notes.');
    assert.deepEqual(
      readFileSync(join(versions(copy, 'lists', list.id), '000000000001.md')),
      readFileSync(join(versions(root, 'lists', list.id), '000000000001.md')),
    );
    assert.equal(
      ok(copy, 'alpha', ['list', 'undo', 'Groceries']).status,
      'updated',
    );
  });

  test('chat creates a checklist and ticks it in a new session', async (t) => {
    const root = fixture(t);
    const log = join(root, 'requests.jsonl');
    const options = { child: true, env: { M5_MOCK: log } };
    const first = ok(
      root,
      'alpha',
      ['turn', 'ollama', model, 'm5-list-1', 'buy groceries for the week'],
      options,
    );
    assert.equal(first.status, 'done');
    assert.equal(
      ok(root, 'alpha', ['store', 'lists', 'list'], options)[0].remainingCount,
      3,
    );
    const [session] = ok(root, 'alpha', ['session', 'list'], options);
    assert.match(session.ref, /^[0-9a-f-]{36}:alpha:/u);
    const fresh = ok(
      root,
      'alpha',
      ['session', 'new', 'ollama', model],
      options,
    );
    const second = ok(
      root,
      'alpha',
      [
        'session',
        'turn',
        fresh.ref,
        'ollama',
        model,
        'm5-tick-1',
        'mark eggs bought',
      ],
      options,
    );
    assert.equal(second.status, 'done');
    const shown = ok(root, 'alpha', ['list', 'show', 'Groceries'], options);
    assert.deepEqual(shown.remaining, ['milk', 'bread']);
    assert.equal(shown.completedCount, 1);
    const requests = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.equal(requests.length, 6);
    assert.deepEqual(
      requests[0].tools.map((tool) => tool.function.name),
      [
        'memory_inspect',
        'memory_recall',
        'record_status',
        'memory_save',
        'memory_correct',
        'store_list',
        'store_read',
        'list_items',
        'store_save',
        'list_add',
        'list_check',
        'list_uncheck',
        'list_remove',
        'journal_append',
        'reminder_create',
      ],
    );
    assert.equal(
      statSync(join(identity(root), 'lists', 'versions')).isDirectory(),
      true,
    );
  });
}
