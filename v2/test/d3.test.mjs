import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { pipedTurn } from '../dist/terminal.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const env = { ...process.env, NODE_OPTIONS: '', OPENROUTER_API_KEY: '' };

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-d3-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('./fixture', import.meta.url), root, { recursive: true });
  return root;
}

function run(root, args, options = {}) {
  return spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      cli,
      ...(root ? ['--workspace', root, '--identity', 'alpha'] : []),
      ...args,
    ],
    { encoding: 'utf8', timeout: 30_000, env: { ...env, ...options.env } },
  );
}

test('D3 exposes the installed build stamp as --version and version', () => {
  const stamp = JSON.parse(
    readFileSync(new URL('../dist/build.json', import.meta.url), 'utf8'),
  );
  const pkg = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  );
  for (const args of [['--version'], ['version']]) {
    const result = run(null, args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), stamp);
  }
  const json = run(null, ['--version', '--json']);
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout), {
    version: pkg.version,
    build: stamp,
  });
});

test('D3 explains recall store scope and keeps machine output JSON', (t) => {
  const root = fixture(t);
  const missed = run(root, ['recall', 'renovation']);
  assert.equal(missed.status, 0, missed.stderr);
  assert.match(missed.stdout, /No records match "renovation"/);
  assert.match(
    missed.stdout,
    /Recall searches memory records only; use hc store STORE list/,
  );
  const json = run(root, ['recall', 'renovation', '--json']);
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout), []);
  const recallHelp = run(null, ['recall', '--help']);
  assert.match(recallHelp.stdout, /memory records only/);
  const storeHelp = run(null, ['store', '--help']);
  assert.match(storeHelp.stdout, /Everyday stores are separate from hc recall/);
});

test('D3 highlights supported models while retaining the full catalog', (t) => {
  const root = fixture(t);
  const catalog = run(root, ['provider', 'models', 'openrouter', '--json']);
  assert.equal(catalog.status, 0, catalog.stderr);
  const rows = JSON.parse(catalog.stdout);
  assert.ok(rows.length > 10);
  const supported = rows.filter((row) => row.supported);
  assert.deepEqual(
    supported.map((row) => row.id).sort(),
    ['deepseek/deepseek-v4.1-flash', 'thinkingmachines/inkling-2-mini'].sort(),
  );
  assert.ok(rows.some((row) => !row.supported));
  const human = run(root, ['provider', 'models', 'openrouter']);
  assert.equal(human.status, 0, human.stderr);
  assert.match(
    human.stdout,
    /^model\s+name\s+context\s+maxTokens\s+supported$/mu,
  );
  assert.match(human.stdout, /thinkingmachines\/inkling-2-mini.*supported/);
  const added = run(root, [
    'model',
    'add',
    'inkling',
    'openrouter',
    'thinkingmachines/inkling-2-mini',
  ]);
  assert.equal(added.status, 0, added.stderr);
  const list = run(root, ['model', 'list']);
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /inkling.*supported/);
  const listJson = run(root, ['model', 'list', '--json']);
  assert.equal(listJson.status, 0, listJson.stderr);
  const listed = JSON.parse(listJson.stdout);
  assert.equal(listed.find((row) => row.name === 'inkling')?.supported, true);
});

test('D3 keeps stdout machine-only while a slow piped turn reports progress and reminders on stderr', async () => {
  const output = [];
  const errors = [];
  let reminder;
  const started = Date.now();
  const code = await pipedTurn(
    {
      turn: async (_request, _text, _options, onEvent) => {
        await sleep(100);
        reminder?.({ title: 'Stand up', body: 'Stretch.' });
        onEvent?.({
          type: 'guidance-warning',
          text: 'Using remaining guidance.',
        });
        await sleep(2000);
        return { text: 'Final reply only' };
      },
      onReminder: (listener) => {
        reminder = listener;
      },
      command: async () => ({}),
      cancel: () => {},
      close: () => {},
    },
    'Slow prompt',
    {},
    (line) => output.push(line),
    (line) => errors.push(line),
  );
  assert.equal(code, 0);
  assert.ok(Date.now() - started >= 2000);
  assert.deepEqual(output, ['Final reply only']);
  assert.ok(errors.some((line) => /Working/.test(line)));
  assert.ok(errors.some((line) => /Reminder: Stand up/.test(line)));
  assert.ok(errors.some((line) => /remaining guidance/.test(line)));
  assert.equal(
    output.some((line) => /Working|Reminder|guidance/.test(line)),
    false,
  );
});
