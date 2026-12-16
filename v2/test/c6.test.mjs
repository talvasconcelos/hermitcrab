import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { MemoryStore } from '../dist/memory/store.js';
import { openRuntime } from '../dist/pi/runtime.js';
import { scriptedRef } from '../dist/pi/scripted.js';
import { sources } from '../dist/records.js';
import { RecordStore } from '../dist/stores.js';
import { Workspace } from '../dist/workspace.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const env = { ...process.env, NODE_OPTIONS: '', OPENROUTER_API_KEY: '' };
const clock = () => Date.parse('2026-12-15T12:00:00Z');
let requests = 0;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-c6-'));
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
      request: `c6-${++requests}`,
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
      '--json',
    ],
    { encoding: 'utf8', timeout: 30_000, env },
  );
}

function cliJson(root, args) {
  const result = cliRun(root, args);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('C6 memory corrections strip conversational prefixes while preserving negation, quotes, source and undo', async (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));

  const budget = await store.create({
    category: 'facts',
    title: 'Budget figure',
    body: 'The budget is €8,000.',
    source: 'fixture:original-budget',
  });
  const corrected = await callTool(store, 'memory_correct', {
    id: budget.id,
    revision: budget.revision,
    body: 'Actually, the budget is now €6,500, not €8,000.',
  });
  assert.equal(corrected.status, 'corrected');
  assert.equal(
    store.show(budget.id).body,
    'The budget is now €6,500, not €8,000.',
  );
  assert.deepEqual(store.provenance(budget.id)[0], 'fixture:original-budget');
  assert.equal(store.provenance(budget.id).length, 2);
  assert.match(store.provenance(budget.id)[1], /^pi:/);
  const revisions = store.revisions(budget.id);
  assert.equal(revisions.revisions.length, 1);
  assert.equal(revisions.revisions[0].body, 'The budget is €8,000.');
  await store.undo(budget.id);
  assert.equal(store.show(budget.id).body, 'The budget is €8,000.');
  assert.deepEqual(store.provenance(budget.id), ['fixture:original-budget']);

  const cases = [
    [
      'Correction: the prototype review is with design partners, not an internal review.',
      'The prototype review is with design partners, not an internal review.',
    ],
    [
      'No, the budget is not €8,000 anymore.',
      'The budget is not €8,000 anymore.',
    ],
    [
      'Actually, sorry, the deadline is 15 February.',
      'The deadline is 15 February.',
    ],
    [
      'Well-known fact: the deadline is 15 February.',
      'Well-known fact: the deadline is 15 February.',
    ],
    [
      'Actually, the sign says "Sorry, closed."',
      'The sign says "Sorry, closed."',
    ],
    [
      'The sign says "Actually, sorry, closed."',
      'The sign says "Actually, sorry, closed."',
    ],
    ['"Actually, no refunds."', '"Actually, no refunds."'],
    ['“Actually, no refunds.”', '“Actually, no refunds.”'],
  ];
  for (const [index, [input, cleaned]] of cases.entries()) {
    const original = `Original statement ${index}.`;
    const item = await store.create({
      category: 'facts',
      title: `Prefix case ${index}`,
      body: original,
      source: `fixture:case-${index}`,
    });
    const result = await callTool(store, 'memory_correct', {
      id: item.id,
      revision: item.revision,
      body: input,
    });
    assert.equal(result.status, 'corrected');
    assert.equal(store.show(item.id).body, cleaned);
    assert.equal(store.provenance(item.id).length, 2);
    await store.undo(item.id);
    assert.equal(store.show(item.id).body, original);
  }

  const appended = await store.create({
    category: 'facts',
    title: 'Tea habit',
    body: 'I prefer tea in the morning.',
    source: 'fixture:tea',
  });
  const app = await callTool(store, 'memory_correct', {
    id: appended.id,
    revision: appended.revision,
    append: 'Actually, I also like coffee.',
  });
  assert.equal(app.status, 'corrected');
  assert.equal(
    store.show(appended.id).body,
    'I prefer tea in the morning.\n\nI also like coffee.',
  );
});

test('C6 store corrections clean prefixes, keep both sources and undo the exact pre-image', async (t) => {
  const root = fixture(t);
  const ws = new Workspace(root, 'alpha');
  const memory = new MemoryStore(ws);
  const projects = new RecordStore(ws, 'projects');
  const project = projects.create({
    title: 'Tide renovation',
    body: 'Budget: €8,000.',
    source: 'fixture:project',
  });
  const corrected = await callTool(memory, 'store_correct', {
    store: 'projects',
    id: project.id,
    revision: projects.show(project.id).revision,
    body: 'Actually, the budget is now €6,500, not €8,000.',
  });
  assert.equal(corrected.status, 'updated');
  assert.equal(
    projects.show(project.id).body,
    'The budget is now €6,500, not €8,000.',
  );
  assert.equal(sources(projects.find(project.id).raw).length, 2);
  assert.equal(sources(projects.find(project.id).raw)[0], 'fixture:project');
  assert.match(sources(projects.find(project.id).raw)[1], /^pi:/);
  assert.equal(
    projects.revisions(project.id).revisions[0].body,
    'Budget: €8,000.',
  );
  projects.undo(project.id);
  assert.equal(projects.show(project.id).body, 'Budget: €8,000.');
  assert.deepEqual(sources(projects.find(project.id).raw), ['fixture:project']);

  const people = new RecordStore(ws, 'people');
  const person = people.create({
    title: 'Ines Carvalho',
    body: 'Owner of the surf school.',
    source: 'fixture:contact',
    contact: { role: 'owner' },
  });
  const updated = await callTool(memory, 'person_profile', {
    action: 'update',
    id: person.id,
    revision: people.show(person.id).revision,
    notes: 'Actually, the role is not owner anymore; operations lead.',
    role: 'operations lead',
  });
  assert.equal(updated.status, 'updated');
  assert.equal(
    people.show(person.id).body,
    'The role is not owner anymore; operations lead.',
  );
  assert.equal(people.show(person.id).role, 'operations lead');
  assert.equal(sources(people.find(person.id).raw).length, 2);
  people.undo(person.id);
  assert.equal(people.show(person.id).body, 'Owner of the surf school.');
  assert.equal(people.show(person.id).role, 'owner');
  assert.deepEqual(sources(people.find(person.id).raw), ['fixture:contact']);
});

test('C6 CLI correction cleans a conversational prefix and undo restores the original', (t) => {
  const root = fixture(t);
  const saved = cliJson(root, [
    'save',
    'facts',
    'Review deadline',
    'The deadline is 8 February.',
  ]);
  const shown = cliJson(root, ['show', saved.id]);
  const corrected = cliJson(root, [
    'correct',
    saved.id,
    shown.revision,
    'Actually, the deadline is 15 February.',
  ]);
  assert.equal(corrected.status, 'corrected');
  assert.equal(
    cliJson(root, ['show', saved.id]).body,
    'The deadline is 15 February.',
  );
  assert.equal(
    cliJson(root, ['revisions', saved.id]).revisions[0].body,
    'The deadline is 8 February.',
  );
  assert.equal(cliJson(root, ['undo', saved.id]).status, 'corrected');
  assert.equal(
    cliJson(root, ['show', saved.id]).body,
    'The deadline is 8 February.',
  );
});
