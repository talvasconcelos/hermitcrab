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
import { sources } from '../dist/records.js';
import { RecordStore } from '../dist/stores.js';
import { Workspace } from '../dist/workspace.js';
import { sse } from './helpers.mjs';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const env = { ...process.env, NODE_OPTIONS: '', OPENROUTER_API_KEY: '' };
const clock = () => Date.parse('2026-12-15T12:00:00Z');
const model = { provider: 'ollama', modelId: 'lfm3:1.7b' };
let requests = 0;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-correction-evidence-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('./fixture', import.meta.url), root, { recursive: true });
  const ws = new Workspace(root, 'alpha');
  mkdirSync(ws.identityRoot, { recursive: true });
  writeFileSync(join(ws.identityRoot, 'USER.md'), '# Local profile\n');
  writeFileSync(join(ws.identityRoot, 'IDENTITY.md'), 'Name: Helper\n');
  return root;
}

const textOf = (message) =>
  typeof message.content === 'string'
    ? message.content
    : (message.content ?? []).map((part) => part.text ?? '').join('');

function conversation(t) {
  let call;
  let sent = false;
  let feedback = '';
  t.mock.method(globalThis, 'fetch', async (_input, init) => {
    const request = JSON.parse(init.body);
    const last = request.messages.at(-1);
    if (!sent) {
      const available = request.tools?.some(
        ({ function: tool }) => tool.name === call.tool,
      );
      if (!available)
        return sse(
          { tool: 'tool_search', args: { query: call.tool, limit: 1 } },
          'tool_calls',
        );
      sent = true;
      return sse(call, 'tool_calls');
    }
    feedback = textOf(last);
    return sse('Checked.');
  });
  return async (store, prompt, tool, args) => {
    call = { tool, args };
    sent = false;
    feedback = '';
    const runtime = await openRuntime(store, model, clock);
    try {
      const result = await runtime.turn({
        request: `c6-${++requests}`,
        prompt,
      });
      assert.equal(result.status, 'done');
      const text = feedback;
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
      return { text, parsed, receipt: result.receipt };
    } finally {
      await runtime.close();
    }
  };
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

test('Terra replay: a paraphrased correction with a reason preserves details, exposes provenance and undoes exactly', async (t) => {
  const root = fixture(t);
  const ws = new Workspace(root, 'alpha');
  const memory = new MemoryStore(ws);
  const people = new RecordStore(ws, 'people');
  const ask = conversation(t);
  const originalBody = 'Lila has a blue cargo bike and needs a new bell.';
  const lila = people.create({
    title: 'Lila',
    body: originalBody,
    source: 'fixture:lila',
    contact: { role: 'neighbor' },
  });
  const prompt = 'Correction: Lila’s bike is green, not blue.';
  const reason = 'The user corrected Lila’s bike color from blue to green.';
  const corrected = await ask(memory, prompt, 'store_correct', {
    store: 'people',
    id: lila.id,
    revision: people.show(lila.id).revision,
    replace: 'Lila has a blue cargo bike and needs a new bell.',
    body: 'Lila has a green cargo bike and needs a new bell.',
    reason,
  });
  assert.equal(corrected.parsed.status, 'updated');
  assert.equal(corrected.receipt, 'Updated.');
  const after = people.show(lila.id);
  assert.equal(after.body, 'Lila has a green cargo bike and needs a new bell.');
  assert.equal(after.role, 'neighbor');
  assert.deepEqual(sources(people.find(lila.id).raw).slice(0, 1), [
    'fixture:lila',
  ]);
  assert.match(sources(people.find(lila.id).raw)[1], /^pi:/);
  const history = people.revisions(lila.id);
  assert.equal(history.revisions.length, 1);
  assert.equal(history.revisions[0].body, originalBody);
  assert.equal(history.revisions[0].reason, reason);
  assert.equal(
    history.revisions[0].source,
    sources(people.find(lila.id).raw)[1],
  );
  assert.deepEqual(history.revisions[0].model, model);
  assert.ok(!Number.isNaN(Date.parse(history.revisions[0].createdAt)));
  // The reason stays private to identity state, not the vault or audit log.
  assert.ok(!readFileSync(people.find(lila.id).path, 'utf8').includes(reason));
  const auditPath = join(ws.system, 'audit', 'audit.jsonl');
  if (existsSync(auditPath))
    assert.ok(!readFileSync(auditPath, 'utf8').includes(reason));
  assert.equal(
    new RecordStore(new Workspace(root, 'beta'), 'people').find(lila.id),
    undefined,
  );

  // Restart keeps the explanation and the exact pre-image.
  const reopened = new RecordStore(new Workspace(root, 'alpha'), 'people');
  assert.equal(reopened.revisions(lila.id).revisions[0].reason, reason);
  assert.equal(reopened.show(lila.id).body, after.body);
  reopened.undo(lila.id);
  assert.equal(
    reopened.show(lila.id).body,
    'Lila has a blue cargo bike and needs a new bell.',
  );
  assert.deepEqual(sources(reopened.find(lila.id).raw), ['fixture:lila']);
  const undone = reopened.revisions(lila.id);
  assert.equal(undone.revisions.length, 2);
  assert.equal(undone.revisions[1].action, 'undo');
});

test('ordinary edits accept multilingual paraphrases, repeated words, multi-sentence appends and metadata-only changes', async (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const ask = conversation(t);

  const schedule = await store.create({
    category: 'facts',
    title: 'Agenda de café',
    body: 'O café da manhã é às oito. A reunião é na segunda-feira. O café da tarde é às três.',
    source: 'fixture:schedule',
  });
  const corrected = await ask(
    store,
    'A reunião passou para quinta-feira à tarde, mantém o resto.',
    'memory_correct',
    {
      id: schedule.id,
      revision: schedule.revision,
      replace: 'A reunião é na segunda-feira.',
      body: 'A reunião passou para quinta-feira à tarde.',
      reason: 'A utilizadora corrigiu o dia da reunião.',
    },
  );
  assert.equal(corrected.parsed.status, 'corrected');
  assert.equal(
    store.show(schedule.id).body,
    'O café da manhã é às oito. A reunião passou para quinta-feira à tarde. O café da tarde é às três.',
  );
  const scheduleHistory = store.revisions(schedule.id).revisions[0];
  assert.equal(
    scheduleHistory.reason,
    'A utilizadora corrigiu o dia da reunião.',
  );
  assert.match(scheduleHistory.source, /^pi:/);
  assert.deepEqual(scheduleHistory.model, model);

  const tea = await store.create({
    category: 'facts',
    title: 'Tea habit',
    body: 'I prefer tea in the morning.',
    source: 'fixture:tea',
  });
  const appended = await ask(
    store,
    'Also I like green tea. I drink it without sugar.',
    'memory_correct',
    {
      id: tea.id,
      revision: tea.revision,
      append: 'I also like green tea. I drink it without sugar.',
      reason: 'The user added two tea details.',
    },
  );
  assert.equal(appended.parsed.status, 'corrected');
  assert.equal(
    store.show(tea.id).body,
    'I prefer tea in the morning.\n\nI also like green tea. I drink it without sugar.',
  );

  const task = await store.create({
    category: 'tasks',
    title: 'Prepare review',
    body: 'Prepare the review deck.',
    due: '2027-01-06',
    source: 'fixture:task',
  });
  const metadata = await ask(store, 'Move it to 9 January.', 'memory_correct', {
    id: task.id,
    revision: task.revision,
    due: '2027-01-09',
  });
  assert.equal(metadata.parsed.status, 'corrected');
  assert.equal(store.show(task.id).due, '2027-01-09');
  assert.equal(store.show(task.id).body, 'Prepare the review deck.');
});

test('edits without a valid short reason are denied unchanged across tools and identities', async (t) => {
  const root = fixture(t);
  const ws = new Workspace(root, 'alpha');
  const memory = new MemoryStore(ws);
  const people = new RecordStore(ws, 'people');
  const ask = conversation(t);
  const fact = await memory.create({
    category: 'facts',
    title: 'Tea choice',
    body: 'I prefer green tea.',
    source: 'fixture:tea',
  });
  const person = people.create({
    title: 'Lila',
    body: 'Lila has a blue cargo bike.',
    source: 'fixture:lila',
  });
  const beforeFact = memory.show(fact.id);
  const beforePerson = people.show(person.id);
  for (const reason of [undefined, '   ', 'x'.repeat(501)]) {
    const args = {
      id: fact.id,
      revision: beforeFact.revision,
      body: 'I prefer black tea.',
      ...(reason === undefined ? {} : { reason }),
    };
    const refused = await ask(
      memory,
      'Actually I prefer black tea.',
      'memory_correct',
      args,
    );
    assert.equal(refused.receipt, 'Not saved.');
    assert.match(refused.text, /reason/i);
    assert.deepEqual(memory.show(fact.id), beforeFact);
  }
  const refusedStore = await ask(
    memory,
    'Lila has a green cargo bike.',
    'store_correct',
    {
      store: 'people',
      id: person.id,
      revision: beforePerson.revision,
      body: 'Lila has a green cargo bike.',
      reason: '',
    },
  );
  assert.equal(refusedStore.receipt, 'Not saved.');
  assert.deepEqual(people.show(person.id), beforePerson);
  const refusedPerson = await ask(
    memory,
    'Lila has a green cargo bike.',
    'person_profile',
    {
      action: 'update',
      id: person.id,
      revision: beforePerson.revision,
      notes: 'Lila has a green cargo bike.',
      reason: '   ',
    },
  );
  assert.equal(refusedPerson.receipt, 'Not saved.');
  assert.deepEqual(people.show(person.id), beforePerson);

  const betaPath = new Workspace(root, 'beta');
  const betaPeople = new RecordStore(betaPath, 'people');
  assert.equal(betaPeople.find(person.id), undefined);
  const foreign = await ask(
    new MemoryStore(betaPath),
    'Update.',
    'store_correct',
    {
      store: 'people',
      id: person.id,
      revision: beforePerson.revision,
      body: 'Foreign edit.',
      reason: 'Try another identity.',
    },
  );
  assert.equal(foreign.receipt, 'Not saved.');
  assert.deepEqual(people.show(person.id), beforePerson);
});

test('store corrections keep targets, both sources, reason metadata and undo the exact pre-image', async (t) => {
  const root = fixture(t);
  const ws = new Workspace(root, 'alpha');
  const memory = new MemoryStore(ws);
  const ask = conversation(t);
  const projects = new RecordStore(ws, 'projects');
  const project = projects.create({
    title: 'Tide renovation',
    body: 'Budget: €8,000.',
    source: 'fixture:project',
  });
  const corrected = await ask(
    memory,
    'The budget is now €6,500, not €8,000.',
    'store_correct',
    {
      store: 'projects',
      id: project.id,
      revision: projects.show(project.id).revision,
      body: 'The budget is now €6,500, not €8,000.',
      reason: 'The user corrected the project budget.',
    },
  );
  assert.equal(corrected.parsed.status, 'updated');
  assert.equal(
    projects.show(project.id).body,
    'The budget is now €6,500, not €8,000.',
  );
  assert.equal(sources(projects.find(project.id).raw).length, 2);
  assert.equal(sources(projects.find(project.id).raw)[0], 'fixture:project');
  assert.match(sources(projects.find(project.id).raw)[1], /^pi:/);
  const history = projects.revisions(project.id);
  assert.equal(history.revisions[0].body, 'Budget: €8,000.');
  assert.equal(
    history.revisions[0].reason,
    'The user corrected the project budget.',
  );
  assert.deepEqual(history.revisions[0].model, model);

  const beforeRefusal = projects.show(project.id);
  const refused = await ask(memory, 'The budget is €5,000.', 'store_correct', {
    store: 'projects',
    id: project.id,
    revision: project.revision,
    body: 'The budget is €5,000.',
    reason: 'Attempt with a stale revision.',
  });
  assert.equal(refused.receipt, 'Not saved.');
  assert.match(refused.text, /stale revision/);
  assert.deepEqual(projects.show(project.id), beforeRefusal);
  const stale = await ask(memory, 'The budget is €5,000.', 'store_correct', {
    store: 'projects',
    id: project.id,
    revision: 'a'.repeat(64),
    body: 'The budget is €5,000.',
    reason: 'Stale retry.',
  });
  assert.equal(stale.receipt, 'Not saved.');
  assert.match(stale.text, /stale revision/);
  assert.deepEqual(projects.show(project.id), beforeRefusal);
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
  const updated = await ask(
    memory,
    'Actually she is operations lead now.',
    'person_profile',
    {
      action: 'update',
      id: person.id,
      revision: people.show(person.id).revision,
      notes: 'Operations lead at the surf school.',
      role: 'operations lead',
      reason: 'The user corrected Ines’s role.',
    },
  );
  assert.equal(updated.parsed.status, 'updated');
  assert.equal(
    people.show(person.id).body,
    'Operations lead at the surf school.',
  );
  assert.equal(people.show(person.id).role, 'operations lead');
  assert.equal(sources(people.find(person.id).raw).length, 2);
  assert.equal(
    people.revisions(person.id).revisions[0].reason,
    'The user corrected Ines’s role.',
  );
  people.undo(person.id);
  assert.equal(people.show(person.id).body, 'Owner of the surf school.');
  assert.equal(people.show(person.id).role, 'owner');
  assert.deepEqual(sources(people.find(person.id).raw), ['fixture:contact']);
});

test('CLI corrections preserve literal edits and undo restores the original', (t) => {
  const root = fixture(t);
  const saved = cliJson(root, [
    'save',
    'facts',
    'Review deadline',
    'The deadline is 8 February.',
  ]);
  const shown = cliJson(root, ['show', saved.id]);
  const literal = 'Actually, the deadline is 15 February.';
  const corrected = cliJson(root, [
    'correct',
    saved.id,
    shown.revision,
    literal,
  ]);
  assert.equal(corrected.status, 'corrected');
  assert.equal(cliJson(root, ['show', saved.id]).body, literal);
  const lowercase = 'the deadline is 16 February.';
  const next = cliJson(root, [
    'correct',
    saved.id,
    cliJson(root, ['show', saved.id]).revision,
    lowercase,
  ]);
  assert.equal(next.status, 'corrected');
  assert.equal(cliJson(root, ['show', saved.id]).body, lowercase);
  assert.equal(
    cliJson(root, ['revisions', saved.id]).revisions.at(-1).body,
    literal,
  );
  assert.equal(cliJson(root, ['undo', saved.id]).status, 'corrected');
  assert.equal(cliJson(root, ['show', saved.id]).body, literal);
});

test('task correction updates a stale title with body and due date and undoes them together', async (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const ask = conversation(t);
  const task = await store.create({
    category: 'tasks',
    title: 'Entrega segunda-feira',
    body: 'Branding draft due Monday.',
    due: '2026-12-28',
    source: 'fixture:task',
  });
  const before = store.show(task.id);
  await ask(
    store,
    'Actually the draft is due Wednesday, not Monday.',
    'memory_correct',
    {
      id: task.id,
      revision: task.revision,
      title: 'Entrega quarta-feira',
      body: 'Branding draft due Wednesday.',
      due: '2026-12-23',
      reason: 'Correct the draft deadline.',
    },
  );
  const reopened = new MemoryStore(new Workspace(root, 'alpha'));
  const after = reopened.show(task.id);
  assert.equal(after.title, 'Entrega quarta-feira');
  assert.equal(after.body, 'Branding draft due Wednesday.');
  assert.equal(after.due, '2026-12-23');
  await reopened.undo(task.id);
  assert.deepEqual(reopened.show(task.id), before);
});

test('last edit reference leads to the admitted correction without exposing old text', async (t) => {
  const store = new MemoryStore(
    new Workspace(fixture(t), 'alpha'),
    undefined,
    undefined,
    () => new Date(clock()),
  );
  const ask = conversation(t);
  const saved = await store.create({
    category: 'facts',
    title: 'Piano',
    body: 'Piano on Monday.',
    source: 'fixture:piano',
  });
  const prompt = 'Correção: piano à quarta-feira.';
  await ask(store, prompt, 'memory_correct', {
    id: saved.id,
    revision: saved.revision,
    body: 'Piano on Wednesday.',
    reason: 'Schedule correction',
  });
  const question = 'What did I correct about piano?';
  const recalled = await ask(store, question, 'memory_recall', {
    query: 'piano',
  });
  const inspected = await ask(store, question, 'memory_inspect', {
    id: saved.id,
  });
  const ref = store.revisions(saved.id).revisions[0].source.slice(3);
  assert.equal(recalled.parsed[0].lastEditRef, ref);
  assert.equal(inspected.parsed.lastEditRef, ref);
  assert.ok(!recalled.text.includes('Monday'));
  const entry = await ask(store, question, 'session_read', { ref });
  assert.equal(entry.parsed.text, prompt);
  await store.undo(saved.id);
  const restored = await ask(store, question, 'memory_inspect', {
    id: saved.id,
  });
  assert.equal(restored.parsed.lastEditRef, undefined);
});
