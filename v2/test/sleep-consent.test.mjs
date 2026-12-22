import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { runSleep, tickBackground } from '../dist/background.js';
import { FileCredentialStore } from '../dist/auth.js';
import { MemoryStore } from '../dist/memory/store.js';
import { identityModel } from '../dist/models.js';
import { openRuntime } from '../dist/pi/runtime.js';
import { scriptedRef } from '../dist-test/scripted.js';
import { Refusal, Workspace } from '../dist/workspace.js';
import { cliRun, sse } from './helpers.mjs';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const hostedA = {
  provider: 'openrouter',
  modelId: 'deepseek/deepseek-v4.1-flash',
};
const hostedB = {
  provider: 'openrouter',
  modelId: 'thinkingmachines/inkling-2-mini',
};
const localRef = { provider: 'ollama', modelId: 'lfm3:1.7b' };
const now = Date.parse('2026-12-14T20:00:00Z');
const clock = () => now;
const emptySleep = JSON.stringify({
  facts: [],
  merges: [],
  lesson: null,
  journal: null,
});
const modelKey = (model) => `${model.provider}/${model.modelId}`;
const env = { ...process.env, NODE_OPTIONS: '', OPENROUTER_API_KEY: '' };

const runCliBinary = cliRun({ cli, env });
function runCli(root, args, options = {}) {
  const result = runCliBinary(root, args, { ...options, cwd: root });
  assert.equal(result.error, undefined, String(result.error));
  assert.equal(result.signal, null, String(result.signal));
  return result;
}

function runTty(root, args, options = {}) {
  const script =
    'Object.defineProperty(process.stdin, "isTTY", { value: true });' +
    'Object.defineProperty(process.stderr, "isTTY", { value: true });' +
    `const { main } = await import(${JSON.stringify(cli)});` +
    `process.exitCode = await main(${JSON.stringify([
      '--workspace',
      root,
      '--identity',
      options.identity ?? 'alpha',
      ...args,
    ])});`;
  const result = spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      '--input-type=module',
      '-e',
      script,
    ],
    {
      encoding: 'utf8',
      timeout: 30_000,
      input: options.input,
      cwd: root,
      env,
    },
  );
  assert.equal(result.error, undefined, String(result.error));
  assert.equal(result.signal, null, String(result.signal));
  return result;
}

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-sleep-consent-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('./fixture', import.meta.url), root, { recursive: true });
  const path = join(root, 'workspace.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  config.models = {
    'hosted-a': hostedA,
    'hosted-b': hostedB,
    local: localRef,
  };
  config.defaultModel = 'hosted-a';
  for (const identity of ['alpha', 'beta']) {
    delete config.identities[identity].model;
    delete config.identities[identity].background;
    config.identities[identity].hosted = { enabled: false, models: [] };
  }
  writeFileSync(path, JSON.stringify(config, null, 2) + '\n');
  for (const identity of ['alpha', 'beta']) {
    const ws = new Workspace(root, identity);
    mkdirSync(ws.identityRoot, { recursive: true });
    rmSync(join(ws.identityRoot, 'memory'), { recursive: true, force: true });
    writeFileSync(join(ws.identityRoot, 'USER.md'), '# Local profile\n');
    writeFileSync(join(ws.identityRoot, 'IDENTITY.md'), 'Name: Helper\n');
    await new FileCredentialStore(ws).modify('openrouter', async () => ({
      type: 'api_key',
      key: 'synthetic-only',
    }));
  }
  return root;
}

function editConfig(root, change) {
  const path = join(root, 'workspace.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  change(config);
  writeFileSync(path, JSON.stringify(config, null, 2) + '\n');
}

function configOf(root) {
  return JSON.parse(readFileSync(join(root, 'workspace.json'), 'utf8'));
}

async function seedTurn(root, identity, prompt, requestId) {
  const store = new MemoryStore(new Workspace(root, identity));
  const runtime = await openRuntime(store, scriptedRef, () =>
    Date.parse('2026-12-14T19:00:00Z'),
  );
  try {
    const result = await runtime.turn({ request: requestId, prompt });
    assert.equal(result.status, 'done');
  } finally {
    await runtime.close();
  }
}

async function sleepFixture(t, change) {
  const root = await fixture(t);
  editConfig(root, (config) => {
    for (const identity of ['alpha', 'beta']) {
      config.identities[identity].model = 'hosted-a';
      config.identities[identity].background = { sleep: true };
    }
    change?.(config);
  });
  for (const identity of ['alpha', 'beta'])
    await seedTurn(
      root,
      identity,
      'I prefer oolong at breakfast every morning.',
      `sleep-consent-${identity}`,
    );
  return root;
}

test('direct config prints the Sleep disclosure and supports --yes headless', async (t) => {
  const root = await fixture(t);
  const disclosure =
    `${modelKey(hostedA)} runs online and may charge for usage.\n` +
    'Sleep would send combined settled chat, tool failures and relevant notes from this identity to that model.\n' +
    "Allowing also adds this model to this identity's hosted chat consent.";
  const refused = runCli(root, [
    'config',
    'set',
    'background.sleep',
    'hosted-a',
  ]);
  assert.equal(refused.status, 1);
  assert.ok(refused.stderr.includes(disclosure), refused.stderr);
  assert.match(refused.stderr, /--yes/);
  let config = configOf(root);
  assert.equal(config.identities.alpha.background, undefined);
  assert.deepEqual(config.identities.alpha.hosted, {
    enabled: false,
    models: [],
  });
  assert.deepEqual(config.identities.beta.hosted, {
    enabled: false,
    models: [],
  });

  const declined = runTty(
    root,
    ['config', 'set', 'background.sleep', 'hosted-a'],
    { input: '2\n' },
  );
  assert.equal(declined.status, 1);
  assert.ok(declined.stderr.includes(disclosure), declined.stderr);
  assert.match(declined.stderr, /Allow this model to receive Sleep evidence/);
  assert.match(declined.stderr, /1\. Yes/);
  assert.match(declined.stderr, /2\. No/);
  config = configOf(root);
  assert.equal(config.identities.alpha.background, undefined);
  assert.deepEqual(config.identities.alpha.hosted, {
    enabled: false,
    models: [],
  });

  const prose = runTty(
    root,
    ['config', 'set', 'background.sleep', 'hosted-a'],
    { input: 'yes\n' },
  );
  assert.equal(prose.status, 1);
  assert.match(prose.stderr, /choose 1 or 2/i);
  assert.equal(configOf(root).identities.alpha.background, undefined);

  const accepted = runTty(
    root,
    ['config', 'set', 'background.sleep', 'hosted-a'],
    { input: '1\n' },
  );
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.ok(accepted.stdout.includes(disclosure), accepted.stdout);
  assert.match(accepted.stdout, /sleep: hosted-a\./);
  config = configOf(root);
  assert.equal(config.identities.alpha.background.sleep, 'hosted-a');
  assert.deepEqual(config.identities.alpha.hosted, {
    enabled: true,
    models: [modelKey(hostedA)],
  });
  assert.deepEqual(config.identities.beta.hosted, {
    enabled: false,
    models: [],
  });

  const beforeBeta = JSON.stringify(config.identities.beta);
  const headless = runCli(root, [
    'config',
    'set',
    'background.sleep',
    '--default',
    '--yes',
    '--json',
  ]);
  assert.equal(headless.status, 0, headless.stderr);
  const result = JSON.parse(headless.stdout);
  assert.equal(result.job, 'sleep');
  // The config response echoes the raw flag; the resolved model follows the
  // effective chat model as asserted through config below.
  assert.equal(result.model, '--default');
  assert.equal(result.consent, true);
  assert.equal(result.disclosure, disclosure);
  config = configOf(root);
  assert.equal(config.identities.alpha.background.sleep, true);
  assert.deepEqual(config.identities.alpha.hosted, {
    enabled: true,
    models: [modelKey(hostedA)],
  });
  assert.equal(JSON.stringify(config.identities.beta), beforeBeta);

  const local = runCli(root, [
    'config',
    'set',
    'background.sleep',
    'local',
    '--json',
  ]);
  assert.equal(local.status, 0, local.stderr);
  const localResult = JSON.parse(local.stdout);
  assert.equal(localResult.disclosure, undefined);
  assert.equal(configOf(root).identities.alpha.background.sleep, 'local');
});

test('wizard and direct config reuse the same Sleep disclosure', async (t) => {
  const root = await fixture(t);
  const disclosure =
    `${modelKey(hostedA)} runs online and may charge for usage.\n` +
    'Sleep would send combined settled chat, tool failures and relevant notes from this identity to that model.\n' +
    "Allowing also adds this model to this identity's hosted chat consent.";
  const declined = runCli(root, ['settings'], {
    input: 'memory\nhosted-a\n2\n',
  });
  assert.equal(declined.status, 1);
  assert.ok(declined.stderr.includes(disclosure), declined.stderr);
  assert.match(declined.stderr, /Allow this model to receive Sleep evidence/);
  assert.match(declined.stderr, /1\. Yes/);
  assert.match(declined.stderr, /2\. No/);
  let config = configOf(root);
  assert.equal(config.identities.alpha.background, undefined);
  assert.deepEqual(config.identities.alpha.hosted, {
    enabled: false,
    models: [],
  });

  const accepted = runCli(root, ['settings'], {
    input: 'memory\nhosted-a\n1\n',
  });
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.ok(accepted.stderr.includes(disclosure), accepted.stderr);
  assert.match(accepted.stderr, /1\. Yes/);
  assert.match(accepted.stderr, /2\. No/);
  assert.equal(
    (accepted.stderr.match(/Allow this model to receive Sleep evidence/g) ?? [])
      .length,
    1,
  );
  config = configOf(root);
  assert.equal(config.identities.alpha.background.sleep, 'hosted-a');
  assert.deepEqual(config.identities.alpha.hosted, {
    enabled: true,
    models: [modelKey(hostedA)],
  });

  const direct = runCli(root, [
    'config',
    'set',
    'background.sleep',
    'hosted-a',
    '--yes',
    '--json',
  ]);
  assert.equal(direct.status, 0, direct.stderr);
  const result = JSON.parse(direct.stdout);
  assert.equal(result.disclosure, disclosure);
  config = configOf(root);
  assert.equal(config.identities.alpha.background.sleep, 'hosted-a');
  assert.deepEqual(config.identities.alpha.hosted, {
    enabled: true,
    models: [modelKey(hostedA)],
  });
});

test('two principals deny missing consent before Sleep egress', async (t) => {
  const root = await sleepFixture(t, (config) => {
    config.identities.beta.hosted = {
      enabled: true,
      models: [modelKey(hostedA)],
    };
  });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const payload = JSON.parse(init.body);
    calls.push(payload);
    return sse(emptySleep, 'stop', payload.model);
  });
  await assert.rejects(
    tickBackground(
      new MemoryStore(new Workspace(root, 'alpha')),
      clock,
      () => identityModel(new Workspace(root, 'alpha')).ref,
    ),
    /consent|authorized/,
  );
  assert.equal(calls.length, 0);
  assert.deepEqual(
    await tickBackground(
      new MemoryStore(new Workspace(root, 'beta')),
      clock,
      () => identityModel(new Workspace(root, 'beta')).ref,
    ),
    { sleep: 'complete' },
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, hostedA.modelId);
});

test('two principals deny a changed Sleep model before egress', async (t) => {
  const root = await sleepFixture(t, (config) => {
    for (const identity of ['alpha', 'beta'])
      config.identities[identity].hosted = {
        enabled: true,
        models: [modelKey(hostedA)],
      };
  });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    calls++;
    const payload = JSON.parse(init.body);
    return sse(emptySleep, 'stop', payload.model);
  });
  await assert.rejects(
    runSleep(
      new MemoryStore(new Workspace(root, 'alpha')),
      clock,
      () => hostedA,
      {
        authorize: () => {},
        boundary: async (step) => {
          if (step === 'admitted') throw new Refusal('pause admission');
        },
      },
    ),
    /pause admission/,
  );
  editConfig(root, (config) => {
    config.identities.alpha.model = 'hosted-b';
  });
  await assert.rejects(
    tickBackground(
      new MemoryStore(new Workspace(root, 'alpha')),
      clock,
      () => identityModel(new Workspace(root, 'alpha')).ref,
    ),
    /Sleep route changed/,
  );
  assert.equal(calls, 0);
  assert.deepEqual(
    await tickBackground(
      new MemoryStore(new Workspace(root, 'beta')),
      clock,
      () => identityModel(new Workspace(root, 'beta')).ref,
    ),
    { sleep: 'complete' },
  );
  assert.equal(calls, 1);
});

test('two principals deny revoked Sleep consent before egress', async (t) => {
  const root = await sleepFixture(t, (config) => {
    for (const identity of ['alpha', 'beta'])
      config.identities[identity].hosted = {
        enabled: true,
        models: [modelKey(hostedA)],
      };
  });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    calls++;
    const payload = JSON.parse(init.body);
    return sse(emptySleep, 'stop', payload.model);
  });
  await assert.rejects(
    runSleep(
      new MemoryStore(new Workspace(root, 'alpha')),
      clock,
      () => hostedA,
      {
        authorize: () => {},
        boundary: async (step) => {
          if (step === 'admitted') throw new Refusal('pause admission');
        },
      },
    ),
    /pause admission/,
  );
  editConfig(root, (config) => {
    config.identities.alpha.hosted = { enabled: false, models: [] };
  });
  await assert.rejects(
    tickBackground(
      new MemoryStore(new Workspace(root, 'alpha')),
      clock,
      () => identityModel(new Workspace(root, 'alpha')).ref,
    ),
    /consent|authorized/,
  );
  assert.equal(calls, 0);
  assert.deepEqual(
    await tickBackground(
      new MemoryStore(new Workspace(root, 'beta')),
      clock,
      () => identityModel(new Workspace(root, 'beta')).ref,
    ),
    { sleep: 'complete' },
  );
  assert.equal(calls, 1);
});
