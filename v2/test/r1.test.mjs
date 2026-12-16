import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { MemoryStore } from '../dist/memory/store.js';
import { Workspace } from '../dist/workspace.js';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-r1-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('./fixture', import.meta.url), root, { recursive: true });
  const ws = new Workspace(root, 'alpha');
  mkdirSync(ws.identityRoot, { recursive: true });
  writeFileSync(join(ws.identityRoot, 'USER.md'), '# Local profile\n');
  writeFileSync(join(ws.identityRoot, 'IDENTITY.md'), 'Name: Helper\n');
  return new MemoryStore(ws);
}

const add = (store, title, body, source = 'synthetic:r1') =>
  store.create({ category: 'facts', title, body, source });

test('R1 workout retrieval normalizes work out/workouts and paraphrases without distractors, stale corrections or forgotten facts', async (t) => {
  const store = fixture(t);
  const workout = await add(
    store,
    'Workout routine',
    'I work out at the gym every Monday and Wednesday.',
  );
  const home = await add(
    store,
    'Morning stretch',
    'I exercise at home before breakfast.',
  );
  const location = await add(
    store,
    'Workout location',
    'I work out at the old gym.',
  );
  await store.correct(
    location.id,
    location.revision,
    'I work out at the home studio.',
    undefined,
    'synthetic:r1-correction',
  );
  const forgotten = await add(
    store,
    'Weight training',
    'I work out with weights on Friday.',
  );
  await store.forget(forgotten.id);
  const distractions = [
    await add(
      store,
      'Work meeting',
      'I work on the client report every Tuesday.',
    ),
    await add(store, 'About the trip', 'I wrote about the trip.'),
    await add(store, 'Checkout schedule', 'Checkout is at noon.'),
    await add(store, 'Working hours', 'I start working at nine.'),
  ];
  const expected = new Set([workout.id, home.id, location.id]);
  const excluded = new Set([
    forgotten.id,
    ...distractions.map((item) => item.id),
  ]);
  for (const query of [
    'work out',
    'workouts',
    'workout',
    'working out',
    'worked out',
    'Where do I work out?',
    'How often do I exercise?',
    'workout routine',
    'exercise',
  ]) {
    const results = store.recall(query);
    const ids = new Set(results.map((row) => row.id));
    for (const id of expected)
      assert.ok(ids.has(id), `${query}: missing ${id}`);
    for (const id of excluded)
      assert.equal(ids.has(id), false, `${query}: excluded ${id} returned`);
    assert.deepEqual(results, store.recall(query), `${query}: deterministic`);
    const corrected = results.find((row) => row.id === location.id);
    assert.match(corrected.excerpt, /home studio/);
    assert.doesNotMatch(corrected.excerpt, /old gym/);
  }
  assert.deepEqual(store.recall('weights'), []);
  const homeQuery = store.recall('home studio', 'facts');
  assert.ok(homeQuery.some((row) => row.id === location.id));
  assert.equal(homeQuery[0].id, location.id);

  const linden = await add(
    store,
    'Linden brief',
    'The Linden brief is due Friday.',
  );
  assert.ok(store.recall('Lind').some((row) => row.id === linden.id));
});
