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
  const dir = join(store.ws.system, 'extraction', 'alpha');
  mkdirSync(dir, { recursive: true });
  for (const row of rows)
    writeFileSync(
      join(dir, sha(row.key) + '.json'),
      JSON.stringify(row) + '\n',
    );
  return dir;
}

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
    const scan = join(store.ws.system, 'extraction', 'alpha', 'scan.json');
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
  const dir = join(store.ws.system, 'extraction', 'alpha');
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
      join(
        restored.ws.system,
        'extraction',
        'alpha',
        'consumed',
        sha(ref) + '.json',
      ),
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
    if (!(failure instanceof BackgroundUnavailable)) {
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
  writeFileSync(
    join(dir, 'scan.json'),
    JSON.stringify({ workspace: 'foreign', identity: 'alpha' }),
  );
  await assert.rejects(
    tickBackground(store, clock, model),
    /invalid background scan binding/,
  );
  assert.equal(
    readdirSync(dir).filter((name) => /^[a-f0-9]{64}\.json$/.test(name)).length,
    0,
  );
});
