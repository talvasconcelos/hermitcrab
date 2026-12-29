import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { MemoryStore } from '../dist/memory/store.js';
import { openRuntime } from '../dist/pi/runtime.js';
import { scriptedRef } from '../dist-test/scripted.js';
import { RecordStore } from '../dist/stores.js';
import { Workspace } from '../dist/workspace.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const env = { ...process.env, NODE_OPTIONS: '', OPENROUTER_API_KEY: '' };
const clock = () => Date.parse('2026-12-15T12:00:00Z');
let requests = 0;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-task-correction-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('./fixture', import.meta.url), root, { recursive: true });
  const ws = new Workspace(root, 'alpha');
  mkdirSync(ws.identityRoot, { recursive: true });
  writeFileSync(join(ws.identityRoot, 'USER.md'), '# Local profile\n');
  writeFileSync(join(ws.identityRoot, 'IDENTITY.md'), 'Name: Helper\n');
  return root;
}

async function scriptedTool(store, name, args) {
  const runtime = await openRuntime(store, scriptedRef, clock);
  try {
    const result = await runtime.turn({
      request: `c13-${++requests}`,
      prompt: JSON.stringify({ call: { name, arguments: args } }),
    });
    assert.equal(result.status, 'done');
    return result.answer[0].content[0].text;
  } finally {
    await runtime.close();
  }
}

async function callTool(store, name, args) {
  const text = await scriptedTool(store, name, args);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function cliRun(root, args) {
  return spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      cli,
      '--workspace',
      root,
      '--identity',
      'alpha',
      ...args,
    ],
    { encoding: 'utf8', timeout: 30_000, env },
  );
}

test('task due and body correction commits atomically and rejects stale or invalid dates', async (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const task = await callTool(store, 'memory_save', {
    category: 'tasks',
    title: 'Prepare Tide review deck',
    body: 'Prepare the Tide review deck.',
    due: '2027-01-06',
  });
  const other = await callTool(store, 'memory_save', {
    category: 'tasks',
    title: 'Call the bank',
    body: 'Call the bank about the extract.',
    due: '2027-01-06',
  });
  const before = store.show(task.id);
  const beforeOther = store.show(other.id);
  assert.equal(before.due, '2027-01-06');
  const corrected = await callTool(store, 'memory_correct', {
    id: task.id,
    revision: before.revision,
    body: 'Prepare the Tide review deck including booking flow and accessibility notes.',
    due: '2027-01-07',
    priority: 'p1',
    reason: 'The user added details and moved the due date.',
  });
  assert.equal(corrected.status, 'corrected');
  assert.equal(corrected.id, task.id);
  assert.equal(corrected.saved, true);
  assert.equal(corrected.changed, true);
  const after = store.show(task.id);
  assert.equal(after.id, task.id);
  assert.equal(after.due, '2027-01-07');
  assert.equal(after.priority, 'p1');
  assert.equal(
    after.body,
    'Prepare the Tide review deck including booking flow and accessibility notes.',
  );
  assert.equal(after.revision, corrected.revision);
  assert.deepEqual(store.show(other.id), beforeOther);

  const reopened = new MemoryStore(new Workspace(root, 'alpha'));
  assert.equal(reopened.show(task.id).due, '2027-01-07');
  assert.equal(reopened.show(task.id).body, after.body);
  assert.equal(reopened.show(task.id).id, task.id);

  const stale = await callTool(reopened, 'memory_correct', {
    id: task.id,
    revision: before.revision,
    body: 'Stale rewrite.',
    due: '2027-01-08',
    reason: 'Stale retry.',
  });
  assert.match(String(stale), /stale revision/);
  assert.equal(reopened.show(task.id).revision, after.revision);
  assert.equal(reopened.show(task.id).due, '2027-01-07');
  assert.equal(reopened.show(task.id).body, after.body);

  for (const invalid of ['2027-02-30', '2026-13-01', '2027-1-7-1']) {
    const refused = await callTool(reopened, 'memory_correct', {
      id: task.id,
      revision: after.revision,
      body: 'Body must not commit with an invalid date.',
      due: invalid,
      reason: 'Invalid date check.',
    });
    assert.match(String(refused), /invalid due date/);
    assert.equal(reopened.show(task.id).revision, after.revision);
    assert.equal(reopened.show(task.id).due, '2027-01-07');
    assert.equal(reopened.show(task.id).body, after.body);
  }

  const dueOnly = await callTool(reopened, 'memory_correct', {
    id: task.id,
    revision: after.revision,
    due: '2027-01-09',
  });
  assert.equal(dueOnly.status, 'corrected');
  assert.equal(reopened.show(task.id).due, '2027-01-09');
  assert.equal(reopened.show(task.id).body, after.body);

  const discourse = await callTool(reopened, 'memory_save', {
    category: 'tasks',
    title: 'Discourse body',
    body: 'Actually, cover the side entrance too.',
    due: '2027-01-11',
  });
  const discourseDue = await callTool(reopened, 'memory_correct', {
    id: discourse.id,
    revision: discourse.revision,
    due: '2027-01-12',
  });
  assert.equal(discourseDue.status, 'corrected');
  assert.equal(
    reopened.show(discourse.id).body,
    'Actually, cover the side entrance too.',
  );
  const discourseCli = cliRun(root, [
    'correct',
    discourse.id,
    reopened.show(discourse.id).revision,
    '--due',
    '2027-01-13',
    '--json',
  ]);
  assert.equal(discourseCli.status, 0, discourseCli.stderr);
  assert.equal(
    reopened.show(discourse.id).body,
    'Actually, cover the side entrance too.',
  );

  const cliDue = cliRun(root, [
    'correct',
    task.id,
    reopened.show(task.id).revision,
    'Prepare and send the Tide review deck.',
    '--due',
    '2027-01-10',
    '--json',
  ]);
  assert.equal(cliDue.status, 0, cliDue.stderr);
  const cliResult = JSON.parse(cliDue.stdout);
  assert.equal(cliResult.status, 'corrected');
  const rested = new MemoryStore(new Workspace(root, 'alpha'));
  assert.equal(rested.show(task.id).id, task.id);
  assert.equal(rested.show(task.id).due, '2027-01-10');
  assert.equal(
    rested.show(task.id).body,
    'Prepare and send the Tide review deck.',
  );
  const beforeBad = rested.show(task.id);
  const cliBad = cliRun(root, [
    'correct',
    task.id,
    beforeBad.revision,
    'Never written.',
    '--due',
    '2027-02-30',
    '--json',
  ]);
  assert.equal(cliBad.status, 1);
  assert.match(cliBad.stderr, /invalid due date/);
  assert.equal(rested.show(task.id).revision, beforeBad.revision);
  assert.equal(
    rested.show(task.id).body,
    'Prepare and send the Tide review deck.',
  );
  assert.equal(rested.show(task.id).due, '2027-01-10');
});

test('contact body and role corrections are atomic per record across restart', async (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const created = await callTool(store, 'person_profile', {
    action: 'create',
    name: 'Ines Carvalho',
    notes: 'Tide client contact. Surf school owner.',
    role: 'client',
    aliases: ['Ines'],
    tags: ['work'],
  });
  assert.equal(created.status, 'created');
  const another = await callTool(store, 'person_profile', {
    action: 'create',
    name: 'Marta Silva',
    notes: 'Contractor for the renovation.',
    role: 'contractor',
  });
  assert.equal(another.status, 'created');
  const people = new RecordStore(new Workspace(root, 'alpha'), 'people');
  const before = people.show(created.id);
  const beforeOther = people.show(another.id);
  assert.equal(before.role, 'client');

  const updated = await callTool(store, 'person_profile', {
    action: 'update',
    id: created.id,
    revision: before.revision,
    notes: 'Tide client contact. Surf school operations lead.',
    role: 'Surf school operations lead',
    aliases: ['Ines Carvalho'],
    tags: ['work', 'client'],
    reason: 'The user corrected Ines’s contact details.',
  });
  assert.equal(updated.status, 'updated');
  assert.equal(updated.id, created.id);
  const after = people.show(created.id);
  assert.equal(after.id, created.id);
  assert.equal(after.body, 'Tide client contact. Surf school operations lead.');
  assert.equal(after.role, 'Surf school operations lead');
  assert.deepEqual(after.aliases, ['Ines Carvalho']);
  assert.deepEqual(after.tags, ['work', 'client']);
  assert.equal(after.revision, updated.revision);
  assert.deepEqual(people.show(another.id), beforeOther);

  const reopened = new RecordStore(new Workspace(root, 'alpha'), 'people');
  assert.equal(reopened.show(created.id).body, after.body);
  assert.equal(reopened.show(created.id).role, 'Surf school operations lead');
  assert.equal(reopened.show(created.id).id, created.id);

  const stale = await callTool(
    new MemoryStore(new Workspace(root, 'alpha')),
    'person_profile',
    {
      action: 'update',
      id: created.id,
      revision: before.revision,
      notes: 'Stale notes.',
      role: 'Owner',
      reason: 'Stale retry.',
    },
  );
  assert.match(String(stale), /stale revision/);
  assert.equal(reopened.show(created.id).revision, after.revision);
  assert.equal(reopened.show(created.id).body, after.body);
  assert.equal(reopened.show(created.id).role, 'Surf school operations lead');

  for (const role of ['', 'x'.repeat(41)]) {
    const refused = await callTool(
      new MemoryStore(new Workspace(root, 'alpha')),
      'person_profile',
      {
        action: 'update',
        id: created.id,
        revision: after.revision,
        notes: 'Should not be saved with an invalid role.',
        role,
        reason: 'Invalid role check.',
      },
    );
    assert.match(String(refused), /invalid contact role/);
    assert.equal(reopened.show(created.id).revision, after.revision);
    assert.equal(reopened.show(created.id).body, after.body);
    assert.equal(reopened.show(created.id).role, 'Surf school operations lead');
  }

  const memoryStore = new MemoryStore(new Workspace(root, 'alpha'));
  const storeCorrect = await callTool(memoryStore, 'store_correct', {
    store: 'people',
    id: created.id,
    revision: after.revision,
    body: 'Tide client contact. Surf school operations lead. Follow up on accessibility.',
    role: 'Operations lead',
    reason: 'The user updated the role and added a follow-up.',
  });
  assert.equal(storeCorrect.status, 'updated');
  assert.equal(storeCorrect.store, 'people');
  assert.equal(storeCorrect.id, created.id);
  const afterStore = reopened.show(created.id);
  assert.equal(afterStore.id, created.id);
  assert.equal(
    afterStore.body,
    'Tide client contact. Surf school operations lead. Follow up on accessibility.',
  );
  assert.equal(afterStore.role, 'Operations lead');
  assert.equal(afterStore.revision, storeCorrect.revision);

  const badRole = await callTool(
    new MemoryStore(new Workspace(root, 'alpha')),
    'store_correct',
    {
      store: 'people',
      id: created.id,
      revision: afterStore.revision,
      body: 'Invalid role must not save.',
      role: '',
      reason: 'Invalid role check.',
    },
  );
  assert.match(String(badRole), /invalid contact role/);
  assert.equal(reopened.show(created.id).revision, afterStore.revision);
  assert.equal(reopened.show(created.id).body, afterStore.body);
  assert.equal(reopened.show(created.id).role, 'Operations lead');

  const reload = new RecordStore(new Workspace(root, 'alpha'), 'people');
  assert.equal(reload.show(created.id).body, afterStore.body);
  assert.equal(reload.show(created.id).role, 'Operations lead');
  assert.equal(reload.show(created.id).id, created.id);
  assert.deepEqual(reload.show(another.id), beforeOther);
});

test('contact rename updates its title and file while preserving history and undo', async (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const created = await callTool(store, 'person_profile', {
    action: 'create',
    name: 'Joana',
    notes: 'Voluntária que vem às terças.',
    role: 'voluntária',
    aliases: ['Jo'],
  });
  assert.equal(created.status, 'created');
  const people = new RecordStore(new Workspace(root, 'alpha'), 'people');
  const before = people.show(created.id);
  const updated = await callTool(store, 'person_profile', {
    action: 'update',
    id: created.id,
    revision: before.revision,
    name: 'Joana Lopes',
    notes: 'Voluntária que vem às quartas.',
    reason: 'Correção de nome e dia',
  });
  assert.equal(updated.status, 'updated');
  assert.equal(updated.id, created.id);
  const after = people.show(created.id);
  assert.equal(after.title, 'Joana Lopes');
  assert.equal(after.body, 'Voluntária que vem às quartas.');
  assert.equal(after.role, 'voluntária');
  assert.deepEqual(after.aliases, ['Jo']);
  assert.equal(people.find(created.id).name, 'joana-lopes.md');
  assert.equal(
    existsSync(join(people.ws.identityRoot, 'people', 'joana.md')),
    false,
  );
  const history = people.revisions(created.id);
  assert.equal(history.revisions.length, 1);
  assert.equal(history.revisions[0].body, 'Voluntária que vem às terças.');

  const undone = people.undo(created.id);
  assert.equal(undone.status, 'updated');
  const restored = people.show(created.id);
  assert.equal(restored.title, 'Joana');
  assert.equal(restored.body, 'Voluntária que vem às terças.');
  assert.equal(people.find(created.id).name, 'joana.md');

  const renamed = await callTool(store, 'person_profile', {
    action: 'update',
    id: created.id,
    revision: restored.revision,
    name: 'Joana Lopes',
    reason: 'Correção apenas do nome',
  });
  assert.equal(renamed.status, 'updated');
  const renamedRecord = people.show(created.id);
  assert.equal(renamedRecord.title, 'Joana Lopes');
  assert.equal(renamedRecord.body, 'Voluntária que vem às terças.');
  assert.equal(renamedRecord.role, 'voluntária');

  for (const name of ['', 'x'.repeat(201), 'Joana\nLopes']) {
    const refused = await callTool(store, 'person_profile', {
      action: 'update',
      id: created.id,
      revision: renamedRecord.revision,
      name,
      reason: 'Invalid name check',
    });
    assert.match(String(refused), /invalid contact name/);
    assert.equal(people.show(created.id).revision, renamedRecord.revision);
  }

  const another = await callTool(store, 'person_profile', {
    action: 'create',
    name: 'Maria',
    notes: 'Outra pessoa.',
  });
  const duplicate = await callTool(store, 'person_profile', {
    action: 'update',
    id: created.id,
    revision: renamedRecord.revision,
    name: 'Maria',
    reason: 'Duplicate name check',
  });
  assert.match(String(duplicate), /person already exists/);
  assert.equal(people.show(created.id).title, 'Joana Lopes');
  assert.equal(people.show(another.id).title, 'Maria');
});
