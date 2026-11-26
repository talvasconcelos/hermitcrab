import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const source = fileURLToPath(new URL('./fixture', import.meta.url));
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const env = { ...process.env, NODE_OPTIONS: '', OPENROUTER_API_KEY: '' };
delete env.NODE_TEST_CONTEXT;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-proactive-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(source, root, { recursive: true });
  const path = join(root, 'workspace.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  config.identities.alpha.model = { provider: 'scripted', modelId: 'fixture' };
  config.identities.alpha.background = { heartbeat: true };
  writeFileSync(path, JSON.stringify(config));
  return root;
}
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
      ...args,
    ],
    { encoding: 'utf8', timeout: 30_000, env },
  );

test('legacy heartbeat settings leave existing workspaces usable without unsolicited work', (t) => {
  const root = fixture(t);
  const task = run(root, [
    'save',
    'tasks',
    'Settle the release',
    'Check the release checklist.',
  ]);
  assert.equal(task.status, 0, task.stderr);
  const tick = run(root, ['tick']);
  assert.equal(tick.status, 0, tick.stderr);
  assert.deepEqual(JSON.parse(tick.stdout).background, {});
  assert.equal(
    existsSync(
      join(
        root,
        'system',
        'hermitcrab-v2',
        'alpha',
        'gateway',
        'local-outbox.jsonl',
      ),
    ),
    false,
  );
});
