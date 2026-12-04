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
import { parse } from 'yaml';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { prefixFor } from '../dist/pi/runtime.js';
import { main } from '../dist/cli.js';
import { Journal } from '../dist/stores.js';

const self = fileURLToPath(import.meta.url);
const now = Date.parse('2026-11-20T23:59:00Z');
const fixture = (t, empty = false) => {
  const root = mkdtempSync(join(tmpdir(), 'hc-m65-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  if (!empty)
    cpSync(fileURLToPath(new URL('./fixture', import.meta.url)), root, {
      recursive: true,
    });
  return root;
};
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

const run = (root, args, { kill = false, time = now } = {}) =>
  spawnSync(
    process.execPath,
    [
      self,
      '--m65-child',
      '--workspace',
      root,
      '--identity',
      'alpha',
      ...scripting(args),
    ],
    {
      encoding: 'utf8',
      timeout: 15_000,
      env: {
        ...process.env,
        OPENROUTER_API_KEY: '',
        HERMITCRAB_TELEGRAM_TOKEN: '',
        HERMITCRAB_NOSTR_KEY_FILE: '',
        NODE_OPTIONS: '',
        M65_KILL: kill ? 'journal' : '',
        M65_TIME: String(time),
      },
    },
  );
const json = (root, args, options) => {
  const result = run(root, args, options);
  assert.equal(result.status, 0, result.stderr || String(result.error));
  return JSON.parse(result.stdout);
};
const turn = (root, request, name, args) =>
  json(root, [
    'turn',
    'scripted',
    'fixture',
    request,
    JSON.stringify({ call: { name, arguments: args } }),
  ]);

if (process.argv[2] === '--m65-child') {
  if (process.env.M65_KILL === 'journal') {
    const append = Journal.prototype.append;
    Journal.prototype.append = function (text) {
      append.call(this, text);
      process.kill(process.pid, 'SIGKILL');
    };
  }
  process.exitCode = await main(process.argv.slice(3), undefined, () =>
    Number(process.env.M65_TIME),
  );
} else {
  test('chat memory, store and reminder sources resolve the user entry after reopen and archive import', (t) => {
    const root = fixture(t);
    const cases = [
      [
        'memory_save',
        { category: 'facts', title: 'Desk color', body: 'The desk is green.' },
      ],
      [
        'store_save',
        { store: 'projects', title: 'Garden', body: 'Grow mint.' },
      ],
      [
        'reminder_create',
        {
          kind: 'at',
          at: '2026-11-22T12:00:00Z',
          title: 'Water',
          body: 'Water mint.',
        },
      ],
    ];
    const refs = [];
    for (const [name, args] of cases) {
      const result = turn(root, `source-${name}`, name, args);
      const saved = JSON.parse(result.answer[0].content[0].text);
      const record = json(
        root,
        name === 'memory_save'
          ? ['show', saved.id]
          : [
              'store',
              name === 'store_save' ? 'projects' : 'reminders',
              'show',
              saved.id,
            ],
      );
      const source = parse(record.frontmatter).provenance[0].source;
      assert.match(source, /^pi:/);
      const ref = source.slice(3);
      const resolved = json(root, ['session', 'show', ref]);
      assert.equal(resolved.kind, 'user');
      assert.deepEqual(JSON.parse(resolved.text).call, {
        name,
        arguments: args,
      });
      refs.push(ref);
    }
    const bundle = join(fixture(t, true), 'archive.json');
    assert.equal(
      json(root, ['archive', 'export', bundle]).unresolvedReferences,
      0,
    );
    const target = fixture(t, true);
    json(target, ['init', '--empty']);
    json(target, ['archive', 'import', bundle]);
    for (const ref of refs) {
      const resolved = json(target, ['session', 'show', ref]);
      assert.equal(resolved.kind, 'user');
      assert.equal(resolved.live, false);
    }
    assert.equal(
      json(target, ['archive', 'import', bundle]).status,
      'unchanged',
    );
    const tea = join(root, 'identities', 'alpha', 'memory', 'facts', 'tea.md');
    const legacy = readFileSync(tea, 'utf8').replace(
      '  - source: fixture:synthetic-note',
      `  - source: fixture:synthetic-note\n  - source: pi:malformed\n  - source: pi:${JSON.parse(readFileSync(join(root, 'workspace.json'))).id}:alpha:1:999999`,
    );
    writeFileSync(tea, legacy);
    const oldBundle = join(fixture(t, true), 'legacy.json');
    assert.equal(
      json(root, ['archive', 'export', oldBundle]).unresolvedReferences,
      2,
    );
    const oldTarget = fixture(t, true);
    json(oldTarget, ['init', '--empty']);
    const imported = json(oldTarget, ['archive', 'import', oldBundle]);
    assert.equal(imported.unresolvedReferences, 2);
    assert.equal(
      readFileSync(
        join(oldTarget, 'identities', 'alpha', 'memory', 'facts', 'tea.md'),
        'utf8',
      ),
      legacy,
    );
  });

  test('interrupted journal append is not replayed across midnight; equal intentional entries append', async (t) => {
    const root = fixture(t);
    const text = 'M65_JOURNAL_ONCE';
    const killed = run(
      root,
      [
        'turn',
        'scripted',
        'fixture',
        'journal-crash',
        JSON.stringify({
          call: { name: 'journal_append', arguments: { text } },
        }),
      ],
      { kill: true },
    );
    assert.equal(killed.signal, 'SIGKILL', killed.stderr);
    const storage = await openNodeSqliteStorage(
      join(root, 'system', 'hermitcrab-v2', 'pi.sqlite'),
      { prefix: prefixFor('alpha') },
    );
    let submission;
    try {
      submission = (await storage.scanSubmissions({}, 10, undefined, ctx))
        .items[0];
    } finally {
      await storage.close(ctx);
    }
    assert.ok(submission);
    const token = `${JSON.parse(readFileSync(join(root, 'workspace.json'))).id}:alpha:${submission.id}`;
    const resumed = json(root, ['resume', 'scripted', 'fixture', token], {
      time: now + 120_000,
    });
    const original = json(root, ['journal', 'show', '2026-11-20']);
    assert.equal(original.body.split(text).length - 1, 1);
    assert.equal(run(root, ['journal', 'show', '2026-11-21']).status, 1);
    assert.match(JSON.stringify(resumed), /interrupt|unsafe/i);
    json(root, ['resume', 'scripted', 'fixture', token]);
    turn(root, 'journal-again', 'journal_append', { text });
    assert.equal(
      json(root, ['journal', 'show', '2026-11-20']).body.split(text).length - 1,
      2,
    );
  });
}
