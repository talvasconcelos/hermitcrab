import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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
import { sources } from '../dist/records.js';
import { RecordStore } from '../dist/stores.js';
import { Refusal, Workspace } from '../dist/workspace.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const env = { ...process.env, NODE_OPTIONS: '', OPENROUTER_API_KEY: '' };
const clock = () => Date.parse('2026-12-15T12:00:00Z');
let requests = 0;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-correction-history-'));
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
      request: `c45-${++requests}`,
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

function cliRun(root, args, identity = 'alpha') {
  return spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      cli,
      '--workspace',
      root,
      '--identity',
      identity,
      ...args,
      '--json',
    ],
    { encoding: 'utf8', timeout: 30_000, env },
  );
}

function cliJson(root, args, identity = 'alpha') {
  const result = cliRun(root, args, identity);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('corrections retain both sources, expose revisions and undo project, task and contact changes', async (t) => {
  const root = fixture(t);
  const ws = new Workspace(root, 'alpha');
  const memory = new MemoryStore(ws);

  const task = await memory.create({
    category: 'tasks',
    title: 'Prepare Tide review deck',
    body: 'Prepare the Tide review deck.',
    source: 'fixture:original-task',
  });
  const correctedTask = await callTool(memory, 'memory_correct', {
    id: task.id,
    revision: task.revision,
    body: 'Prepare the Tide review deck including accessibility notes.',
    reason: 'The user added accessibility notes to the task.',
  });
  assert.equal(correctedTask.status, 'corrected');
  assert.equal(correctedTask.changed, true);
  const taskAfter = memory.show(task.id);
  assert.equal(
    taskAfter.body,
    'Prepare the Tide review deck including accessibility notes.',
  );
  assert.equal(memory.provenance(task.id)[0], 'fixture:original-task');
  assert.equal(memory.provenance(task.id).length, 2);
  assert.match(memory.provenance(task.id)[1], /^pi:/);
  const taskHistory = memory.revisions(task.id);
  assert.equal(taskHistory.revision, taskAfter.revision);
  assert.equal(taskHistory.revisions.length, 1);
  assert.equal(taskHistory.revisions[0].version, 1);
  assert.equal(taskHistory.revisions[0].body, 'Prepare the Tide review deck.');
  assert.deepEqual(taskHistory.revisions[0].sources, ['fixture:original-task']);
  assert.equal(
    taskHistory.revisions[0].reason,
    'The user added accessibility notes to the task.',
  );
  assert.ok(!Number.isNaN(Date.parse(taskHistory.revisions[0].createdAt)));
  const taskCliHistory = cliJson(root, ['revisions', task.id]);
  assert.equal(taskCliHistory.category, 'tasks');
  assert.equal(taskCliHistory.revisions.length, 1);
  assert.equal(cliJson(root, ['undo', task.id]).status, 'corrected');
  assert.equal(memory.show(task.id).body, 'Prepare the Tide review deck.');
  assert.deepEqual(memory.provenance(task.id), ['fixture:original-task']);
  const taskUndone = memory.revisions(task.id);
  assert.equal(taskUndone.revisions.length, 2);
  assert.equal(
    taskUndone.revisions[1].body,
    'Prepare the Tide review deck including accessibility notes.',
  );
  assert.equal(taskUndone.revisions[1].sources.length, 2);

  const projects = new RecordStore(ws, 'projects');
  const project = projects.create({
    title: 'Tide renovation',
    body: 'Budget: €8,000.',
    source: 'fixture:original-project',
  });
  const correctedProject = await callTool(memory, 'store_correct', {
    store: 'projects',
    id: project.id,
    revision: projects.show(project.id).revision,
    body: 'Budget: €6,500.',
    reason: 'The user corrected the project budget.',
  });
  assert.equal(correctedProject.status, 'updated');
  const projectAfter = projects.show(project.id);
  assert.equal(projectAfter.body, 'Budget: €6,500.');
  assert.equal(projectAfter.revision, correctedProject.revision);
  assert.equal(sources(projects.find(project.id).raw).length, 2);
  assert.equal(
    sources(projects.find(project.id).raw)[0],
    'fixture:original-project',
  );
  assert.match(sources(projects.find(project.id).raw)[1], /^pi:/);
  const projectHistory = projects.revisions(project.id);
  assert.equal(projectHistory.revisions.length, 1);
  assert.equal(projectHistory.revisions[0].body, 'Budget: €8,000.');
  assert.deepEqual(projectHistory.revisions[0].sources, [
    'fixture:original-project',
  ]);
  const shownProject = cliJson(root, ['store', 'projects', 'show', project.id]);
  assert.match(shownProject.frontmatter, /source: fixture:original-project/);
  assert.match(shownProject.frontmatter, /source: pi:/);
  assert.equal(cliJson(root, ['undo', project.id]).status, 'updated');
  assert.equal(projects.show(project.id).body, 'Budget: €8,000.');
  assert.deepEqual(sources(projects.find(project.id).raw), [
    'fixture:original-project',
  ]);
  assert.equal(cliJson(root, ['revisions', project.id]).revisions.length, 2);
  const projectBeforeManual = projects.show(project.id).revision;
  const projectFile = projects.find(project.id).path;
  const manual =
    readFileSync(projectFile, 'utf8') + '\nManual Obsidian edit.\n';
  writeFileSync(projectFile, manual);
  const stale = await callTool(memory, 'store_correct', {
    store: 'projects',
    id: project.id,
    revision: projectBeforeManual,
    body: 'Stale rewrite.',
    reason: 'Stale retry.',
  });
  assert.match(String(stale), /stale revision/);
  assert.equal(readFileSync(projectFile, 'utf8'), manual);
  assert.equal(projects.revisions(project.id).revisions.length, 2);
  writeFileSync(projectFile, manual.replace('\nManual Obsidian edit.\n', ''));

  const people = new RecordStore(ws, 'people');
  const person = people.create({
    title: 'Ines Carvalho',
    body: 'Surf school owner.',
    source: 'fixture:original-person',
    contact: { role: 'owner' },
  });
  const updatedPerson = await callTool(memory, 'person_profile', {
    action: 'update',
    id: person.id,
    revision: people.show(person.id).revision,
    notes: 'Surf school operations lead.',
    role: 'operations lead',
    aliases: ['Ines'],
    reason: 'The user corrected Ines’s role and aliases.',
  });
  assert.equal(updatedPerson.status, 'updated');
  const personAfter = people.show(person.id);
  assert.equal(personAfter.body, 'Surf school operations lead.');
  assert.equal(personAfter.role, 'operations lead');
  assert.equal(sources(people.find(person.id).raw).length, 2);
  assert.equal(
    sources(people.find(person.id).raw)[0],
    'fixture:original-person',
  );
  assert.match(sources(people.find(person.id).raw)[1], /^pi:/);
  const personHistory = people.revisions(person.id);
  assert.equal(personHistory.revisions.length, 1);
  assert.equal(personHistory.revisions[0].body, 'Surf school owner.');
  assert.equal(cliJson(root, ['undo', person.id]).status, 'updated');
  const restoredPerson = people.show(person.id);
  assert.equal(restoredPerson.body, 'Surf school owner.');
  assert.equal(restoredPerson.role, 'owner');
  assert.equal(cliJson(root, ['revisions', person.id]).revisions.length, 2);

  // An existing vault written before history existed remains readable and
  // gains its first pre-image without migration.
  const legacyDir = join(ws.identityRoot, 'projects');
  mkdirSync(legacyDir, { recursive: true });
  const legacyId = '11111111-1111-4111-8111-111111111111';
  const legacyRaw = Buffer.from(
    `---\nid: ${legacyId}\ntitle: Legacy project\nprovenance:\n  - source: fixture:legacy\n---\nLegacy body.\n`,
  );
  writeFileSync(join(legacyDir, 'legacy-project.md'), legacyRaw);
  const legacyStore = new RecordStore(ws, 'projects');
  assert.equal(legacyStore.show(legacyId).body, 'Legacy body.\n');
  assert.deepEqual(legacyStore.revisions(legacyId).revisions, []);
  const legacyUpdate = legacyStore.update(
    legacyId,
    legacyStore.show(legacyId).revision,
    'Updated legacy body.\n',
    undefined,
    'fixture:legacy-correction',
  );
  assert.equal(legacyUpdate.status, 'updated');
  assert.equal(legacyStore.revisions(legacyId).revisions.length, 1);
  assert.deepEqual(
    readFileSync(
      join(ws.state, 'store-versions', 'projects', legacyId, '000000000001.md'),
    ),
    legacyRaw,
  );
  legacyStore.undo(legacyId);
  assert.deepEqual(
    readFileSync(join(legacyDir, 'legacy-project.md')),
    legacyRaw,
  );
});

test('forget and restore retain task history and explicit purge removes store history', async (t) => {
  const root = fixture(t);
  const ws = new Workspace(root, 'alpha');
  const memory = new MemoryStore(ws);
  const task = await memory.create({
    category: 'tasks',
    title: 'Water the mint',
    body: 'Water the mint.',
    source: 'fixture:original-task',
  });
  await callTool(memory, 'memory_correct', {
    id: task.id,
    revision: task.revision,
    body: 'Water the mint every morning.',
    reason: 'The user made the watering routine daily.',
  });
  assert.equal(memory.revisions(task.id).revisions.length, 1);
  assert.equal(cliJson(root, ['forget', task.id]).status, 'forgotten');
  assert.throws(() => memory.show(task.id), /fact not found/);
  assert.throws(() => memory.revisions(task.id), /fact not found/);
  assert.deepEqual(memory.recall('mint'), []);
  assert.equal(
    existsSync(
      join(ws.state, 'memory', 'versions', task.id, '000000000001.md'),
    ),
    true,
  );
  assert.equal(cliJson(root, ['restore', task.id]).status, 'restored');
  assert.equal(memory.show(task.id).body, 'Water the mint every morning.');
  const restoredHistory = memory.revisions(task.id);
  assert.equal(restoredHistory.revisions.length, 1);
  assert.equal(restoredHistory.revisions[0].body, 'Water the mint.');
  await memory.undo(task.id);
  assert.equal(memory.show(task.id).body, 'Water the mint.');

  const projects = new RecordStore(ws, 'projects');
  const project = projects.create({
    title: 'Private project',
    body: 'Original project.',
    source: 'fixture:project',
  });
  projects.update(
    project.id,
    projects.show(project.id).revision,
    'Private project updated.',
    undefined,
    'fixture:correction',
  );
  const versionDir = join(ws.state, 'store-versions', 'projects', project.id);
  assert.equal(existsSync(versionDir), true);
  const approval = cliJson(root, ['approve', 'purge', 'projects', project.id]);
  assert.equal(
    cliJson(root, ['purge', 'projects', project.id, approval.id]).status,
    'purged',
  );
  assert.equal(existsSync(versionDir), false);
  assert.equal(
    cliRun(root, ['store', 'projects', 'show', project.id]).status,
    1,
  );
});

test('revision reasons stay private through forget, restore and purge', async (t) => {
  const root = fixture(t);
  const ws = new Workspace(root, 'alpha');
  const memory = new MemoryStore(ws);
  const fact = await memory.create({
    category: 'facts',
    title: 'Tea choice',
    body: 'I prefer green tea.',
    source: 'fixture:tea',
  });
  const reason = 'The user switched from green tea to black tea.';
  await memory.correct(
    fact.id,
    fact.revision,
    'I prefer black tea.',
    'reason-task',
    'pi:reason-task',
    undefined,
    undefined,
    {
      reason,
      model: { provider: 'ollama', modelId: 'lfm3:1.7b' },
    },
  );
  const meta = join(ws.state, 'memory', 'versions', `${fact.id}.json`);
  assert.equal(existsSync(meta), true);
  assert.match(readFileSync(meta, 'utf8'), new RegExp(reason));
  assert.equal(memory.revisions(fact.id).revisions[0].reason, reason);
  assert.equal(cliJson(root, ['forget', fact.id]).status, 'forgotten');
  assert.throws(() => memory.revisions(fact.id), /fact not found/);
  const hidden = cliRun(root, ['revisions', fact.id]);
  assert.equal(hidden.status, 1);
  assert.doesNotMatch(hidden.stdout + hidden.stderr, new RegExp(reason));
  assert.equal(cliJson(root, ['restore', fact.id]).status, 'restored');
  assert.equal(memory.revisions(fact.id).revisions[0].reason, reason);
  assert.equal(memory.show(fact.id).body, 'I prefer black tea.');
  const approval = cliJson(root, ['approve', 'purge', 'facts', fact.id]);
  assert.equal(
    cliJson(root, ['purge', 'facts', fact.id, approval.id]).status,
    'purged',
  );
  assert.equal(existsSync(meta), false);
  assert.equal(
    existsSync(join(ws.state, 'memory', 'versions', fact.id)),
    false,
  );
});

test('not-found refusals stay typed and CLI fallback preserves private text', async (t) => {
  const root = fixture(t);
  const ws = new Workspace(root, 'alpha');
  const memory = new MemoryStore(ws);
  const fact = await memory.create({
    category: 'facts',
    title: 'Private fact',
    body: 'A private saved fact.',
    source: 'observer:fixture',
  });
  await memory.forget(fact.id);
  const check = (fn) => {
    assert.throws(fn, (error) => {
      assert.ok(error instanceof Refusal);
      assert.equal(error.code, 'fact_not_found');
      assert.equal(error.message, 'fact not found');
      return true;
    });
  };
  check(() => memory.show(fact.id));
  check(() => memory.revisions(fact.id));
  check(() => memory.undo(fact.id));
  const missing = '00000000-0000-4000-8000-000000000000';
  const missingCli = cliRun(root, ['show', missing]);
  assert.equal(missingCli.status, 1);
  assert.equal(missingCli.stderr.trim(), 'fact not found');
  assert.equal(missingCli.stdout, '');

  const projects = new RecordStore(ws, 'projects');
  const project = projects.create({
    title: 'Fallback project',
    body: 'Original project body.',
    source: 'observer:project',
  });
  projects.update(
    project.id,
    projects.show(project.id).revision,
    'Updated project body.',
    undefined,
    'observer:project-edit',
  );
  const revisions = cliJson(root, ['revisions', project.id]);
  assert.equal(revisions.revisions.length, 1);
  assert.equal(revisions.revisions[0].body, 'Original project body.');
  const undone = cliJson(root, ['undo', project.id]);
  assert.equal(undone.status, 'updated');
  assert.equal(projects.show(project.id).body, 'Original project body.');
});

test('backup restores history and identity boundaries keep revisions private', async (t) => {
  const root = fixture(t);
  const ws = new Workspace(root, 'alpha');
  const memory = new MemoryStore(ws);
  const task = await memory.create({
    category: 'tasks',
    title: 'Backup task',
    body: 'Backup task original.',
    source: 'fixture:original-task',
  });
  await callTool(memory, 'memory_correct', {
    id: task.id,
    revision: task.revision,
    body: 'Backup task corrected.',
    reason: 'The user corrected the backup task.',
  });
  const projects = new RecordStore(ws, 'projects');
  const project = projects.create({
    title: 'Backup project',
    body: 'Backup project original.',
    source: 'fixture:original-project',
  });
  await callTool(memory, 'store_correct', {
    store: 'projects',
    id: project.id,
    revision: projects.show(project.id).revision,
    body: 'Backup project corrected.',
    reason: 'The user corrected the backup project.',
  });
  const people = new RecordStore(ws, 'people');
  const person = people.create({
    title: 'Backup contact',
    body: 'Backup contact original.',
    source: 'fixture:original-person',
    contact: { role: 'original role' },
  });
  await callTool(memory, 'person_profile', {
    action: 'update',
    id: person.id,
    revision: people.show(person.id).revision,
    notes: 'Backup contact corrected.',
    role: 'corrected role',
    reason: 'The user corrected the backup contact.',
  });

  const bundle = mkdtempSync(join(tmpdir(), 'hc-correction-history-backup-'));
  t.after(() => rmSync(bundle, { recursive: true, force: true }));
  const created = cliJson(root, ['backup', 'create', bundle]);
  assert.equal(created.status, 'created');
  const target = mkdtempSync(join(tmpdir(), 'hc-correction-history-target-'));
  t.after(() => rmSync(target, { recursive: true, force: true }));
  const restored = cliJson(target, ['backup', 'restore', bundle], 'alpha');
  assert.equal(restored.verified, true);
  const restoredWs = new Workspace(target, 'alpha');
  const restoredMemory = new MemoryStore(restoredWs);
  assert.equal(restoredMemory.show(task.id).body, 'Backup task corrected.');
  assert.equal(restoredMemory.revisions(task.id).revisions.length, 1);
  assert.equal(
    restoredMemory.revisions(task.id).revisions[0].body,
    'Backup task original.',
  );
  await restoredMemory.undo(task.id);
  assert.equal(restoredMemory.show(task.id).body, 'Backup task original.');
  const restoredProjects = new RecordStore(restoredWs, 'projects');
  assert.equal(
    restoredProjects.show(project.id).body,
    'Backup project corrected.',
  );
  assert.equal(restoredProjects.revisions(project.id).revisions.length, 1);
  assert.equal(
    restoredProjects.revisions(project.id).revisions[0].body,
    'Backup project original.',
  );
  assert.equal(sources(restoredProjects.find(project.id).raw).length, 2);
  restoredProjects.undo(project.id);
  assert.equal(
    restoredProjects.show(project.id).body,
    'Backup project original.',
  );
  const restoredPeople = new RecordStore(restoredWs, 'people');
  assert.equal(restoredPeople.show(person.id).role, 'corrected role');
  assert.equal(restoredPeople.revisions(person.id).revisions.length, 1);
  restoredPeople.undo(person.id);
  assert.equal(restoredPeople.show(person.id).body, 'Backup contact original.');
  assert.equal(restoredPeople.show(person.id).role, 'original role');

  const beta = new RecordStore(new Workspace(root, 'beta'), 'projects');
  assert.equal(beta.find(project.id), undefined);
  assert.throws(() => beta.show(project.id), /record not found/);
  assert.throws(() => beta.revisions(project.id), /record not found/);
  assert.throws(() => beta.undo(project.id), /record not found/);
  const betaUndo = cliRun(root, ['undo', project.id], 'beta');
  assert.equal(betaUndo.status, 1);
  assert.match(betaUndo.stderr, /fact not found/);
  const betaRevisions = cliRun(root, ['revisions', project.id], 'beta');
  assert.equal(betaRevisions.status, 1);
  assert.match(betaRevisions.stderr, /fact not found/);
  const betaTaskUndo = cliRun(root, ['undo', task.id], 'beta');
  assert.equal(betaTaskUndo.status, 1);
  assert.match(betaTaskUndo.stderr, /fact not found/);
  assert.equal(
    new RecordStore(new Workspace(root, 'alpha'), 'projects').show(project.id)
      .body,
    'Backup project corrected.',
  );
});
