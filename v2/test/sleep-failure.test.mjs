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
import { test } from 'node:test';
import { tickBackground } from '../dist/background.js';
import { main } from '../dist/cli.js';
import { MemoryStore } from '../dist/memory/store.js';
import { openRuntime } from '../dist/pi/runtime.js';
import { scriptedRef } from '../dist-test/scripted.js';
import { Workspace } from '../dist/workspace.js';
import { sse } from './helpers.mjs';

const localRef = { provider: 'ollama', modelId: 'lfm3:1.7b' };
const now = Date.parse('2026-12-14T20:00:00Z');
const clock = () => now;

async function fixture(t, enabled = true) {
  const root = mkdtempSync(join(tmpdir(), 'hc-sleep-failure-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('./fixture', import.meta.url), root, { recursive: true });
  const path = join(root, 'workspace.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  config.models = { local: localRef };
  config.defaultModel = 'local';
  delete config.identities.alpha.model;
  if (enabled) config.identities.alpha.background = { sleep: true };
  else delete config.identities.alpha.background;
  writeFileSync(path, JSON.stringify(config));
  const ws = new Workspace(root, 'alpha');
  rmSync(join(ws.identityRoot, 'memory'), { recursive: true, force: true });
  writeFileSync(join(ws.identityRoot, 'USER.md'), '# Local profile\n');
  writeFileSync(join(ws.identityRoot, 'IDENTITY.md'), 'Name: Helper\n');
  return root;
}

async function seedTurn(store, prompt, requestId, at) {
  const runtime = await openRuntime(store, scriptedRef, () => at);
  try {
    const result = await runtime.turn({ request: requestId, prompt });
    assert.equal(result.status, 'done');
  } finally {
    await runtime.close();
  }
}

function cliRunner(t, root) {
  const log = t.mock.method(console, 'log', () => {});
  const error = t.mock.method(console, 'error', () => {});
  return async (args, time = clock, identity = 'alpha') => {
    log.mock.resetCalls();
    error.mock.resetCalls();
    const code = await main(
      ['--workspace', root, '--identity', identity, ...args],
      undefined,
      time,
    );
    const lines = log.mock.calls.map((call) => call.arguments[0]);
    return {
      code,
      lines,
      out: lines.join('\n'),
      err: error.mock.calls.flatMap((call) => call.arguments).join('\n'),
    };
  };
}

test('status exposes the last Sleep failure and keeps it across a budget tick', async (t) => {
  const root = await fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  await seedTurn(
    store,
    'I prefer oolong at breakfast every morning.',
    'sleep-fail',
    now - 31 * 60_000,
  );
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return sse('{"facts":["S2_FAILURE_CANARY', 'length', localRef.modelId, {
      prompt_tokens: 150,
      completion_tokens: 2048,
      total_tokens: 2198,
    });
  });
  assert.deepEqual(await tickBackground(store, clock, () => localRef), {
    sleep: 'failed',
  });
  assert.equal(calls, 1);
  const run = cliRunner(t, root);
  const first = await run(['status', '--json']);
  assert.equal(first.code, 0, first.err);
  const before = JSON.parse(first.out);
  assert.equal(before.background, 'sleep: ollama/lfm3:1.7b (local)');
  assert.equal(before.sleep.enabled, true);
  assert.equal(before.sleep.last.day, '2026-12-14');
  assert.equal(before.sleep.last.status, 'failed');
  assert.equal(before.sleep.last.reason, 'truncated');
  assert.deepEqual(before.sleep.last.model, localRef);
  const usage = before.sleep.last.usage.models['ollama/lfm3:1.7b'];
  assert.equal(usage.input, 150);
  assert.equal(usage.output, 2048);
  assert.deepEqual(before.sleep.last.applied, []);
  assert.deepEqual(before.sleep.last.outcomes, {});
  assert.deepEqual(before.sleep.pendingEvidence, {
    turns: 1,
    notes: 0,
    pairs: 0,
  });
  assert.deepEqual(before.sleep.nextEligibility, {
    at: '2026-12-15T00:00:00.000Z',
    reason: 'daily-budget',
  });
  const human = await run(['status']);
  assert.match(human.out, /Memory\s+chat: on \(facts, profiles, recall\)/);
  assert.match(
    human.out,
    /Sleep\s+ollama\/lfm3:1\.7b \(local\); last 2026-12-14 failed \(truncated\); model ollama\/lfm3:1\.7b; usage ollama\/lfm3:1\.7b 150 in\/2048 out\/2198 total; applied none; pending evidence 1 turns\/0 notes\/0 pairs; next eligible 2026-12-15T00:00:00\.000Z \(daily-budget\)/,
  );

  const later = () => now + 3_600_000;
  assert.deepEqual(await tickBackground(store, later, () => localRef), {
    sleep: 'budget',
  });
  assert.equal(calls, 1);
  const second = await run(['status', '--json'], later);
  assert.equal(second.code, 0, second.err);
  const after = JSON.parse(second.out);
  assert.deepEqual(after.sleep, before.sleep);
  assert.equal(after.background, before.background);
  assert.equal(after.workspace.id, before.workspace.id);
  assert.equal(after.model.modelId, localRef.modelId);
  assert.equal(typeof after.sessions, 'string');
  assert.ok(after.reminders);
  assert.ok(after.gateway);
});

test('status reports applied changes, usage and next eligibility', async (t) => {
  const root = await fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  await seedTurn(
    store,
    'I prefer oolong at breakfast every morning.',
    'sleep-complete',
    now - 31 * 60_000,
  );
  t.mock.method(globalThis, 'fetch', async () =>
    sse(
      JSON.stringify({
        facts: [
          {
            turn: 1,
            sentence: 1,
            decision: 'store',
            sensitivity: 'ordinary',
            consent: 'explicit',
          },
        ],
        merges: [],
        lesson: null,
        journal: null,
      }),
      'stop',
      localRef.modelId,
      { prompt_tokens: 120, completion_tokens: 25, total_tokens: 145 },
    ),
  );
  assert.deepEqual(await tickBackground(store, clock, () => localRef), {
    sleep: 'complete',
  });
  const run = cliRunner(t, root);
  const status = await run(['status', '--json']);
  assert.equal(status.code, 0, status.err);
  const report = JSON.parse(status.out);
  assert.equal(report.sleep.last.status, 'complete');
  assert.equal(report.sleep.last.reason, null);
  assert.deepEqual(report.sleep.last.model, localRef);
  const usage = report.sleep.last.usage.models['ollama/lfm3:1.7b'];
  assert.equal(usage.input, 120);
  assert.equal(usage.output, 25);
  assert.deepEqual(report.sleep.last.applied, ['fact:0']);
  assert.equal(report.sleep.last.outcomes['fact:0'].status, 'applied');
  assert.ok(report.sleep.last.outcomes['fact:0'].id);
  assert.deepEqual(report.sleep.pendingEvidence, {
    turns: 0,
    notes: 0,
    pairs: 0,
  });
  assert.deepEqual(report.sleep.nextEligibility, {
    at: '2026-12-15T00:00:00.000Z',
    reason: 'daily-budget',
  });
  const human = await run(['status']);
  assert.match(human.out, /Memory\s+chat: on \(facts, profiles, recall\)/);
  assert.match(
    human.out,
    /Sleep\s+ollama\/lfm3:1\.7b \(local\); last 2026-12-14 complete; model ollama\/lfm3:1\.7b; usage ollama\/lfm3:1\.7b 120 in\/25 out\/145 total; applied fact:0; pending evidence 0 turns\/0 notes\/0 pairs; next eligible 2026-12-15T00:00:00\.000Z \(daily-budget\)/,
  );
});

test('status shows idle and off eligibility without breaking the legacy background field', async (t) => {
  const root = await fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const activeAt = now - 10 * 60_000;
  await seedTurn(
    store,
    'I prefer oolong at breakfast every morning.',
    'sleep-idle',
    activeAt,
  );
  const run = cliRunner(t, root);
  const idle = await run(['status', '--json']);
  assert.equal(idle.code, 0, idle.err);
  const idleReport = JSON.parse(idle.out);
  assert.equal(idleReport.background, 'sleep: ollama/lfm3:1.7b (local)');
  assert.equal(idleReport.memory.chat, 'on');
  assert.equal(idleReport.sleep.last, null);
  assert.deepEqual(idleReport.sleep.pendingEvidence, {
    turns: 0,
    notes: 0,
    pairs: 0,
  });
  assert.deepEqual(idleReport.sleep.nextEligibility, {
    at: new Date(activeAt + 30 * 60_000).toISOString(),
    reason: 'idle',
  });
  const readyAt = now + 21 * 60_000;
  const ready = await run(['status', '--json'], () => readyAt);
  assert.equal(ready.code, 0, ready.err);
  assert.deepEqual(JSON.parse(ready.out).sleep.nextEligibility, {
    at: new Date(readyAt).toISOString(),
    reason: 'ready',
  });

  const offRoot = await fixture(t, false);
  const offRun = cliRunner(t, offRoot);
  const off = await offRun(['status', '--json']);
  assert.equal(off.code, 0, off.err);
  const offReport = JSON.parse(off.out);
  assert.equal(offReport.background, 'off');
  assert.equal(offReport.memory.chat, 'on');
  assert.equal(offReport.sleep.enabled, false);
  assert.equal(offReport.sleep.last, null);
  assert.deepEqual(offReport.sleep.nextEligibility, {
    at: null,
    reason: 'disabled',
  });
});
