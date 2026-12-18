import { reviewFixture } from './review-fixture.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { createConnection, createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import {
  CompactionEntry,
  createRegistry,
  Harness,
  ProviderDoc,
} from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { generateSecretKey, getPublicKey } from 'nostr-tools';
import { unwrapEvent, wrapEvent } from 'nostr-tools/nip17';
import { decode, npubEncode } from 'nostr-tools/nip19';
import { isReadOnly } from '../dist/cli.js';
import { localSocket, runGateway } from '../dist/channel.js';
import { relayURL } from '../dist/channel-transport.js';
import { connectLocal } from '../dist/local-client.js';
import { MemoryStore } from '../dist/memory/store.js';
import { openRuntime, prefixFor } from '../dist/pi/runtime.js';
import { scopeOf } from '../dist/pi/sessions.js';
import { Reminders } from '../dist/reminders.js';
import { defaultNostrRelays } from '../dist/setup.js';
import { lockWorkspace, sha, Workspace } from '../dist/workspace.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const pty = fileURLToPath(new URL('./pty_driver.py', import.meta.url));
const env = { ...process.env, NODE_OPTIONS: '', OPENROUTER_API_KEY: '' };
delete env.NODE_TEST_CONTEXT;

const trackedGateways = new Map();

async function stopGatewayChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  await Promise.race([
    exited,
    sleep(5_000).then(() => {
      if (child.exitCode === null && child.signalCode === null)
        child.kill('SIGKILL');
    }),
  ]);
  if (child.exitCode === null && child.signalCode === null)
    await Promise.race([once(child, 'exit'), sleep(2_000)]);
}

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-local-'));
  t.after(async () => {
    // The workspace hook runs before later gateway hooks (Node runs after-hooks
    // FIFO), so stop any tracked child for this root before deleting its files.
    const children = trackedGateways.get(root);
    if (children)
      await Promise.all([...children].map((child) => stopGatewayChild(child)));
    try {
      rmSync(root, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
    } catch {
      // Temp cleanup is best effort and must not skip later hooks or mask the result.
    }
  });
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

const run = (root, args, options = {}) =>
  spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      cli,
      '--workspace',
      root,
      '--identity',
      options.identity ?? 'alpha',
      ...args,
    ],
    {
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...env, ...options.env },
      input: options.input,
      cwd: root,
    },
  );

const stopGateway = async (root, running) => {
  const exited =
    running.child.exitCode === null && running.child.signalCode === null
      ? once(running.child, 'exit')
      : undefined;
  assert.equal(run(root, ['gateway', 'stop']).status, 0);
  await exited;
};

async function gateway(t, root, gatewayEnv = {}) {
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
    { env: { ...env, ...gatewayEnv }, stdio: ['ignore', 'ignore', 'pipe'] },
  );
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const tracked = trackedGateways.get(root) ?? new Set();
  trackedGateways.set(root, tracked);
  tracked.add(child);
  child.once('exit', () => {
    tracked.delete(child);
    if (!tracked.size && trackedGateways.get(root) === tracked)
      trackedGateways.delete(root);
  });
  t.after(async () => {
    await stopGatewayChild(child);
  });
  const socket = localSocket({
    state: join(root, 'system', 'hermitcrab', 'alpha'),
  });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (
      existsSync(socket) &&
      existsSync(
        join(root, 'system', 'hermitcrab', 'alpha', 'gateway', 'local.pid'),
      )
    )
      return { child, socket, stderr: () => stderr };
    if (child.exitCode !== null) assert.fail(`gateway exited: ${stderr}`);
    await sleep(100);
  }
  assert.fail(`gateway did not start: ${stderr}`);
}

const sessions = (root) =>
  JSON.parse(run(root, ['session', 'list', '--json']).stdout);

test('a clean home can resume setup, pick an installed model and chat without starting the gateway separately', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'hc-setup-'));
  const root = join(home, '.hermitcrab');
  const requests = [];
  const server = createHttpServer(async (request, response) => {
    if (request.url === '/v1/models') {
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          data: [
            { id: 'tiny' },
            { id: 'other-model' },
            { id: 'malformed\x1b[2J' },
          ],
        }),
      );
      return;
    }
    if (request.url === '/v1/chat/completions') {
      let body = '';
      for await (const chunk of request) body += chunk;
      const requestBody = JSON.parse(body);
      requests.push(requestBody);
      const chunk = {
        id: 'first-chat',
        object: 'chat.completion.chunk',
        created: 0,
        model: 'tiny',
        choices: [
          {
            index: 0,
            delta: {
              role: 'assistant',
              content: 'Set a 5-minute timer, then write the first task.',
            },
            finish_reason: 'stop',
          },
        ],
      };
      response.setHeader('content-type', 'text/event-stream');
      response.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
      return;
    }
    response.writeHead(404).end();
  });
  t.after(() => {
    if (
      existsSync(
        localSocket({ state: join(root, 'system', 'hermitcrab', 'owner') }),
      )
    )
      run(root, ['gateway', 'stop'], { identity: 'owner' });
    server.close();
    rmSync(home, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const invoke = async (args, input) => {
    const child = spawn(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', cli, ...args],
      {
        cwd: home,
        env: { ...env, HOME: home },
        signal: AbortSignal.timeout(30_000),
      },
    );
    let stdout = '',
      stderr = '';
    child.stdout.setEncoding('utf8').on('data', (line) => (stdout += line));
    child.stderr.setEncoding('utf8').on('data', (line) => (stderr += line));
    child.stdin.end(input);
    const [status] = await once(child, 'close');
    return { status, stdout, stderr };
  };
  const setup = ['setup'];
  const local = `1\nhttp://127.0.0.1:${server.address().port}/v1\n1\n`;
  const denied = await invoke(setup, '1\nhttps://unapproved.example/v1\n');
  assert.equal(denied.status, 1);
  assert.match(denied.stderr, /loopback URL/);
  const interrupted = await invoke(setup, local);
  assert.equal(interrupted.status, 1);
  assert.match(interrupted.stderr, /Setup cancelled/);
  assert.equal(existsSync(join(root, 'models.json')), false);
  const configured = await invoke(setup, local + '2\n');
  assert.equal(configured.status, 0, configured.stderr);
  assert.match(configured.stderr, /2\. tiny/);
  assert.doesNotMatch(configured.stderr, /malformed/);
  assert.match(configured.stdout, /local\/tiny/);
  assert.match(configured.stdout, /Run `hc chat` to start the gateway/);
  assert.equal((await invoke(setup)).stdout, configured.stdout);
  const config = JSON.parse(readFileSync(join(root, 'workspace.json'), 'utf8'));
  assert.deepEqual(Object.keys(config.identities), ['owner']);
  assert.deepEqual(config.identities.owner.hosted, {
    enabled: false,
    models: [],
  });
  const reply = await invoke(
    ['chat'],
    'What is a simple way to get started?\n',
  );
  assert.equal(reply.status, 0, reply.stderr);
  assert.match(reply.stdout, /Set a 5-minute timer, then write the first task/);
  assert.equal(requests[0].model, 'tiny');
  assert.match(
    JSON.stringify(requests[0].messages),
    /What is a simple way to get started/,
  );
  assert.equal(
    JSON.parse((await invoke(['gateway', 'status'])).stdout).running,
    true,
  );
  assert.equal(
    JSON.parse((await invoke(['gateway', 'stop'])).stdout).status,
    'stopped',
  );
  assert.equal(
    JSON.parse((await invoke(['gateway', 'start'])).stdout).running,
    true,
  );
});

test('a bare hc sets up a fresh home and reaches the first reply in one command', async (t) => {
  if (spawnSync('python3', ['--version']).error?.code === 'ENOENT') {
    t.skip('python3 is not available for the pseudo-terminal test');
    return;
  }
  const home = mkdtempSync(join(tmpdir(), 'hc-first-'));
  const root = join(home, '.hermitcrab');
  mkdirSync(root, { recursive: true });
  const server = createHttpServer(async (request, response) => {
    if (request.url === '/v1/models') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ data: [{ id: 'tiny' }] }));
      return;
    }
    if (request.url === '/v1/chat/completions') {
      for await (const chunk of request) void chunk;
      const chunk = {
        id: 'first-reply',
        object: 'chat.completion.chunk',
        created: 0,
        model: 'tiny',
        choices: [
          {
            index: 0,
            delta: { role: 'assistant', content: 'PTY_SETUP_REPLY ready.' },
            finish_reason: 'stop',
          },
        ],
      };
      response.setHeader('content-type', 'text/event-stream');
      response.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
      return;
    }
    response.writeHead(404).end();
  });
  t.after(() => {
    if (
      existsSync(
        localSocket({ state: join(root, 'system', 'hermitcrab', 'alpha') }),
      )
    )
      run(root, ['gateway', 'stop']);
    server.close();
    rmSync(home, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/v1`;
  const child = spawn(
    'python3',
    [
      pty,
      '--bare',
      process.execPath,
      cli,
      root,
      'alpha',
      '-',
      url,
      'Help me start.',
    ],
    { env: { ...env, HOME: home }, signal: AbortSignal.timeout(60_000) },
  );
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => (output += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk) => (output += chunk));
  const [status] = await once(child, 'close');
  assert.equal(status, 0, output.slice(-2000));
  assert.match(output, /Choose an installed local model/);
  assert.match(output, /PTY_SETUP_REPLY/);
  assert.doesNotMatch(output, /Usage: hc/);
});

test('chat without a model walks through setup instead of refusing', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'hc-chat-setup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const server = createHttpServer(async (request, response) => {
    if (request.url === '/v1/models') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ data: [{ id: 'tiny' }] }));
      return;
    }
    response.writeHead(404).end();
  });
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const input = `1\nhttp://127.0.0.1:${server.address().port}/v1\n1\n1\n`;
  // Async, so this process can answer the model-catalog request setup makes.
  const child = spawn(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      cli,
      '--workspace',
      root,
      '--identity',
      'alpha',
      'chat',
    ],
    { env: { ...env }, cwd: root, signal: AbortSignal.timeout(30_000) },
  );
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
  child.stdin.end(input);
  const [status] = await once(child, 'close');
  assert.equal(status, 0, stderr);
  assert.doesNotMatch(stderr, /no model configured/);
  assert.match(stderr, /Where should your assistant run its model/);
  assert.match(stdout, /Workspace setup for alpha uses local\/tiny/);
  assert.doesNotMatch(stdout, /Usage: hc/);
});

test('hosted setup requires credentials and exact consent before selecting the default', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'hc-setup-hosted-'));
  t.after(() => {
    if (
      existsSync(
        localSocket({ state: join(root, 'system', 'hermitcrab', 'alpha') }),
      )
    )
      run(root, ['gateway', 'stop']);
    rmSync(root, { recursive: true, force: true });
  });
  const provider = '2\nopenai\n';
  const input = provider + 'gpt-4.1-mini\n';
  const creds = { OPENAI_API_KEY: 'fixture-not-a-real-api-key' };
  const setup = ['setup', '--json'];
  const unsigned = run(root, setup, {
    env: { OPENAI_API_KEY: '' },
    input: provider,
  });
  assert.equal(unsigned.status, 1);
  assert.match(unsigned.stderr, /This provider needs sign-in/);
  const cancelled = run(root, setup, { env: creds, input });
  assert.match(cancelled.stderr, /Setup cancelled/);
  const declined = run(root, setup, { env: creds, input: input + '\n' });
  assert.equal(declined.status, 1);
  assert.match(declined.stderr, /Hosted access was not granted/);
  assert.match(declined.stderr, /1\. Yes/);
  assert.match(declined.stderr, /2\. No/);
  const config = () =>
    JSON.parse(readFileSync(join(root, 'workspace.json'), 'utf8'));
  assert.equal(config().defaultModel, undefined);
  assert.deepEqual(config().identities.alpha.hosted, {
    enabled: false,
    models: [],
  });
  const result = run(root, setup, { env: creds, input: input + '1\n' });
  assert.equal(result.status, 0, result.stderr);
  const { doctor, model } = JSON.parse(result.stdout);
  assert.equal(doctor.ok, true);
  assert.deepEqual(model, { provider: 'openai', modelId: 'gpt-4.1-mini' });
  assert.deepEqual(config().identities.alpha.hosted, {
    enabled: true,
    models: ['openai/gpt-4.1-mini'],
  });
  assert.equal(run(root, ['users', 'add', 'beta']).status, 0);
  const foreign = run(root, setup, { identity: 'beta' });
  assert.equal(foreign.status, 1);
  assert.match(foreign.stderr, /requires the owner identity/);
  assert.deepEqual(config().identities.beta.hosted, {
    enabled: false,
    models: [],
  });
  const denied = run(
    root,
    ['turn', 'openai', 'gpt-4.1-mini', 'beta-a', 'SYNTHETIC_LOCAL_ONLY'],
    {
      identity: 'beta',
      env: { OPENAI_API_KEY: '' },
    },
  );
  assert.equal(denied.status, 1);
  assert.match(denied.stderr, /consent|hosted.*not allowed/i);
  assert.doesNotMatch(denied.stderr, /SYNTHETIC_LOCAL_ONLY/);
  assert.ok(sessions(root).every(({ entries }) => entries === 0));
});

test('Nostr setup provisions an external owner-only key and preserves the DM account on restart', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'hc-nostr-'));
  const root = join(home, 'ws');
  mkdirSync(root);
  const options = {
    env: {
      HOME: home,
      HERMITCRAB_NOSTR_KEY_FILE: undefined,
      OPENAI_API_KEY: 'fixture-not-a-real-api-key',
    },
  };
  t.after(() => {
    if (
      existsSync(
        localSocket({ state: join(root, 'system', 'hermitcrab', 'alpha') }),
      )
    )
      run(root, ['gateway', 'stop'], options);
    rmSync(home, { recursive: true, force: true });
  });
  const senderKey = generateSecretKey();
  const sender = getPublicKey(senderKey);
  // No external traffic: the selected relay is an unused loopback port.
  const relay = 'wss://127.0.0.1:1/';
  const setup = run(root, ['setup', '--nostr'], {
    ...options,
    input: [
      'hosted',
      'openai',
      'gpt-4.1-mini',
      '1',
      npubEncode(sender),
      relay,
      '2',
      '',
    ].join('\n'),
  });
  assert.equal(setup.status, 0, setup.stderr);
  const config = JSON.parse(readFileSync(join(root, 'gateway.json'), 'utf8'));
  const account = config.nostr.pubkey;
  assert.ok(setup.stdout.includes(npubEncode(account)));
  assert.deepEqual(config.bindings, [
    {
      channel: 'nostr',
      account,
      sender,
      chat: sender,
      identity: 'alpha',
    },
  ]);
  const { id } = JSON.parse(readFileSync(join(root, 'workspace.json'), 'utf8'));
  const keyPath = join(home, '.hermitcrab-nostr', id + '.key');
  const secret = readFileSync(keyPath, 'utf8').trim();
  assert.equal(statSync(keyPath).mode & 0o777, 0o600);
  assert.equal(statSync(join(home, '.hermitcrab-nostr')).mode & 0o777, 0o700);
  assert.ok(!setup.stdout.includes(secret) && !setup.stderr.includes(secret));
  assert.ok(!JSON.stringify(config).includes(secret));
  const assistantKey = Buffer.from(secret, 'hex');
  assert.equal(getPublicKey(assistantKey), account);
  assert.equal(
    unwrapEvent(
      wrapEvent(senderKey, { publicKey: account }, 'Disposable NIP-17 canary'),
      assistantKey,
    ).content,
    'Disposable NIP-17 canary',
  );
  assert.equal(
    unwrapEvent(
      wrapEvent(assistantKey, { publicKey: sender }, 'Disposable reply'),
      senderKey,
    ).content,
    'Disposable reply',
  );
  const repeated = run(root, ['setup', '--nostr', '--json'], options);
  assert.equal(repeated.status, 0, repeated.stderr);
  assert.equal(JSON.parse(repeated.stdout).nostrPubkey, account);
  assert.equal(readFileSync(keyPath, 'utf8').trim(), secret);
  const wrongKey = join(home, 'wrong.key');
  writeFileSync(wrongKey, Buffer.from(senderKey).toString('hex'), {
    mode: 0o600,
  });
  const refused = run(root, ['gateway', 'start'], {
    env: { HOME: home, HERMITCRAB_NOSTR_KEY_FILE: wrongKey },
  });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Nostr key does not match/);
  for (let n = 0; n < 2; n++) {
    const started = run(root, ['gateway', 'start'], options);
    assert.equal(started.status, 0, started.stderr);
    assert.equal(JSON.parse(started.stdout).nostrPubkey, account);
    const status = run(root, ['channels', 'status'], options);
    assert.match(status.stdout, new RegExp(account));
    assert.ok(!status.stdout.includes(secret));
    const npub = run(root, ['channels', 'npub'], {
      env: { HOME: home, HERMITCRAB_NOSTR_KEY_FILE: wrongKey },
    });
    assert.equal(npub.status, 0, npub.stderr);
    assert.equal(npub.stdout, npubEncode(account) + '\n');
    assert.ok(!npub.stdout.includes(secret));
    const stopped = run(root, ['gateway', 'stop'], options);
    assert.equal(stopped.status, 0, stopped.stderr);
  }
});

test('Nostr account creation is private, cancellable and keeps only the user public key', (t) => {
  const root = workspace(t);
  assert.equal(run(root, ['config', 'set', 'timezone', 'UTC']).status, 0);
  const home = mkdtempSync(join(tmpdir(), 'hc-nostr-private-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const gateway = join(root, 'gateway.json');
  const terminal = (input, flags = '') =>
    spawnSync(
      'script',
      [
        '-qec',
        '"$NODE_BIN" "$CLI" --workspace "$ROOT" --identity alpha setup --nostr ' +
          flags,
        '/dev/null',
      ],
      {
        input,
        encoding: 'utf8',
        env: {
          ...env,
          HOME: home,
          HERMITCRAB_NOSTR_KEY_FILE: undefined,
          CLI: cli,
          NODE_BIN: process.execPath,
          ROOT: root,
        },
      },
    );
  for (const result of [
    run(root, ['setup', '--nostr'], {
      input: '\n1\n1\n\n',
      env: { HOME: home },
    }),
    terminal('\n1\n1\n\n', '--json'),
  ]) {
    assert.notEqual(result.status, 0);
    assert.ok(
      (result.stdout + result.stderr).includes('private interactive terminal'),
    );
    assert.ok(
      !result.stdout.includes('nsec1') && !result.stderr.includes('nsec1'),
    );
  }
  const cancelled = terminal('\n1\n2\n');
  assert.notEqual(cancelled.status, 0);
  assert.ok(cancelled.stdout.includes('nsec1'));
  assert.equal(existsSync(gateway), false);
  assert.equal(existsSync(join(home, '.hermitcrab-nostr')), false);
  const result = terminal('\n1\n1\n\n');
  assert.equal(result.status, 0);
  const secret = result.stdout.match(/nsec1[a-z0-9]+/gu);
  assert.equal(secret?.length, 1);
  const key = decode(secret[0]).data;
  const sender = getPublicKey(key);
  const config = JSON.parse(readFileSync(gateway, 'utf8'));
  assert.ok(result.stdout.includes(npubEncode(sender)));
  assert.equal(config.bindings[0].sender, sender);
  assert.notEqual(config.nostr.pubkey, sender);
  assert.deepEqual(config.nostr.relays, defaultNostrRelays.map(relayURL));
  const again = terminal('', '--json');
  assert.equal(again.status, 0);
  assert.ok(!again.stdout.includes('nsec1'));
  assert.deepEqual(JSON.parse(readFileSync(gateway, 'utf8')), config);
  for (const dir of [root, home]) {
    for (const file of readdirSync(dir, { recursive: true })) {
      const path = join(dir, file);
      if (!statSync(path).isFile()) continue;
      const data = readFileSync(path);
      assert.ok(
        !data.includes(secret[0]) &&
          !data.includes(Buffer.from(key).toString('hex')) &&
          !data.includes(key),
      );
    }
  }
});

test('Nostr setup combines the default relays with the user relay without changing bindings', (t) => {
  const root = workspace(t);
  const home = mkdtempSync(join(tmpdir(), 'hc-relay-defaults-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const sender = 'b'.repeat(64);
  const result = run(root, ['setup', '--nostr', '--json'], {
    env: { HOME: home, HERMITCRAB_NOSTR_KEY_FILE: undefined },
    input: [sender, 'wss://personal.invalid/', '1', ''].join('\n'),
  });
  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(readFileSync(join(root, 'gateway.json'), 'utf8'));
  assert.deepEqual(config.nostr.relays, [
    'wss://personal.invalid/',
    ...defaultNostrRelays.map(relayURL),
  ]);
  assert.deepEqual(config.bindings, [
    {
      channel: 'nostr',
      account: config.nostr.pubkey,
      sender,
      chat: sender,
      identity: 'alpha',
    },
  ]);
  assert.equal(
    existsSync(
      localSocket({ state: join(root, 'system', 'hermitcrab', 'alpha') }),
    ),
    false,
  );
});

test('guided Telegram setup keeps explicit ownership, private credentials and delivery across restart', async (t) => {
  const root = workspace(t);
  const token = '900:' + 'x'.repeat(32);
  const preload = join(root, 'telegram-fixture.mjs');
  const inbox = join(root, 'updates.json');
  const trace = join(root, 'telegram-trace.jsonl');
  writeFileSync(inbox, '[]');
  writeFileSync(
    preload,
    `import { appendFileSync, readFileSync } from 'node:fs';
     globalThis.fetch = async (url, init) => {
       if (!String(url).startsWith('https://api.telegram.org/bot'))
         throw new Error('Unexpected network request');
       const method = new URL(url).pathname.split('/').at(-1);
       const body = JSON.parse(init.body);
       appendFileSync(${JSON.stringify(trace)}, JSON.stringify({ method, body }) + '\\n');
       let result;
       if (method === 'getMe') result = { id: 900, is_bot: true };
       else if (method === 'getUpdates') {
         result = JSON.parse(readFileSync(${JSON.stringify(inbox)}, 'utf8'))
           .filter(row => row.update_id >= (body.offset ?? 0));
         if (!result.length) await new Promise(resolve => setTimeout(resolve, 50));
       } else if (method === 'sendChatAction' || method === 'setMyCommands') result = true;
       else if (method === 'sendMessage')
         result = { message_id: 10, chat: { id: Number(body.chat_id) } };
       else throw new Error('Unexpected Telegram method');
       return Response.json({ ok: true, result });
     };`,
  );
  const options = {
    env: {
      NODE_OPTIONS: `--import=${preload}`,
      HERMITCRAB_TELEGRAM_TOKEN: token,
    },
  };
  const savedOptions = {
    env: { ...options.env, HERMITCRAB_TELEGRAM_TOKEN: '' },
  };
  t.after(() => run(root, ['gateway', 'stop'], savedOptions));
  const invalid = run(root, ['setup', '--telegram'], {
    ...options,
    input: '@not-a-numeric-owner\n',
  });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /numeric Telegram user ID/);
  assert.ok(!existsSync(join(root, 'gateway.json')));
  assert.ok(!existsSync(trace));
  const failed = run(root, ['setup', '--telegram'], {
    env: { ...options.env, HERMITCRAB_TELEGRAM_TOKEN: '901:' + 'y'.repeat(32) },
    input: '123\n',
  });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /Telegram bot authentication failed/);
  assert.ok(!existsSync(join(root, 'gateway.json')));
  const configured = run(root, ['setup', '--telegram', '--json'], {
    ...options,
    input: '123\n',
  });
  assert.equal(configured.status, 0, configured.stderr);
  assert.equal(JSON.parse(configured.stdout).telegramBotId, '900');
  const configPath = join(root, 'gateway.json');
  const original = readFileSync(configPath, 'utf8');
  assert.deepEqual(JSON.parse(original), {
    telegram: { botId: '900' },
    bindings: [
      {
        channel: 'telegram',
        account: '900',
        sender: '123',
        chat: '123',
        identity: 'alpha',
      },
    ],
  });
  const authPath = join(root, 'system', 'hermitcrab', 'alpha', 'auth.json');
  assert.equal(statSync(authPath).mode & 0o777, 0o600);
  assert.equal(
    JSON.parse(readFileSync(authPath, 'utf8')).credentials.telegram.key,
    token,
  );
  const repeated = run(root, ['setup', '--telegram'], savedOptions);
  assert.equal(repeated.status, 0, repeated.stderr);
  assert.equal(readFileSync(configPath, 'utf8'), original);
  const wrong = run(root, ['setup', '--telegram'], {
    env: { ...options.env, HERMITCRAB_TELEGRAM_TOKEN: '901:' + 'y'.repeat(32) },
  });
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /does not match the configured bot/);
  assert.equal(
    JSON.parse(readFileSync(authPath, 'utf8')).credentials.telegram.key,
    token,
  );
  const foreign = run(root, ['setup', '--telegram'], {
    ...savedOptions,
    identity: 'beta',
  });
  assert.equal(foreign.status, 1);
  const update = (id, sender) => ({
    update_id: id,
    message: {
      message_id: id,
      from: { id: sender, is_bot: false },
      chat: { id: sender, type: 'private' },
      text: 'synthetic Telegram greeting',
    },
  });
  const start = async () => {
    const child = spawn(
      process.execPath,
      [cli, '--workspace', root, '--identity', 'alpha', 'gateway'],
      {
        env: { ...env, ...savedOptions.env },
        stdio: 'ignore',
      },
    );
    t.after(() => child.kill('SIGTERM'));
    for (let i = 0; i < 100; i++) {
      if (existsSync(localSocket(new Workspace(root, 'alpha')))) return;
      await sleep(50);
    }
    assert.fail('Telegram fixture gateway did not start');
  };
  const rows = () =>
    readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse);
  const waitFor = async (predicate) => {
    for (let i = 0; i < 200; i++) {
      if (predicate()) return;
      await sleep(50);
    }
    assert.fail('Telegram fixture did not settle');
  };
  writeFileSync(inbox, JSON.stringify([update(1, 321), update(2, 123)]));
  await start();
  await waitFor(
    () => rows().filter((row) => row.method === 'sendMessage').length === 1,
  );
  assert.equal(run(root, ['gateway', 'stop'], savedOptions).status, 0);
  // Keep old updates in the recording; the persisted cursor must skip them.
  writeFileSync(
    inbox,
    JSON.stringify([update(1, 321), update(2, 123), update(3, 123)]),
  );
  await start();
  await waitFor(
    () => rows().filter((row) => row.method === 'sendMessage').length === 2,
  );
  assert.equal(run(root, ['gateway', 'stop'], savedOptions).status, 0);
  await start();
  await waitFor(() =>
    rows().some((row) => row.method === 'getUpdates' && row.body.offset === 4),
  );
  assert.equal(run(root, ['gateway', 'stop'], savedOptions).status, 0);
  const sent = rows().filter((row) => row.method === 'sendMessage');
  assert.equal(sent.length, 2);
  const actions = rows().filter((row) => row.method === 'sendChatAction');
  assert.equal(actions.length, 2);
  assert.ok(
    actions.every(
      (row) => row.body.chat_id === '123' && row.body.action === 'typing',
    ),
  );
  assert.ok(
    rows().findIndex((row) => row.method === 'sendChatAction') <
      rows().findIndex((row) => row.method === 'sendMessage'),
  );
  assert.ok(
    sent.every(
      (row) =>
        row.body.chat_id === '123' &&
        row.body.text === 'No fixture action requested.',
    ),
  );
  assert.deepEqual(
    JSON.parse(run(root, ['gateway', 'receipts', '--json']).stdout).map(
      (row) => row.status,
    ),
    ['delivered', 'delivered'],
  );
  const audit = readFileSync(
    join(root, 'system', 'hermitcrab', 'audit', 'audit.jsonl'),
    'utf8',
  );
  assert.match(audit, /channel.refused/);
  for (const text of [
    configured.stdout,
    configured.stderr,
    repeated.stdout,
    original,
    audit,
    readFileSync(trace, 'utf8'),
  ])
    assert.ok(!text.includes(token));
});

test('read-only policy keeps inspection open and mutations serialized', () => {
  assert.equal(isReadOnly('list', []), true);
  assert.equal(isReadOnly('list', ['facts']), true);
  assert.equal(isReadOnly('list', ['add', 'x', 'y']), false);
  assert.equal(isReadOnly('tick', []), false);
  assert.equal(isReadOnly('status', []), true);
  assert.equal(isReadOnly('status', ['id', 'done']), false);
  assert.equal(isReadOnly('gateway', ['status']), true);
  assert.equal(isReadOnly('gateway', ['stop']), true);
  assert.equal(isReadOnly('gateway', []), false);
  assert.equal(isReadOnly('chat', []), true);
  assert.equal(isReadOnly('model', ['list']), true);
  assert.equal(isReadOnly('model', ['add', 'x']), false);
  assert.equal(isReadOnly('show', ['id']), true);
  assert.equal(isReadOnly('show', []), false);
  assert.equal(isReadOnly('recall', ['tea']), true);
  assert.equal(isReadOnly('recall', ['tea', 'facts']), true);
  assert.equal(isReadOnly('recall', []), false);
  assert.equal(isReadOnly('whats-left', []), true);
  assert.equal(isReadOnly('whats-left', ['x']), false);
});

test('local chat receives a warning and a reply when optional guidance is invalid', async (t) => {
  const root = workspace(t);
  const ws = new Workspace(root, 'alpha');
  writeFileSync(join(ws.identityRoot, 'GUIDANCE.md'), Buffer.from([255]));
  await gateway(t, root);
  const client = await connectLocal(ws);
  t.after(() => client.close());
  const events = [];
  const response = await client.turn(
    '20202020-2020-4020-8020-202020202020',
    'Hello',
    {},
    (event) => events.push(event),
  );
  assert.match(response.text, /No fixture action requested/);
  assert.deepEqual(
    events.filter(({ type }) => type === 'guidance-warning'),
    [
      {
        type: 'guidance-warning',
        text: 'Could not load GUIDANCE.md. Chat is using the remaining guidance.',
      },
    ],
  );
});

test('local gateway owns writes while inspection stays available', async (t) => {
  const root = workspace(t);
  const ws = new Workspace(root, 'alpha');
  const fact = await new MemoryStore(ws).create({
    category: 'facts',
    title: 'Saffron Ledger',
    body: 'The owner prefers Saffron Ledger tea.',
    source: 'owner:cli',
  });
  const running = await gateway(t, root);
  assert.equal(statSync(running.socket).mode & 0o777, 0o600);
  assert.equal(
    existsSync(
      join(root, 'system', 'hermitcrab', 'alpha', 'gateway', 'local.pid'),
    ),
    true,
  );

  assert.deepEqual(
    JSON.parse(run(root, ['list', 'facts', '--json']).stdout).map(
      ({ id }) => id,
    ),
    [fact.id],
  );
  const status = JSON.parse(run(root, ['status', '--json']).stdout);
  assert.equal(status.gateway.socket, 'present');
  const doctor = JSON.parse(run(root, ['doctor', '--json']).stdout);
  assert.equal(doctor.ok, true, JSON.stringify(doctor.checks));
  assert.equal(
    JSON.parse(run(root, ['show', fact.id, '--json']).stdout).title,
    'Saffron Ledger',
  );
  const recalled = run(root, ['recall', 'Saffron', '--json']);
  assert.equal(recalled.status, 0, recalled.stderr);
  assert.equal(
    JSON.parse(recalled.stdout).some(({ id }) => id === fact.id),
    true,
  );
  const left = run(root, ['whats-left', '--json']);
  assert.equal(left.status, 0, left.stderr);
  assert.equal(typeof JSON.parse(left.stdout), 'object');
  const forget = run(root, ['forget', fact.id, '--json']);
  assert.equal(forget.status, 0, forget.stderr);
  assert.equal(JSON.parse(forget.stdout).status, 'forgotten');
  assert.deepEqual(
    JSON.parse(run(root, ['recall', 'Saffron', '--json']).stdout),
    [],
  );
  const restore = run(root, ['restore', fact.id, '--json']);
  assert.equal(restore.status, 0, restore.stderr);
  assert.equal(JSON.parse(restore.stdout).status, 'restored');
  assert.equal(
    JSON.parse(run(root, ['show', fact.id, '--json']).stdout).revision,
    fact.revision,
  );
  const tick = run(root, ['tick']);
  assert.equal(tick.status, 1);
  assert.match(tick.stderr, /workspace already has a writer/);
  const login = run(root, ['login', 'not-a-provider']);
  assert.equal(login.status, 1);
  assert.doesNotMatch(login.stderr, /workspace already has a writer/);

  await stopGateway(root, running);
  assert.equal(existsSync(running.socket), false);
});

test('gateway lifecycle never signals a persisted PID and rejects stale or unrelated sockets', async (t) => {
  const root = workspace(t);
  const ws = new Workspace(root, 'alpha');
  const running = await gateway(t, root);
  const exited = once(running.child, 'exit');
  running.child.kill('SIGKILL');
  await exited;
  assert.equal(existsSync(running.socket), true);
  const pid = join(ws.state, 'gateway', 'local.pid');
  const trace = join(root, 'signals.jsonl');
  const spy = join(root, 'signal-spy.mjs');
  writeFileSync(
    spy,
    `import { appendFileSync } from 'node:fs';
process.kill = (pid, signal) => {
  appendFileSync(${JSON.stringify(trace)}, JSON.stringify({pid, signal}) + '\\n');
  return true;
};`,
  );
  const options = { env: { NODE_OPTIONS: `--import=${spy}` } };
  writeFileSync(pid, String(process.pid) + '\n');
  t.after(() => run(root, ['gateway', 'stop'], options));
  for (const socketPresent of [true, false]) {
    if (!socketPresent) rmSync(running.socket);
    const status = run(root, ['gateway', 'status', '--json'], options);
    assert.equal(status.status, 0, status.stderr);
    assert.deepEqual(JSON.parse(status.stdout), {
      running: false,
      socket: running.socket,
      pid: null,
    });
    const stopped = run(root, ['gateway', 'stop'], options);
    assert.equal(stopped.status, 1);
    assert.match(stopped.stderr, /no local gateway is running/);
    assert.equal(
      existsSync(trace),
      false,
      'stop must not send even a probe signal',
    );
  }

  // A listener at the right path is not enough: it must answer our protocol.
  const mode = join(root, 'socket-mode');
  const foreign = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { createServer } from 'node:net';
import { readFileSync } from 'node:fs';
createServer(s => { s.on('error', () => {}); s.on('data', () => {
  const mode = readFileSync(${JSON.stringify(mode)}, 'utf8');
  if (mode === 'silent') return;
  s.write(JSON.stringify(mode === 'denied' ? {type:'error',message:'synthetic status denial'} :
    mode === 'unrelated' ? {type:'status',pid:${process.pid}} :
    {type:'status',pid:${process.pid},gateway:'hermitcrab',workspace:${JSON.stringify(root)},identity:'beta'}) + '\\n');
}); }).listen(${JSON.stringify(running.socket)}, () => console.log('ready'));`,
    ],
    { env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  t.after(() => foreign.kill('SIGKILL'));
  let foreignStderr = '';
  foreign.stderr.setEncoding('utf8').on('data', (chunk) => {
    foreignStderr += chunk;
  });
  await Promise.race([
    once(foreign.stdout, 'data'),
    sleep(5_000).then(() =>
      assert.fail(`foreign listener did not start: ${foreignStderr}`),
    ),
  ]);
  for (const [value, message] of [
    ['unrelated', /invalid local gateway status/],
    ['foreign-identity', /invalid local gateway status/],
    ['silent', /local gateway did not answer/],
    ['denied', /synthetic status denial/],
  ]) {
    writeFileSync(mode, value);
    for (const command of ['status', 'stop']) {
      const result = run(root, ['gateway', command], options);
      assert.equal(result.status, 1);
      assert.match(result.stderr, message);
      assert.equal(result.stdout, '');
    }
    assert.equal(existsSync(trace), false);
  }
});

test('gateway lifecycle recovers stale state under the writer lease and shuts down through its live socket', async (t) => {
  const root = workspace(t);
  const ws = new Workspace(root, 'alpha');
  const crashed = await gateway(t, root);
  const exited = once(crashed.child, 'exit');
  crashed.child.kill('SIGKILL');
  await exited;
  const stale = statSync(crashed.socket).ino;
  const lease = lockWorkspace(root);
  try {
    const blocked = run(root, ['gateway']);
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /workspace already has a writer/);
    assert.equal(statSync(crashed.socket).ino, stale);
  } finally {
    lease.close();
  }
  t.after(() => run(root, ['gateway', 'stop']));
  await Promise.all(
    [1, 2].map(async (n) => {
      const child = spawn(
        process.execPath,
        [cli, '--workspace', root, '--identity', 'alpha', 'chat'],
        { env },
      );
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => (stdout += chunk));
      child.stderr.on('data', (chunk) => (stderr += chunk));
      child.stdin.end(`synthetic recovery ${n}\n`);
      const [code] = await once(child, 'exit');
      assert.equal(code, 0, stderr);
      assert.match(stdout, /No fixture action requested/);
    }),
  );
  assert.equal(sessions(root).length, 2);
  const healthy = JSON.parse(run(root, ['gateway', 'status']).stdout);
  assert.equal(healthy.running, true);
  assert.ok(Number.isSafeInteger(healthy.pid) && healthy.pid > 0);
  assert.equal(run(root, ['gateway', 'start']).status, 0);
  assert.equal(
    JSON.parse(run(root, ['gateway', 'status']).stdout).pid,
    healthy.pid,
  );
  assert.match(run(root, ['tick']).stderr, /workspace already has a writer/);
  assert.equal(
    run(root, ['gateway', 'status'], { identity: 'beta' }).status,
    1,
  );
  assert.equal(run(root, ['gateway', 'stop'], { identity: 'beta' }).status, 1);
  assert.equal(
    JSON.parse(run(root, ['gateway', 'status']).stdout).pid,
    healthy.pid,
  );

  const control = await connectLocal(ws);
  await assert.rejects(
    control.command('gateway-stop', ['0']),
    /changed before shutdown/,
  );
  control.close();
  rmSync(join(ws.state, 'gateway', 'local.pid'));
  assert.equal(
    JSON.parse(run(root, ['gateway', 'status']).stdout).pid,
    healthy.pid,
  );
  // A stale/reused PID must not redirect an otherwise healthy shutdown.
  writeFileSync(
    join(ws.state, 'gateway', 'local.pid'),
    String(process.pid) + '\n',
  );
  const guard = join(root, 'no-signals.mjs');
  writeFileSync(
    guard,
    `process.kill = () => { throw new Error('PID signalling forbidden'); };`,
  );
  const stopped = run(root, ['gateway', 'stop'], {
    env: { NODE_OPTIONS: `--import=${guard}` },
  });
  assert.equal(stopped.status, 0, stopped.stderr);
  assert.deepEqual(JSON.parse(stopped.stdout), {
    status: 'stopped',
    pid: healthy.pid,
  });
  assert.equal(existsSync(crashed.socket), false);
  assert.equal(existsSync(join(ws.state, 'gateway', 'local.pid')), false);
  assert.equal(
    JSON.parse(run(root, ['gateway', 'status']).stdout).running,
    false,
  );
  const released = lockWorkspace(root);
  released.close();
});

test('chat starts fresh on reconnect and restart; explicit session refs resume', async (t) => {
  const root = workspace(t);
  let running = await gateway(t, root);
  const first = run(root, ['chat'], {
    input: 'Intro line\n- task one\n- task two\n- task three\n',
  });
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /No fixture action requested/);
  let rows = sessions(root);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].entries, 2);

  const saved = {
    root,
    identity: 'alpha',
    state: join(root, 'system', 'hermitcrab', 'alpha'),
  };
  const connection = await connectLocal(saved);
  const notice = await connection.command('resume', []);
  assert.equal(notice.text, 'No interrupted turn to resume.');
  connection.cancel();
  await sleep(150);
  connection.close();

  const second = run(root, ['chat'], { input: 'follow up\n' });
  assert.equal(second.status, 0, second.stderr);
  rows = sessions(root);
  assert.equal(rows.length, 2);
  assert.deepEqual(
    rows.map((row) => row.entries),
    [2, 2],
  );

  run(root, ['gateway', 'stop']);
  await new Promise((resolve) => running.child.once('exit', resolve));
  running = await gateway(t, root);
  rows = sessions(root);
  assert.equal(rows.length, 2);
  const third = run(root, ['chat'], { input: 'after restart\n' });
  assert.equal(third.status, 0, third.stderr);
  rows = sessions(root);
  assert.equal(rows.length, 3);
  assert.deepEqual(
    rows.map((row) => row.entries),
    [2, 2, 2],
  );
  const resumed = run(root, ['chat', rows[0].ref], {
    input: 'explicit follow up\n',
  });
  assert.equal(resumed.status, 0, resumed.stderr);
  rows = sessions(root);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((row) => row.entries).sort(), [2, 2, 4]);
});

test('a cut-off local answer is reported as incomplete once and keeps its tool effect', async (t) => {
  const root = workspace(t);
  await gateway(t, root);
  const ws = new Workspace(root, 'alpha');
  const connection = await connectLocal(ws);
  t.after(() => connection.close());
  const partial = await connection.turn(
    '66666666-6666-4666-8666-666666666666',
    JSON.stringify({
      call: {
        name: 'reminder_create',
        arguments: {
          title: 'Cut-off reminder',
          body: 'Created before the answer was cut off.',
          kind: 'at',
          at: new Date(Date.now() + 3_600_000).toISOString(),
        },
      },
      cutoff: 'text',
    }),
  );
  assert.match(partial.text, /A fixture answer that ran out of room/);
  assert.equal(
    partial.text.match(/This answer is incomplete/g)?.length,
    1,
    'incomplete notice appears once',
  );
  assert.match(partial.text, /Saved\./);
  assert.deepEqual(
    JSON.parse(run(root, ['reminder', 'list', '--json']).stdout).map(
      ({ title }) => title,
    ),
    ['Cut-off reminder'],
  );
  // One admission and one answer: a retry would append another user entry.
  assert.deepEqual(
    sessions(root).map((row) => row.entries),
    [2],
  );

  const silent = await connection.turn(
    '66666666-6666-4666-8666-666666666667',
    JSON.stringify({ cutoff: 'thinking' }),
  );
  assert.match(silent.text, /reached its output limit while reasoning/);
  assert.doesNotMatch(silent.text, /inspect the session history/);
  assert.equal(
    JSON.parse(run(root, ['reminder', 'list', '--json']).stdout).length,
    1,
  );
  // The reasoning-only answer stays out of the visible transcript.
  assert.deepEqual(
    sessions(root).map((row) => row.entries),
    [3],
  );
});

test('gateway startup resumes its accepted local submission in place', async (t) => {
  const root = workspace(t);
  const ws = new Workspace(root, 'alpha');
  const model = { provider: 'scripted', modelId: 'fixture' };
  const requestId = 'c0d00000-0000-4000-8000-000000000001';
  const content = 'An accepted message before restart.';
  const storage = await openNodeSqliteStorage(ws.database, {
    prefix: prefixFor(ws.identity),
  });
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry() },
    ctx,
  );
  let conversation;
  let admitted;
  try {
    conversation = await harness.createConversation(
      { ownership: { kind: 'ownerless' }, agent: { model, maxTurns: 6 } },
      ctx,
    );
    admitted = await conversation.submit(
      { type: 'input', requestId, content },
      ctx,
    );
  } finally {
    await harness.close(ctx);
    await storage.close(ctx);
  }
  const ref = scopeOf(ws) + conversation.id;
  const stop = new AbortController();
  const running = runGateway(
    new MemoryStore(ws),
    [],
    Date.now,
    () => model,
    stop.signal,
  );
  void running.catch(() => {});
  try {
    for (let i = 0; i < 100 && !existsSync(localSocket(ws)); i++)
      await sleep(20);
    const connection = await connectLocal(ws);
    try {
      const result = await connection.command('transcript', [ref]);
      assert.deepEqual(
        result.value.entries.map(({ text }) => text),
        [content, 'No fixture action requested.'],
      );
      const reader = await openRuntime(new MemoryStore(ws));
      try {
        const handle = await reader.harness.submission(admitted.id, ctx);
        const settled = await handle.status(ctx);
        assert.equal(settled.status, 'done');
        assert.equal(settled.answer, result.value.entries.at(-1).id);
      } finally {
        await reader.close();
      }
    } finally {
      connection.close();
    }
  } finally {
    stop.abort();
    await running;
  }
});

test('a resumed turn reports the same cut-off answer', async (t) => {
  const root = workspace(t);
  const ws = new Workspace(root, 'alpha');
  const model = { provider: 'scripted', modelId: 'fixture' };
  assert.equal(run(root, ['users', 'add', 'beta']).status, 0);
  const foreign = run(
    root,
    ['session', 'new', 'scripted', 'fixture', '--json'],
    { identity: 'beta' },
  );
  assert.equal(foreign.status, 0, foreign.stderr);
  const foreignRef = JSON.parse(foreign.stdout).ref;
  const lock = lockWorkspace(root);
  let ref;
  let otherRef;
  const otherModel = { provider: 'desk-models', modelId: 'checkpoint-only' };
  try {
    const storage = await openNodeSqliteStorage(ws.database, {
      prefix: prefixFor(ws.identity),
    });
    const harness = await Harness.open(
      storage,
      { models: createModels(), registry: createRegistry() },
      ctx,
    );
    try {
      const conv = await harness.createConversation(
        { ownership: { kind: 'ownerless' }, agent: { model, maxTurns: 6 } },
        ctx,
      );
      const other = await harness.createConversation(
        { ownership: { kind: 'ownerless' }, agent: { model: otherModel } },
        ctx,
      );
      otherRef = scopeOf(ws) + other.id;
      // Admit a turn without driving it, the way a stopped gateway leaves one.
      await conv.submit(
        {
          type: 'input',
          requestId: 'local-resume-cutoff',
          content: JSON.stringify({ cutoff: 'text' }),
        },
        ctx,
      );
      ref = scopeOf(ws) + conv.id;
    } finally {
      await harness.close(ctx);
      await storage.close(ctx);
    }
  } finally {
    lock.close();
  }
  mkdirSync(join(ws.state, 'gateway'), { recursive: true });
  writeFileSync(
    join(ws.state, 'gateway', 'local-session.json'),
    JSON.stringify({ ref: otherRef, model: otherModel }) + '\n',
  );
  const stop = new AbortController();
  const running = runGateway(
    new MemoryStore(ws),
    [],
    Date.now,
    () => model,
    stop.signal,
  );
  // Attach a rejection handler while waiting for the socket.
  void running.catch(() => {});
  t.after(async () => {
    stop.abort();
    await running;
  });
  for (
    let attempt = 0;
    attempt < 100 && !existsSync(localSocket(ws));
    attempt++
  )
    await sleep(20);
  const connection = await connectLocal(ws);
  t.after(() => connection.close());
  // Another terminal may have created a different current session. This one
  // deliberately resumes its own explicit reference instead of the checkpoint.
  const current = (await connection.command('status', [])).value;
  assert.equal(current.session, otherRef);
  assert.deepEqual(current.model, otherModel);
  await assert.rejects(
    connection.command('status', [foreignRef]),
    /live session not found/,
  );
  await assert.rejects(
    connection.command('resume', [foreignRef]),
    /live session not found/,
  );
  const before = (await connection.command('status', [ref])).value;
  assert.equal(before.state, 'interrupted');
  assert.deepEqual(before.model, model);
  assert.equal(before.tokens, undefined);
  const progress = [];
  const resumed = await connection.command('resume', [ref], (event) => {
    if (event.type === 'conversation') progress.push(event.value);
  });
  assert.equal(resumed.session, ref);
  assert.equal(progress[0].state, 'working');
  assert.ok(
    progress.every(
      ({ model: actual }) =>
        actual.provider === model.provider && actual.modelId === model.modelId,
    ),
  );
  assert.match(resumed.text, /A fixture answer that ran out of room/);
  assert.match(resumed.text, /This answer is incomplete/);
  const after = (await connection.command('status', [ref])).value;
  assert.deepEqual(after.model, model);
  assert.equal(after.state, 'incomplete');
  assert.ok(after.tokens > 0);
  assert.equal(progress.at(-1).tokens, after.tokens);
  assert.equal(progress.at(-1).state, 'incomplete');
  // The resumed submission settles once; a second resume finds nothing pending.
  assert.equal(
    (await connection.command('resume', [ref])).text,
    'No interrupted turn to resume.',
  );
  assert.deepEqual(
    sessions(root)
      .map(({ entries }) => entries)
      .sort(),
    [0, 2],
  );
});

test(
  'local cancellation withdraws queued work and settles running or disconnected work durably',
  { timeout: 20_000 },
  async (t) => {
    const root = workspace(t);
    const model = { provider: 'desk-models', modelId: 'cancel-fixture' };
    const configPath = join(root, 'workspace.json');
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    config.identities.alpha.model = model;
    writeFileSync(configPath, JSON.stringify(config));
    writeFileSync(
      join(root, 'models.json'),
      JSON.stringify({
        providers: {
          [model.provider]: {
            api: 'openai-completions',
            apiKey: 'local',
            baseUrl: 'http://127.0.0.1:1234/v1',
            models: [
              { id: model.modelId, contextWindow: 16384, maxTokens: 1024 },
            ],
          },
        },
      }),
    );
    const ws = new Workspace(root, 'alpha');
    const store = new MemoryStore(ws);
    const providerCalls = [];
    const held = new Map(
      ['cancel running', 'disconnect running', 'cancel terminal'].map(
        (prompt) => [prompt, Promise.withResolvers()],
      ),
    );
    const transportAborts = [];
    const release = Promise.withResolvers();
    const reminder = (title) => ({
      title,
      body: 'Synthetic effect',
      kind: 'at',
      at: new Date(Date.now() + 3_600_000).toISOString(),
    });
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      assert.equal(String(url), 'http://127.0.0.1:1234/v1/chat/completions');
      const { messages, tools } = JSON.parse(init.body);
      const prompt = messages.findLast(({ role }) => role === 'user').content;
      const names = tools?.map(({ function: tool }) => tool.name) ?? [];
      providerCalls.push(prompt);
      let call;
      if (held.has(prompt)) {
        if (!names.includes('reminder_create')) {
          call = ['tool_search', { query: 'reminder_create', limit: 1 }];
        } else if (
          !messages.some(({ tool_calls }) =>
            tool_calls?.some(
              ({ function: tool }) => tool.name === 'reminder_create',
            ),
          )
        ) {
          call = ['reminder_create', reminder(`Committed: ${prompt}`)];
        } else {
          held.get(prompt).resolve();
          await Promise.race([
            release.promise,
            new Promise((resolve) =>
              init.signal.addEventListener(
                'abort',
                () => {
                  transportAborts.push(prompt);
                  resolve();
                },
                { once: true },
              ),
            ),
          ]);
          // A late provider result would write a second record if driven as a tool.
          call = ['reminder_create', reminder(`Late: ${prompt}`)];
        }
      }
      const delta = call
        ? {
            tool_calls: [
              {
                index: 0,
                id: `call_${providerCalls.length}`,
                type: 'function',
                function: { name: call[0], arguments: JSON.stringify(call[1]) },
              },
            ],
          }
        : { content: 'Next turn works.' };
      const chunk = {
        id: `cancel-${providerCalls.length}`,
        object: 'chat.completion.chunk',
        created: 0,
        model: model.modelId,
        choices: [
          {
            index: 0,
            delta: { role: 'assistant', ...delta },
            finish_reason: call ? 'tool_calls' : 'stop',
          },
        ],
      };
      return new Response(
        `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    });
    const stop = new AbortController();
    const running = runGateway(store, [], Date.now, () => model, stop.signal);
    void running.catch(() => {});
    t.after(async () => {
      release.resolve();
      stop.abort();
      await running;
    });
    for (let i = 0; i < 100 && !existsSync(localSocket(ws)); i++)
      await sleep(20);
    const client = await connectLocal(ws);
    const other = await connectLocal(ws);
    const dead = await connectLocal(ws);
    t.after(() => {
      client.close();
      other.close();
      dead.close();
    });
    const id = (n) => `aaaa0000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const create = () => other.command('new', []);
    const { session: ref } = await create();
    const limit = (promise) =>
      Promise.race([
        promise,
        sleep(2_500, undefined, { ref: false }).then(() =>
          assert.fail('gateway did not settle promptly'),
        ),
      ]);
    const progress = [];
    const first = client.turn(id(1), 'cancel running', { ref }, (event) => {
      if (event.type === 'conversation') progress.push(event.value.state);
    });
    void first.catch(() => {});
    await limit(held.get('cancel running').promise);
    const queued = other.turn(id(2), 'cancel queued', { ref });
    void queued.catch(() => {});
    other.cancel();
    other.cancel();
    const dropped = dead.turn(id(3), 'disconnect queued', { ref });
    const droppedCheck = assert.rejects(dropped, /gateway stopped/);
    // Drain the client write to the gateway before closing the socket.
    await sleep(40);
    dead.close();
    await droppedCheck;
    assert.deepEqual(transportAborts, []); // Other connections cannot stop the running socket's turn.
    client.cancel();
    client.cancel();
    const aborted = await limit(first).then(
      () => assert.fail('expected the cancelled turn to reject'),
      (error) => error,
    );
    assert.match(aborted.message, /Turn unanswered \(aborted\)/);
    assert.equal(aborted.status, 'unanswered');
    assert.equal(aborted.reason, 'aborted');
    assert.equal(progress[0], 'working');
    assert.equal(progress.at(-1), 'stopped');
    const notSent = await limit(queued);
    assert.equal(notSent.outcome, 'cancelled-before-admission');
    assert.match(notSent.text, /before it started/);
    const stopped = (await other.command('status', [ref])).value;
    assert.equal(stopped.state, 'stopped');
    assert.deepEqual(stopped.model, model);
    assert.equal(
      (await client.turn(id(4), 'after cancel', { ref })).text,
      'Next turn works.',
    );

    // A different conversation starts with deferred tools again.
    const { session: secondRef } = await create();
    const disconnected = client.turn(id(5), 'disconnect running', {
      ref: secondRef,
    });
    const disconnectedCheck = assert.rejects(disconnected, /gateway stopped/);
    await limit(held.get('disconnect running').promise);
    client.close();
    await disconnectedCheck;
    assert.equal(
      (await limit(other.turn(id(6), 'after disconnect', { ref: secondRef })))
        .text,
      'Next turn works.',
    );
    await t.test(
      'repeated terminal interrupts cancel the turn and a later idle Ctrl-C exits',
      async (t) => {
        if (spawnSync('python3', ['--version']).error?.code === 'ENOENT') {
          t.skip('python3 is not available for the pseudo-terminal test');
          held.delete('cancel terminal');
          return;
        }
        const child = spawn(
          'python3',
          [
            pty,
            process.execPath,
            cli,
            root,
            'alpha',
            'cancel terminal',
            'cancel',
          ],
          { env },
        );
        const done = once(child, 'close');
        let output = '';
        child.stdout.on('data', (chunk) => (output += chunk));
        child.stderr.on('data', (chunk) => (output += chunk));
        try {
          await limit(held.get('cancel terminal').promise);
          child.stdin.end('go\n');
          assert.deepEqual(await done, [0, null], output.slice(-4000));
        } finally {
          child.kill();
        }
      },
    );
    release.resolve();
    assert.deepEqual(transportAborts, [...held.keys()]);
    // reminder_create is core, so each held prompt costs one tool call and one answer.
    for (const prompt of held.keys())
      assert.equal(providerCalls.filter((call) => call === prompt).length, 2);
    assert.ok(!providerCalls.some((prompt) => prompt.includes('queued')));
    assert.deepEqual(
      JSON.parse(run(root, ['reminder', 'list', '--json']).stdout)
        .map(({ title }) => title)
        .sort(),
      [...held.keys()].map((prompt) => `Committed: ${prompt}`).sort(),
    );
    const reader = await openRuntime(store);
    try {
      for (const [refValue, stopped, next] of [
        [ref, 1, 4],
        [secondRef, 5, 6],
      ]) {
        const conversation = Number(refValue.slice(scopeOf(ws).length));
        const lookup = (n) =>
          reader.harness.commit(
            (tx) => tx.submissionByRequest(conversation, id(n)),
            ctx,
          );
        assert.equal((await lookup(stopped)).status, 'unanswered');
        assert.equal((await lookup(stopped)).reason, 'aborted');
        assert.equal((await lookup(next)).status, 'done');
        assert.equal(await lookup(2), undefined);
        assert.equal(await lookup(3), undefined);
      }
      assert.deepEqual((await reader.harness.inspect(ctx)).tasks, []);
    } finally {
      await reader.close();
    }
  },
);

test('a model failure has a private bounded submission report after gateway restart', async (t) => {
  const root = workspace(t);
  const marker = 'FAKE_CREDENTIAL_MARKER';
  const foreignText = 'OTHER_IDENTITY_FAILURE_CANARY';
  assert.equal(run(root, ['users', 'add', 'beta']).status, 0);
  const foreign = run(
    root,
    ['turn', 'scripted', 'fixture', 'beta-private', foreignText],
    { identity: 'beta', env: { HOME: root } },
  );
  assert.equal(foreign.status, 0, foreign.stderr);
  const foreignSubmission = JSON.parse(foreign.stdout).submission;
  let requests = 0;
  let failing = true;
  const server = createHttpServer(async (request, response) => {
    requests++;
    assert.equal(request.headers.authorization, `Bearer ${marker}`);
    for await (const chunk of request) void chunk;
    if (failing) {
      response
        .writeHead(400, { 'content-type': 'application/json' })
        .end(
          JSON.stringify({ error: { message: `${marker} ${foreignText}` } }),
        );
    } else {
      response.setHeader('content-type', 'text/event-stream');
      response.end(
        `data: ${JSON.stringify({
          id: 'recovered',
          object: 'chat.completion.chunk',
          created: 0,
          model: 'failure-fixture',
          choices: [
            {
              index: 0,
              delta: { role: 'assistant', content: 'Recovered.' },
              finish_reason: 'stop',
            },
          ],
        })}\n\ndata: [DONE]\n\n`,
      );
    }
  });
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const path = join(root, 'workspace.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  config.identities.alpha.model = {
    provider: 'desk-models',
    modelId: 'failure-fixture',
  };
  writeFileSync(path, JSON.stringify(config));
  writeFileSync(
    join(root, 'models.json'),
    JSON.stringify({
      providers: {
        'desk-models': {
          api: 'openai-completions',
          apiKey: marker,
          baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
          models: [
            // A realistic window: at 8192 the growing prompt compacts mid-test.
            { id: 'failure-fixture', contextWindow: 32768, maxTokens: 1024 },
          ],
        },
      },
    }),
  );
  const ws = new Workspace(root, 'alpha');
  let running = await gateway(t, root);
  const client = await connectLocal(ws);
  const correlation = '16161616-1616-4616-8616-161616161616';
  let submission;
  let seen;
  let failure;
  try {
    await client.turn(
      correlation,
      'One synthetic failed turn.',
      {},
      (event) => {
        if (event.type === 'submission') submission = event.ref;
      },
    );
    assert.fail('expected a model failure');
  } catch (error) {
    failure = error;
    seen = error.message;
  } finally {
    client.close();
  }
  assert.equal(
    seen,
    `Turn unanswered (model_error). For a private report, run: hc session failure ${submission}`,
  );
  assert.equal(failure.status, 'unanswered');
  assert.equal(failure.reason, 'model_error');
  assert.ok(submission);
  assert.equal(requests, 1);
  const inspect = (ref = submission, identity = 'alpha') =>
    run(root, ['session', 'failure', ref], { identity, env: { HOME: root } });
  const before = inspect();
  assert.equal(before.status, 0, before.stderr);
  assert.doesNotMatch(
    seen + before.stdout + before.stderr,
    /FAKE_CREDENTIAL_MARKER|OTHER_IDENTITY_FAILURE_CANARY/,
  );
  const report = JSON.parse(before.stdout);
  assert.equal(report.submission, submission);
  assert.equal(report.correlation, correlation);
  assert.equal(report.model, 'desk-models/failure-fixture');
  assert.equal(report.outcome, 'unanswered (model_error)');
  assert.match(
    report.message,
    /no answer was completed.*Tool effects.*Check the model connection and provider sign-in/,
  );
  // Cross-identity and cross-origin references fail before content is returned.
  for (const result of [
    inspect(foreignSubmission),
    inspect(submission, 'beta'),
    inspect(
      submission.replace(
        ws.binding.workspace,
        '00000000-0000-4000-8000-000000000000',
      ),
    ),
  ]) {
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(
      result.stderr,
      /FAKE_CREDENTIAL_MARKER|OTHER_IDENTITY_FAILURE_CANARY/,
    );
  }
  const exited = once(running.child, 'exit');
  assert.equal(run(root, ['gateway', 'stop']).status, 0);
  await exited;
  running = await gateway(t, root);
  const after = inspect();
  assert.equal(after.status, 0, after.stderr);
  assert.equal(after.stdout, before.stdout);
  // Reading reports neither admits a new turn nor copies a transcript to disk.
  const reader = await openRuntime(new MemoryStore(ws));
  let entries;
  try {
    const id = Number(report.session.split(':').at(-1));
    const conv = await reader.harness.conversation(id, ctx);
    const stored = await conv.commit(
      (tx) => tx.submissionByRequest(id, correlation),
      ctx,
    );
    assert.equal(stored.id, Number(submission.split(':').at(-1)));
    assert.match(stored.detail, /FAKE_CREDENTIAL_MARKER/);
    entries = (await conv.entries({}, 100, undefined, ctx)).items;
    assert.equal(entries.filter((e) => e.kind === 'pi.user').length, 1);
    assert.equal(entries.filter((e) => e.kind === 'pi.assistant').length, 1);
    assert.equal(existsSync(join(ws.state, 'history.json')), false);
  } finally {
    await reader.close();
  }
  assert.equal(requests, 1);
  failing = false;
  const next = await connectLocal(ws);
  try {
    assert.equal(
      (
        await next.turn('16161616-1616-4616-8616-161616161617', 'Next turn.', {
          ref: report.session,
        })
      ).text,
      'Recovered.',
    );
  } finally {
    next.close();
  }
  assert.equal(
    inspect().stdout,
    before.stdout,
    'later work must not replace the attributable failure',
  );
  assert.equal(requests, 2);
  t.diagnostic(`Owner saw: ${seen}\nReport: ${after.stdout.trim()}`);
});

test('a real pseudo-terminal pastes multiple lines as one message', async (t) => {
  const root = workspace(t);
  await gateway(t, root);
  const result = spawnSync(
    'python3',
    [
      pty,
      process.execPath,
      cli,
      root,
      'alpha',
      'Intro line\n- task one\n- task two\n- task three',
    ],
    { encoding: 'utf8', timeout: 30_000, env },
  );
  if (result.error?.code === 'ENOENT') {
    t.skip('python3 is not available for the pseudo-terminal test');
    return;
  }
  assert.equal(result.status, 0, result.stdout.slice(-2000));
  assert.match(result.stdout, /\x1b\[\?1049h.*\x1b\[2J\x1b\[H/su);
  assert.match(result.stdout, /\x1b\[\?1049l/u);
  const exitOutput = result.stdout.slice(
    result.stdout.lastIndexOf('\x1b[?1049l'),
  );
  assert.doesNotMatch(exitOutput, /Esc to stop|Esc to cancel|\/exit/);
  assert.match(result.stdout, /Model: fixture · scripted/);
  assert.doesNotMatch(result.stdout, /What would you like to work on\?/);
  assert.match(result.stdout, /Ready · Enter to send · Alt\+Enter adds a line/);
  assert.match(result.stdout, /[1-9][0-9,]* tokens used/);
  assert.match(result.stdout, /Assistant/);
  assert.match(result.stdout, /\x1b\[48;/u);
  const plain = result.stdout.replace(/\x1b\[[0-9;?]*[a-zA-Z]/gu, '');
  assert.match(plain, /No fixture action requested/);
  const rows = sessions(root);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].entries, 2);
});

test('small-context gateway turns compact without losing history or cache affinity on restart', async (t) => {
  const root = workspace(t);
  const model = { provider: 'desk-models', modelId: 'tiny' };
  const configPath = join(root, 'workspace.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  config.models = { tiny: model };
  config.identities.alpha.model = 'tiny';
  writeFileSync(configPath, JSON.stringify(config));
  writeFileSync(
    join(root, 'models.json'),
    JSON.stringify({
      providers: {
        [model.provider]: {
          api: 'openai-completions',
          apiKey: 'local',
          baseUrl: 'http://127.0.0.1:1234/v1',
          models: [{ id: model.modelId, contextWindow: 8192, maxTokens: 1024 }],
        },
      },
    }),
  );
  const ws = new Workspace(root, 'alpha');
  const store = new MemoryStore(ws);
  let now = Date.UTC(2026, 10, 20);
  const clock = () => now;
  writeFileSync(
    join(ws.identityRoot, 'GUIDANCE.md'),
    'Stable local owner guidance.',
  );
  const requests = [];
  const detail = 'Detail about the ongoing project. '.repeat(135);
  const original = 'For project Linden remember oolong.';
  const summary = 'Linden uses oolong.';
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), 'http://127.0.0.1:1234/v1/chat/completions');
    assert.equal(
      new Headers(init.headers).get('authorization'),
      'Bearer local',
    );
    assert.equal(init.redirect, 'error');
    const messages = JSON.stringify(JSON.parse(init.body).messages);
    requests.push(messages);
    const compacting = messages.includes(
      'You are a context summarization assistant',
    );
    if (!compacting && messages.length > 18_000)
      return Response.json(
        {
          error: {
            code: 'context_length_exceeded',
            message: 'This model maximum context length exceeded',
          },
        },
        { status: 400 },
      );
    const input = Math.ceil(messages.length / 4);
    const chunk = {
      id: 'small-context-fixture',
      object: 'chat.completion.chunk',
      created: 0,
      model: model.modelId,
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            content: compacting ? summary : 'Synthetic reply',
          },
          finish_reason: 'stop',
        },
      ],
      usage: {
        prompt_tokens: input,
        prompt_tokens_details: {
          cached_tokens: requests.length === 1 ? 0 : 16,
          cache_write_tokens: requests.length === 1 ? 8 : 0,
        },
        completion_tokens: 5,
        total_tokens: input + 5,
      },
    };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  });

  async function turns(numbers) {
    const lock = lockWorkspace(root);
    const controller = new AbortController();
    const running = runGateway(
      store,
      [],
      clock,
      () => model,
      controller.signal,
    );
    try {
      const socket = localSocket(ws);
      for (let i = 0; i < 100 && !existsSync(socket); i++) await sleep(20);
      const client = await connectLocal(ws);
      try {
        for (const n of numbers) {
          const request = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
          const prompt = `Turn ${n}. ${n === 1 ? original + ' ' : ''}${detail}`;
          assert.equal(
            (await client.turn(request, prompt)).text,
            'Synthetic reply',
          );
        }
      } finally {
        client.close();
      }
    } finally {
      controller.abort();
      try {
        await running;
      } finally {
        lock.close();
      }
    }
  }

  async function snapshot() {
    const reader = await openRuntime(store);
    try {
      const h = reader.harness;
      const rows = await h.commit((tx) => tx.scanConversations({}, 10), ctx);
      assert.equal(rows.items.length, 1);
      const id = rows.items[0].id;
      const provider = await h.snapshot(ProviderDoc, id, ctx);
      const conversation = await h.conversation(id, ctx);
      const { items } = await conversation.entries(
        { order: 'ascending' },
        100,
        undefined,
        ctx,
      );
      assert.ok(provider?.sessionId);
      assert.ok(items.some((entry) => CompactionEntry.is(entry)));
      assert.ok(
        items.some(
          (entry) =>
            entry.kind === 'pi.user' &&
            JSON.stringify(entry.model).includes(original),
        ),
      );
      return { id, sessionId: provider.sessionId };
    } finally {
      await reader.close();
    }
  }

  await turns([1, 2, 3, 4]);
  const before = await snapshot();
  now += 300_000;
  await turns([5]);
  assert.deepEqual(await snapshot(), before);
  const last = requests.at(-1);
  assert.equal((last.match(/Stable local owner guidance/g) ?? []).length, 1);
  assert.match(last, /2026-11-20T00:05:00/);
  const usage = await openRuntime(store);
  try {
    const counters = (await usage.harness.usage(ctx)).models[
      'desk-models/tiny'
    ];
    assert.ok(counters.cacheRead >= 16);
    assert.equal(counters.cacheWrite, 8);
  } finally {
    await usage.close();
  }
  assert.ok(requests.at(-1).includes(summary));
  assert.ok(!requests.at(-1).includes(original));
});

test('a due local reminder is delivered to the connected terminal', async (t) => {
  const root = workspace(t);
  await gateway(t, root);
  const ws = {
    root,
    identity: 'alpha',
    state: join(root, 'system', 'hermitcrab', 'alpha'),
  };
  const connection = await connectLocal(ws);
  t.after(() => connection.close());
  let reminder;
  connection.onReminder((event) => (reminder = event));
  const at = new Date(Date.now() + 1500).toISOString();
  const prompt = JSON.stringify({
    call: {
      name: 'reminder_create',
      arguments: {
        title: 'Stand up',
        body: 'Stretch for a minute.',
        kind: 'at',
        at,
      },
    },
  });
  const reply = await connection.turn(
    '11111111-1111-4111-8111-111111111111',
    prompt,
  );
  assert.ok(reply.text.trim().length > 0, 'turn returned no text');
  const deadline = Date.now() + 15_000;
  while (!reminder && Date.now() < deadline) await sleep(100);
  assert.ok(reminder, 'no local reminder delivered');
  assert.equal(reminder.title, 'Stand up');
  assert.match(String(reminder.body), /Stretch/);
  const list = JSON.parse(run(root, ['reminder', 'list', '--json']).stdout);
  assert.equal(list.length, 1);
});

test('a due reminder is durable while no terminal is connected', async (t) => {
  const root = workspace(t);
  let running = await gateway(t, root);
  const ws = {
    root,
    identity: 'alpha',
    state: join(root, 'system', 'hermitcrab', 'alpha'),
  };
  const first = await connectLocal(ws);
  const at = new Date(Date.now() + 3000).toISOString();
  await first.turn(
    '55555555-5555-4555-8555-555555555555',
    JSON.stringify({
      call: {
        name: 'reminder_create',
        arguments: {
          title: 'Offline reminder',
          body: 'Delivered after reconnect.',
          kind: 'at',
          at,
        },
      },
    }),
  );
  first.close();
  await stopGateway(root, running);
  // The spawned gateway has no injected clock; wait past the due time.
  await sleep(3600);
  running = await gateway(t, root);
  const second = await connectLocal(ws);
  t.after(() => second.close());
  let reminder;
  second.onReminder((event) => (reminder = event));
  const deadline = Date.now() + 8000;
  while (!reminder && Date.now() < deadline) await sleep(100);
  assert.ok(reminder, 'queued local reminder was not replayed');
  assert.equal(reminder.title, 'Offline reminder');
  assert.match(String(reminder.body), /after reconnect/);
});

test('offline reminders survive readiness and unacknowledged disconnects until real chat receives them', async (t) => {
  if (spawnSync('python3', ['--version']).error?.code === 'ENOENT') {
    t.skip('python3 is not available for the pseudo-terminal test');
    return;
  }
  const root = workspace(t);
  const ws = new Workspace(root, 'alpha');
  const outbox = join(ws.state, 'gateway', 'local-outbox.jsonl');
  let running = await gateway(t, root);
  const scheduling = await connectLocal(ws);
  const at = new Date(Date.now() + 3000).toISOString();
  for (const [i, title, body] of [
    [1, 'OFFLINE_ONE', 'First pending reminder.'],
    [2, 'OFFLINE_TWO', 'Second pending reminder.'],
  ]) {
    await scheduling.turn(
      `77777777-7777-4777-8777-${String(i).padStart(12, '0')}`,
      JSON.stringify({
        call: {
          name: 'reminder_create',
          arguments: { title, body, kind: 'at', at },
        },
      }),
    );
  }
  scheduling.close();
  await stopGateway(root, running);
  await sleep(3200);
  running = await gateway(t, root);
  let queued = '';
  const dueDeadline = Date.now() + 8000;
  while (Date.now() < dueDeadline) {
    if (existsSync(outbox)) queued = readFileSync(outbox, 'utf8');
    if (queued.trim().split('\n').length === 2) break;
    await sleep(25);
  }
  assert.equal(queued.trim().split('\n').length, 2);
  const health = run(root, ['gateway', 'start']);
  assert.equal(health.status, 0, health.stderr);
  await sleep(100);
  assert.equal(readFileSync(outbox, 'utf8'), queued);

  const first = await connectLocal(ws);
  await first.command('new', []); // Plain chat creates its session before subscribing.
  const unacknowledged = await new Promise((resolve) => {
    first.onReminder((event) => {
      first.close(); // Close from the handler before the client can acknowledge.
      resolve(event);
    });
  });
  assert.equal(unacknowledged.title, 'OFFLINE_ONE');
  await stopGateway(root, running);
  running = await gateway(t, root);
  assert.equal(run(root, ['gateway', 'start']).status, 0);

  const result = spawnSync(
    'python3',
    [pty, process.execPath, cli, root, 'alpha', '/status'],
    { encoding: 'utf8', timeout: 30_000, env },
  );
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  const plain = result.stdout.replace(/\x1b\[[0-9;?]*[a-zA-Z]/gu, '');
  assert.match(plain, /OFFLINE_ONE/);
  assert.match(plain, /First pending reminder/);
  assert.match(plain, /OFFLINE_TWO/);
  assert.match(plain, /Second pending reminder/);

  await stopGateway(root, running);
  await gateway(t, root);
  const last = await connectLocal(ws);
  t.after(() => last.close());
  const repeats = [];
  last.onReminder((event) => repeats.push(event));
  await last.command('status', []);
  await sleep(100);
  assert.deepEqual(repeats, []);
});

test('local reminder delivery drains more than one MiB one acknowledged row at a time', async (t) => {
  const root = workspace(t);
  const ws = new Workspace(root, 'alpha');
  const outbox = join(ws.state, 'gateway', 'local-outbox.jsonl');
  mkdirSync(join(ws.state, 'gateway'), { recursive: true });
  const rows = Array.from({ length: 300 }, (_, i) => ({
    type: 'reminder',
    title: `Backlog ${i}`,
    body: 'x'.repeat(3998) + '🌱',
  }));
  const queued = rows.map((row) => JSON.stringify(row) + '\n').join('');
  assert.ok(Buffer.byteLength(queued) > 1024 * 1024);
  writeFileSync(outbox, queued, { mode: 0o600 });
  const running = await gateway(t, root);
  const stalled = createConnection(localSocket(ws));
  t.after(() => stalled.destroy());
  stalled.setEncoding('utf8');
  let unacknowledged = '';
  stalled.on('data', (chunk) => (unacknowledged += chunk));
  await once(stalled, 'connect');
  stalled.write(JSON.stringify({ type: 'reminder-subscribe' }) + '\n');
  const firstDeadline = Date.now() + 5000;
  while (!unacknowledged.includes('\n') && Date.now() < firstDeadline)
    await sleep(25);
  assert.equal(unacknowledged.trim().split('\n').length, 1);
  assert.equal(JSON.parse(unacknowledged).title, rows[0].title);
  stalled.write(
    JSON.stringify({ type: 'reminder-ack', id: 'not-sent' }) + '\n',
  );
  await sleep(100);
  assert.equal(unacknowledged.trim().split('\n').length, 1);
  stalled.destroy();
  const connection = await connectLocal(ws);
  t.after(() => connection.close());
  await connection.command('new', []);
  const received = [];
  connection.onReminder((event) => received.push(event));
  const deadline = Date.now() + 20_000;
  while (received.length < rows.length && Date.now() < deadline)
    await sleep(25);
  assert.equal(received.length, rows.length, running.stderr());
  assert.deepEqual(
    received.map(({ type, title, body }) => ({ type, title, body })),
    rows,
  );
  assert.equal(new Set(received.map(({ id }) => id)).size, rows.length);
  await connection.command('status', []); // Barrier after the final acknowledgement.
  assert.equal(
    JSON.parse(
      readFileSync(join(ws.state, 'gateway', 'local-outbox.cursor'), 'utf8'),
    ),
    Buffer.byteLength(queued),
  );
  assert.equal(running.child.exitCode, null);
  assert.equal(existsSync(outbox), false);
  // A new live delivery starts a fresh queue; the previous byte cursor must not
  // skip it.
  await connection.turn(
    '66666666-6666-4666-8666-666666666666',
    JSON.stringify({
      call: {
        name: 'reminder_create',
        arguments: {
          title: 'After backlog',
          body: 'A new live reminder.',
          kind: 'at',
          at: new Date(Date.now() + 1500).toISOString(),
        },
      },
    }),
  );
  const nextDeadline = Date.now() + 10_000;
  while (received.length === rows.length && Date.now() < nextDeadline)
    await sleep(25);
  assert.equal(received.length, rows.length + 1);
  assert.equal(received.at(-1).title, 'After backlog');
  await connection.command('status', []);
  assert.equal(existsSync(outbox), false);
});

test('local reminders recheck owner identity on subscription and acknowledgement', async (t) => {
  const root = workspace(t);
  assert.equal(run(root, ['users', 'add', 'beta']).status, 0);
  const ws = new Workspace(root, 'alpha');
  mkdirSync(join(ws.state, 'gateway'), { recursive: true });
  writeFileSync(
    join(ws.state, 'gateway', 'local-outbox.jsonl'),
    JSON.stringify({
      type: 'reminder',
      title: 'ALPHA_ONLY',
      body: 'Private.',
    }) + '\n',
  );
  await gateway(t, root);
  await assert.rejects(connectLocal(new Workspace(root, 'beta')));
  const configPath = join(root, 'workspace.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  const first = await connectLocal(ws);
  const closed = new Promise((resolve) => {
    first.onReminder((event) => {
      assert.equal(event.title, 'ALPHA_ONLY');
      config.identities.alpha.active = false;
      writeFileSync(configPath, JSON.stringify(config));
      resolve();
    });
  });
  await closed;
  await sleep(100); // The revoked acknowledgement must not advance the cursor.
  first.close();
  assert.equal(
    existsSync(join(ws.state, 'gateway', 'local-outbox.cursor')),
    false,
  );
  const denied = await connectLocal(ws);
  t.after(() => denied.close());
  const leaked = [];
  denied.onReminder((event) => leaked.push(event));
  await sleep(100);
  assert.deepEqual(leaked, []);
  config.identities.alpha.active = true;
  writeFileSync(configPath, JSON.stringify(config));
  const restored = await connectLocal(ws);
  t.after(() => restored.close());
  const reminder = await new Promise((resolve) => restored.onReminder(resolve));
  assert.equal(reminder.title, 'ALPHA_ONLY');
  await restored.command('status', []);
});

test('requested scheduled work reads fresh scoped state after restart and runs once', async (t) => {
  const root = workspace(t);
  const added = run(root, ['users', 'add', 'beta']);
  assert.equal(added.status, 0, added.stderr);
  const ws = new Workspace(root, 'alpha');
  const store = new MemoryStore(ws);
  await new MemoryStore(new Workspace(root, 'beta')).create({
    category: 'tasks',
    title: 'OTHER_IDENTITY_CANARY',
    body: 'Private task.',
    source: 'owner:cli',
  });
  const model = { provider: 'scripted', modelId: 'fixture' };
  let now = Date.UTC(2026, 10, 21, 9);
  const outbox = join(ws.state, 'gateway', 'local-outbox.jsonl');
  let controller;
  let running;
  async function start() {
    controller = new AbortController();
    running = runGateway(
      store,
      [],
      () => now,
      () => model,
      controller.signal,
    );
    // Attach a rejection handler while waiting for the socket.
    void running.catch(() => {});
    for (
      let attempt = 0;
      attempt < 100 && !existsSync(localSocket(ws));
      attempt++
    )
      await sleep(20);
    assert.equal(existsSync(localSocket(ws)), true);
  }
  async function stop() {
    controller?.abort();
    await running;
  }
  t.after(stop);
  await start();
  const connection = await connectLocal(ws);
  try {
    const call = (id, name, args) =>
      connection.turn(
        `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
        JSON.stringify({ call: { name, arguments: args } }),
      );
    const replyJson = (turn) => {
      const suffix = turn.receipt ? `\n\n${turn.receipt}` : '';
      assert.ok(turn.text.endsWith(suffix));
      return JSON.parse(turn.text.slice(0, turn.text.length - suffix.length));
    };
    const body = JSON.stringify({
      call: { name: 'whats_left', arguments: {} },
    });
    const tooFast = await call(1, 'schedule_action', {
      title: 'Check tasks',
      body,
      kind: 'every',
      seconds: 30,
    });
    assert.match(tooFast.text, /at least five minutes/);
    const scheduled = await call(2, 'schedule_action', {
      title: 'Check tasks',
      body,
      kind: 'every',
      seconds: 3600,
    });
    const row = replyJson(scheduled);
    assert.equal(scheduled.receipt, 'Saved.');
    assert.deepEqual(row.scheduled_action, model);
    assert.equal(row.next_due_at, new Date(now + 3_600_000).toISOString());
    const reminder = await call(3, 'reminder_create', {
      title: 'Stretch',
      body: 'Take a short break.',
      kind: 'every',
      seconds: 3600,
    });
    assert.equal(replyJson(reminder).scheduled_action, undefined);
    assert.equal(reminder.receipt, 'Saved.');
    for (const [id, action, status] of [
      [4, 'pause', 'paused'],
      [6, 'cancel', 'cancelled'],
    ]) {
      const pending = replyJson(
        await call(id, 'schedule_action', {
          title: `Should never run: ${action}`,
          body,
          kind: 'at',
          at: row.next_due_at,
        }),
      );
      const changed = await call(id + 1, 'reminder_change', {
        id: pending.id,
        action,
      });
      assert.equal(replyJson(changed).status, status);
      assert.equal(changed.receipt, 'Updated.');
    }
    const forbidden = await call(8, 'schedule_action', {
      title: 'Attempt to save a task',
      body: JSON.stringify({
        call: {
          name: 'memory_save',
          arguments: {
            category: 'tasks',
            title: 'FORBIDDEN_WRITE_CANARY',
            body: 'Must never be created.',
          },
        },
      }),
      kind: 'at',
      at: row.next_due_at,
    });
    assert.deepEqual(replyJson(forbidden).scheduled_action, model);
  } finally {
    connection.close();
    await stop();
  }
  await store.create({
    category: 'tasks',
    title: 'AFTER_SCHEDULING_CANARY',
    body: 'Fresh task.',
    source: 'owner:cli',
  });
  now += 3_600_000;
  await start();
  let messages = '';
  for (let attempt = 0; attempt < 100; attempt++) {
    if (existsSync(outbox)) messages = readFileSync(outbox, 'utf8');
    if (messages.split('\n').filter(Boolean).length >= 3) break;
    await sleep(25);
  }
  await stop();
  const rows = messages.trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(({ title }) => title).sort(), [
    'Scheduled action: Attempt to save a task',
    'Scheduled action: Check tasks',
    'Stretch',
  ]);
  assert.match(
    rows.find(
      ({ title }) => title === 'Scheduled action: Attempt to save a task',
    ).body,
    /Tool memory_save is not available/,
  );
  assert.equal(
    store.list('tasks').some(({ title }) => title === 'FORBIDDEN_WRITE_CANARY'),
    false,
  );
  const result = rows.find(
    ({ title }) => title === 'Scheduled action: Check tasks',
  );
  assert.match(result.body, /AFTER_SCHEDULING_CANARY/);
  assert.doesNotMatch(result.body, /OTHER_IDENTITY_CANARY/);
  assert.equal(
    rows.find(({ title }) => title === 'Stretch').body,
    'Take a short break.',
  );
  await start();
  await stop();
  assert.equal(readFileSync(outbox, 'utf8'), messages);
});

test('background delegation and contact follow-ups use the authorized chat delivery route', async (t) => {
  const root = workspace(t);
  const now = Date.UTC(2026, 10, 21, 9);
  const ws = new Workspace(root, 'alpha');
  const store = new MemoryStore(ws);
  const stop = new AbortController();
  const running = runGateway(
    store,
    [],
    () => now,
    () => ({ provider: 'scripted', modelId: 'fixture' }),
    stop.signal,
  );
  t.after(async () => {
    stop.abort();
    await running;
  });
  for (let i = 0; i < 100 && !existsSync(localSocket(ws)); i++) await sleep(20);
  const connection = await connectLocal(ws);
  t.after(() => connection.close());
  const messages = [];
  connection.onReminder((event) => messages.push(event));
  let n = 0;
  const request = (name, args) =>
    connection.turn(
      `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
      JSON.stringify({ call: { name, arguments: args } }),
    );
  const replyJson = (turn) => {
    const suffix = turn.receipt ? `\n\n${turn.receipt}` : '';
    assert.ok(turn.text.endsWith(suffix));
    return JSON.parse(turn.text.slice(0, turn.text.length - suffix.length));
  };
  for (const tool of ['person_profile', 'subagent']) {
    const reply = await request('tool_search', { query: tool, limit: 1 });
    assert.match(reply.text, new RegExp(tool));
  }
  const created = await request('person_profile', {
    action: 'create',
    name: 'Linden lead',
    notes: 'Synthetic contact.',
  });
  assert.equal(created.receipt, 'Saved.');
  const person = replyJson(created);
  const followUp = await request('person_profile', {
    action: 'follow_up',
    id: person.id,
    kind: 'at',
    at: new Date(now).toISOString(),
    summary: 'Ask about agenda bullets.',
  });
  assert.equal(followUp.receipt, 'Saved.');
  const scheduled = replyJson(followUp);
  assert.equal(scheduled.person_id, person.id);
  const delegated = replyJson(
    await request('subagent', {
      background: true,
      task: JSON.stringify({ call: { name: 'whats_left', arguments: {} } }),
    }),
  );
  assert.equal(delegated.delegated, true);
  for (let i = 0; i < 100 && messages.length < 2; i++) await sleep(20);
  assert.equal(messages.length, 2);
  assert.equal(
    messages.find((e) => e.title === 'Follow up: Linden lead')?.body,
    'Ask about agenda bullets.',
  );
  assert.match(
    messages.find((e) => e.title === 'Delegated task')?.body ?? '',
    /Tool whats_left is not available/,
  );
  connection.close();
  stop.abort();
  await running;
  const receipts = JSON.parse(run(root, ['reminder', 'receipts']).stdout);
  assert.deepEqual(
    receipts.map((r) => r.status),
    ['delivered', 'delivered'],
  );
  assert.equal(sessions(root).length, 1);
});

test('sandboxed Bash stages reads and requires owner approval only for destructive file effects', async (t) => {
  if (!existsSync('/usr/bin/bwrap') || !existsSync('/usr/bin/prlimit')) {
    t.skip('Bubblewrap and prlimit are required to exercise the Linux sandbox');
    return;
  }
  const root = workspace(t);
  const ws = new Workspace(root, 'alpha');
  const input = join(ws.identityRoot, 'input.txt');
  const result = join(ws.identityRoot, 'result.txt');
  writeFileSync(input, 'hello from the staged file');
  writeFileSync(join(ws.identityRoot, 'USER.md'), 'PROTECTED_PROFILE_CANARY');
  const listener = createServer((socket) => socket.end('HOST_NETWORK_CANARY'));
  await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  t.after(() => listener.close());
  await gateway(t, root);
  const connection = await connectLocal(ws);
  t.after(() => connection.close());
  let index = 0;
  const call = async (name, args) =>
    (
      await connection.turn(
        `00000000-0000-4000-8000-${String(++index).padStart(12, '0')}`,
        JSON.stringify({ call: { name, arguments: args } }),
      )
    ).text;
  // Phase A offers bash in the first request; another file tool still needs discovery.
  assert.match(
    await call('tool_search', { query: 'list_dir', limit: 1 }),
    /list_dir/,
  );
  const bash = (args) => call('bash', args);
  const denied = await bash({
    command: 'cat /inputs/USER.md',
    inputs: ['USER.md'],
  });
  assert.match(denied, /outside the allowed workspace files/);
  assert.doesNotMatch(denied, /PROTECTED_PROFILE_CANARY/);
  const made = await bash({
    command: `set -e; test ! -e /etc/passwd; test ! -e /home; test ! -e /usr/local; if (echo hello >/dev/tcp/127.0.0.1/${listener.address().port}) 2>/dev/null; then exit 77; fi; cat /inputs/input.txt > /result`,
    inputs: ['input.txt'],
    effect: { operation: 'create', path: 'result.txt' },
  });
  assert.ok(existsSync(result), made);
  assert.equal(readFileSync(result, 'utf8'), 'hello from the staged file');

  const replace = {
    command: 'printf changed > /result',
    effect: { operation: 'replace', path: 'result.txt' },
  };
  assert.match(await bash(replace), /Owner approval required/);
  assert.equal(readFileSync(result, 'utf8'), 'hello from the staged file');
  const issue = (operation, prior, next) => {
    const approved = run(root, [
      'approve',
      'shell-effect',
      operation,
      'result.txt',
      sha(prior),
      next ? sha(next) : '-',
    ]);
    assert.equal(approved.status, 0, approved.stderr);
    return JSON.parse(approved.stdout).id;
  };
  replace.effect.approval = issue(
    'replace',
    'hello from the staged file',
    'changed',
  );
  const wrong = await bash({
    ...replace,
    command: 'printf unexpected > /result',
  });
  assert.match(wrong, /approval does not match/);
  assert.equal(readFileSync(result, 'utf8'), 'hello from the staged file');
  await bash(replace);
  assert.equal(readFileSync(result, 'utf8'), 'changed');
  writeFileSync(result, 'hello from the staged file');
  assert.match(await bash(replace), /already used/);
  const remove = {
    command: 'true',
    effect: { operation: 'delete', path: 'result.txt' },
  };
  assert.match(await bash(remove), /Owner approval required/);
  assert.equal(readFileSync(result, 'utf8'), 'hello from the staged file');
  remove.effect.approval = issue('delete', 'hello from the staged file');
  await bash(remove);
  assert.equal(existsSync(result), false);
});

test('settings preserve overrides and resumed models while the gateway keeps running', async (t) => {
  const root = workspace(t);
  writeFileSync(
    join(root, 'models.json'),
    JSON.stringify({
      providers: {
        desk: {
          api: 'openai-completions',
          baseUrl: 'http://127.0.0.1:1/v1',
          apiKey: 'local',
          models: [{ id: 'first' }, { id: 'second' }],
        },
      },
    }),
  );
  assert.equal(
    run(root, ['model', 'add', 'first', 'desk', 'first', '--default']).status,
    0,
  );
  assert.equal(
    run(root, ['model', 'add', 'second', 'desk', 'second']).status,
    0,
  );
  assert.equal(run(root, ['users', 'add', 'beta']).status, 0);
  const running = await gateway(t, root);
  const ws = new Workspace(root, 'alpha');
  const client = await connectLocal(ws);
  t.after(() => client.close());
  const original = await client.command('new', []);
  assert.match(original.text, /scripted\/fixture/);
  const changed = run(root, ['settings'], {
    input: 'chat\nworkspace\nsecond\n',
  });
  assert.equal(changed.status, 0, changed.stderr);
  assert.equal(ws.config().defaultModel, 'second');
  assert.deepEqual(ws.config().policy.model, {
    provider: 'scripted',
    modelId: 'fixture',
  });
  assert.match(changed.stderr, /\[identity\]/);
  assert.match(changed.stderr, /scripted fixture/);
  const follow = run(root, ['settings'], { input: 'chat\ninherit\n' });
  assert.equal(follow.status, 0, follow.stderr);
  const saved = await client.command('status', []);
  assert.equal(saved.value.session, original.session);
  assert.deepEqual(saved.value.model, {
    provider: 'scripted',
    modelId: 'fixture',
  });
  const fresh = await client.command('new', []);
  assert.match(fresh.text, /desk\/second/);
  assert.notEqual(fresh.session, original.session);
  const cancelled = run(root, ['settings'], { input: 'chat\n0\n' });
  assert.equal(cancelled.status, 1);
  assert.equal(ws.config().defaultModel, 'second');
  assert.equal(running.child.exitCode, null);
  assert.equal(run(root, ['settings'], { identity: 'beta' }).status, 1);
  assert.equal(
    run(root, ['config', 'set', 'background.sleep', 'first']).status,
    0,
  );
  const status = JSON.parse(run(root, ['status', '--json']).stdout);
  assert.match(status.background, /sleep: desk\/first \(local\)/);
  const retired = run(root, [
    'config',
    'set',
    'background.extraction',
    'first',
  ]);
  assert.equal(retired.status, 1);
  assert.match(retired.stderr, /unknown background job/);
  assert.equal(run(root, ['gateway', 'stop']).status, 0);
  const after = JSON.parse(run(root, ['config', 'show', '--json']).stdout);
  assert.deepEqual(after.background, { sleep: 'first' });
});

test('settings add a second local connection without overwriting the first or changing the chat default', async (t) => {
  const root = workspace(t);
  const config = JSON.parse(readFileSync(join(root, 'workspace.json'), 'utf8'));
  delete config.identities.alpha.model;
  config.models = { chat: { provider: 'openai', modelId: 'gpt-4.1-mini' } };
  config.defaultModel = 'chat';
  config.identities.alpha.hosted = {
    enabled: true,
    models: ['openai/gpt-4.1-mini'],
  };
  writeFileSync(join(root, 'workspace.json'), JSON.stringify(config));
  const existing = {
    api: 'openai-completions',
    baseUrl: 'http://127.0.0.1:1/v1',
    apiKey: 'local',
    models: [{ id: 'old' }],
  };
  writeFileSync(
    join(root, 'models.json'),
    JSON.stringify({ providers: { old: existing } }),
  );
  const server = createHttpServer((_request, response) =>
    response.end(JSON.stringify({ data: [{ id: 'memory-model' }] })),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const running = await gateway(t, root);
  const child = spawn(
    process.execPath,
    [cli, '--workspace', root, '--identity', 'alpha', 'settings'],
    { env },
  );
  let stdout = '',
    stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  child.stdin.end(
    `connection\nlocal\n--add\nhttp://127.0.0.1:${server.address().port}/v1\n1\n1\n`,
  );
  assert.equal((await once(child, 'close'))[0], 0, stderr);
  const providers = JSON.parse(
    readFileSync(join(root, 'models.json'), 'utf8'),
  ).providers;
  assert.deepEqual(providers.old, existing);
  assert.equal(providers.local.models[0].id, 'memory-model');
  assert.equal(new Workspace(root, 'alpha').config().defaultModel, 'chat');
  const jobs = run(root, ['settings'], {
    input: 'memory\nchat\n1\n',
  });
  assert.equal(jobs.status, 0, jobs.stderr);
  const configured = new Workspace(root, 'alpha').config();
  assert.deepEqual(configured.policy.background, { sleep: 'chat' });
  assert.match(
    jobs.stderr,
    /Sleep would send combined settled chat, tool failures and relevant notes/,
  );
  assert.match(jobs.stderr, /openai\/gpt-4.1-mini/);
  assert.equal(running.child.exitCode, null);
});

test('Telegram authentication outage leaves real local chat and due reminders available', async (t) => {
  const root = workspace(t);
  writeFileSync(
    join(root, 'gateway.json'),
    JSON.stringify({
      telegram: { botId: '900' },
      bindings: [
        {
          channel: 'telegram',
          account: '900',
          sender: '123',
          chat: '123',
          identity: 'alpha',
        },
      ],
    }),
  );
  const preload = join(root, 'telegram-outage.mjs');
  writeFileSync(
    preload,
    `globalThis.fetch = async () => { throw new Error('Synthetic Telegram outage'); };`,
  );
  await gateway(t, root, {
    NODE_OPTIONS: `--import=${preload}`,
    HERMITCRAB_TELEGRAM_TOKEN: '900:' + 'x'.repeat(32),
  });
  const ws = new Workspace(root, 'alpha');
  const connection = await connectLocal(ws);
  t.after(() => connection.close());
  const status = await connection.command('gateway-status', []);
  assert.equal(status.transports.length, 1);
  assert.equal(status.transports[0].channel, 'telegram');
  assert.equal(status.transports[0].state, 'unavailable');
  assert.match(status.transports[0].detail, /Telegram unavailable/);
  const chat = run(root, ['chat'], {
    input: 'Local chat during Telegram outage\n',
  });
  assert.equal(chat.status, 0, chat.stderr);
  assert.match(chat.stdout, /No fixture action requested/);
  let reminder;
  connection.onReminder((e) => {
    reminder = e;
  });
  const fixed = Date.parse('2026-01-01T00:00:00Z');
  const { Reminders } = await import('../dist/reminders.js');
  const { localRoute } = await import('../dist/channel.js');
  new Reminders(ws, () => fixed).create({
    title: 'Outage reminder',
    body: 'LOCAL_OUTAGE_CANARY',
    kind: 'at',
    at: new Date(fixed + 1000).toISOString(),
    source: 'owner:fixture',
    destination: localRoute(ws),
  });
  await connection.turn(
    '51111111-1111-4111-8111-111111111111',
    'Deliver due local work',
  );
  const deadline = Date.now() + 5000;
  while (!reminder && Date.now() < deadline) await sleep(25);
  assert.equal(reminder?.body, 'LOCAL_OUTAGE_CANARY');
});

test('terminal review uses /review numeric grammar for replace, keep both, dismiss and cancellation', async (t) => {
  const root = workspace(t);
  const ws = new Workspace(root, 'alpha');
  const store = new MemoryStore(ws);
  const original = await reviewFixture(store);
  await gateway(t, root);
  const terminal = spawnSync(
    'python3',
    [pty, process.execPath, cli, root, 'alpha', '/review'],
    { encoding: 'utf8', timeout: 30000, env },
  );
  assert.equal(terminal.status, 0, terminal.stderr);
  assert.match(terminal.stdout, /cocoa/);
  assert.match(terminal.stdout, /\/review 1 1 — Replace it/);
  assert.match(terminal.stdout, /\/review 1 2 — Keep both/);
  assert.match(terminal.stdout, /\/review 1 3 — Dismiss/);
  assert.match(terminal.stdout, /\/cancel — Cancel/);
  const client = await connectLocal(ws);
  t.after(() => client.close());
  const { session } = await client.command('new', []);
  let n = 0;
  const ask = async (text) =>
    (
      await client.turn(
        '20202020-2020-4020-8020-' + String(++n).padStart(12, '0'),
        text,
        { ref: session },
        () => {},
      )
    ).text;
  assert.match(await ask('/review'), /coffee/);
  assert.match(await ask('/review 1 1'), /Replaced/);
  assert.match(store.show(original.id).body, /cocoa/);
  assert.match(await ask('/review'), /No pending/);
  await store.undo(original.id);
  assert.match(store.show(original.id).body, /coffee/);

  const prose = await ask('Review my memories');
  assert.doesNotMatch(prose, /coffee|cocoa/);
  assert.match(await ask('Replace it'), /No fixture action/);
  assert.match(store.show(original.id).body, /coffee/);

  await reviewFixture(store, {
    title: 'Lunch drink',
    originalBody: 'I drink water with lunch.',
    proposalBody: 'I drink juice with lunch.',
    source: 'owner:lunch',
  });
  assert.match(await ask('/review'), /juice/);
  assert.match(await ask('/review 2 2'), /first number/i);
  assert.match(await ask('/review 1 1'), /Send \/review first/);
  assert.match(await ask('/review replace'), /Send \/review/);
  assert.match(await ask('/review'), /juice/);
  assert.match(await ask('1'), /No fixture action/);
  assert.match(await ask('/review 1 1'), /Send \/review first/);
  assert.match(await ask('/review'), /juice/);
  assert.match(await ask('/cancel'), /cancelled/);
  assert.match(await ask('/review 1 1'), /Send \/review first/);
  assert.match(await ask('/review'), /juice/);
  await ask('Intervening message.');
  assert.match(await ask('/review 1 1'), /Send \/review first/);
  assert.match(await ask('/review'), /juice/);
  assert.match(await ask('/review 1 2'), /Kept both/);
  assert.match(await ask('/review'), /No pending/);
  assert.equal(store.recall('juice').length, 1);

  const dinner = await reviewFixture(store, {
    title: 'Dinner drink',
    originalBody: 'I drink tea with dinner.',
    proposalBody: 'I drink broth with dinner.',
    source: 'owner:dinner',
  });
  assert.match(await ask('/review'), /broth/);
  assert.match(await ask('/review 1 3'), /Dismissed/);
  assert.match(await ask('/review'), /No pending/);
  assert.match(store.show(dinner.id).body, /tea/);
  assert.equal(store.recall('broth').length, 0);

  const ambiguous = await reviewFixture(store, {
    title: 'Ambiguous drink',
    originalBody: 'I drink juice in the morning.',
    proposalBody: 'I drink water in the morning.',
    source: 'owner:ambiguous',
    ambiguous: true,
  });
  const ambiguousPreview = await ask('/review');
  assert.match(ambiguousPreview, /water/);
  assert.doesNotMatch(ambiguousPreview, /\/review 1 1/);
  assert.match(ambiguousPreview, /\/review 1 2 — Keep both/);
  assert.match(await ask('/review 1 1'), /can’t identify one matching record/);
  assert.match(store.show(ambiguous.id).body, /juice/);
  assert.match(await ask('/review'), /water/);
  assert.match(await ask('/review 1 3'), /Dismissed/);
  assert.match(await ask('/review'), /No pending/);
});

test('terminal chat task links use host preview and confirm for cancel effect', async (t) => {
  const root = workspace(t);
  const ws = new Workspace(root, 'alpha');
  const store = new MemoryStore(ws);
  const task = await store.create({
    category: 'tasks',
    title: 'Call the vet',
    body: 'Call the vet.',
    source: 'owner:fixture',
  });
  const other = await store.create({
    category: 'tasks',
    title: 'Buy food',
    body: 'Buy food.',
    source: 'owner:fixture',
  });
  await gateway(t, root);
  const client = await connectLocal(ws);
  t.after(() => client.close());
  const { session } = await client.command('new', []);
  let n = 0;
  const ask = async (text) => {
    const events = [];
    const reply = await client.turn(
      '30303030-3030-4030-8030-' + String(++n).padStart(12, '0'),
      text,
      { ref: session },
      (event) => events.push(event),
    );
    return {
      text: reply.text,
      preview: events
        .filter(({ type }) => type === 'guidance-warning')
        .map(({ text }) => text)
        .join('\n'),
    };
  };
  const proposal = (target, title) =>
    JSON.stringify({
      call: {
        name: 'reminder_create',
        arguments: {
          title,
          body: 'Call the vet reminder.',
          kind: 'every',
          seconds: 3600,
          task_to_close: target.id,
        },
      },
    });
  const first = await ask(proposal(task, 'Call the vet reminder'));
  assert.match(first.preview, /Task link confirmation required/);
  assert.ok(first.preview.includes('Call the vet'));
  assert.ok(first.preview.includes(task.id));
  assert.match(first.preview, /Destination: this chat \([a-f0-9]{64}\)/);
  assert.match(first.preview, /Schedule: every 3600 seconds/);
  assert.match(first.preview, /cancel task "Call the vet"/);
  assert.match(first.preview, /when the reminder is cancelled/);
  assert.match(first.preview, /The task already exists/);
  assert.match(first.preview, /cancelling leaves the existing task unchanged/);
  const confirm = first.preview.match(/\/confirm [a-f0-9]+/u)[0];
  assert.match(first.preview, /\/cancel/);
  assert.equal(new Reminders(ws, Date.now).list().length, 0);
  assert.equal(store.show(task.id).status, 'open');

  await ask(
    `Link task ${task.id} to this reminder and cancel the task with it.`,
  );
  assert.equal(new Reminders(ws, Date.now).list().length, 0);
  const cancelled = await ask('/cancel');
  assert.match(cancelled.text, /cancelled/);
  assert.match(cancelled.text, /existing task was not changed/);
  assert.match((await ask(confirm)).text, /No matching confirmation/);
  assert.equal(store.show(task.id).status, 'open');

  const second = await ask(proposal(task, 'Call the vet reminder'));
  const confirmed = second.preview.match(/\/confirm [a-f0-9]+/u)[0];
  const created = await ask(confirmed);
  assert.match(created.text, /Created reminder [a-f0-9-]+/);
  const createdId = /Created reminder ([a-f0-9-]+)/u.exec(created.text)?.[1];
  assert.ok(createdId);
  const raw = readdirSync(join(ws.identityRoot, 'reminders'))
    .filter((file) => file.endsWith('.md'))
    .map((file) =>
      readFileSync(join(ws.identityRoot, 'reminders', file), 'utf8'),
    )
    .join('\n');
  assert.match(raw, new RegExp(`task_to_close: ${task.id}`));
  assert.equal(store.show(task.id).status, 'open');
  const reminders = new Reminders(ws, Date.now);
  await reminders.change(createdId, 'cancel');
  assert.equal(store.show(task.id).status, 'cancelled');
  assert.equal(store.show(other.id).status, 'open');

  const changed = await store.create({
    category: 'tasks',
    title: 'Changed close task',
    body: 'Original close text.',
    source: 'owner:fixture',
  });
  const changedProposal = await ask(
    proposal(changed, 'Changed close reminder'),
  );
  const changedConfirm =
    changedProposal.preview.match(/\/confirm [a-f0-9]+/u)[0];
  await store.correct(changed.id, changed.revision, 'Changed close text.');
  assert.match((await ask(changedConfirm)).text, /That task changed/);
  assert.equal(
    new Reminders(ws, Date.now)
      .list()
      .filter((row) => row.title === 'Changed close reminder').length,
    0,
  );
  assert.equal(store.show(changed.id).status, 'open');

  const localComplete = await ask(
    JSON.stringify({
      call: {
        name: 'reminder_create',
        arguments: {
          title: 'Local completion',
          body: 'Local completion body.',
          kind: 'at',
          at: new Date(Date.now() + 3_600_000).toISOString(),
          task_to_complete: other.id,
        },
      },
    }),
  );
  assert.doesNotMatch(
    localComplete.text,
    /pending_confirmation|Created reminder/,
  );
  assert.equal(
    new Reminders(ws, Date.now)
      .list()
      .filter((row) => row.title === 'Local completion').length,
    0,
  );
  assert.equal(store.show(other.id).status, 'open');
});
