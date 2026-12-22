import assert from 'node:assert/strict';
import {
  cpSync,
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
import {
  Harness,
  MemoryStorage,
  SystemEntry,
  UserEntry,
  createRegistry,
} from '@earendil-works/pi-durable';
import { MemoryStore } from '../dist/memory/store.js';
import { openRuntime } from '../dist/pi/runtime.js';
import {
  historyBytes,
  scopeOf,
  sessionView,
  sourceEntry,
} from '../dist/pi/sessions.js';
import { Workspace } from '../dist/workspace.js';

const clock = () => Date.parse('2026-11-29T12:00:00Z');
const model = { provider: 'scripted', modelId: 'fixture' };
const fact = '448cede0-ec61-42b1-83c0-95bd861533a4';
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-cutover-durable-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('./fixture', import.meta.url), root, { recursive: true });
  const path = join(root, 'workspace.json');
  const config = JSON.parse(readFileSync(path));
  config.identities.alpha.model = model;
  writeFileSync(path, JSON.stringify(config));
  return new Workspace(root, 'alpha');
}

test('targeted live entries remain readable beyond bulk limits and reject foreign or hidden scopes', async (t) => {
  const ws = fixture(t);
  const harness = await Harness.open(
    new MemoryStorage(),
    { models: createModels(), registry: createRegistry(), now: clock },
    ctx,
  );
  t.after(() => harness.close(ctx));
  const a = await harness.createConversation(
    { ownership: { kind: 'ownerless' } },
    ctx,
  );
  const b = await harness.createConversation(
    { ownership: { kind: 'ownerless' } },
    ctx,
  );
  const entry = await a.commit(
    (tx) =>
      tx.appendEntry(UserEntry, a.id, {
        model: [{ role: 'user', content: 'A evidence canary' }],
      }),
    ctx,
  );
  const ref = `${scopeOf(ws)}${a.id}:${entry.id}`;
  assert.equal(
    (await sourceEntry(ws, harness, `pi:${ref}`)).entry,
    'A evidence canary',
  );
  await b.commit(
    (tx) =>
      tx.appendEntry(UserEntry, b.id, {
        model: [{ role: 'user', content: 'x'.repeat(historyBytes + 1) }],
      }),
    ctx,
  );
  await assert.rejects(sessionView(ws, harness, 'list'), /size limit/);
  const scan = t.mock.method(harness, 'commit', () => {
    throw new Error('identity-wide scan forbidden');
  });
  assert.equal(
    (await sessionView(ws, harness, 'show', ref)).text,
    'A evidence canary',
  );
  assert.equal(
    (await sourceEntry(ws, harness, `pi:${ref}`)).entry,
    'A evidence canary',
  );
  scan.mock.restore();
  await assert.rejects(
    sessionView(ws, harness, 'show', ref.replace(':alpha:', ':beta:')),
    /session not found/,
  );
  await assert.rejects(
    sessionView(
      ws,
      harness,
      'show',
      ref.replace(ws.binding.workspace, '00000000-0000-4000-8000-000000000001'),
    ),
    /session not found/,
  );
  const original = a.commit.bind(a);
  t.mock.method(a, 'commit', (fn) =>
    original(
      async (tx) =>
        fn(
          new Proxy(tx, {
            get(target, key) {
              if (key === 'conversation')
                return async (id) => ({
                  id,
                  owner: { conversationId: b.id, taskId: 99 },
                });
              const value = target[key];
              return typeof value === 'function' ? value.bind(target) : value;
            },
          }),
        ),
      ctx,
    ),
  );
  t.mock.method(harness, 'conversation', async (id) => (id === a.id ? a : b));
  await assert.rejects(
    sessionView(ws, harness, 'show', ref),
    /session not found/,
  );
});

test('unanswered replay pages its own correction and excludes a later request correction', async (t) => {
  const ws = fixture(t);
  const path = join(ws.root, 'workspace.json');
  const config = JSON.parse(readFileSync(path));
  const store = new MemoryStore(ws);
  const runtime = await openRuntime(store, model, clock);
  t.after(() => runtime.close());
  const before = store.show(fact);
  const prompt = (body, replace) =>
    JSON.stringify({
      call: {
        name: 'memory_correct',
        arguments: {
          id: fact,
          revision: store.show(fact).revision,
          body,
          replace,
          reason: 'Update the saved fact.',
        },
      },
    });
  // One turn is enough for the core memory_correct call, not for answering it,
  // so this request still ends on the turn limit.
  config.interactiveMaxTurns = 1;
  writeFileSync(path, JSON.stringify(config));
  const a = await runtime.turn(
    {
      request: 'request-a',
      prompt: prompt(
        'A corrected evidence.',
        'ALPHA_PRIVATE prefers black tea.',
      ),
    },
    async (_, conv) => {
      await conv.commit(async (tx) => {
        for (let i = 0; i < 140; i++)
          await tx.appendEntry(SystemEntry, conv.id, {});
      }, ctx);
    },
  );
  assert.equal(a.reason, 'turn_limit');
  assert.notEqual(store.show(fact).revision, before.revision);
  assert.equal(
    store.show(fact).body.trimEnd(),
    'A corrected evidence. See [[fixture-note]].',
  );
  assert.equal(a.corrections.length, 1);
  const aOutput = a.corrections;
  config.interactiveMaxTurns = 2;
  writeFileSync(path, JSON.stringify(config));
  const b = await runtime.turn({
    request: 'request-b',
    prompt: prompt('B corrected evidence.', 'A corrected evidence.'),
  });
  assert.equal(b.status, 'done');
  assert.equal(
    store.show(fact).body.trimEnd(),
    'B corrected evidence. See [[fixture-note]].',
  );
  assert.equal(b.corrections.length, 1);
  assert.notDeepEqual(b.corrections, aOutput);
  const replayA = await runtime.turn({
    request: 'request-a',
    prompt: 'ignored replay input',
  });
  const replayB = await runtime.turn({
    request: 'request-b',
    prompt: 'ignored replay input',
  });
  assert.deepEqual(replayA.corrections, aOutput);
  assert.deepEqual(replayB.corrections, b.corrections);
});

test('ordinary turn uses native conversation usage while cumulative usage remains explicit', async (t) => {
  const ws = fixture(t);
  const store = new MemoryStore(ws);
  let runtime = await openRuntime(store, model, clock);
  t.after(() => runtime.close());
  const probe = await Harness.open(
    new MemoryStorage(),
    { models: createModels(), registry: createRegistry() },
    ctx,
  );
  const proto = Object.getPrototypeOf(probe);
  await probe.close(ctx);
  const usage = t.mock.method(proto, 'usage', () => {
    throw new Error('identity-wide usage scan forbidden');
  });
  const first = await runtime.turn({
    request: 'ordinary',
    prompt: 'Synthetic request.',
  });
  assert.equal(first.status, 'done');
  assert.ok(first.usage.models['scripted/fixture']);
  for (let i = 0; i < 24; i++) await runtime.newSession();
  const created = await runtime.newSession();
  await runtime.close();
  runtime = await openRuntime(store, model, clock);
  const secondId = Number(created.ref.split(':').at(-1));
  const second = await runtime.turn(
    { request: 'ordinary-second', prompt: 'Another request.' },
    undefined,
    secondId,
    true,
  );
  assert.equal(second.status, 'done');
  assert.equal(usage.mock.callCount(), 0);
  usage.mock.restore();
  const total = await runtime.usage();
  assert.equal(
    total.models['scripted/fixture'].input,
    first.usage.models['scripted/fixture'].input +
      second.usage.models['scripted/fixture'].input,
  );
});
