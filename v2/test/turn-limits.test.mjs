import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { createRegistry, Harness } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { main } from '../dist/cli.js';
import { MemoryStore } from '../dist/memory/store.js';
import { openRuntime, prefixFor } from '../dist/pi/runtime.js';
import { allow } from '../dist/policy.js';
import { Workspace } from '../dist/workspace.js';

const model = { provider: 'scripted', modelId: 'fixture' };
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-turns-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const out = t.mock.method(console, 'log', () => {});
  const err = t.mock.method(console, 'error', () => {});
  const cli = async (args, slug = 'alpha') => {
    out.mock.resetCalls();
    err.mock.resetCalls();
    const code = await main([
      '--workspace',
      root,
      '--identity',
      slug,
      ...args,
      '--json',
    ]);
    return {
      code,
      lines: out.mock.calls.map((call) => JSON.parse(call.arguments[0])),
      error: err.mock.calls.flatMap((call) => call.arguments).join('\n'),
    };
  };
  assert.equal((await cli(['init', '--empty'])).code, 0);
  const config = join(root, 'workspace.json');
  const value = json(config);
  value.identities.alpha.model = model;
  value.identities.beta = {
    active: true,
    hosted: { enabled: false, models: [] },
  };
  mkdirSync(join(root, 'identities', 'beta'));
  writeFileSync(config, JSON.stringify(value, null, 2) + '\n');
  return { root, config, cli };
}

async function withHarness(ws, action) {
  const storage = await openNodeSqliteStorage(ws.database, {
    prefix: prefixFor(ws.identity),
  });
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry() },
    ctx,
  );
  try {
    return await action(harness);
  } finally {
    await harness.close(ctx);
    await storage.close(ctx);
  }
}

const createConversation = (ws, maxTurns) =>
  withHarness(ws, async (harness) => {
    const conversation = await harness.createConversation(
      { ownership: { kind: 'ownerless' }, agent: { model, maxTurns } },
      ctx,
    );
    return conversation.id;
  });

const agentTurns = (ws, id) =>
  withHarness(ws, async (harness) => {
    const conversation = await harness.conversation(id, ctx);
    assert.ok(conversation);
    return (await conversation.agent(ctx)).maxTurns;
  });

const rounds = (count, write) =>
  JSON.stringify({ rounds: count, ...(write ? { write } : {}) });

const text = (turn) =>
  (turn.answer ?? [])
    .flatMap((message) =>
      message.role === 'assistant'
        ? message.content.flatMap((part) =>
            part.type === 'text' ? [part.text] : [],
          )
        : [],
    )
    .join('\n');

async function ask(
  store,
  prompt,
  { conversation, maintenance, channel, ref = model } = {},
) {
  const runtime = await openRuntime(
    store,
    ref,
    () => Date.now(),
    maintenance,
    channel,
  );
  try {
    return await runtime.turn(
      { request: randomUUID(), prompt },
      undefined,
      conversation,
      conversation !== undefined,
    );
  } finally {
    await runtime.close();
  }
}

test('config show resolves the default interactive ceiling and only the owner can change it', async (t) => {
  const f = await fixture(t);
  const show = async (slug) =>
    (await f.cli(['config', 'show', '--json'], slug)).lines[0];

  assert.equal((await show()).interactiveMaxTurns, 20);
  assert.equal(json(f.config).interactiveMaxTurns, undefined);

  const raised = await f.cli(['config', 'set', 'interactive-max-turns', '50']);
  assert.equal(raised.code, 0, raised.error);
  assert.deepEqual(raised.lines[0], { interactiveMaxTurns: 50 });
  assert.equal(json(f.config).interactiveMaxTurns, 50);
  assert.equal((await show()).interactiveMaxTurns, 50);

  const cleared = await f.cli([
    'config',
    'set',
    'interactive-max-turns',
    '--clear',
  ]);
  assert.equal(cleared.code, 0, cleared.error);
  assert.deepEqual(cleared.lines[0], { interactiveMaxTurns: 20 });
  assert.equal(json(f.config).interactiveMaxTurns, undefined);
  assert.equal((await show()).interactiveMaxTurns, 20);

  const denied = await f.cli(
    ['config', 'set', 'interactive-max-turns', '30'],
    'beta',
  );
  assert.equal(denied.code, 1);
  assert.match(denied.error, /owner administration required/);
  assert.equal(json(f.config).interactiveMaxTurns, undefined);

  for (const [raw, error] of [
    ['0', /invalid interactiveMaxTurns/],
    ['-3', /invalid interactiveMaxTurns/],
    ['2.5', /invalid interactiveMaxTurns/],
    ['nope', /invalid interactiveMaxTurns/],
  ]) {
    const refused = await f.cli([
      'config',
      'set',
      'interactive-max-turns',
      raw,
    ]);
    assert.equal(refused.code, 1, raw);
    assert.match(refused.error, error);
    assert.equal(json(f.config).interactiveMaxTurns, undefined);
  }

  const edited = json(f.config);
  edited.interactiveMaxTurns = 0;
  writeFileSync(f.config, JSON.stringify(edited, null, 2) + '\n');
  const invalid = await f.cli(['config', 'show', '--json']);
  assert.equal(invalid.code, 1);
  assert.match(invalid.error, /invalid interactiveMaxTurns/);

  edited.interactiveMaxTurns = 1.5;
  writeFileSync(f.config, JSON.stringify(edited, null, 2) + '\n');
  assert.equal((await f.cli(['config', 'show', '--json'])).code, 1);
});

test('an omitted ceiling retunes a reopened conversation to 20 on its next request', async (t) => {
  const f = await fixture(t);
  const ws = new Workspace(f.root, 'alpha');
  const store = new MemoryStore(ws);
  const conversation = await createConversation(ws, 6);

  const result = await ask(store, rounds(10), { conversation });
  assert.equal(result.status, 'done', result.reason);
  assert.equal(await agentTurns(ws, conversation), 20);
});

test(
  'a raised ceiling finishes a long task with a verified file change and reply',
  { timeout: 60_000 },
  async (t) => {
    const f = await fixture(t);
    const ws = new Workspace(f.root, 'alpha');
    const store = new MemoryStore(ws);
    const raised = await f.cli([
      'config',
      'set',
      'interactive-max-turns',
      '40',
    ]);
    assert.equal(raised.code, 0, raised.error);

    const path = 'turn-limit-result.txt';
    const content = 'written after more than twenty sequential tool rounds';
    assert.equal(existsSync(join(ws.identityRoot, path)), false);

    const done = await ask(store, rounds(24, { path, content }));
    assert.equal(done.status, 'done', done.reason);
    assert.equal(readFileSync(join(ws.identityRoot, path), 'utf8'), content);
    assert.match(text(done), /wrote turn-limit-result\.txt/);
    assert.ok((await agentTurns(ws, 1)) >= 40);

    const cleared = await f.cli([
      'config',
      'set',
      'interactive-max-turns',
      '--clear',
    ]);
    assert.equal(cleared.code, 0, cleared.error);
    assert.deepEqual(cleared.lines[0], { interactiveMaxTurns: 20 });

    const limited = await ask(
      store,
      rounds(24, { path: 'never-written.txt', content: 'must not appear' }),
      { conversation: 1 },
    );
    assert.equal(limited.status, 'unanswered');
    assert.equal(limited.reason, 'turn_limit');
    assert.equal(existsSync(join(ws.identityRoot, 'never-written.txt')), false);
    assert.equal(await agentTurns(ws, 1), 20);
  },
);

test(
  'a low ceiling stops a non-progressing run at the limit',
  { timeout: 30_000 },
  async (t) => {
    const f = await fixture(t);
    const ws = new Workspace(f.root, 'alpha');
    const store = new MemoryStore(ws);
    const low = await f.cli(['config', 'set', 'interactive-max-turns', '2']);
    assert.equal(low.code, 0, low.error);

    const limited = await ask(
      store,
      rounds(3, { path: 'never.txt', content: 'x' }),
    );
    assert.equal(limited.status, 'unanswered');
    assert.equal(limited.reason, 'turn_limit');
    assert.equal(existsSync(join(ws.identityRoot, 'never.txt')), false);
    assert.equal(await agentTurns(ws, 1), 2);

    const high = await f.cli(['config', 'set', 'interactive-max-turns', '10']);
    assert.equal(high.code, 0, high.error);
    const done = await ask(
      store,
      rounds(3, { path: 'low-ceiling.txt', content: 'only when allowed' }),
      { conversation: 1 },
    );
    assert.equal(done.status, 'done', done.reason);
    assert.equal(
      readFileSync(join(ws.identityRoot, 'low-ceiling.txt'), 'utf8'),
      'only when allowed',
    );
  },
);

test(
  'cancellation still ends an admitted turn under a high ceiling',
  { timeout: 30_000 },
  async (t) => {
    const f = await fixture(t);
    const ws = new Workspace(f.root, 'alpha');
    const store = new MemoryStore(ws);
    const raised = await f.cli([
      'config',
      'set',
      'interactive-max-turns',
      '500',
    ]);
    assert.equal(raised.code, 0, raised.error);
    copyFileSync(
      new URL('./fixture/models.json', import.meta.url),
      join(f.root, 'models.json'),
    );
    const started = Promise.withResolvers();
    let aborted = false;
    const network = t.mock.method(
      globalThis,
      'fetch',
      async (_url, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener(
            'abort',
            () => {
              aborted = true;
              reject(signal.reason);
            },
            { once: true },
          );
          started.resolve();
        }),
    );
    const stop = new AbortController();
    const running = ask(store, 'Synthetic cancelled request.', {
      ref: { provider: 'ollama', modelId: 'lfm3:1.7b' },
      channel: {
        authorize: () => allow(ws, 'admin'),
        destination: 'local',
        signal: stop.signal,
      },
    });
    // Observe a rejection that lands between abort() and the await below.
    const cancelled = running;
    void cancelled.catch(() => {});
    await started.promise;
    stop.abort();
    const result = await cancelled;
    assert.equal(result.status, 'unanswered');
    assert.equal(result.reason, 'aborted');
    assert.equal(aborted, true);
    assert.equal(network.mock.callCount(), 1);
  },
);

test(
  'scheduled work keeps its own tool-round budget',
  { timeout: 30_000 },
  async (t) => {
    const f = await fixture(t);
    const ws = new Workspace(f.root, 'alpha');
    const store = new MemoryStore(ws);
    const raised = await f.cli([
      'config',
      'set',
      'interactive-max-turns',
      '40',
    ]);
    assert.equal(raised.code, 0, raised.error);
    const maintenance = {
      kind: 'scheduled',
      instructions: 'Perform the scheduled read-only check.',
      authorize: () => allow(ws, 'admin'),
      validateRequest: () => {},
      propose: () => ({ category: 'reflections', title: 'x', body: 'y' }),
    };

    const done = await ask(store, rounds(2), { maintenance });
    assert.equal(done.status, 'done', done.reason);

    const limited = await ask(store, rounds(5), { maintenance });
    assert.equal(limited.status, 'unanswered');
    assert.equal(limited.reason, 'turn_limit');
  },
);
