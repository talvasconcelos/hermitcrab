import assert from 'node:assert/strict';
import {
  cpSync,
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
import { main } from '../dist/cli.js';
import { MemoryStore } from '../dist/memory/store.js';
import { informativeTerms, terms } from '../dist/memory/notes.js';
import { Workspace } from '../dist/workspace.js';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-variants-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('./fixture', import.meta.url), root, { recursive: true });
  const ws = new Workspace(root, 'alpha');
  mkdirSync(ws.identityRoot, { recursive: true });
  writeFileSync(join(ws.identityRoot, 'USER.md'), '# Local profile\n');
  writeFileSync(join(ws.identityRoot, 'IDENTITY.md'), 'Name: Helper\n');
  return { root, ws, store: new MemoryStore(ws) };
}

const add = (store, title, body) =>
  store.create({
    category: 'facts',
    title,
    body,
    source: 'synthetic:variants',
  });

test('retrieval tokens are Unicode-segmented and contain no number-word, exercise or stopword mapping', async (t) => {
  const { store } = fixture(t);
  assert.deepEqual(terms('dois cafés'), ['dois', 'cafes']);
  assert.deepEqual(informativeTerms('What is the tea?'), [
    'what',
    'is',
    'the',
    'tea',
  ]);
  const cafes = await add(store, 'Dos cafés', 'Eu tomo dois cafés por dia.');
  const workout = await add(
    store,
    'Workout routine',
    'I work out at the gym every Monday and Wednesday.',
  );
  const friend = await add(
    store,
    'Tea preference note',
    'My friend prefers coffee in the morning.',
  );

  // Former number-word mapping: raw numeric token no longer equals a word.
  assert.deepEqual(store.recall('2'), []);
  assert.ok(
    store
      .recall('2', undefined, 5, undefined, ['dois'])
      .some((row) => row.id === cafes.id),
  );

  // Former exercise synonym mapping: raw "exercise" no longer joins "work out".
  assert.deepEqual(store.recall('exercise'), []);
  assert.ok(
    store
      .recall('exercise', undefined, 5, undefined, ['work out at the gym'])
      .some((row) => row.id === workout.id),
  );

  // Former question stopword filter and first-person/other-person penalty.
  const contextRecall = store.recall(
    'What is my tea preference?',
    undefined,
    5,
    { previous: '' },
  );
  assert.ok(contextRecall.some((row) => row.id === friend.id));

  // Deterministic ties and exact-key substring retrieval remain available.
  const linden = await add(store, 'Linden brief', 'The Linden brief is due.');
  assert.ok(store.recall('Lind').some((row) => row.id === linden.id));
  assert.deepEqual(store.recall('Linden brief'), store.recall('Linden brief'));
});

test('bounded local query variants reject invalid structure and stay local', async (t) => {
  const { root, store } = fixture(t);
  const record = await add(store, 'Morning stretch', 'I exercise at home.');
  for (const variants of [
    Array.from({ length: 6 }, () => 'home'),
    ['x'.repeat(201)],
    ['ok', ''],
    [42],
  ])
    assert.throws(
      () => store.recall('home', undefined, 5, undefined, variants),
      /invalid recall query variants/,
    );
  const facts = join(
    new Workspace(root, 'alpha').identityRoot,
    'memory',
    'facts',
  );
  const before = readdirSync(facts).sort();
  const rows = store.recall('stretch', undefined, 5, undefined, [
    'exercise at home',
    'stretch routine',
  ]);
  assert.ok(rows.some((row) => row.id === record.id));
  const after = readdirSync(facts).sort();
  assert.deepEqual(after, before);
  assert.deepEqual(
    rows,
    store.recall('stretch', undefined, 5, undefined, [
      'exercise at home',
      'stretch routine',
    ]),
  );
});

test('memory_recall tool accepts bounded variants through the existing recall seam', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'hc-variants-tool-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const out = t.mock.method(console, 'log', () => {});
  const err = t.mock.method(console, 'error', () => {});
  const cli = async (args) => {
    out.mock.resetCalls();
    err.mock.resetCalls();
    const code = await main([
      '--workspace',
      root,
      '--identity',
      'alpha',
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
  const value = JSON.parse(readFileSync(config, 'utf8'));
  value.identities.alpha.model = { provider: 'scripted', modelId: 'fixture' };
  writeFileSync(config, JSON.stringify(value, null, 2) + '\n');
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const record = await store.create({
    category: 'facts',
    title: 'Workout routine',
    body: 'I work out at the gym.',
    source: 'owner:variants',
  });
  const prompt = JSON.stringify({
    call: {
      name: 'memory_recall',
      arguments: { query: 'exercise', variants: ['work out at the gym'] },
    },
  });
  const result = await cli([
    'turn',
    'scripted',
    'fixture',
    'variants-recall',
    prompt,
  ]);
  assert.equal(result.code, 0, result.error);
  const answer = result.lines[0].answer
    .flatMap((message) => message.content)
    .map((part) => part.text)
    .join('');
  const rows = JSON.parse(answer);
  assert.ok(
    rows.some((row) => row.id === record.id),
    answer,
  );
});

test('an empty recall returns a retry hint and recent fact titles instead of silent absence', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'hc-recall-empty-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const out = t.mock.method(console, 'log', () => {});
  const err = t.mock.method(console, 'error', () => {});
  const cli = async (args) => {
    out.mock.resetCalls();
    err.mock.resetCalls();
    const code = await main([
      '--workspace',
      root,
      '--identity',
      'alpha',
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
  const value = JSON.parse(readFileSync(config, 'utf8'));
  value.identities.alpha.model = { provider: 'scripted', modelId: 'fixture' };
  writeFileSync(config, JSON.stringify(value, null, 2) + '\n');
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const record = await store.create({
    category: 'facts',
    title: 'Lunch tea',
    body: 'Para o lanche, Terra costuma levar rooibos sem açúcar.',
    source: 'owner:recall-empty',
  });
  const result = await cli([
    'turn',
    'scripted',
    'fixture',
    'empty-recall',
    JSON.stringify({
      call: { name: 'memory_recall', arguments: { query: 'chá' } },
    }),
  ]);
  assert.equal(result.code, 0, result.error);
  const answer = result.lines[0].answer
    .flatMap((message) => message.content)
    .map((part) => part.text)
    .join('');
  const payload = JSON.parse(answer);
  assert.equal(payload.status, 'no_match');
  assert.deepEqual(payload.matches, []);
  assert.match(payload.hint, /not proof the detail is not saved/i);
  assert.match(payload.hint, /variants/i);
  assert.ok(
    payload.recent_facts.some(
      (row) => row.id === record.id && row.title === 'Lunch tea',
    ),
    answer,
  );
});
