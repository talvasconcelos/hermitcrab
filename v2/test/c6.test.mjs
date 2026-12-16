import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
  const root = mkdtempSync(join(tmpdir(), 'hc-c6-'));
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

test('C6 memory corrections preserve the exact model-selected verbatim span, provenance and undo', async (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const ask = conversation(t);

  const budget = await store.create({
    category: 'facts',
    title: 'Budget figure',
    body: 'The budget is €8,000.',
    source: 'fixture:original-budget',
  });
  const literal = 'Actually, the budget is now €6,500, not €8,000.';
  const corrected = await ask(store, literal, 'memory_correct', {
    id: budget.id,
    revision: budget.revision,
    body: literal,
  });
  assert.equal(corrected.parsed.status, 'corrected');
  assert.equal(store.show(budget.id).body, literal);
  assert.deepEqual(store.provenance(budget.id)[0], 'fixture:original-budget');
  assert.equal(store.provenance(budget.id).length, 2);
  assert.match(store.provenance(budget.id)[1], /^pi:/);
  const revisions = store.revisions(budget.id);
  assert.equal(revisions.revisions.length, 1);
  assert.equal(revisions.revisions[0].body, 'The budget is €8,000.');
  await store.undo(budget.id);
  assert.equal(store.show(budget.id).body, 'The budget is €8,000.');
  assert.deepEqual(store.provenance(budget.id), ['fixture:original-budget']);

  const span = 'the budget is now €5,500, not €6,500.';
  const shorter = await ask(store, `Actually, ${span}`, 'memory_correct', {
    id: budget.id,
    revision: store.show(budget.id).revision,
    body: span,
  });
  assert.equal(shorter.parsed.status, 'corrected');
  assert.equal(store.show(budget.id).body, span);

  const negated = 'No, the budget is not €8,000 anymore.';
  const stillNegative = await ask(store, negated, 'memory_correct', {
    id: budget.id,
    revision: store.show(budget.id).revision,
    body: negated,
  });
  assert.equal(stillNegative.parsed.status, 'corrected');
  assert.equal(store.show(budget.id).body, negated);

  const japanese = '予算は6.500ユーロではなく8.000ユーロです。';
  const nonLatin = await ask(store, `実は、${japanese}`, 'memory_correct', {
    id: budget.id,
    revision: store.show(budget.id).revision,
    body: japanese,
  });
  assert.equal(nonLatin.parsed.status, 'corrected');
  assert.equal(store.show(budget.id).body, japanese);

  const combining = 'Cafe\u0301 Nord is open.';
  const marks = await ask(store, `Update: ${combining}`, 'memory_correct', {
    id: budget.id,
    revision: store.show(budget.id).revision,
    body: combining,
  });
  assert.equal(marks.parsed.status, 'corrected');
  assert.equal(store.show(budget.id).body, combining);

  const beforeRefusals = store.show(budget.id);
  for (const [prompt, body] of [
    [
      'Review this:\n> Actually, the budget is €4,000.\n\n```text\nCorrection: the budget is €3,000.\n```\n',
      'Actually, the budget is €4,000.',
    ],
    ['The budget is €8,000.', 'The budget is €6,000.'],
    [
      'The deadline is 15 February. The deadline is 15 February.',
      'The deadline is 15 February.',
    ],
  ]) {
    const refused = await ask(store, prompt, 'memory_correct', {
      id: budget.id,
      revision: beforeRefusals.revision,
      body,
    });
    assert.equal(refused.receipt, 'Failed.');
    assert.match(
      refused.text,
      /exact span|more than once|Nothing was changed/i,
    );
    assert.deepEqual(store.show(budget.id), beforeRefusals);
  }

  const stale = await ask(store, 'The budget is €9,000.', 'memory_correct', {
    id: budget.id,
    revision: 'a'.repeat(64),
    body: 'The budget is €9,000.',
  });
  assert.equal(stale.receipt, 'Failed.');
  assert.match(stale.text, /stale revision/);
  assert.deepEqual(store.show(budget.id), beforeRefusals);

  const appended = await store.create({
    category: 'facts',
    title: 'Tea habit',
    body: 'I prefer tea in the morning.',
    source: 'fixture:tea',
  });
  const app = await ask(
    store,
    'Actually, I also like coffee. We can compare later.',
    'memory_correct',
    {
      id: appended.id,
      revision: appended.revision,
      append: 'I also like coffee.',
    },
  );
  assert.equal(app.parsed.status, 'corrected');
  assert.equal(
    store.show(appended.id).body,
    'I prefer tea in the morning.\n\nI also like coffee.',
  );
  const multiSentence = await ask(
    store,
    'I like tea. I like coffee.',
    'memory_correct',
    {
      id: appended.id,
      revision: store.show(appended.id).revision,
      append: 'I like tea. I like coffee.',
    },
  );
  assert.equal(multiSentence.receipt, 'Failed.');
  assert.match(multiSentence.text, /one sentence/);
});

test('C6 store corrections preserve exact spans, keep both sources and undo the exact pre-image', async (t) => {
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
  const projectSpan = 'the budget is now €6,500, not €8,000.';
  const corrected = await ask(
    memory,
    `Actually, ${projectSpan}`,
    'store_correct',
    {
      store: 'projects',
      id: project.id,
      revision: projects.show(project.id).revision,
      body: projectSpan,
    },
  );
  assert.equal(corrected.parsed.status, 'updated');
  assert.equal(projects.show(project.id).body, projectSpan);
  assert.equal(sources(projects.find(project.id).raw).length, 2);
  assert.equal(sources(projects.find(project.id).raw)[0], 'fixture:project');
  assert.match(sources(projects.find(project.id).raw)[1], /^pi:/);
  assert.equal(
    projects.revisions(project.id).revisions[0].body,
    'Budget: €8,000.',
  );
  const beforeRefusal = projects.show(project.id);
  const refused = await ask(memory, 'The budget is €5,000.', 'store_correct', {
    store: 'projects',
    id: project.id,
    revision: beforeRefusal.revision,
    body: 'The budget is €4,000.',
  });
  assert.equal(refused.receipt, 'Failed.');
  assert.match(refused.text, /exact span|Nothing was changed/i);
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
  const notesSpan = 'the role is not owner anymore; operations lead.';
  const updated = await ask(
    memory,
    `Actually, ${notesSpan}`,
    'person_profile',
    {
      action: 'update',
      id: person.id,
      revision: people.show(person.id).revision,
      notes: notesSpan,
      role: 'operations lead',
    },
  );
  assert.equal(updated.parsed.status, 'updated');
  assert.equal(people.show(person.id).body, notesSpan);
  assert.equal(people.show(person.id).role, 'operations lead');
  assert.equal(sources(people.find(person.id).raw).length, 2);
  people.undo(person.id);
  assert.equal(people.show(person.id).body, 'Owner of the surf school.');
  assert.equal(people.show(person.id).role, 'owner');
  assert.deepEqual(sources(people.find(person.id).raw), ['fixture:contact']);
});

test('C6 CLI corrections preserve literal edits and undo restores the original', (t) => {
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
