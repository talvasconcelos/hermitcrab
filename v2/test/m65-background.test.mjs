import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { Harness, createRegistry, UserEntry } from '@earendil-works/pi-durable';
import { BackgroundUnavailable, tickBackground } from '../dist/background.js';
import { FileCredentialStore } from '../dist/auth.js';
import { runGateway } from '../dist/channel.js';
import { Reminders, reminderReceipts } from '../dist/reminders.js';
import { MemoryStore } from '../dist/memory/store.js';
import { openRuntime, prefixFor } from '../dist/pi/runtime.js';
import { scriptedRef } from '../dist/pi/scripted.js';
import { Refusal, sha, Workspace } from '../dist/workspace.js';

const now = Date.parse('2026-11-20T12:00:00Z');
const clock = () => now;
const model = () => scriptedRef;
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-m65-bg-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('./fixture', import.meta.url), root, { recursive: true });
  const file = join(root, 'workspace.json');
  const config = JSON.parse(readFileSync(file));
  config.identities.alpha.background = { extraction: true };
  writeFileSync(file, JSON.stringify(config));
  const ws = new Workspace(root, 'alpha');
  return new MemoryStore(ws);
}
function batch(store, refs, index) {
  const key = sha(`old-${index}`);
  return {
    key,
    workspace: store.ws.binding.workspace,
    identity: 'alpha',
    kind: 'extraction',
    refs,
    input: sha('old input'),
    suppression: sha('old suppression'),
    model: scriptedRef,
    state: 'done',
  };
}
function ledger(store, rows) {
  const dir = join(store.ws.state, 'extraction');
  mkdirSync(dir, { recursive: true });
  for (const row of rows)
    writeFileSync(
      join(dir, sha(row.key) + '.json'),
      JSON.stringify(row) + '\n',
    );
  return dir;
}

test('one normalized claim from a source stays one record while distinct claims stay separate', async (t) => {
  const store = fixture(t);
  const source = 'pi:fixture:alpha:conversation:entry';
  const before = store.list('facts').length;
  const tea = await store.create({
    category: 'facts',
    title: 'Morning tea',
    body: 'I prefer Ceylon tea in the morning.',
    source,
  });
  assert.equal('id' in tea, true, JSON.stringify(tea));
  assert.equal(
    store.findSourceRecord(
      'facts',
      source,
      'i  prefer ceylon tea in the morning.',
    ),
    tea.id,
  );
  assert.equal(store.list('facts').length, before + 1);
  assert.equal(
    store.findSourceRecord(
      'facts',
      source,
      'I prefer Assam tea in the morning.',
    ),
    undefined,
  );
  assert.equal(
    store.findSourceRecord(
      'facts',
      'pi:fixture:alpha:conversation:other',
      'I prefer Ceylon tea in the morning.',
    ),
    undefined,
  );
  await store.create({
    category: 'facts',
    title: 'Evening walk',
    body: 'I walk the dog after dinner.',
    source,
  });
  assert.equal(store.list('facts').length, before + 2);
});

test('more than 8192 consumed submissions progress across bounded restartable scans', async (t) => {
  const store = fixture(t);
  let runtime = await openRuntime(store, scriptedRef, clock);
  await runtime.turn({ request: 'seed', prompt: 'Old chatter.' });
  await runtime.close();
  const storage = await openNodeSqliteStorage(store.ws.database, {
    prefix: prefixFor('alpha'),
  });
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry(), now: clock },
    ctx,
  );
  const conv = await harness.conversation(1, ctx);
  const refs = [];
  const answer = (
    await conv.entries({ order: 'descending' }, 1, undefined, ctx)
  ).items[0].id;
  // Public Pi fixture API creates settled history without 8193 model generations.
  await conv.commit(async (tx) => {
    for (let i = 0; i < 8193; i++) {
      const entry = await tx.appendEntry(UserEntry, conv.id, {
        model: [{ role: 'user', content: `Old input ${i}` }],
      });
      await tx.createSubmission({
        conversationId: conv.id,
        type: 'input',
        status: 'done',
        entry: entry.id,
        answer,
      });
      refs.push(
        `pi:${store.ws.binding.workspace}:alpha:${conv.id}:${entry.id}`,
      );
    }
  }, ctx);
  await harness.close(ctx);
  const rows = [];
  for (let i = 0; i < refs.length; i += 12)
    rows.push(batch(store, refs.slice(i, i + 12), i));
  ledger(store, rows);
  runtime = await openRuntime(store, scriptedRef, clock);
  const fresh = await runtime.turn({
    request: 'fresh',
    prompt: 'A new settled input.',
  });
  await runtime.close();
  runtime = await openRuntime(store, undefined, clock);
  const freshInput = await runtime.harness.commit(
    (tx) => tx.submissionByRequest(conv.id, 'fresh'),
    ctx,
  );
  await runtime.close();
  let sawFresh = false;
  for (let tick = 0; tick < 110; tick++) {
    // Recreate the app objects so progress cannot depend on process-local caches.
    const result = await tickBackground(
      new MemoryStore(new Workspace(store.ws.root, 'alpha')),
      clock,
      model,
    );
    assert.ok(
      ['draining', 'empty', 'done'].includes(result.extraction),
      JSON.stringify(result),
    );
    const scan = join(store.ws.state, 'extraction', 'scan.json');
    if (tick === 0) assert.equal(result.extraction, 'draining');
    if (tick > 8)
      assert.ok(
        existsSync(scan) && readFileSync(scan).length > 0,
        `scan cursor not persisted by tick ${tick}`,
      );
    if (result.extraction === 'done' && tick > 8) {
      sawFresh = true;
      break;
    }
  }
  assert.ok(sawFresh, `did not reach submission ${fresh.submission}`);
  const dir = join(store.ws.state, 'extraction');
  const completed = readdirSync(dir)
    .filter((name) => /^[a-f0-9]{64}\.json$/.test(name))
    .map((name) => JSON.parse(readFileSync(join(dir, name))));
  assert.ok(
    completed.some(
      (row) =>
        row.state === 'done' &&
        row.refs.includes(
          `pi:${store.ws.binding.workspace}:alpha:1:${freshInput.entry}`,
        ),
    ),
  );
});

test('interrupted legacy migration converges and a full pre-upgrade copy restores replay evidence', async (t) => {
  const store = fixture(t);
  const ref = `pi:${store.ws.binding.workspace}:alpha:1:99`;
  const row = batch(store, [ref], 1);
  const dir = ledger(store, [row]);
  const backup = mkdtempSync(join(tmpdir(), 'hc-m65-backup-'));
  t.after(() => rmSync(backup, { recursive: true, force: true }));
  cpSync(store.ws.root, backup, { recursive: true });
  // Crash state: marker and historical evidence published, old active batch still present.
  mkdirSync(join(dir, 'consumed'));
  mkdirSync(join(dir, 'history'));
  const marker =
    JSON.stringify({
      workspace: store.ws.binding.workspace,
      identity: 'alpha',
      key: ref,
    }) + '\n';
  writeFileSync(join(dir, 'consumed', sha(ref) + '.json'), marker);
  writeFileSync(
    join(dir, 'history', sha(row.key) + '.json'),
    JSON.stringify(row) + '\n',
  );
  assert.equal((await tickBackground(store, clock, model)).extraction, 'empty');
  assert.equal(
    readdirSync(dir).filter((name) => /^[a-f0-9]{64}\.json$/.test(name)).length,
    0,
  );
  assert.equal(
    readFileSync(join(dir, 'consumed', sha(ref) + '.json'), 'utf8'),
    marker,
  );
  const restored = new MemoryStore(new Workspace(backup, 'alpha'));
  assert.equal(
    (await tickBackground(restored, clock, model)).extraction,
    'empty',
  );
  assert.equal(
    readFileSync(
      join(restored.ws.state, 'extraction', 'consumed', sha(ref) + '.json'),
      'utf8',
    ),
    marker,
  );
});

test('a legacy ledger beyond 8192 batches drains instead of becoming a lifetime limit', async (t) => {
  const store = fixture(t);
  const rows = Array.from({ length: 8193 }, (_, i) =>
    batch(store, [`pi:${store.ws.binding.workspace}:alpha:1:${i + 1}`], i),
  );
  const dir = ledger(store, rows);
  assert.equal(
    (await tickBackground(store, clock, model)).extraction,
    'draining',
  );
  assert.equal(
    readdirSync(dir).filter((name) => /^[a-f0-9]{64}\.json$/.test(name)).length,
    8093,
  );
});

for (const failure of [
  new BackgroundUnavailable('optional maintenance unavailable'),
  new TypeError('unexpected model-selection bug'),
  new Refusal('consent revoked'),
  Object.assign(new Error('storage denied'), { code: 'EACCES' }),
]) {
  test(`gateway maintenance failure: ${failure.message}`, async (t) => {
    const store = fixture(t);
    const ws = store.ws;
    const binding = {
      channel: 'telegram',
      account: '900',
      sender: '123',
      chat: '123',
      identity: 'alpha',
    };
    writeFileSync(
      join(ws.root, 'gateway.json'),
      JSON.stringify({ telegram: { botId: '900' }, bindings: [binding] }),
    );
    const seed = await openRuntime(store, scriptedRef, clock);
    await seed.turn({
      request: 'maintenance-input',
      prompt: 'A settled input.',
    });
    await seed.close();
    new Reminders(ws, clock).create({
      kind: 'at',
      at: new Date(now).toISOString(),
      title: 'Due now',
      body: 'Check mint.',
    });
    const stop = new AbortController();
    const sent = [];
    let started;
    const maintenance = new Promise((resolve) => {
      started = resolve;
    });
    const guard = setTimeout(() => {
      stop.abort();
      started();
    }, 10_000);
    t.after(() => clearTimeout(guard));
    let calls = 0;
    const serving = runGateway(
      store,
      [
        {
          name: 'telegram',
          account: '900',
          async listen(io) {
            await maintenance;
            await io.accept({
              sender: '123',
              chat: '123',
              message: '1',
              text: 'Hello after failure.',
            });
            stop.abort();
          },
          async send(chat, text, authorize) {
            assert.equal(authorize(), true);
            sent.push(text);
            return 'delivered';
          },
        },
      ],
      clock,
      () => {
        if (calls++ === 0) {
          started();
          throw failure;
        }
        return scriptedRef;
      },
      stop.signal,
    );
    if (!(failure instanceof Refusal)) {
      await assert.rejects(serving, (error) => error === failure);
      assert.equal(
        sent.some((text) => text.includes('No fixture action requested.')),
        false,
      );
      return;
    }
    await serving;
    assert.ok(
      sent.some((text) => text.includes('No fixture action requested.')),
    );
    assert.equal(reminderReceipts(ws)[0].status, 'delivered');
    assert.match(
      readFileSync(join(ws.system, 'audit', 'audit.jsonl'), 'utf8'),
      /background.failed/,
    );
  });
}

test('gateway stop aborts a background provider request without persisting or replaying it', async (t) => {
  const store = fixture(t);
  const seed = await openRuntime(store, scriptedRef, clock);
  try {
    await seed.turn({
      request: 'slow-background-input',
      prompt: 'I prefer short synthetic agendas.',
    });
  } finally {
    await seed.close();
  }
  const before = store.list('facts');
  const stop = new AbortController();
  t.after(() => stop.abort());
  let calls = 0;
  let transportAborted = false;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    calls++;
    return new Promise((_resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('shutdown signal did not reach the provider')),
        2000,
      );
      init.signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timeout);
          transportAborted = true;
          reject(init.signal.reason);
        },
        { once: true },
      );
      stop.abort();
    });
  });
  const local = () => ({ provider: 'ollama', modelId: 'lfm3:1.7b' });
  await runGateway(store, [], clock, local, stop.signal);
  assert.equal(transportAborted, true);
  assert.equal(calls, 1);
  assert.deepEqual(store.list('facts'), before);
  assert.equal((await tickBackground(store, clock, local)).extraction, 'empty');
  assert.equal(calls, 1);
});

test('background authorization and corrupted replay state fail closed', async (t) => {
  const store = fixture(t);
  const runtime = await openRuntime(store, scriptedRef, clock);
  await runtime.turn({ request: 'auth-input', prompt: 'Settled input.' });
  await runtime.close();
  await assert.rejects(
    tickBackground(store, clock, () => {
      throw new Refusal('consent revoked');
    }),
    /consent revoked/,
  );
  const dir = ledger(store, []);
  const configPath = join(store.ws.root, 'workspace.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  config.identities.alpha.background.journal = true;
  writeFileSync(configPath, JSON.stringify(config));
  writeFileSync(
    join(dir, 'scan.json'),
    JSON.stringify({ workspace: 'foreign', identity: 'alpha' }),
  );
  await assert.rejects(
    tickBackground(store, clock, model),
    /invalid background scan binding/,
  );
  assert.match(
    readFileSync(
      join(store.ws.identityRoot, 'journal', '2026-11-20.md'),
      'utf8',
    ),
    /A quiet day/,
  );
  assert.equal(
    readdirSync(dir).filter((name) => /^[a-f0-9]{64}\.json$/.test(name)).length,
    0,
  );
});

test('named memory jobs use their exact models after restart and never fall back from local to hosted', async (t) => {
  const store = fixture(t);
  const seed = await openRuntime(store, scriptedRef, clock);
  await seed.turn({
    request: 'roles-input',
    prompt: 'I prefer concise synthetic agendas.',
  });
  await seed.close();
  await store.create({
    category: 'facts',
    title: 'Agenda preference',
    body: 'I prefer concise synthetic agendas.',
    source: 'owner:fixture',
  });
  const path = join(store.ws.root, 'workspace.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  const hosted = { provider: 'openrouter', modelId: 'openai/gpt-4.1-mini' };
  config.models = {
    extract: { provider: 'ollama', modelId: 'lfm3:1.7b' },
    reflect: { provider: 'ollama', modelId: 'reflection-fixture' },
    journal: hosted,
  };
  config.identities.alpha.hosted = {
    enabled: true,
    models: ['openrouter/openai/gpt-4.1-mini'],
  };
  config.identities.alpha.background = {
    extraction: 'extract',
    reflection: 'reflect',
    journal: 'journal',
  };
  writeFileSync(path, JSON.stringify(config));
  const localPath = join(store.ws.root, 'models.json');
  const local = JSON.parse(readFileSync(localPath, 'utf8'));
  local.providers.ollama.models.push({ id: 'reflection-fixture' });
  writeFileSync(localPath, JSON.stringify(local));
  await new FileCredentialStore(store.ws).modify('openrouter', async () => ({
    type: 'api_key',
    key: 'synthetic-only',
  }));
  const requests = [];
  let failLocal = false;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ host: new URL(url).hostname, model: body.model });
    if (failLocal)
      return Response.json(
        {
          error: {
            message: 'synthetic local failure',
            type: 'invalid_request_error',
          },
        },
        { status: 400 },
      );
    if (body.model === 'lfm3:1.7b') {
      // Changing settings after admission must not reroute this batch.
      config.identities.alpha.background.extraction = 'reflect';
      writeFileSync(path, JSON.stringify(config));
    }
    const chunk = {
      id: 'roles',
      object: 'chat.completion.chunk',
      model: body.model,
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            content:
              body.model === 'reflection-fixture'
                ? '{"lesson":null,"facts":[]}'
                : 'Synthetic summary.',
          },
          finish_reason: 'stop',
        },
      ],
    };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  const restarted = new MemoryStore(new Workspace(store.ws.root, 'alpha'));
  assert.deepEqual(await tickBackground(restarted, clock, () => hosted), {
    extraction: 'done',
    reflection: 'done',
    journal: 'done',
  });
  assert.deepEqual(
    requests.map(({ model }) => model),
    ['lfm3:1.7b', 'reflection-fixture', 'openai/gpt-4.1-mini'],
  );
  assert.equal(requests[2].host, 'openrouter.ai');
  assert.ok(requests.slice(0, 2).every(({ host }) => host === 'localhost'));
  for (const [kind, model] of [
    ['extraction', config.models.extract],
    ['reflection', config.models.reflect],
    ['journal', hosted],
  ]) {
    const dir = join(store.ws.state, kind);
    const rows = readdirSync(dir).filter((name) =>
      /^[a-f0-9]{64}\.json$/.test(name),
    );
    assert.ok(
      rows.some(
        (name) =>
          JSON.stringify(
            JSON.parse(readFileSync(join(dir, name), 'utf8')).model,
          ) === JSON.stringify(model),
      ),
    );
  }
  const more = await openRuntime(restarted, scriptedRef, clock);
  await more.turn({
    request: 'failed-local-input',
    prompt: 'A second synthetic memory input.',
  });
  await more.close();
  config.identities.alpha.background = { extraction: 'extract' };
  writeFileSync(path, JSON.stringify(config));
  requests.length = 0;
  failLocal = true;
  const failed = await tickBackground(
    new MemoryStore(new Workspace(store.ws.root, 'alpha')),
    clock,
    () => hosted,
  );
  assert.equal(failed.extraction, 'unanswered');
  assert.ok(requests.length > 0);
  assert.ok(
    requests.every(
      ({ host, model }) => host === 'localhost' && model === 'lfm3:1.7b',
    ),
  );
});

test('background extraction retains complete English and CJK evidence without admitting fragments or quotes', async (t) => {
  for (const [source, evidence, accepted] of [
    [
      'It will rain tomorrow. I always prefer concise replies.',
      'I always prefer concise replies.',
      true,
    ],
    [
      '明日は雨です。私はいつも短い回答を好みます。',
      '私はいつも短い回答を好みます。',
      true,
    ],
    [
      '明日は雨です。私はいつも短い回答を好みます。',
      '短い回答を好みます。',
      false,
    ],
    [
      '> 私はいつも短い回答を好みます。',
      '私はいつも短い回答を好みます。',
      false,
    ],
  ])
    await t.test(source + ' => ' + evidence, async (t) => {
      const store = fixture(t);
      const seed = await openRuntime(store, scriptedRef, clock);
      await seed.turn({ request: 'sentence-source', prompt: source });
      await seed.close();
      const local = { provider: 'ollama', modelId: 'lfm3:1.7b' };
      t.mock.method(globalThis, 'fetch', async (_url, init) => {
        const payload = JSON.parse(init.body);
        const input = JSON.parse(
          payload.messages.findLast((m) => m.role === 'user').content,
        );
        const last = payload.messages.at(-1);
        let call;
        let content = 'No accepted memory.';
        if (input.task && last.role !== 'tool')
          call = payload.tools.some(
            (tool) => tool.function.name === 'memory_save',
          )
            ? [
                'memory_save',
                {
                  category: 'facts',
                  title: 'Reply preference',
                  body: evidence,
                  entry: '1',
                },
              ]
            : ['tool_search', { query: 'memory_save', limit: 1 }];
        else if (input.task && last.name === 'tool_search')
          call = [
            'memory_save',
            {
              category: 'facts',
              title: 'Reply preference',
              body: evidence,
              entry: '1',
            },
          ];

        const delta = call
          ? {
              role: 'assistant',
              tool_calls: [
                {
                  index: 0,
                  id: 'sentence-tool-' + payload.messages.length,
                  type: 'function',
                  function: {
                    name: call[0],
                    arguments: JSON.stringify(call[1]),
                  },
                },
              ],
            }
          : { role: 'assistant', content };
        return new Response(
          `data: ${JSON.stringify({ id: 'sentence-fixture', object: 'chat.completion.chunk', model: local.modelId, choices: [{ index: 0, delta, finish_reason: call ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`,
          { headers: { 'content-type': 'text/event-stream' } },
        );
      });
      const result = await tickBackground(store, clock, () => local);
      assert.equal(result.extraction, 'done');
      const facts = store.recall(evidence, 'facts');
      const saved = facts.filter(
        ({ id }) => store.show(id).body.trim() === evidence,
      );
      assert.equal(saved.length, accepted ? 1 : 0, JSON.stringify(result));
      const profile = join(store.ws.identityRoot, 'USER.md');
      const text = existsSync(profile) ? readFileSync(profile, 'utf8') : '';
      assert.ok(!text.includes('- ' + evidence));
    });
});
