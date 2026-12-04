import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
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
import { restoreBackup } from '../dist/backup.js';

const source = fileURLToPath(new URL('./fixture', import.meta.url));
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const env = { ...process.env, NODE_OPTIONS: '', OPENROUTER_API_KEY: '' };
delete env.NODE_TEST_CONTEXT;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-backup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(source, root, { recursive: true });
  return root;
}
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

const run = (root, args) =>
  spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      cli,
      '--workspace',
      root,
      '--identity',
      'alpha',
      ...scripting(args),
    ],
    { encoding: 'utf8', timeout: 30_000, env },
  );

test('backup creates a full clone and restore recovers into an empty directory', (t) => {
  const root = fixture(t);
  const bundle = mkdtempSync(join(tmpdir(), 'hc-backup-out-'));
  t.after(() => rmSync(bundle, { recursive: true, force: true }));
  const turn = run(root, [
    'turn',
    'scripted',
    'fixture',
    'before-backup',
    'RESTORE_HISTORY_CANARY',
  ]);
  assert.equal(turn.status, 0, turn.stderr);
  const reminder = run(root, [
    'reminder',
    'add',
    'every',
    '3600',
    'Retained job',
    'Check after restore.',
  ]);
  assert.equal(reminder.status, 0, reminder.stderr);
  const reminders = JSON.parse(run(root, ['reminder', 'list']).stdout);
  const vault = join(root, 'identities', 'alpha');
  const state = join(root, 'system/hermitcrab-v2/alpha');
  const profile = '# About me\n\nOwner-edited notes for Obsidian.\n';
  writeFileSync(join(vault, 'USER.md'), profile);
  mkdirSync(join(vault, 'journal'));
  writeFileSync(
    join(vault, 'journal', '2026-11-25.md'),
    '# Today\n\nSynthetic journal.\n',
  );
  assert.equal(run(root, ['onboarding', 'reset']).status, 0);
  const forgottenId = '448cede0-ec61-42b1-83c0-95bd861533b5';
  assert.equal(run(root, ['forget', forgottenId]).status, 0);
  assert.equal(existsSync(join(state, 'onboarding/state.json')), true);
  assert.equal(existsSync(join(state, 'memory/forgotten.md')), true);
  assert.equal(
    existsSync(join(state, 'memory/forgotten', `${forgottenId}.md`)),
    true,
  );
  const vaultFiles = readdirSync(vault, {
    recursive: true,
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(vault.length + 1));
  assert.ok(
    vaultFiles.every((name) => name.endsWith('.md')),
    vaultFiles,
  );
  assert.ok(
    vaultFiles.every(
      (name) =>
        !/onboarding|versions|forgotten|audit|history\.json/u.test(name),
    ),
    vaultFiles,
  );
  const created = run(root, ['backup', 'create', bundle, '--json']);
  assert.equal(created.status, 0, created.stderr);
  assert.equal(existsSync(join(bundle, 'backup.json')), true);
  assert.equal(existsSync(join(bundle, 'workspace.json')), true);
  assert.equal(
    existsSync(
      join(bundle, 'identities', 'alpha', 'memory', 'facts', 'tea.md'),
    ),
    true,
  );
  const manifest = JSON.parse(
    readFileSync(join(bundle, 'backup.json'), 'utf8'),
  );
  assert.equal(manifest.version, 2);
  assert.match(manifest.digest, /^[0-9a-f]{64}$/);
  assert.equal(JSON.parse(created.stdout).digest, manifest.digest);

  const target = mkdtempSync(join(tmpdir(), 'hc-backup-target-'));
  t.after(() => rmSync(target, { recursive: true, force: true }));
  const restored = run(target, ['backup', 'restore', bundle]);
  assert.equal(restored.status, 0, restored.stderr);
  assert.equal(JSON.parse(restored.stdout).verified, true);
  assert.equal(JSON.parse(restored.stdout).digest, manifest.digest);
  assert.equal(existsSync(join(target, 'backup.json')), false);
  assert.equal(
    existsSync(
      join(target, 'identities', 'alpha', 'memory', 'facts', 'tea.md'),
    ),
    true,
  );
  assert.equal(
    readFileSync(join(target, 'identities/alpha/USER.md'), 'utf8'),
    profile,
  );
  assert.equal(
    readFileSync(
      join(target, 'identities/alpha/journal/2026-11-25.md'),
      'utf8',
    ),
    '# Today\n\nSynthetic journal.\n',
  );
  for (const name of [
    'onboarding/state.json',
    'memory/forgotten.md',
    `memory/forgotten/${forgottenId}.md`,
  ]) {
    assert.deepEqual(
      readFileSync(join(target, 'system/hermitcrab-v2/alpha', name)),
      readFileSync(join(state, name)),
    );
  }
  const hidden = run(target, ['show', forgottenId]);
  assert.equal(hidden.status, 1);
  assert.match(hidden.stderr, /fact not found/);
  assert.equal(run(target, ['restore', forgottenId]).status, 0);
  assert.equal(run(target, ['show', forgottenId]).status, 0);
  const list = run(target, ['list', 'facts']);
  assert.equal(list.status, 0, list.stderr);
  assert.ok(JSON.parse(list.stdout).length > 0);
  assert.match(run(target, ['history']).stdout, /RESTORE_HISTORY_CANARY/);
  assert.deepEqual(
    JSON.parse(run(target, ['reminder', 'list']).stdout),
    reminders,
  );
});

test('restore refuses a non-empty target and a bad bundle', (t) => {
  const root = fixture(t);
  const bundle = mkdtempSync(join(tmpdir(), 'hc-backup-out-'));
  t.after(() => rmSync(bundle, { recursive: true, force: true }));
  assert.equal(run(root, ['backup', 'create', bundle]).status, 0);
  const target = fixture(t);
  const refused = run(target, ['backup', 'restore', bundle]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /empty directory/);
  const empty = mkdtempSync(join(tmpdir(), 'hc-backup-empty-'));
  t.after(() => rmSync(empty, { recursive: true, force: true }));
  const bad = run(empty, ['backup', 'restore', root]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /manifest|backup/);
  writeFileSync(
    join(bundle, 'identities', 'alpha', 'memory', 'facts', 'tea.md'),
    'damaged',
  );
  const damaged = run(empty, ['backup', 'restore', bundle]);
  assert.equal(damaged.status, 1);
  assert.match(damaged.stderr, /backup digest mismatch/);
  assert.deepEqual(readdirSync(empty), []);
});

test('an encrypted backup restores only with the passphrase and publishes a verified copy', async (t) => {
  const root = fixture(t);
  const out = mkdtempSync(join(tmpdir(), 'hc-encrypted-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const file = join(out, 'bundle.tar.age');
  const target = join(out, 'restored');
  mkdirSync(target);
  const fact = join('identities', 'alpha', 'memory', 'facts', 'tea.md');
  const original = readFileSync(join(root, fact));
  const driver = fileURLToPath(new URL('./backup_pty.py', import.meta.url));
  const runSecret = (workspace, action) => {
    const result = spawnSync(
      'python3',
      [driver, process.execPath, cli, workspace, action, file],
      { encoding: 'utf8', env, timeout: 25_000 },
    );
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return JSON.parse(result.stdout.trimEnd().split(/\r?\n/u).at(-1));
  };
  const created = runSecret(root, 'create');
  assert.equal(created.encrypted, true);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(out), ['bundle.tar.age', 'restored']);
  assert.equal(readFileSync(file).includes(original), false);
  await assert.rejects(
    restoreBackup(
      target,
      file,
      'alpha',
      async () => 'incorrect fixture passphrase',
    ),
    /check the passphrase/,
  );
  assert.deepEqual(readdirSync(target), []);
  assert.deepEqual(readdirSync(out), ['bundle.tar.age', 'restored']);
  const result = runSecret(target, 'restore');
  assert.equal(result.verified, true);
  assert.equal(result.digest, created.digest);
  assert.deepEqual(readFileSync(join(target, fact)), original);
  assert.equal(existsSync(join(target, 'backup.json')), false);
});
