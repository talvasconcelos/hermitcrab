import assert from 'node:assert/strict';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { MemoryStore } from '../dist/memory/store.js';
import { instructions } from '../dist/pi/guidance.js';
import { coreTools } from '../dist/pi/runtime.js';
import {
  Reminders,
  reminderReceipts,
  tickReminders,
} from '../dist/reminders.js';
import { Workspace } from '../dist/workspace.js';

const clock = () => Date.parse('2026-12-19T12:00:00Z');
const body =
  'Sophie has soccer practice Tuesday at 5:30 at Cedar Park and games Saturday mornings. Mateo has piano with Ms. Kim Monday at 4:15. June is at preschool Monday, Wednesday, and Friday, with pickup at 3.';
const corrected =
  "Sophie has soccer practice Tuesday at 5:30 at Cedar Park and games Saturday mornings. Mateo's piano with Ms. Kim is Wednesday at 4:15, not Monday. June is at preschool Monday, Wednesday, and Friday, with pickup at 3.";
const familyReplace = 'Mateo has piano with Ms. Kim Monday at 4:15.';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-props-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('../test/fixture', import.meta.url), root, {
    recursive: true,
  });
  const configPath = join(root, 'workspace.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  config.identities.alpha.timezone = 'America/Los_Angeles';
  writeFileSync(configPath, JSON.stringify(config, null, 2));
  const ws = new Workspace(root, 'alpha');
  mkdirSync(ws.identityRoot, { recursive: true });
  writeFileSync(join(ws.identityRoot, 'USER.md'), '# Local profile\n');
  writeFileSync(join(ws.identityRoot, 'IDENTITY.md'), 'Name: Helper\n');
  return { root, ws, store: new MemoryStore(ws) };
}

test('P1 state: record and reminder shapes carry the fields the properties name', async (t) => {
  const { ws, store } = fixture(t);
  const record = await store.create({
    category: 'facts',
    title: "Kids' weekly schedule",
    body,
    source: 'fixture:family',
  });
  const shown = store.show(record.id);
  assert.equal(typeof shown.id, 'string');
  assert.equal(typeof shown.body, 'string');
  assert.match(shown.revision, /^[a-f0-9]{64}$/);
  assert.deepEqual(store.provenance(record.id), ['fixture:family']);
  const reminder = new Reminders(ws, clock).create({
    kind: 'at',
    at: '2026-12-20T15:15:00Z',
    title: 'Field-trip form',
    body: "Put Sophie's signed field-trip form in her backpack.",
  });
  const listed = new Reminders(ws, clock).list(reminder.id);
  assert.equal(listed.status, 'active');
  assert.equal(listed.next_due_at, '2026-12-20T15:15:00.000Z');
  assert.equal(listed.schedule.kind, 'at');
  assert.deepEqual([...coreTools('A')].length, 9);
  assert.deepEqual([...coreTools('B')].length, 8);
});

test('P2 transitions: sentence correction, full recall and reminder visibility reach their new state', async (t) => {
  const { ws, store } = fixture(t);
  const record = await store.create({
    category: 'facts',
    title: "Kids' weekly schedule",
    body,
    source: 'fixture:family',
  });
  const before = store.show(record.id);
  const result = await store.correct(
    record.id,
    before.revision,
    "Mateo's piano with Ms. Kim is Wednesday at 4:15, not Monday.",
    'task',
    'pi:task',
    { append: false, replace: 'Mateo has piano with Ms. Kim Monday at 4:15.' },
  );
  assert.equal(result.status, 'corrected');
  const after = store.show(record.id);
  assert.equal(after.body, corrected);
  assert.notEqual(after.revision, before.revision);
  assert.match(after.body, /Sophie has soccer practice/);
  assert.match(after.body, /June is at preschool/);
  const recalled = store.recall(
    'June preschool pickup Greenway grocery',
    'facts',
  );
  assert.equal(recalled.length, 1);
  assert.equal(recalled[0].id, record.id);
  assert.equal(recalled[0].body, corrected);
  assert.equal(recalled[0].revision, after.revision);
  new Reminders(ws, clock).create({
    kind: 'at',
    at: '2026-12-20T15:15:00Z',
    title: 'Field-trip form',
    body: "Put Sophie's signed field-trip form in her backpack.",
  });
  const prompt = instructions(ws, clock, 'p2', store, 'reminders');
  assert.match(
    prompt.turn,
    /Scheduled reminders \(not tasks\):[\s\S]*Field-trip form/,
  );
});

test('P3 preconditions: stale, ambiguous and collapsing corrections are refused unchanged', async (t) => {
  const { store } = fixture(t);
  const record = await store.create({
    category: 'facts',
    title: "Kids' weekly schedule",
    body,
    source: 'fixture:family',
  });
  const before = store.show(record.id);
  await assert.rejects(
    store.correct(
      record.id,
      'a'.repeat(64),
      "Mateo's piano is Wednesday.",
      't',
      'pi:t',
      {
        append: false,
        replace: 'Mateo has piano with Ms. Kim Monday at 4:15.',
      },
    ),
    /stale revision/,
  );
  await assert.rejects(
    store.correct(
      record.id,
      before.revision,
      "Mateo's piano is Wednesday.",
      't',
      'pi:t',
      { append: false, replace: 'not in the record' },
    ),
    /old paragraph or sentence/,
  );
  await assert.rejects(
    store.correct(
      record.id,
      before.revision,
      "Mateo's piano is Wednesday.",
      't',
      'pi:t',
      { append: false, replace: body },
    ),
    /whole multi-sentence paragraph/,
  );
  await assert.rejects(
    store.correct(
      record.id,
      before.revision,
      'Sophie has soccer practice Tuesday at 5:30 at Cedar Park and games Saturday mornings. Mateo has piano with Ms. Kim Wednesday at 4:15.',
      't',
      'pi:t',
      {
        append: false,
        replace: 'Mateo has piano with Ms. Kim Monday at 4:15.',
      },
    ),
    /must not repeat the record/,
  );
  assert.deepEqual(store.show(record.id), before);
});

test('P4 postconditions: correction keeps siblings, adds provenance and undo restores exact bytes', async (t) => {
  const { store } = fixture(t);
  const record = await store.create({
    category: 'facts',
    title: "Kids' weekly schedule",
    body,
    source: 'fixture:family',
  });
  const before = store.show(record.id);
  const result = await store.correct(
    record.id,
    before.revision,
    "Mateo's piano with Ms. Kim is Wednesday at 4:15, not Monday.",
    'task',
    'pi:task',
    { append: false, replace: 'Mateo has piano with Ms. Kim Monday at 4:15.' },
  );
  assert.equal(result.status, 'corrected');
  assert.equal(store.show(record.id).body, corrected);
  const provenance = store.provenance(record.id);
  assert.deepEqual(provenance, ['fixture:family', 'pi:task']);
  await store.undo(record.id);
  assert.deepEqual(store.show(record.id), before);
  const whole = await store.correct(
    record.id,
    before.revision,
    corrected,
    'task2',
    'pi:task2',
    { append: false, replace: 'Mateo has piano with Ms. Kim Monday at 4:15.' },
  );
  assert.equal(whole.status, 'corrected');
  assert.equal(store.show(record.id).body, corrected);
  assert.equal(corrected.split('Sophie has soccer practice').length, 2);
  assert.equal(corrected.split('June is at preschool').length, 2);
  await store.undo(record.id);
  assert.deepEqual(store.show(record.id), before);
});

test('P5 invariants: context stays within 2600 bytes and another identity sees nothing', async (t) => {
  const { root, ws, store } = fixture(t);
  for (let i = 0; i < 8; i++)
    await store.create({
      category: 'facts',
      title: `Filler ${i}`,
      body: `Filler detail ${i}: ${'arrange prints labels cash and bags for market day '.repeat(7)}`,
      source: `fixture:filler-${i}`,
    });
  new Reminders(ws, clock).create({
    kind: 'at',
    at: '2026-12-20T15:15:00Z',
    title: 'Field-trip form',
    body: "Put Sophie's signed field-trip form in her backpack.",
  });
  const prompt = instructions(ws, clock, 'p5', store, 'filler reminders');
  const context = prompt.turn.slice(
    prompt.turn.indexOf('Persistent context:\n') +
      'Persistent context:\n'.length,
  );
  assert.ok(Buffer.byteLength(context) <= 2600);
  assert.match(prompt.turn, /Field-trip form/);
  const beta = new MemoryStore(new Workspace(root, 'beta'));
  assert.equal(beta.recall('Filler').length, 0);
  assert.equal(beta.recall("Kids' weekly schedule").length, 0);
});

test('P6 liveness: a correction and a reminder survive a reopen and the due reminder delivers once', async (t) => {
  const { root, ws, store } = fixture(t);
  const record = await store.create({
    category: 'facts',
    title: "Kids' weekly schedule",
    body,
    source: 'fixture:family',
  });
  await store.correct(
    record.id,
    record.revision,
    "Mateo's piano with Ms. Kim is Wednesday at 4:15, not Monday.",
    'task',
    'pi:task',
    { append: false, replace: 'Mateo has piano with Ms. Kim Monday at 4:15.' },
  );
  let now = clock();
  const created = new Reminders(ws, () => now).create({
    kind: 'at',
    at: '2026-12-20T15:15:00Z',
    title: 'Field-trip form',
    body: "Put Sophie's signed field-trip form in her backpack.",
  });
  const reopened = new MemoryStore(new Workspace(root, 'alpha'));
  assert.equal(reopened.show(record.id).body, corrected);
  assert.equal(reopened.recall('piano Wednesday')[0]?.body, corrected);
  const reminders = new Reminders(new Workspace(root, 'alpha'), () => now);
  assert.equal(reminders.list(created.id).status, 'active');
  now = Date.parse('2026-12-20T15:15:05Z');
  await tickReminders(reminders);
  const receipt = reminderReceipts(new Workspace(root, 'alpha')).find(
    (row) => row.id === created.id,
  );
  assert.equal(receipt?.status, 'delivered');
  assert.equal(reminders.list(created.id).status, 'completed');
});
