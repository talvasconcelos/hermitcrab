import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Onboarding } from '../dist/onboarding.js';
import { Workspace } from '../dist/workspace.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const driver = fileURLToPath(new URL('terminal_workflow.py', import.meta.url));
const env = { ...process.env, NODE_OPTIONS: '', OPENROUTER_API_KEY: '' };
delete env.NODE_TEST_CONTEXT;
const at = Date.parse('2026-11-29T10:00:00Z');

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-terminal-cutover-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (args) => {
    const result = spawnSync(
      process.execPath,
      [
        '--disable-warning=ExperimentalWarning',
        cli,
        '--workspace',
        root,
        '--identity',
        'alpha',
        ...args,
        '--json',
      ],
      { env, encoding: 'utf8', timeout: 15_000 },
    );
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  run(['init']);
  const config = JSON.parse(readFileSync(join(root, 'workspace.json')));
  config.identities.alpha.model = { provider: 'scripted', modelId: 'fixture' };
  delete config.identities.alpha.background;
  writeFileSync(join(root, 'workspace.json'), JSON.stringify(config));
  const { ref } = run(['session', 'new']);
  run([
    'session',
    'turn',
    ref,
    'scripted',
    'fixture',
    'terminal-source',
    'A_TRANSCRIPT_USER_CANARY',
  ]);
  const profilePath = join(root, 'identities', 'alpha', 'USER.md');
  writeFileSync(
    profilePath,
    '# User\nOwner-written preamble.\n\n## Onboarding Insights\n- Keep answers short.\n',
  );
  const gateway = spawn(
    process.execPath,
    [cli, '--workspace', root, '--identity', 'alpha', 'gateway'],
    { env, stdio: ['ignore', 'ignore', 'pipe'] },
  );
  let error = '';
  gateway.stderr.on('data', (chunk) => (error += chunk));
  t.after(async () => {
    if (gateway.exitCode !== null || gateway.signalCode !== null) return;
    gateway.kill('SIGTERM');
    await new Promise((resolve) => gateway.once('exit', resolve));
  });
  const socket = join(
    root,
    'system',
    'hermitcrab-v2',
    'alpha',
    'gateway',
    'local.sock',
  );
  for (let count = 0; count < 100 && !existsSync(socket); count++) {
    assert.equal(gateway.exitCode, null, error);
    await sleep(100);
  }
  assert.ok(existsSync(socket), `gateway did not create its socket: ${error}`);
  const terminal = (steps = []) => {
    const result = spawnSync('python3', [driver], {
      env,
      encoding: 'utf8',
      timeout: 30_000,
      input: JSON.stringify({ node: process.execPath, cli, root, ref, steps }),
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return JSON.parse(result.stdout);
  };
  const profile = () =>
    new Onboarding(new Workspace(root, 'alpha'), () => at).profile({
      target: 'USER.md',
      action: 'inspect',
    });
  return { terminal, profile, profilePath };
}

const skipWithoutPython =
  spawnSync('python3', ['--version']).error?.code === 'ENOENT'
    ? 'python3 is not available for the terminal test'
    : false;

test(
  'real terminal profile commands preserve whole corrections and revision-checked forget/restore',
  { timeout: 60_000, skip: skipWithoutPython },
  async (t) => {
    const f = await fixture(t);
    const shown = f.terminal([
      { command: '/profile show', expect: '"target": "USER.md"' },
      { command: '/profile show USER.md', expect: '"target": "USER.md"' },
    ]);
    assert.match(shown[1], /Keep answers short\./);
    assert.match(shown[2], /Keep answers short\./);
    const original = await f.profile();
    const corrected = 'Please give the complete answer in one clear paragraph.';
    f.terminal([
      {
        command: `/profile correct USER.md ${original.items[0].id} ${original.revision} ${corrected}`,
        expect: '"status": "correct"',
      },
    ]);
    const after = await f.profile();
    assert.notEqual(after.revision, original.revision);
    assert.equal(after.items[0].bullet, `- ${corrected}`);
    assert.match(
      readFileSync(f.profilePath, 'utf8'),
      /Owner-written preamble\./,
    );
    assert.ok(readFileSync(f.profilePath, 'utf8').includes(corrected));
    f.terminal([
      {
        command: `/profile forget USER.md ${after.items[0].id} ${after.revision}`,
        expect: '"status": "forget"',
      },
    ]);
    const forgotten = await f.profile();
    assert.notEqual(forgotten.revision, after.revision);
    assert.equal(forgotten.items.length, 0);
    assert.deepEqual(forgotten.forgotten, [after.items[0].id]);
    assert.equal(
      readFileSync(f.profilePath, 'utf8').includes(corrected),
      false,
    );
    f.terminal([
      {
        command: `/profile restore USER.md ${after.items[0].id} ${forgotten.revision}`,
        expect: '"status": "restore"',
      },
    ]);
    const restored = await f.profile();
    assert.notEqual(restored.revision, forgotten.revision);
    assert.equal(restored.items[0].bullet, `- ${corrected}`);
    assert.ok(readFileSync(f.profilePath, 'utf8').includes(corrected));
  },
);

test(
  'real terminal reopens A, clears it on new B, and reopens A unchanged',
  { timeout: 45_000, skip: skipWithoutPython },
  async (t) => {
    const f = await fixture(t);
    const [a, b] = f.terminal([
      { command: '/new', expect: 'Ready · Enter to send' },
    ]);
    assert.match(a, /A_TRANSCRIPT_USER_CANARY/);
    assert.match(a, /No fixture action requested\./);
    assert.doesNotMatch(
      b,
      /A_TRANSCRIPT_USER_CANARY|No fixture action requested\./,
    );
    const [again] = f.terminal();
    assert.match(again, /A_TRANSCRIPT_USER_CANARY/);
    assert.match(again, /No fixture action requested\./);
  },
);
