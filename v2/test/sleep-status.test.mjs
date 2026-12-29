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
import { Audit } from '../dist/audit.js';
import { tickBackground } from '../dist/background.js';
import { operator } from '../dist/operator.js';
import { MemoryStore } from '../dist/memory/store.js';
import { openRuntime } from '../dist/pi/runtime.js';
import { Workspace } from '../dist/workspace.js';
import { sse } from './helpers.mjs';

const localRef = { provider: 'ollama', modelId: 'lfm3:1.7b' };
const clock = () => Date.parse('2026-12-15T20:00:00Z');

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-sleep-status-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('./fixture', import.meta.url), root, { recursive: true });
  const path = join(root, 'workspace.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  config.models = { local: localRef };
  config.defaultModel = 'local';
  delete config.identities.alpha.model;
  delete config.identities.alpha.background;
  writeFileSync(path, JSON.stringify(config, null, 2) + '\n');
  const ws = new Workspace(root, 'alpha');
  rmSync(join(ws.identityRoot, 'memory'), { recursive: true, force: true });
  writeFileSync(join(ws.identityRoot, 'USER.md'), '# Local profile\n');
  writeFileSync(join(ws.identityRoot, 'IDENTITY.md'), 'Name: Helper\n');
  return { root, ws, store: new MemoryStore(ws) };
}

async function status(root) {
  const ws = new Workspace(root, 'alpha');
  const store = new MemoryStore(ws);
  const value = await operator('status', [], {
    ws,
    store,
    trail: new Audit(join(ws.system, 'audit')),
    clock,
    json: true,
  });
  assert.ok(value);
  const { json, text } = value;
  return { json, text };
}

test('status reports chat memory and Sleep independently with Sleep off', async (t) => {
  const { root } = await fixture(t);
  const report = await status(root);
  assert.equal(report.json.background, 'off');
  assert.equal(report.json.memory.chat, 'on');
  assert.equal(report.json.sleep.enabled, false);
  assert.match(report.text, /Memory\s+chat: on \(facts, profiles, recall\)/);
  assert.match(report.text, /Sleep\s+off; no attempts yet/);
  assert.match(report.text, /next eligible never \(disabled\)/);
  assert.match(report.text, /Channel receipts 0/);
  assert.doesNotMatch(report.text, /^Receipts/m);
  assert.doesNotMatch(report.text, /Memory\s+off/);
  assert.doesNotMatch(report.text, /Memory\s+sleep:/);
});

test('chat recall works with Sleep disabled', async (t) => {
  const { root, store } = await fixture(t);
  const saved = await store.create({
    category: 'facts',
    title: 'Oolong breakfast',
    body: 'I prefer oolong at breakfast every morning.',
    source: 'owner:test',
  });
  assert.ok('id' in saved);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const payload = JSON.parse(init.body);
    requests.push(payload);
    if (requests.length === 1)
      return sse(
        { tool: 'memory_recall', args: { query: 'oolong', category: 'facts' } },
        'tool_calls',
        localRef.modelId,
      );
    return sse(
      'You prefer oolong at breakfast every morning.',
      'stop',
      localRef.modelId,
    );
  });
  const runtime = await openRuntime(store, localRef, clock);
  try {
    const result = await runtime.turn({
      request: 'sleep-recall',
      prompt: 'What do I prefer for breakfast?',
    });
    assert.equal(result.status, 'done');
  } finally {
    await runtime.close();
  }
  assert.equal(requests.length, 2);
  assert.ok(
    requests[0].tools.some(
      ({ function: tool }) => tool.name === 'memory_recall',
    ),
  );
  const tool = requests[1].messages.findLast(
    (message) => message.role === 'tool',
  );
  assert.ok(tool);
  const content =
    typeof tool.content === 'string'
      ? tool.content
      : JSON.stringify(tool.content);
  assert.match(content, /I prefer oolong at breakfast every morning\./);
  assert.deepEqual(await tickBackground(store, clock, () => localRef), {});
  assert.equal(requests.length, 2);
  const report = await status(root);
  assert.equal(report.json.memory.chat, 'on');
  assert.equal(report.json.sleep.enabled, false);
});
