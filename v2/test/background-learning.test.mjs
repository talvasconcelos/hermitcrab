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
import {
  AssistantEntry,
  Harness,
  createRegistry,
  UserEntry,
} from '@earendil-works/pi-durable';
import {
  BackgroundUnavailable,
  prepareSleep,
  sleepInstructions,
  tickBackground,
} from '../dist/background.js';
import { FileCredentialStore } from '../dist/auth.js';
import { runGateway } from '../dist/channel.js';
import { Reminders, reminderReceipts } from '../dist/reminders.js';
import { MemoryStore } from '../dist/memory/store.js';
import { openRuntime, prefixFor } from '../dist/pi/runtime.js';
import { scriptedRef } from '../dist-test/scripted.js';
import { RecordStore } from '../dist/stores.js';
import { Refusal, sha, Workspace } from '../dist/workspace.js';
import { isSleepRequest, sse } from './helpers.mjs';

const now = Date.parse('2026-11-20T12:00:00Z');
const clock = () => now;
const model = () => scriptedRef;
const EMPTY_SLEEP = JSON.stringify({
  facts: [],
  merges: [],
  lesson: null,
  journal: null,
});
async function seedAt(store, prompt) {
  const runtime = await openRuntime(
    store,
    scriptedRef,
    () => now - 3 * 3_600_000,
  );
  try {
    await runtime.turn({ request: crypto.randomUUID(), prompt });
  } finally {
    await runtime.close();
  }
}
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-source-recovery-bg-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('./fixture', import.meta.url), root, { recursive: true });
  const file = join(root, 'workspace.json');
  const config = JSON.parse(readFileSync(file));
  config.identities.alpha.background = { sleep: true };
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
  assert.ok('id' in tea, JSON.stringify(tea));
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

test('Sleep scans bounded pages and retains unseen turns across restart', async (t) => {
  const store = fixture(t);
  let runtime = await openRuntime(store, scriptedRef, clock);
  await runtime.turn({ request: 'page-seed', prompt: 'Seed page turn.' });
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
  await conv.commit(async (tx) => {
    for (let i = 0; i < 130; i++) {
      const entry = await tx.appendEntry(UserEntry, conv.id, {
        model: [
          {
            role: 'user',
            content: `Paged preference ${String(i).padStart(3, '0')} always stays.`,
            timestamp: now,
          },
        ],
      });
      const answer = await tx.appendEntry(AssistantEntry, conv.id, {
        model: [
          {
            role: 'assistant',
            content: [{ type: 'text', text: 'Acknowledged.' }],
            timestamp: now,
          },
        ],
      });
      await tx.createSubmission({
        type: 'input',
        conversationId: conv.id,
        status: 'done',
        entry: entry.id,
        answer: answer.id,
      });
    }
  }, ctx);
  await harness.close(ctx);
  const reopen = () => new MemoryStore(new Workspace(store.ws.root, 'alpha'));
  const seen = [];
  let sawCursor = false;
  for (let tick = 0; tick < 40; tick++) {
    const plan = await prepareSleep(reopen());
    const scan = JSON.parse(
      readFileSync(join(store.ws.state, 'sleep', 'scan.json'), 'utf8'),
    );
    if (scan.cursor) sawCursor = true;
    if (!plan.prompt) {
      if (seen.length >= 130) break;
      continue;
    }
    assert.ok(plan.turns.length <= 128);
    assert.ok(plan.prompt.length <= 24000 - sleepInstructions.length);
    const evidence = JSON.parse(plan.prompt);
    for (const [index, turn] of plan.turns.entries()) {
      const match = /Paged preference (\d{3})/u.exec(
        evidence.turns[index].user,
      );
      if (match) seen.push(Number(match[1]));
      plan.finish(turn.key, 'applied');
    }
  }
  assert.equal(seen.length, 130);
  assert.deepEqual(
    seen,
    Array.from({ length: 130 }, (_, i) => i),
  );
  assert.equal(sawCursor, true);
});

test('legacy settings and pending batches stay inert, unchanged and unreplayed', async (t) => {
  const store = fixture(t);
  const path = join(store.ws.root, 'workspace.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  config.identities.alpha.background = {
    extraction: true,
    reflection: true,
    journal: true,
  };
  writeFileSync(path, JSON.stringify(config));
  const rows = [
    {
      ...batch(store, [`pi:${store.ws.binding.workspace}:alpha:1:1`], 1),
      kind: 'extraction',
    },
    {
      ...batch(store, [`pi:${store.ws.binding.workspace}:alpha:1:2`], 2),
      kind: 'reflection',
      state: 'unanswered',
      replay: true,
    },
    {
      ...batch(store, [`pi:${store.ws.binding.workspace}:alpha:1:3`], 3),
      kind: 'journal',
      state: 'pending',
    },
  ];
  const before = new Map();
  for (const kind of ['extraction', 'reflection', 'journal']) {
    const row = rows.find((item) => item.kind === kind);
    const dir = join(store.ws.state, kind);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, sha(row.key) + '.json');
    writeFileSync(file, JSON.stringify(row) + '\n');
    before.set(file, readFileSync(file, 'utf8'));
  }
  assert.deepEqual(await tickBackground(store, clock, model), {});
  for (const [file, content] of before) {
    assert.equal(readFileSync(file, 'utf8'), content);
  }
  for (const kind of ['extraction', 'reflection', 'journal']) {
    assert.equal(
      readdirSync(join(store.ws.state, kind)).some((name) =>
        /^[a-f0-9]{64}\.json$/u.test(name),
      ),
      true,
    );
  }
  assert.equal(existsSync(join(store.ws.state, 'sleep')), false);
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
    const seed = await openRuntime(store, scriptedRef, () => now - 31 * 60_000);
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

test('gateway stop aborts a Sleep request without replaying it', async (t) => {
  const store = fixture(t);
  const seed = await openRuntime(store, scriptedRef, () => now - 31 * 60_000);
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
  assert.deepEqual(await tickBackground(store, clock, local), {
    sleep: 'budget',
  });
  assert.equal(calls, 1);
});

test('background authorization and corrupted Sleep state fail closed', async (t) => {
  const store = fixture(t);
  const runtime = await openRuntime(
    store,
    scriptedRef,
    () => now - 31 * 60_000,
  );
  await runtime.turn({ request: 'auth-input', prompt: 'Settled input.' });
  await runtime.close();
  await assert.rejects(
    tickBackground(store, clock, () => {
      throw new Refusal('consent revoked');
    }),
    /consent revoked/,
  );
  const dir = join(store.ws.state, 'sleep');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'scan.json'),
    JSON.stringify({ workspace: 'foreign', identity: 'alpha' }),
  );
  await assert.rejects(
    tickBackground(store, clock, model),
    /invalid background scan binding/,
  );
  assert.equal(existsSync(join(store.ws.identityRoot, 'journal')), false);
});

test('named Sleep uses its exact route after restart and never falls back from local to hosted', async (t) => {
  const store = fixture(t);
  const seed = await openRuntime(store, scriptedRef, () => now - 31 * 60_000);
  await seed.turn({
    request: 'roles-input',
    prompt: 'I prefer concise synthetic agendas.',
  });
  await seed.close();
  const path = join(store.ws.root, 'workspace.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  const local = { provider: 'ollama', modelId: 'lfm3:1.7b' };
  const hosted = { provider: 'openrouter', modelId: 'openai/gpt-4.1-mini' };
  config.models = { local, hosted };
  config.identities.alpha.hosted = {
    enabled: true,
    models: ['openrouter/openai/gpt-4.1-mini'],
  };
  config.identities.alpha.background = { sleep: 'local' };
  writeFileSync(path, JSON.stringify(config));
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
      config.identities.alpha.background.sleep = 'hosted';
      writeFileSync(path, JSON.stringify(config));
    }
    const source = body.messages.findLast((m) => m.role === 'user');
    const raw =
      typeof source.content === 'string'
        ? source.content
        : source.content.map((part) => part.text).join('');
    const evidence = JSON.parse(raw);
    const turn = evidence.turns[0];
    const sentence = turn.sentences[0];
    const chunk = {
      id: 'roles',
      object: 'chat.completion.chunk',
      model: body.model,
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            content: JSON.stringify({
              facts: [
                {
                  turn: turn.turn,
                  sentence: sentence.sentence,
                  decision: 'store',
                  sensitivity: 'ordinary',
                  consent: 'explicit',
                },
              ],
              merges: [],
              lesson: null,
              journal: null,
            }),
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
    sleep: 'complete',
  });
  assert.deepEqual(
    requests.map(({ model }) => model),
    ['lfm3:1.7b'],
  );
  assert.equal(requests[0].host, 'localhost');
  assert.deepEqual(
    await tickBackground(
      new MemoryStore(new Workspace(store.ws.root, 'alpha')),
      clock,
      () => hosted,
    ),
    { sleep: 'budget' },
  );
  assert.equal(requests.length, 1);

  const day1 = now + 86_400_000;
  const second = await openRuntime(
    new MemoryStore(new Workspace(store.ws.root, 'alpha')),
    scriptedRef,
    () => day1 - 31 * 60_000,
  );
  await second.turn({
    request: 'roles-input-2',
    prompt: 'I prefer concise weekly summaries.',
  });
  await second.close();
  assert.deepEqual(
    await tickBackground(
      new MemoryStore(new Workspace(store.ws.root, 'alpha')),
      () => day1,
      () => hosted,
    ),
    { sleep: 'complete' },
  );
  assert.deepEqual(
    requests.map(({ model, host }) => [model, host]),
    [
      ['lfm3:1.7b', 'localhost'],
      ['openai/gpt-4.1-mini', 'openrouter.ai'],
    ],
  );
  assert.equal(
    JSON.parse(
      readFileSync(
        join(store.ws.state, 'sleep', 'admissions', '2026-11-21.json'),
        'utf8',
      ),
    ).model.modelId,
    'openai/gpt-4.1-mini',
  );

  config.identities.alpha.background.sleep = 'local';
  writeFileSync(path, JSON.stringify(config));
  const day2 = now + 2 * 86_400_000;
  const third = await openRuntime(
    new MemoryStore(new Workspace(store.ws.root, 'alpha')),
    scriptedRef,
    () => day2 - 31 * 60_000,
  );
  await third.turn({
    request: 'roles-input-3',
    prompt: 'I prefer compact local notes.',
  });
  await third.close();
  failLocal = true;
  requests.length = 0;
  const failed = await tickBackground(
    new MemoryStore(new Workspace(store.ws.root, 'alpha')),
    () => day2,
    () => hosted,
  );
  assert.equal(failed.sleep, 'unresolved');
  assert.ok(requests.length > 0);
  assert.ok(
    requests.every(
      ({ host, model }) => host === 'localhost' && model === 'lfm3:1.7b',
    ),
  );
});

test('Sleep retains complete English and CJK evidence without admitting fragments or quotes', async (t) => {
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
      const seed = await openRuntime(
        store,
        scriptedRef,
        () => now - 31 * 60_000,
      );
      await seed.turn({ request: 'sentence-source', prompt: source });
      await seed.close();
      const local = { provider: 'ollama', modelId: 'lfm3:1.7b' };
      let calls = 0;
      t.mock.method(globalThis, 'fetch', async (_url, init) => {
        calls++;
        const payload = JSON.parse(init.body);
        const source = payload.messages.findLast((m) => m.role === 'user');
        const raw =
          typeof source.content === 'string'
            ? source.content
            : source.content.map((part) => part.text).join('');
        const input = JSON.parse(raw);
        assert.ok(Array.isArray(input.turns));
        assert.equal(payload.tools, undefined);
        const turn = input.turns[0];
        const sentence = turn.sentences.find((row) => row.text === evidence);
        const content = JSON.stringify({
          facts: sentence
            ? [
                {
                  turn: turn.turn,
                  sentence: sentence.sentence,
                  decision: 'store',
                  sensitivity: 'ordinary',
                  consent: 'explicit',
                },
              ]
            : [],
          merges: [],
          lesson: null,
          journal: null,
        });
        return new Response(
          `data: ${JSON.stringify({ id: 'sentence-fixture', object: 'chat.completion.chunk', model: local.modelId, choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
          { headers: { 'content-type': 'text/event-stream' } },
        );
      });
      const result = await tickBackground(store, clock, () => local);
      if (!accepted && source.startsWith('>')) {
        assert.equal(calls, 0);
        assert.deepEqual(result, { sleep: 'unchanged' });
      } else {
        assert.equal(result.sleep, 'complete');
      }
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

test('Sleep waits for 30 idle minutes and uses one attempt per local day for nearby turns', async (t) => {
  const store = fixture(t);
  const localModel = { provider: 'ollama', modelId: 'lfm3:1.7b' };
  let nowMs = now;
  const time = () => nowMs;
  let calls = 0;
  let fetched = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const payload = JSON.parse(init.body);
    const { messages } = payload;
    const sleep = isSleepRequest(payload);
    let content = 'Understood.';
    if (sleep) {
      calls++;
      const raw = messages.findLast(
        (message) => message.role === 'user',
      ).content;
      const evidence = JSON.parse(
        typeof raw === 'string' ? raw : raw.map((part) => part.text).join(''),
      );
      fetched = evidence.turns;
      const facts = [];
      for (const turn of evidence.turns)
        for (const sentence of turn.sentences)
          if (sentence.text.startsWith('I regularly visit library'))
            facts.push({
              turn: turn.turn,
              sentence: sentence.sentence,
              decision: 'store',
              sensitivity: 'ordinary',
              consent: 'explicit',
            });
      content = JSON.stringify({
        facts,
        merges: [],
        lesson: null,
        journal: null,
      });
    }
    const chunk = {
      id: 'grouped-sleep-fixture',
      object: 'chat.completion.chunk',
      model: localModel.modelId,
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', content },
          finish_reason: 'stop',
        },
      ],
    };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  const before = store.list('facts').length;
  for (let i = 0; i < 7; i++) {
    const runtime = await openRuntime(store, localModel, time);
    try {
      assert.equal(
        (
          await runtime.turn({
            request: `batch-${i}`,
            prompt: `I regularly visit library number ${i}.`,
          })
        ).status,
        'done',
      );
    } finally {
      await runtime.close();
    }
    assert.deepEqual(await tickBackground(store, time, () => localModel), {
      sleep: 'waiting',
    });
    nowMs += 1000;
  }
  assert.equal(calls, 0);
  nowMs += 29 * 60_000;
  assert.deepEqual(await tickBackground(store, time, () => localModel), {
    sleep: 'waiting',
  });
  assert.equal(calls, 0);
  nowMs += 60_000;
  assert.deepEqual(await tickBackground(store, time, () => localModel), {
    sleep: 'complete',
  });
  assert.equal(calls, 1);
  assert.equal(fetched.length, 7);
  assert.equal(store.list('facts').length - before, 7);
  assert.deepEqual(await tickBackground(store, time, () => localModel), {
    sleep: 'budget',
  });
  assert.equal(calls, 1);
});

test('an active or queued chat holds Sleep until it settles', async (t) => {
  const store = fixture(t);
  await seedAt(store, 'Old settled input before the active chat.');
  const storage = await openNodeSqliteStorage(store.ws.database, {
    prefix: prefixFor('alpha'),
  });
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry(), now: clock },
    ctx,
  );
  const conv = await harness.conversation(1, ctx);
  const placed = await conv.commit(async (tx) => {
    const entry = await tx.appendEntry(UserEntry, conv.id, {
      model: [
        {
          role: 'user',
          content: 'A chat that is still queued.',
          timestamp: now - 2 * 3_600_000,
        },
      ],
    });
    return tx.createSubmission({
      type: 'input',
      conversationId: conv.id,
      status: 'placed',
      entry: entry.id,
    });
  }, ctx);
  await harness.close(ctx);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    const chunk = {
      id: 'busy-sleep-fixture',
      object: 'chat.completion.chunk',
      model: 'lfm3:1.7b',
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', content: EMPTY_SLEEP },
          finish_reason: 'stop',
        },
      ],
    };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  const local = () => ({ provider: 'ollama', modelId: 'lfm3:1.7b' });
  assert.deepEqual(await tickBackground(store, clock, local), {
    sleep: 'waiting',
  });
  assert.equal(calls, 0);
  const settle = await openNodeSqliteStorage(store.ws.database, {
    prefix: prefixFor('alpha'),
  });
  const harness2 = await Harness.open(
    settle,
    { models: createModels(), registry: createRegistry(), now: clock },
    ctx,
  );
  const current = await harness2.conversation(1, ctx);
  await current.commit(
    (tx) =>
      tx.settleSubmission(placed.id, {
        status: 'unanswered',
        reason: 'aborted',
      }),
    ctx,
  );
  await harness2.close(ctx);
  assert.deepEqual(await tickBackground(store, clock, local), {
    sleep: 'complete',
  });
  assert.equal(calls, 1);
});

test('a due reminder and a queued chat stay responsive around one Sleep request', async (t) => {
  const store = fixture(t);
  const ws = store.ws;
  writeFileSync(
    join(ws.root, 'gateway.json'),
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
  const seed = await openRuntime(store, scriptedRef, () => now - 31 * 60_000);
  try {
    assert.equal(
      (
        await seed.turn({
          request: 'priority-background-seed',
          prompt: 'I prefer checklists for shopping.',
        })
      ).status,
      'done',
    );
  } finally {
    await seed.close();
  }
  let nowMs = now;
  const time = () => nowMs;
  const due = now + 1000;
  new Reminders(ws, time).create({
    kind: 'at',
    at: new Date(due).toISOString(),
    title: 'Priority reminder',
    body: 'Synthetic due message.',
    destination: sha(`${ws.binding.workspace}:alpha:telegram:900:123:123`),
  });
  const replyModel = { provider: 'ollama', modelId: 'lfm3:1.7b' };
  const order = [];
  let started;
  let release;
  let reminded;
  let slept = 0;
  const sleeping = new Promise((resolve) => {
    started = resolve;
  });
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const reminderSent = new Promise((resolve) => {
    reminded = resolve;
  });
  const stop = new AbortController();
  const deadline = setTimeout(() => {
    release();
    stop.abort();
    started();
    reminded();
  }, 5000);
  t.after(() => clearTimeout(deadline));
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const payload = JSON.parse(init.body);
    const { messages } = payload;
    const sleep = isSleepRequest(payload);
    let answer = 'Chat answered.';
    if (sleep) {
      slept++;
      order.push('sleep');
      started();
      await held;
      answer = JSON.stringify({
        facts: [],
        merges: [],
        lesson: null,
        journal: null,
      });
    }
    const chunk = {
      id: 'foreground-priority-fixture',
      object: 'chat.completion.chunk',
      model: replyModel.modelId,
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', content: answer },
          finish_reason: 'stop',
        },
      ],
    };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  await runGateway(
    store,
    [
      {
        name: 'telegram',
        account: '900',
        async listen(io) {
          await sleeping;
          nowMs = due;
          const chat = io.accept({
            sender: '123',
            chat: '123',
            message: '100',
            text: 'Hello',
          });
          release();
          await chat;
          await reminderSent;
          stop.abort();
        },
        async send(_chat, text) {
          order.push(text.startsWith('Reminder:') ? 'reminder' : 'chat');
          if (text.startsWith('Reminder:')) reminded();
          return 'delivered';
        },
      },
    ],
    time,
    () => replyModel,
    stop.signal,
  );
  assert.equal(slept, 1);
  assert.deepEqual(order, ['sleep', 'chat', 'reminder']);
  assert.deepEqual(await tickBackground(store, time, () => replyModel), {
    sleep: 'budget',
  });
  assert.equal(slept, 1);
});

async function sleepPlan(store) {
  const { prepareSleep } = await import('../dist/background.js');
  return prepareSleep(store);
}

function sleepNote(store, n, title, text) {
  const id = '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
  const dir = join(store.ws.identityRoot, 'memory', 'facts');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'seed-' + n + '.md'),
    [
      '---',
      'id: ' + id,
      'title: ' + title,
      'type: facts',
      '---',
      text,
      '',
    ].join('\n'),
  );
  return id;
}

test('Sleep evidence rotates local notes, remembers dismissals and notices edits but not reads', async (t) => {
  const store = fixture(t);
  const reopen = () => new MemoryStore(new Workspace(store.ws.root, 'alpha'));
  assert.equal((await sleepPlan(store)).prompt, undefined);
  for (let i = 1; i <= 6; i++) sleepNote(store, i, 'Topic' + i, 'Unique' + i);
  sleepNote(store, 7, 'Oolong', 'I drink oolong at breakfast.');
  sleepNote(store, 8, 'Oolong hours', 'My oolong is decaf after four.');
  const first = await sleepPlan(store);
  assert.equal(first.prompt, undefined);
  const plan = await sleepPlan(reopen());
  assert.equal(plan.pairs.length, 1);
  assert.equal(JSON.parse(plan.prompt).notes.length, 2);
  assert.doesNotMatch(plan.prompt, /00000000-|Unique|pi:/);
  plan.finish(plan.pairs[0].key, 'dismissed');
  store.recall('oolong');
  for (let i = 0; i < 2; i++)
    assert.equal((await sleepPlan(reopen())).prompt, undefined);
  sleepNote(store, 8, 'Oolong hours', 'My oolong is decaf after six.');
  assert.throws(
    () => plan.finish(plan.pairs[0].key, 'unchanged'),
    /note changed/,
  );
  // The number of existing fixture notes determines the rotation boundary.
  let edited;
  for (let i = 0; i < Math.ceil(store.list('facts').length / 4); i++) {
    edited = await sleepPlan(reopen());
    if (edited.prompt) break;
  }
  assert.match(edited.prompt, /after six/);
  assert.notEqual(edited.pairs[0].key, plan.pairs[0].key);
  edited.finish(edited.pairs[0].key, 'unchanged');
  assert.equal((await sleepPlan(store)).prompt, undefined);
});

test('Sleep evidence withholds saved, foreign, forgotten, quoted and credential material', async (t) => {
  const store = fixture(t);
  const beta = new MemoryStore(new Workspace(store.ws.root, 'beta'));
  const saved = 'I practice piano every Saturday.';
  const forgotten = 'I always wear a lavender scarf.';
  sleepNote(store, 1, 'Piano', saved);
  const id = sleepNote(store, 2, 'Scarf', forgotten);
  sleepNote(store, 3, 'Piano lessons', 'My access uses Q7m!_vL2#pX9.');
  sleepNote(beta, 1, 'Piano', 'BETA_NOTE_CANARY');
  const other = await openRuntime(beta, scriptedRef, clock);
  await other.turn({ request: 'other', prompt: 'BETA_CANARY' });
  await other.close();
  const { sse } = await import('./helpers.mjs');
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { messages } = JSON.parse(init.body);
    const last = messages.at(-1);
    if (last.role === 'tool') return sse('Thanks for correcting me.');
    if (last.content.startsWith('No,'))
      return sse(
        { tool: 'memory_inspect', args: { id: 'not-a-uuid' } },
        'tool_calls',
      );
    return sse('The workshop starts at eight.');
  });
  const runtime = await openRuntime(
    store,
    { provider: 'ollama', modelId: 'lfm3:1.7b' },
    clock,
  );
  try {
    for (const [i, prompt] of [
      saved,
      forgotten,
      'API_KEY=SECRET_CANARY',
      '> QUOTED_CANARY',
      'When does the workshop start?',
      'No, the workshop starts at nine.',
    ].entries())
      await runtime.turn({ request: 'input-' + i, prompt });
  } finally {
    await runtime.close();
  }
  await store.forget(id);
  const plan = await sleepPlan(store);
  assert.doesNotMatch(plan.prompt, /Q7m|CANARY|lavender|Saturday|pi:/);
  const { turns } = JSON.parse(plan.prompt);
  assert.equal(turns.length, 2);
  assert.match(turns[0].user, /workshop/);
  assert.match(turns[0].assistant, /eight/);
  assert.match(turns[1].user, /nine/);
  assert.match(turns[1].tools.join(' '), /memory_inspect failed/);
  assert.equal(plan.turns.length, 2);
  await store.restore(id);
  assert.throws(
    () => plan.finish(plan.turns[0].key, 'applied'),
    /suppression changed/,
  );
  assert.notEqual((await sleepPlan(store)).suppression, plan.suppression);
});

test('structured credential checks exclude canaries without cue words and keep benign former cues', async (t) => {
  const store = fixture(t);
  const earlier = () => now - 31 * 60_000;
  const canaries = [
    '-----BEGIN PRIVATE KEY-----\nMIIEfixtureKey\n-----END PRIVATE KEY-----',
    'https://user:pass@example.invalid/collect',
    'Remember Q7m!_vL2#pX9 for the account.',
    'MODULE_CONFIG=AbCdEf123456',
    'Use ghp_AbCdEfGhIjKlMnOpQr later.',
  ];
  const benign = [
    'I keep a secret stash of tea in the cupboard.',
    'My password is written in the blue notebook.',
    'The token ring is on the desk.',
  ];
  const probes = [
    'MIIEfixtureKey',
    'user:pass@example.invalid',
    'Q7m!_vL2#pX9',
    'MODULE_CONFIG=AbCdEf123456',
    'ghp_AbCdEfGhIjKlMnOpQr',
  ];
  let fetcher = async () => sse('Thanks for the detail.');
  t.mock.method(globalThis, 'fetch', (...args) => fetcher(...args));
  const runtime = await openRuntime(
    store,
    { provider: 'ollama', modelId: 'lfm3:1.7b' },
    earlier,
  );
  try {
    let i = 0;
    for (const prompt of [...canaries, ...benign])
      await runtime.turn({
        request: `l2e-secret-${++i}`,
        prompt,
      });
  } finally {
    await runtime.close();
  }
  const plan = await prepareSleep(store);
  assert.ok(plan.prompt);
  for (const probe of probes) assert.ok(!plan.prompt.includes(probe), probe);
  assert.ok(!plan.prompt.includes('PRIVATE KEY'));
  for (const text of benign) assert.ok(plan.prompt.includes(text), text);
  assert.equal(plan.turns.length, benign.length);
  const local = { provider: 'ollama', modelId: 'lfm3:1.7b' };
  let rawBody = '';
  fetcher = async (_url, init) => {
    rawBody = String(init.body);
    return sse(EMPTY_SLEEP, 'stop', local.modelId);
  };
  const result = await tickBackground(store, clock, () => local);
  assert.equal(result.sleep, 'complete');
  for (const probe of probes) assert.ok(!rawBody.includes(probe), probe);
  for (const text of benign) assert.ok(rawBody.includes(text), text);
  const admission = readFileSync(
    join(store.ws.state, 'sleep', 'admissions', '2026-11-20.json'),
    'utf8',
  );
  for (const probe of probes) assert.ok(!admission.includes(probe), probe);
  const audit = readFileSync(
    join(store.ws.system, 'audit', 'audit.jsonl'),
    'utf8',
  );
  for (const probe of probes) assert.ok(!audit.includes(probe), probe);
});

test('prose-only secrets follow explicit Sleep consent and suppression policy', async (t) => {
  const secret = 'My password is cobalt lantern.';
  const off = fixture(t);
  const offConfig = join(off.ws.root, 'workspace.json');
  const offSettings = JSON.parse(readFileSync(offConfig, 'utf8'));
  offSettings.identities.alpha.background = {};
  writeFileSync(offConfig, JSON.stringify(offSettings));
  const offRuntime = await openRuntime(
    off,
    scriptedRef,
    () => now - 31 * 60_000,
  );
  try {
    await offRuntime.turn({ request: 'l2e-off-secret', prompt: secret });
  } finally {
    await offRuntime.close();
  }
  const offStore = new MemoryStore(new Workspace(off.ws.root, 'alpha'));
  let calls = 0;
  let fetcher = async () => sse(EMPTY_SLEEP);
  t.mock.method(globalThis, 'fetch', async (...args) => {
    calls++;
    return fetcher(...args);
  });
  assert.deepEqual(
    await tickBackground(offStore, clock, () => scriptedRef),
    {},
  );
  assert.equal(calls, 0);
  assert.equal(
    existsSync(join(offStore.ws.state, 'sleep', 'admissions')),
    false,
  );

  const store = fixture(t);
  const runtime = await openRuntime(
    store,
    scriptedRef,
    () => now - 31 * 60_000,
  );
  try {
    await runtime.turn({ request: 'l2e-secret-turn', prompt: secret });
    await runtime.turn({
      request: 'l2e-benign-turn',
      prompt: 'I prefer oolong at breakfast every morning.',
    });
  } finally {
    await runtime.close();
  }
  const secretFact = await store.create({
    category: 'facts',
    title: 'Code word',
    body: 'cobalt lantern',
    source: 'owner:cli',
  });
  await store.forget(secretFact.id);
  const local = { provider: 'ollama', modelId: 'lfm3:1.7b' };
  let rawBody = '';
  fetcher = async (_url, init) => {
    rawBody = String(init.body);
    return sse(EMPTY_SLEEP, 'stop', local.modelId);
  };
  const suppressed = await tickBackground(
    new MemoryStore(new Workspace(store.ws.root, 'alpha')),
    clock,
    () => local,
  );
  assert.equal(suppressed.sleep, 'complete');
  assert.match(rawBody, /oolong at breakfast/);
  assert.doesNotMatch(rawBody, /cobalt lantern/);
  const admission = readFileSync(
    join(store.ws.state, 'sleep', 'admissions', '2026-11-20.json'),
    'utf8',
  );
  assert.doesNotMatch(admission, /cobalt lantern/);
  const audit = readFileSync(
    join(store.ws.system, 'audit', 'audit.jsonl'),
    'utf8',
  );
  assert.doesNotMatch(audit, /cobalt lantern/);
  await new MemoryStore(new Workspace(store.ws.root, 'alpha')).restore(
    secretFact.id,
  );
  const plan = await prepareSleep(
    new MemoryStore(new Workspace(store.ws.root, 'alpha')),
  );
  assert.ok(plan.prompt);
  assert.match(plan.prompt, /cobalt lantern/);
});

test('Sleep fails closed on unreadable suppression state', async (t) => {
  const store = fixture(t);
  const fact = await store.create({
    category: 'facts',
    title: 'Secret stash',
    body: 'I keep a secret stash of tea.',
    source: 'owner:cli',
  });
  await store.forget(fact.id);
  writeFileSync(
    join(store.ws.state, 'memory', 'forgotten', `${fact.id}.md`),
    'tampered',
  );
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return sse(EMPTY_SLEEP);
  });
  assert.throws(() => store.backgroundFilter(), /unresolved suppression state/);
  await assert.rejects(
    tickBackground(store, clock, model),
    /unresolved suppression state/,
  );
  assert.equal(calls, 0);
});

test('Sleep evidence bounds serialized input, retains unseen and late turns across local midnight and restart', async (t) => {
  const store = fixture(t);
  const path = join(store.ws.root, 'workspace.json');
  const config = JSON.parse(readFileSync(path));
  config.identities.alpha.timezone = 'America/New_York';
  writeFileSync(path, JSON.stringify(config));
  let time = Date.parse('2026-11-21T04:59:00Z');
  const send = async (start, end) => {
    const runtime = await openRuntime(store, scriptedRef, () => time);
    try {
      for (let i = start; i < end; i++)
        await runtime.turn({
          request: 'backlog-' + i,
          prompt: 'Workshop ' + i + ' ' + 'a'.repeat(2400),
        });
    } finally {
      await runtime.close();
    }
  };
  await send(0, 14);
  const initial = await sleepPlan(store);
  assert.ok(initial.prompt.length <= 24000);
  assert.ok(initial.turns.length > 0 && initial.turns.length < 14);
  time += 120000;
  await send(14, 15);
  const seen = [];
  for (let i = 0; i < 6; i++) {
    const plan = await sleepPlan(
      new MemoryStore(new Workspace(store.ws.root, 'alpha')),
    );
    if (!plan.prompt) break;
    if (!i) assert.deepEqual(plan.turns, initial.turns);
    assert.ok(plan.prompt.length <= 24000);
    const { turns } = JSON.parse(plan.prompt);
    assert.equal(turns.length, plan.turns.length);
    for (const [index, turn] of turns.entries()) {
      const n = Number(turn.user.split(' ')[1]);
      assert.equal(turn.day, n === 14 ? '2026-11-21' : '2026-11-20');
      assert.equal(turn.partial, true);
      assert.equal(turn.turn, index + 1);
      seen.push(n);
      plan.finish(plan.turns[index].key, 'applied');
    }
  }
  assert.deepEqual(
    seen,
    Array.from({ length: 15 }, (_, i) => i),
  );
  assert.equal((await sleepPlan(store)).prompt, undefined);
});

test('Sleep evidence keeps a placed input reachable when a later page has already settled', async (t) => {
  const store = fixture(t);
  const runtime = await openRuntime(store, scriptedRef, clock);
  await runtime.turn({ request: 'seed', prompt: 'Seed conversation.' });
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
  const { AssistantEntry } = await import('@earendil-works/pi-durable');
  const append = async (tx, content, status) => {
    const entry = await tx.appendEntry(UserEntry, conv.id, {
      model: [{ role: 'user', content, timestamp: now }],
    });
    const answer = await tx.appendEntry(AssistantEntry, conv.id, {
      model: [
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'Acknowledged.' }],
          timestamp: now,
        },
      ],
    });
    const row = await tx.createSubmission({
      type: 'input',
      conversationId: conv.id,
      status,
      entry: entry.id,
      ...(status === 'done' ? { answer: answer.id } : {}),
    });
    return { id: row.id, answer: answer.id };
  };
  const reopen = () =>
    sleepPlan(new MemoryStore(new Workspace(store.ws.root, 'alpha')));
  try {
    const placed = await conv.commit(async (tx) => {
      const pending = await append(tx, 'Placed earlier.', 'placed');
      for (let i = 0; i < 98; i++)
        await tx.createSubmission({
          type: 'input',
          conversationId: conv.id,
          status: 'unanswered',
          reason: 'aborted',
        });
      await append(tx, 'Settled on page two.', 'done');
      return pending;
    }, ctx);
    const first = await reopen();
    assert.equal(first.turns.length, 1);
    first.finish(first.turns[0].key, 'unchanged');
    assert.equal((await reopen()).prompt, undefined);
    await conv.commit(
      async (tx) =>
        tx.settleSubmission(placed.id, {
          status: 'done',
          answer: placed.answer,
        }),
      ctx,
    );
    const late = await reopen();
    assert.match(late.prompt, /Placed earlier/);
    late.finish(late.turns[0].key, 'applied');
  } finally {
    await harness.close(ctx);
  }
  assert.equal((await reopen()).prompt, undefined);
  const next = await reopen();
  assert.match(next.prompt, /Settled on page two/);
  assert.doesNotMatch(next.prompt, /Placed earlier|Seed conversation/);
});

test('Sleep evidence refuses an oversized escaped first turn without moving its cursor', async (t) => {
  const store = fixture(t);
  const runtime = await openRuntime(store, scriptedRef, clock);
  try {
    const prompt = ('A' + '\u0001'.repeat(480) + '. ').repeat(6);
    await runtime.turn({ request: 'escaped', prompt });
  } finally {
    await runtime.close();
  }
  await assert.rejects(sleepPlan(store), /exceeds the evidence budget/);
  assert.equal(existsSync(join(store.ws.state, 'sleep', 'scan.json')), false);
});

test('an edited fact remains in Sleep evidence and survives restart and recall', async (t) => {
  const store = fixture(t);
  const created = await store.create({
    category: 'facts',
    title: 'Coffee milk',
    body: 'I prefer oat milk in my coffee.',
    source: 'owner:fixture',
  });
  const before = store.show(created.id);
  const runtime = await openRuntime(store, scriptedRef, clock);
  try {
    const result = await runtime.turn({
      request: 'edit-coffee',
      prompt:
        'Please change my coffee milk to soy milk.\n' +
        JSON.stringify({
          call: {
            name: 'memory_correct',
            arguments: {
              id: created.id,
              revision: before.revision,
              body: 'I prefer soy milk in my coffee.',
              reason: 'The user changed the coffee milk preference.',
            },
          },
        }),
    });
    assert.equal(result.status, 'done');
    assert.equal(result.receipt, 'Updated.');
  } finally {
    await runtime.close();
  }
  assert.equal(store.show(created.id).body, 'I prefer soy milk in my coffee.');
  assert.equal(
    store.revisions(created.id).revisions[0].reason,
    'The user changed the coffee milk preference.',
  );
  const plan = await sleepPlan(
    new MemoryStore(new Workspace(store.ws.root, 'alpha')),
  );
  assert.ok(plan.prompt);
  const evidence = JSON.parse(plan.prompt);
  const correctionTurn = evidence.turns.find((turn) =>
    turn.tools?.includes('memory_correct: corrected'),
  );
  assert.ok(correctionTurn, 'Sleep evidence did not include the edited turn');
  assert.ok(
    correctionTurn.sentences.some((sentence) =>
      sentence.text.includes('soy milk'),
    ),
    'a successful correction no longer clears the whole turn from Sleep',
  );
  assert.ok(
    !evidence.turns.some((turn) =>
      turn.sentences?.some((sentence) => /oat milk/i.test(sentence.text)),
    ),
  );
  plan.finish(plan.turns.at(-1).key, 'unchanged');
  const restarted = new MemoryStore(new Workspace(store.ws.root, 'alpha'));
  assert.equal(
    restarted.show(created.id).body,
    'I prefer soy milk in my coffee.',
  );
  assert.equal(restarted.recall('coffee milk')[0].id, created.id);
  assert.equal(
    restarted.list('facts').filter((row) => /coffee milk/i.test(row.title))
      .length,
    1,
  );
  assert.ok(
    !restarted.recall('oat milk').some((row) => /oat milk/i.test(row.body)),
  );
});

test('Sleep evidence supplies current profiles and requires duplicate checking', async (t) => {
  const store = fixture(t);
  writeFileSync(
    join(store.ws.identityRoot, 'USER.md'),
    '# User\n\n## About the person\n- Occupation: bicycle mechanic\n',
  );
  writeFileSync(
    join(store.ws.identityRoot, 'IDENTITY.md'),
    'Name: Maré\n# Identity\n\n## Onboarding Insights\n- Short warm replies.\n',
  );
  await seedAt(store, 'Please use short warm replies.');
  const people = new RecordStore(store.ws, 'people');
  people.create({
    title: 'Joana',
    body: 'Volunteer who comes on Wednesdays.',
    source: 'owner:fixture',
  });
  new RecordStore(store.ws, 'lists').create({
    title: 'Ferramentas',
    body: '- [ ] pump\n',
    source: 'owner:fixture',
  });
  await store.create({
    category: 'tasks',
    title: 'Oficina Aberta',
    body: 'Oficina Aberta is on 2 May 2027.',
    source: 'owner:fixture',
  });
  await seedAt(
    store,
    'Joana helps at Oficina Aberta and needs the pump on the Ferramentas checklist.',
  );
  const plan = await prepareSleep(store);
  assert.ok(plan.prompt);
  const evidence = JSON.parse(plan.prompt);
  assert.match(evidence.profile.user, /Occupation: bicycle mechanic/);
  assert.match(evidence.profile.identity, /Short warm replies/);
  const saved = evidence.saved.map((row) => `${row.store}:${row.title}`);
  assert.ok(saved.includes('people:Joana'), saved.join(','));
  assert.ok(saved.includes('lists:Ferramentas'), saved.join(','));
  assert.ok(saved.includes('tasks:Oficina Aberta'), saved.join(','));
  assert.match(sleepInstructions, /Saved-memory check/);
  assert.match(sleepInstructions, /evidence\.saved/);
  assert.match(sleepInstructions, /Fidelity check/);
  assert.match(sleepInstructions, /never swap or move details/i);
  assert.match(
    sleepInstructions,
    /Never duplicate an existing note, profile entry or saved contact/,
  );
});
