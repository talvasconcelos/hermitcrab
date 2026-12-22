import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { tickBackground } from '../dist/background.js';
import { MemoryStore } from '../dist/memory/store.js';
import { openRuntime } from '../dist/pi/runtime.js';
import { scriptedRef } from '../dist-test/scripted.js';
import { Workspace } from '../dist/workspace.js';
import { sse } from './helpers.mjs';

const localRef = { provider: 'ollama', modelId: 'lfm3:1.7b' };
const day1 = Date.parse('2026-12-14T16:00:00Z');
const sameDay = Date.parse('2026-12-14T17:00:00Z');
const day2 = Date.parse('2026-12-15T05:10:00Z');
const day3 = Date.parse('2026-12-16T05:10:00Z');
const day4 = Date.parse('2026-12-17T05:10:00Z');

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-sleep-retry-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('./fixture', import.meta.url), root, { recursive: true });
  const path = join(root, 'workspace.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  config.models = { local: localRef };
  config.defaultModel = 'local';
  delete config.identities.alpha.model;
  config.identities.alpha.timezone = 'America/New_York';
  config.identities.alpha.background = { sleep: true };
  writeFileSync(path, JSON.stringify(config, null, 2) + '\n');
  const ws = new Workspace(root, 'alpha');
  rmSync(join(ws.identityRoot, 'memory'), { recursive: true, force: true });
  writeFileSync(join(ws.identityRoot, 'USER.md'), '# Local profile\n');
  writeFileSync(join(ws.identityRoot, 'IDENTITY.md'), 'Name: Helper\n');
  return root;
}

async function seedTurn(root, prompt, id, at) {
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const runtime = await openRuntime(store, scriptedRef, () => at);
  try {
    const result = await runtime.turn({ request: id, prompt });
    assert.equal(result.status, 'done');
  } finally {
    await runtime.close();
  }
}

function storeAt(root) {
  return new MemoryStore(new Workspace(root, 'alpha'));
}

function admission(root, day) {
  return JSON.parse(
    readFileSync(
      join(
        new Workspace(root, 'alpha').state,
        'sleep',
        'admissions',
        `${day}.json`,
      ),
      'utf8',
    ),
  );
}

function consumed(root) {
  const dir = join(new Workspace(root, 'alpha').state, 'sleep', 'consumed');
  return existsSync(dir) ? readdirSync(dir).length : 0;
}

test('truncation and repeated failures carry oldest evidence forward without partial writes or second charge', async (t) => {
  const root = await fixture(t);
  await seedTurn(
    root,
    'I prefer oolong at breakfast every morning.',
    'oldest',
    Date.parse('2026-12-14T15:00:00Z'),
  );
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const payload = JSON.parse(init.body);
    requests.push(payload);
    if (requests.length <= 2)
      return sse(
        '{"facts":[{"turn":1,"sentence":1}],"merges":[',
        'length',
        localRef.modelId,
        { prompt_tokens: 150, completion_tokens: 2048, total_tokens: 2198 },
      );
    return sse(
      JSON.stringify({
        facts: [
          {
            turn: 1,
            sentence: 1,
            decision: 'store',
            sensitivity: 'ordinary',
            consent: 'explicit',
          },
          {
            turn: 2,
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
      { prompt_tokens: 150, completion_tokens: 200, total_tokens: 350 },
    );
  });

  const tick = (time) =>
    tickBackground(
      storeAt(root),
      () => time,
      () => localRef,
    );

  assert.deepEqual(await tick(day1), { sleep: 'failed' });
  assert.equal(requests.length, 1);
  assert.equal(storeAt(root).list('facts').length, 0);
  assert.equal(consumed(root), 0);
  let first = admission(root, '2026-12-14');
  assert.equal(first.status, 'failed');
  assert.equal(first.reason, 'truncated');
  assert.equal(first.attempts, 1);
  assert.equal(first.usage.models['ollama/lfm3:1.7b'].input, 150);
  assert.equal(first.usage.models['ollama/lfm3:1.7b'].output, 2048);
  const firstEvidence = JSON.parse(
    requests[0].messages.findLast((message) => message.role === 'user').content,
  );
  assert.equal(
    firstEvidence.turns[0].user,
    'I prefer oolong at breakfast every morning.',
  );

  assert.deepEqual(await tick(sameDay), { sleep: 'budget' });
  assert.equal(requests.length, 1);
  first = admission(root, '2026-12-14');
  assert.equal(first.reason, 'truncated');
  await seedTurn(
    root,
    'I prefer jasmine tea in the afternoon.',
    'newer',
    Date.parse('2026-12-14T16:15:00Z'),
  );

  assert.deepEqual(await tick(day2), { sleep: 'failed' });
  assert.equal(requests.length, 2);
  assert.equal(storeAt(root).list('facts').length, 0);
  assert.equal(consumed(root), 0);
  const second = admission(root, '2026-12-15');
  assert.equal(second.status, 'failed');
  assert.equal(second.reason, 'truncated');
  assert.equal(second.attempts, 1);
  assert.equal(second.usage.models['ollama/lfm3:1.7b'].input, 150);
  const secondEvidence = JSON.parse(
    requests[1].messages.findLast((message) => message.role === 'user').content,
  );
  assert.deepEqual(
    secondEvidence.turns.map((turn) => turn.user),
    [
      'I prefer oolong at breakfast every morning.',
      'I prefer jasmine tea in the afternoon.',
    ],
  );

  assert.deepEqual(await tick(day3), { sleep: 'complete' });
  assert.equal(requests.length, 3);
  const thirdEvidence = JSON.parse(
    requests[2].messages.findLast((message) => message.role === 'user').content,
  );
  assert.deepEqual(
    thirdEvidence.turns.map((turn) => turn.user),
    [
      'I prefer oolong at breakfast every morning.',
      'I prefer jasmine tea in the afternoon.',
    ],
  );
  const after = storeAt(root);
  const facts = after.list('facts').map((row) => after.show(row.id));
  assert.equal(facts.length, 2);
  assert.deepEqual(facts.map((fact) => fact.body.trim()).sort(), [
    'I prefer jasmine tea in the afternoon.',
    'I prefer oolong at breakfast every morning.',
  ]);
  assert.equal(consumed(root), 2);
  const third = admission(root, '2026-12-16');
  assert.equal(third.status, 'complete');
  assert.equal(third.attempts, 1);
  assert.equal(third.outcomes['fact:0'].status, 'applied');
  assert.equal(third.outcomes['fact:1'].status, 'applied');
  assert.equal(admission(root, '2026-12-14').status, 'failed');
  assert.equal(admission(root, '2026-12-15').status, 'failed');

  assert.deepEqual(await tick(day3 + 3_600_000), { sleep: 'budget' });
  assert.equal(requests.length, 3);
  assert.deepEqual(await tick(day4), { sleep: 'unchanged' });
  assert.equal(requests.length, 3);
  assert.equal(storeAt(root).list('facts').length, 2);
  assert.equal(consumed(root), 2);
  assert.deepEqual(
    readdirSync(
      join(new Workspace(root, 'alpha').state, 'sleep', 'admissions'),
    ).sort(),
    ['2026-12-14.json', '2026-12-15.json', '2026-12-16.json'],
  );
});
