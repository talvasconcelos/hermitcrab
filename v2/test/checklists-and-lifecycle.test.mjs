import { fixturePrompt } from './helpers.mjs';
import { fixtureArgs } from '../dist-test/fixture-args.js';
import assert from 'node:assert/strict';
import { scripting } from './cli-fixture.mjs';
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
import { Audit } from '../dist/audit.js';
import { main } from '../dist/cli.js';
import { record, withStatus } from '../dist/records.js';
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
  const root = mkdtempSync(join(tmpdir(), 'hc-checklists-and-lifecycle-'));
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
      ...(options.child ? [self, '--checklists-and-lifecycle-child'] : [cli]),
      '--workspace',
      root,
      '--identity',
      slug,
      ...scripting(args),
    ],
    { encoding: 'utf8', timeout: 20_000, env: { ...env, ...options.env } },
  );
const left = (root, slug = 'alpha') => {
  const view = ok(root, slug, ['whats-left']);
  return [...view.tasks, ...view.goals];
};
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
    join(root, 'system', 'hermitcrab', 'audit', 'audit.jsonl'),
    'utf8',
  )
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
const versions = (root, store, id) =>
  join(root, 'system/hermitcrab/alpha/store-versions', store, id);

function mockProvider(path) {
  globalThis.fetch = async (url, options) => {
    assert.equal(new URL(String(url)).hostname, 'localhost');
    const request = JSON.parse(options.body);
    appendFileSync(path, JSON.stringify(request) + '\n');
    const prompt = fixturePrompt(request.messages);
    const results = request.messages.filter(
      ({ role }, index) =>
        role === 'tool' &&
        request.messages[index - 1]?.tool_calls?.[0]?.function.name !==
          'tool_search',
    );
    const tick = prompt.includes('mark eggs');
    const remove = prompt === 'remove only milk';
    const calls = [];
    if (remove) {
      if (results.length === 0)
        calls.push({
          name: 'list_remove',
          args: { list: 'Groceries', item: 'milk' },
        });
      else if (
        results.length === 1 &&
        /may have partially run/u.test(results[0].content)
      )
        calls.push({
          name: 'list_remove',
          args: { list: 'Groceries', item: 'milk chocolate' },
        });
    } else if (tick) {
      if (results.length === 0)
        calls.push({ name: 'list_items', args: { list: 'Groceries' } });
      else if (results.length === 1)
        calls.push({
          name: 'list_check',
          args: { list: 'Groceries', item: 'eggs' },
        });
    } else if (prompt === 'buy groceries for the week') {
      if (!results.length)
        calls.push({
          name: 'list_add',
          args: { list: 'Groceries', items: ['milk', 'eggs', 'bread'] },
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
    if (
      calls.some(
        ({ name }) =>
          !request.tools.some(({ function: tool }) => tool.name === name),
      )
    )
      calls.splice(0, calls.length, {
        name: 'tool_search',
        args: {
          query: remove
            ? 'list_remove'
            : tick
              ? 'list_items list_check'
              : 'store_save list_add',
          limit: remove ? 1 : 2,
        },
      });
    const answer = remove
      ? 'Check the list before trying again.'
      : tick
        ? 'Eggs bought. Remaining: milk, bread.'
        : 'Added milk, eggs and bread to Groceries.';
    const delta = calls.length
      ? {
          role: 'assistant',
          tool_calls: calls.map(({ name, args }, index) => ({
            index,
            id: remove
              ? `checklist_remove_${results.length}_${index}`
              : `m5_${index}`,
            type: 'function',
            function: {
              name,
              arguments: JSON.stringify(fixtureArgs(name, args)),
            },
          })),
        }
      : { role: 'assistant', content: answer };
    const chunk = {
      id: 'chatcmpl-lifecycle',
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

if (process.argv[2] === '--checklists-and-lifecycle-child') {
  // Only a mocked chat turn runs this file as a child; ordinary commands use the
  // built CLI, so a stray argument can never re-enter the test blocks below.
  if (!process.env.CHECKLIST_MOCK) process.exit(2);
  mockProvider(process.env.CHECKLIST_MOCK);
  if (process.env.CHECKLIST_KILL_AFTER_REMOVE === '1') {
    const auditRecord = Audit.prototype.record;
    Audit.prototype.record = function (event, row) {
      auditRecord.call(this, event, row);
      if (
        event === 'tool.result' &&
        row.tool === 'list_remove' &&
        row.status === 'ok'
      )
        process.kill(process.pid, 'SIGKILL');
    };
  }
  process.exitCode = await main(process.argv.slice(3));
} else {
  test('checklist bodies are parsed by item grammar without touching other lines', () => {
    const body = [
      'Kitchen restock',
      '- [ ] milk',
      '  - [ ] nested note',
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
    assert.ok(added.includes('  - [ ] nested note\n'));
    const edited = editItem(body, 'check', 'starred');
    assert.match(edited, /^\* \[x\] starred$/mu);
    assert.ok(edited.includes('  - [ ] nested note\n'));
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
    const removed = readFileSync(file);
    for (const version of ['', 'latest', '0', '1000000000000'])
      refused(
        root,
        'alpha',
        ['list', 'undo', id, version],
        /invalid snapshot order/,
      );
    assert.deepEqual(readFileSync(file), removed);
    assert.equal(snaps(), 6);
    assert.equal(ok(root, 'alpha', ['list', 'undo', id]).status, 'updated');
    assert.match(readFileSync(file, 'utf8'), /^- \[ \] eggs$/mu);

    const stored = ok(root, 'alpha', ['store', 'lists', 'list'])[0];
    assert.equal(stored.remainingCount, 3);
    assert.equal(stored.completedCount, 0);
    assert.equal(stored.invalidChecklist, undefined);

    const events = audit(root).map((row) => row.event);
    assert.equal(events.filter((name) => name === 'tool.attempt').length, 0);
    assert.ok(events.filter((name) => name === 'owner.attempt').length >= 2);
    refused(root, 'beta', ['list', 'show', 'Groceries'], /not found/);
  });

  test('removing the last item leaves a reusable checklist, with undo in both directions', (t) => {
    const root = fixture(t);
    const { id } = ok(root, 'alpha', [
      'store',
      'lists',
      'save',
      'One item',
      '- [ ] milk\r\n',
    ]);
    assert.equal(
      ok(root, 'alpha', ['list', 'remove', id, 'milk']).status,
      'updated',
    );
    assert.deepEqual(ok(root, 'alpha', ['list', 'show', id]).items, []);
    assert.equal(
      ok(root, 'alpha', ['list', 'undo', id, '1']).status,
      'updated',
    );
    assert.deepEqual(ok(root, 'alpha', ['list', 'show', id]).remaining, [
      'milk',
    ]);
    assert.equal(
      ok(root, 'alpha', ['list', 'undo', id, '2']).status,
      'updated',
    );
    assert.deepEqual(ok(root, 'alpha', ['list', 'show', id]).items, []);
    assert.equal(
      ok(root, 'alpha', ['list', 'add', id, 'eggs']).status,
      'updated',
    );
    assert.deepEqual(ok(root, 'alpha', ['list', 'show', id]).remaining, [
      'eggs',
    ]);
  });

  test('approved checklist purge deletes its pre-images and excludes them from new exports', (t) => {
    const root = fixture(t);
    const own = ok(root, 'alpha', [
      'store',
      'lists',
      'save',
      'Private checklist',
      '- [ ] private canary',
    ]);
    const other = ok(root, 'alpha', [
      'store',
      'lists',
      'save',
      'Keep this',
      '- [ ] other canary',
    ]);
    for (const [id, text] of [
      [own.id, 'private canary'],
      [other.id, 'other canary'],
    ])
      ok(root, 'alpha', ['list', 'check', id, text]);
    const snapshot = versions(root, 'lists', own.id);
    assert.ok(existsSync(snapshot));
    refused(root, 'alpha', ['purge', 'lists', own.id, other.id], /approval/);
    assert.ok(existsSync(snapshot));

    const { id: token } = ok(root, 'alpha', [
      'approve',
      'purge',
      'lists',
      own.id,
    ]);
    assert.equal(
      ok(root, 'alpha', ['purge', 'lists', own.id, token]).status,
      'purged',
    );
    assert.ok(!existsSync(snapshot));
    assert.ok(
      !existsSync(join(identity(root), 'lists', 'private-checklist.md')),
    );

    const bundleDir = mkdtempSync(
      join(tmpdir(), 'hc-checklists-and-lifecycle-purge-'),
    );
    t.after(() => rmSync(bundleDir, { recursive: true, force: true }));
    const bundle = join(bundleDir, 'identity.json');
    ok(root, 'alpha', ['archive', 'export', bundle]);
    assert.deepEqual(
      JSON.parse(readFileSync(bundle, 'utf8')).stores.map(({ path }) => path),
      ['lists/keep-this.md', `lists/versions/${other.id}/000000000001.md`],
    );
  });

  test('lifecycle category comes from the memory directory, not optional YAML type', (t) => {
    const root = fixture(t);
    const { id, name } = ok(root, 'alpha', [
      'save',
      'tasks',
      'Legacy task',
      'Legacy task body.',
    ]);
    const path = join(identity(root), 'memory', 'tasks', name);
    const raw = readFileSync(path, 'utf8').replace('type: tasks\n', '');
    writeFileSync(path, raw);
    for (const args of [
      ['list'],
      ['show', id],
      ['list', 'tasks'],
      ['recall', 'Legacy task'],
      ['whats-left'],
    ]) {
      const result = ok(root, 'alpha', args);
      const row = Array.isArray(result)
        ? result.find((item) => item.id === id)
        : result.tasks
          ? result.tasks.find((item) => item.id === id)
          : result;
      assert.equal(row?.status, 'open');
    }
    assert.equal(
      ok(root, 'alpha', ['status', id, 'in_progress']).status,
      'corrected',
    );
    const mismatched = readFileSync(path, 'utf8').replace(
      '---\n',
      '---\ntype: goals\n',
    );
    writeFileSync(path, mismatched);
    refused(
      root,
      'alpha',
      ['status', id, 'achieved'],
      /invalid status for record category/,
    );
    assert.equal(ok(root, 'alpha', ['status', id, 'done']).status, 'corrected');
    assert.equal(ok(root, 'alpha', ['show', id]).status, 'done');
    assert.ok(!left(root).some((row) => row.id === id));
  });

  test('status editing preserves quoted keys, comments, YAML layout and body bytes', () => {
    const id = '88888888-8888-4888-8888-888888888888';
    const body = 'Line one\r\nLine two\n';
    const cases = [
      [
        `id: ${id}\n"status": open # note\ntitle: Task\r\nother: "keep"\r\n`,
        `id: ${id}\n"status": done # note\ntitle: Task\r\nother: "keep"\r\n`,
      ],
      [
        `id: ${id}\r\nstatus: >- # note\r\n  in_progress\r\ntitle: Task\r\n`,
        `id: ${id}\r\nstatus: done # note\r\ntitle: Task\r\n`,
      ],
      [
        `{id: ${id}, title: Task, 'status' : open, custom: keep}\r\n`,
        `{id: ${id}, title: Task, 'status' : done, custom: keep}\r\n`,
      ],
      [
        `{id: ${id}, title: Task, custom: keep}\r\n`,
        `{status: done, id: ${id}, title: Task, custom: keep}\r\n`,
      ],
    ];
    for (const [before, after] of cases) {
      const raw = Buffer.from(`---\r\n${before}---\r\n${body}`);
      const updated = withStatus(record(raw), 'done', 'tasks');
      assert.deepEqual(updated, Buffer.from(`---\r\n${after}---\r\n${body}`));
      assert.deepEqual(withStatus(record(updated), 'done', 'tasks'), updated);
    }
  });

  test('record lifecycle changes only frontmatter and never moves a record', (t) => {
    const root = fixture(t);
    const { id, name } = ok(root, 'alpha', [
      'save',
      'tasks',
      'Ship the release',
      'Notes for the release.',
    ]);
    const file = join(identity(root), 'memory', 'tasks', name);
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
    assert.equal(left(root).length, 1);
    assert.equal(ok(root, 'alpha', ['list', 'tasks'])[0].status, 'in_progress');

    refused(root, 'alpha', ['status', id, 'shipped'], /invalid status/);
    refused(root, 'alpha', ['status', id, 'deferred '], /invalid status/);
    assert.equal(readFileSync(file, 'utf8'), updated);

    assert.equal(ok(root, 'alpha', ['status', id, 'done']).status, 'corrected');
    // Status never moves a record: the file stays put, only the open-work views change.
    assert.equal(readFileSync(file, 'utf8').startsWith('---\n'), true);
    assert.deepEqual(readdirSync(join(identity(root), 'memory', 'tasks')), [
      name,
    ]);
    assert.deepEqual(left(root), []);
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
    assert.deepEqual(left(root), []);
    assert.equal(ok(root, 'alpha', ['list', 'tasks'])[0].status, 'deferred');

    const goal = ok(root, 'alpha', [
      'save',
      'goals',
      'Ship the release goal',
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
    assert.deepEqual(left(root, 'beta'), []);
    refused(root, 'beta', ['status', task.id, 'done'], /fact not found/);
    refused(root, 'beta', ['show', task.id], /fact not found/);
    const own = ok(root, 'beta', ['save', 'tasks', 'Beta only', 'Private.']);
    assert.deepEqual(
      left(root, 'beta').map((row) => row.id),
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
    const task = ok(root, 'alpha', [
      'save',
      'tasks',
      'Ship the release',
      'Notes.',
    ]);
    ok(root, 'alpha', ['status', task.id, 'in_progress']);
    const bundleDir = mkdtempSync(
      join(tmpdir(), 'hc-checklists-and-lifecycle-bundle-'),
    );
    const bundle = join(bundleDir, 'identity.json');
    t.after(() => rmSync(bundleDir, { recursive: true, force: true }));
    assert.equal(
      ok(root, 'alpha', ['archive', 'export', bundle]).status,
      'exported',
    );

    const copy = mkdtempSync(
      join(tmpdir(), 'hc-checklists-and-lifecycle-import-'),
    );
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

  test('an interrupted list_remove is not replayed against the changed list', (t) => {
    const root = fixture(t);
    const log = join(root, 'requests.jsonl');
    const options = { child: true, env: { CHECKLIST_MOCK: log } };
    const { id } = ok(root, 'alpha', [
      'store',
      'lists',
      'save',
      'Groceries',
      '- [ ] milk\n- [ ] milk chocolate\n',
    ]);
    const killed = run(
      root,
      'alpha',
      ['turn', 'ollama', model, 'checklist-remove', 'remove only milk'],
      { ...options, env: { ...options.env, CHECKLIST_KILL_AFTER_REMOVE: '1' } },
    );
    assert.equal(killed.signal, 'SIGKILL', killed.stderr);
    const token = /^submission (\S+)$/mu.exec(killed.stderr)?.[1];
    assert.ok(token, killed.stderr);
    assert.deepEqual(ok(root, 'alpha', ['list', 'show', id]).remaining, [
      'milk chocolate',
    ]);

    const resumed = ok(
      root,
      'alpha',
      ['resume', 'ollama', model, token],
      options,
    );
    assert.equal(resumed.status, 'done');
    assert.deepEqual(ok(root, 'alpha', ['list', 'show', id]).remaining, [
      'milk chocolate',
    ]);
    assert.equal(readdirSync(versions(root, 'lists', id)).length, 1);
    assert.equal(
      audit(root).filter(
        ({ event, tool }) => event === 'tool.attempt' && tool === 'list_remove',
      ).length,
      1,
    );
    const requests = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map(JSON.parse);
    const results = requests
      .at(-1)
      .messages.filter(({ role }) => role === 'tool')
      .map(({ content }) => content)
      .join('\n');
    assert.match(results, /interrupted and may have partially run/u);
    assert.match(results, /paused.*prior tool action/iu);
    assert.match(resumed.warning, /paused.*prior tool action/iu);
  });

  test('chat creates a checklist and ticks it in a new session', async (t) => {
    const root = fixture(t);
    const log = join(root, 'requests.jsonl');
    const options = { child: true, env: { CHECKLIST_MOCK: log } };
    const first = ok(
      root,
      'alpha',
      [
        'turn',
        'ollama',
        model,
        'checklist-list-1',
        'buy groceries for the week',
      ],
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
        'checklist-tick-1',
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
    assert.equal(
      requests.length,
      5,
      JSON.stringify(
        requests.map(({ messages }) => {
          const row = messages.at(-1);
          return row.role === 'tool'
            ? row.content.slice(0, 100)
            : row.content.slice(0, 80);
        }),
      ),
    );
    assert.deepEqual(
      requests[0].tools.map((tool) => tool.function.name),
      [
        'whats_left',
        'memory_inspect',
        'memory_recall',
        'session_read',
        'remember',
        'memory_save',
        'memory_correct',
        'list_items',
        'list_add',
        'list_check',
        'list_uncheck',
        'web_search',
        'reminder_list',
        'reminder_create',
        'tool_search',
      ],
    );
    assert.equal(
      statSync(
        join(root, 'system/hermitcrab/alpha/store-versions/lists'),
      ).isDirectory(),
      true,
    );
  });
}
