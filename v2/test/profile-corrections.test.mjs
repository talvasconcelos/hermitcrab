import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable';
import { prepareSleep } from '../dist/background.js';
import { MemoryStore } from '../dist/memory/store.js';
import { Onboarding } from '../dist/onboarding.js';
import { instructions } from '../dist/pi/guidance.js';
import { openRuntime } from '../dist/pi/runtime.js';
import { sessionView } from '../dist/pi/sessions.js';
import { scriptedRef } from '../dist-test/scripted.js';
import { RecordStore } from '../dist/stores.js';
import { Refusal, Workspace } from '../dist/workspace.js';
import { sse } from './helpers.mjs';

const model = { provider: 'ollama', modelId: 'lfm3:1.7b' };
const clock = () => Date.parse('2026-12-17T12:00:00Z');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-profile-corrections-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('./fixture', import.meta.url), root, { recursive: true });
  const ws = new Workspace(root, 'alpha');
  mkdirSync(ws.identityRoot, { recursive: true });
  rmSync(join(ws.identityRoot, 'memory'), { recursive: true, force: true });
  writeFileSync(join(ws.identityRoot, 'USER.md'), '# Local profile\n');
  writeFileSync(join(ws.identityRoot, 'IDENTITY.md'), 'Name: Helper\n');
  return { root, ws };
}

function mockProvider(t, handler) {
  let pending;
  return t.mock.method(globalThis, 'fetch', async (_input, init) => {
    const request = JSON.parse(init.body);
    if (pending) {
      const response = pending;
      pending = undefined;
      return response;
    }
    const response = await handler(request);
    if (!response.ok) return response;
    const chunk = JSON.parse(
      (await response.clone().text()).split('\n')[0].slice(6),
    );
    const calls = chunk.choices?.[0]?.delta?.tool_calls ?? [];
    const missing = [
      ...new Set(calls.map((call) => call.function.name)),
    ].filter(
      (name) =>
        !request.tools?.some(({ function: tool }) => tool.name === name),
    );
    if (
      missing.length &&
      request.tools?.some(({ function: tool }) => tool.name === 'tool_search')
    ) {
      pending = response;
      return sse(
        {
          tool: 'tool_search',
          args: { query: missing.join(' '), limit: missing.length },
        },
        'tool_calls',
      );
    }
    return response;
  });
}

const textOf = (message) =>
  typeof message.content === 'string'
    ? message.content
    : (message.content ?? [])
        .flatMap((part) => (part.type === 'text' ? [part.text] : []))
        .join('\n');

test('trusted inspection enables a one-line project correction without touching other records', async (t) => {
  const { ws } = fixture(t);
  const store = new MemoryStore(ws);
  const projects = new RecordStore(ws, 'projects');
  const project = projects.create({
    title: 'Maré Print Fair',
    body: 'Venue: Mercado de Santa Clara\nDate: 17 April 2027\nBudget: €450, including the stall fee\n\n## Checklist\n- [ ] Order recycled A3 stock\n- [ ] Pack the tablecloth',
    source: 'owner:fixture',
  });
  const task = await store.create({
    category: 'tasks',
    title: 'Maré Print Fair — stall booked',
    body: 'Stall booked at Mercado de Santa Clara.',
    source: 'owner:fixture',
  });
  const beforeTask = store.show(task.id);
  let readResult;
  let corrected;
  let step = 0;
  mockProvider(t, (request) => {
    const last = request.messages.at(-1);
    if (last.role === 'user')
      return sse(
        { tool: 'store_read', args: { store: 'projects', id: project.id } },
        'tool_calls',
      );
    if (last.role === 'tool' && step === 0) {
      step = 1;
      readResult = textOf(last);
      return sse(
        {
          tool: 'store_correct',
          args: {
            store: 'projects',
            id: project.id,
            revision: projects.show(project.id).revision,
            replace: 'Budget: €450, including the stall fee',
            body: 'The budget is now €500, not €450.',
            reason: 'The user corrected the project budget.',
          },
        },
        'tool_calls',
      );
    }
    if (last.role === 'tool') {
      corrected = JSON.parse(textOf(last));
      return sse('Updated the project budget.');
    }
    return sse('No action.');
  });
  const runtime = await openRuntime(store, model, clock);
  try {
    const turn = await runtime.turn({
      request: 'e1-project',
      prompt: 'The budget is now €500, not €450.',
    });
    assert.equal(turn.status, 'done');
    assert.equal(turn.receipt, 'Updated.');
  } finally {
    await runtime.close();
  }
  assert.match(readResult ?? '', /Budget: €450, including the stall fee/);
  assert.equal(corrected?.status, 'updated');
  assert.equal(
    projects.show(project.id).body,
    'Venue: Mercado de Santa Clara\nDate: 17 April 2027\nThe budget is now €500, not €450.\n\n## Checklist\n- [ ] Order recycled A3 stock\n- [ ] Pack the tablecloth',
  );
  assert.deepEqual(store.show(task.id), beforeTask);
});

test('profile occupation accepts a case-insensitive value from current evidence', async (t) => {
  const { ws } = fixture(t);
  const store = new MemoryStore(ws);
  const prompt = "I'm a freelance illustrator.";
  let result;
  mockProvider(t, (request) => {
    const last = request.messages.at(-1);
    if (last.role === 'user')
      return sse(
        {
          tool: 'profile_manage',
          args: {
            action: 'create',
            field: 'Occupation',
            value: 'Freelance illustrator',
          },
        },
        'tool_calls',
      );
    if (last.role === 'tool') {
      result = JSON.parse(textOf(last));
      return sse('Saved.');
    }
    return sse('No action.');
  });
  const runtime = await openRuntime(store, model, clock);
  try {
    const turn = await runtime.turn({ request: 'e1-profile', prompt });
    assert.equal(turn.status, 'done');
    assert.equal(turn.receipt, 'Saved.');
  } finally {
    await runtime.close();
  }
  assert.equal(result?.status, 'created');
  assert.match(
    readFileSync(join(ws.identityRoot, 'USER.md'), 'utf8'),
    /- Occupation: Freelance illustrator/,
  );
});

test('metadata-only deadline correction keeps the body and a stale retry that succeeds does not print Failed', async (t) => {
  const { ws } = fixture(t);
  const store = new MemoryStore(ws);
  const task = await store.create({
    category: 'tasks',
    title: 'Artwork submission',
    body: 'Submit the Maré artwork.',
    due: '2027-03-05',
    priority: 'p1',
    source: 'owner:fixture',
  });
  let phase = 'metadata';
  mockProvider(t, (request) => {
    const last = request.messages.at(-1);
    if (last.role === 'user') {
      if (phase === 'metadata')
        return sse(
          {
            tool: 'memory_correct',
            args: {
              id: task.id,
              revision: store.show(task.id).revision,
              due: '2027-03-10',
            },
          },
          'tool_calls',
        );
      return sse(
        [
          {
            tool: 'memory_correct',
            args: {
              id: task.id,
              revision: 'a'.repeat(64),
              due: '2027-03-11',
            },
          },
          {
            tool: 'memory_correct',
            args: {
              id: task.id,
              revision: store.show(task.id).revision,
              due: '2027-03-12',
            },
          },
        ],
        'tool_calls',
      );
    }
    if (last.role === 'tool')
      return sse(phase === 'metadata' ? 'Date updated.' : 'Fixed.');
    return sse('No action.');
  });
  const runtime = await openRuntime(store, model, clock);
  try {
    const first = await runtime.turn({
      request: 'e1-due-only',
      prompt: 'Change the artwork deadline to 10 March 2027.',
    });
    assert.equal(first.status, 'done');
    assert.equal(first.receipt, 'Updated.');
    assert.equal(store.show(task.id).body, 'Submit the Maré artwork.');
    assert.equal(store.show(task.id).due, '2027-03-10');
    phase = 'mixed';
    const second = await runtime.turn({
      request: 'e1-mixed',
      prompt: 'Move the artwork deadline again.',
    });
    assert.equal(second.status, 'done');
    assert.equal(second.receipt, 'Updated.');
    assert.equal(store.show(task.id).body, 'Submit the Maré artwork.');
    assert.equal(store.show(task.id).due, '2027-03-12');
  } finally {
    await runtime.close();
  }
});

test('Sleep admits corrections after the old turn cap and ignores replaced historical sentences', async (t) => {
  const { ws } = fixture(t);
  const store = new MemoryStore(ws);
  const task = await store.create({
    category: 'tasks',
    title: 'Artwork deadline',
    body: 'Submit the artwork by 5 March 2027.',
    source: 'owner:fixture',
  });
  await store.correct(
    task.id,
    task.revision,
    'Submit the artwork by 10 March 2027.',
    undefined,
    'owner:correction',
  );
  const runTurn = async (prompt, n, at) => {
    const runtime = await openRuntime(store, scriptedRef, () => at);
    try {
      const result = await runtime.turn({
        request: `e2-seed-${n}`,
        prompt,
      });
      assert.equal(result.status, 'done');
    } finally {
      await runtime.close();
    }
  };
  await runTurn('Submit the artwork by 5 March 2027.', 1, clock() - 60_000);
  for (let i = 2; i <= 13; i++)
    await runTurn(`Routine note number ${i}.`, i, clock() - 60_000 + i * 1000);
  const correction = 'The budget is now €500, not €450.';
  await runTurn(correction, 14, clock() - 60_000 + 14 * 1000);
  const plan = await prepareSleep(new MemoryStore(ws));
  const evidence = JSON.parse(plan.prompt);
  assert.equal(evidence.turns.length, 13);
  assert.ok(
    !evidence.turns.some((turn) =>
      JSON.stringify(turn).includes('Submit the artwork by 5 March 2027.'),
    ),
  );
  assert.match(evidence.turns.at(-1).user, /€500/);
  assert.equal(plan.turns.length, 13);
});

test('polluted multi-paragraph note is refused by consolidation and originals remain', async (t) => {
  const { ws } = fixture(t);
  const store = new MemoryStore(ws);
  const polluted = await store.create({
    category: 'facts',
    title: 'Dog walk',
    body: 'I walk my dog every morning.',
    source: 'owner:fixture',
  });
  await store.correct(
    polluted.id,
    polluted.revision,
    'Please change the dog walk to weekdays.',
    undefined,
    'owner:correction',
    { append: true },
  );
  const clean = await store.create({
    category: 'facts',
    title: 'Print shop',
    body: 'I own a small print shop.',
    source: 'owner:fixture',
  });
  await assert.rejects(
    () =>
      store.consolidate({
        participants: [
          { id: polluted.id, revision: store.show(polluted.id).revision },
          { id: clean.id, revision: clean.revision },
        ],
        relations: [],
      }),
    /multi-paragraph note/,
  );
  assert.equal(store.list('facts').length, 2);
});

test('profile bullet stays visible after its source fact is merged', async (t) => {
  const { ws } = fixture(t);
  const store = new MemoryStore(ws);
  const source = `pi:${ws.binding.workspace}:${ws.identity}:1`;
  const body = 'I also own a little print shop here.';
  const personal = await store.create({
    category: 'facts',
    title: body,
    body,
    source,
  });
  const onboarding = new Onboarding(ws, clock);
  assert.equal(
    onboarding.promote('USER.md', store, personal.id, source, body),
    'created',
  );
  const other = await store.create({
    category: 'facts',
    title: 'Linocut class',
    body: 'I teach a linocut class on Wednesdays.',
    source: 'owner:fixture',
  });
  const unit = (id) => {
    const [claim] = store.claimUnits(id);
    return {
      id: claim.id,
      record: claim.record,
      revision: claim.revision,
      text: claim.text,
    };
  };
  await store.consolidate({
    participants: [
      { id: personal.id, revision: store.show(personal.id).revision },
      { id: other.id, revision: other.revision },
    ],
    survivor: personal.id,
    title: 'Print shop and linocut class',
    relations: [
      {
        left: unit(personal.id),
        right: unit(other.id),
        relation: 'compatible',
      },
    ],
  });
  const inspect = await onboarding.profile({
    target: 'USER.md',
    action: 'inspect',
  });
  assert.ok(inspect.items.some((item) => item.bullet === `- ${body}`));
  assert.match(
    onboarding.projection('USER.md', 2048),
    /- I also own a little print shop here\./,
  );
});

test('local slash confirmations enter Pi conversation context for the next model turn', async (t) => {
  const { ws } = fixture(t);
  const store = new MemoryStore(ws);
  const requests = [];
  mockProvider(t, (request) => {
    requests.push(request);
    return sse('Acknowledged.');
  });
  const runtime = await openRuntime(store, model, clock);
  try {
    await runtime.turn({ request: 'e3-one', prompt: 'Hello.' });
    await runtime.recordExchange(
      ROOT_CONVERSATION_ID,
      '/confirm abc',
      'Created reminder 11111111-1111-4111-8111-111111111111 and linked the task.',
    );
    await runtime.turn({
      request: 'e3-two',
      prompt: 'What happened after my confirmation?',
    });
  } finally {
    await runtime.close();
  }
  const context = JSON.stringify(requests.at(-1).messages);
  assert.ok(context.includes('/confirm abc'));
  assert.ok(
    context.includes('Created reminder 11111111-1111-4111-8111-111111111111'),
  );
  const reader = await openRuntime(store, model, clock);
  try {
    const rows = await sessionView(ws, reader.harness, 'list');
    assert.equal(rows.length, 1);
    const exported = await sessionView(
      ws,
      reader.harness,
      'export',
      rows[0].ref,
    );
    assert.deepEqual(
      exported.entries.map(({ kind, text }) => [kind, text]),
      [
        ['user', 'Hello.'],
        ['assistant', 'Acknowledged.'],
        ['user', '/confirm abc'],
        [
          'assistant',
          'Created reminder 11111111-1111-4111-8111-111111111111 and linked the task.',
        ],
        ['user', 'What happened after my confirmation?'],
        ['assistant', 'Acknowledged.'],
      ],
    );
  } finally {
    await reader.close();
  }
});

test('persistent context keeps people before truncation and marks the clip', async (t) => {
  const { ws } = fixture(t);
  const store = new MemoryStore(ws);
  const people = new RecordStore(ws, 'people');
  people.create({
    title: 'Inês Costa',
    body: 'Friend helping at the stall with setup, sales and customer questions across the market weekend.',
    source: 'owner:fixture',
  });
  for (let i = 0; i < 8; i++)
    await store.create({
      category: 'facts',
      title: `Stall detail ${i}`,
      body: `Stall planning detail number ${i}: ${'arrange prints, labels, cash and bags for the market day '.repeat(6)}`,
      source: `owner:fixture-${i}`,
    });
  const prompt = instructions(ws, clock, 'e4-conv', store, 'stall');
  for (const name of [
    'store_save',
    'store_correct',
    'store_read',
    'store_list',
    'list_remove',
    'person_profile',
  ])
    assert.ok(prompt.fixed.includes(name), name);
  assert.match(prompt.turn, /Persistent context:/);
  assert.match(
    prompt.turn,
    /Relevant people:\n- subject \[type: contact; date role: none\]: Inês Costa/,
  );
  assert.match(
    prompt.turn,
    /\[Persistent context truncated; use tools for omitted records\]/,
  );
  const context = prompt.turn.slice(
    prompt.turn.indexOf('Persistent context:\n') +
      'Persistent context:\n'.length,
  );
  assert.ok(Buffer.byteLength(context) <= 2600);
});

test('tool_search discovers deferred store, list and contact tools by name', async (t) => {
  const { ws } = fixture(t);
  const store = new MemoryStore(ws);
  let result = '';
  mockProvider(t, (request) => {
    const last = request.messages.at(-1);
    if (last.role === 'user')
      return sse(
        {
          tool: 'tool_search',
          args: {
            query: 'store_save store_correct list_remove person_profile',
            limit: 10,
          },
        },
        'tool_calls',
      );
    if (last.role === 'tool') {
      result = textOf(last);
      return sse('Found the tools.');
    }
    return sse('No action.');
  });
  const runtime = await openRuntime(store, model, clock);
  try {
    const turn = await runtime.turn({
      request: 'e4-tools',
      prompt: 'Find the tools for projects, lists and contacts.',
    });
    assert.equal(turn.status, 'done');
  } finally {
    await runtime.close();
  }
  for (const name of [
    'store_save',
    'store_correct',
    'list_remove',
    'person_profile',
  ])
    assert.ok(result.includes(name), `${name} in ${result.slice(0, 400)}`);
});

test('Review fix consolidation refuses an unclaimed single-newline mixed note', async (t) => {
  const { ws } = fixture(t);
  const store = new MemoryStore(ws);
  const polluted = await store.create({
    category: 'facts',
    title: 'Dog walk',
    body: 'I walk my dog every morning\nPlease change the dog walk to weekdays',
    source: 'owner:fixture',
  });
  const clean = await store.create({
    category: 'facts',
    title: 'Print shop',
    body: 'I own a small print shop.',
    source: 'owner:fixture',
  });
  const unit = (id) => {
    const [claim] = store.claimUnits(id);
    return {
      id: claim.id,
      record: claim.record,
      revision: claim.revision,
      text: claim.text,
    };
  };
  await assert.rejects(
    () =>
      store.consolidate({
        participants: [
          { id: polluted.id, revision: polluted.revision },
          { id: clean.id, revision: clean.revision },
        ],
        relations: [
          {
            left: unit(polluted.id),
            right: unit(clean.id),
            relation: 'compatible',
          },
        ],
      }),
    (error) =>
      error instanceof Refusal &&
      error.code === 'unsupported_proposal' &&
      /claim metadata/u.test(error.message),
  );
  assert.equal(store.list('facts').length, 2);
});

test('Review fix personal field bullet stays visible after its merge survivor gets a new title', async (t) => {
  const { ws } = fixture(t);
  const store = new MemoryStore(ws);
  const source = `pi:${ws.binding.workspace}:${ws.identity}:3`;
  const evidence = 'I work as an illustrator.';
  const personal = await store.create({
    category: 'facts',
    title: 'Occupation: Illustrator',
    body: evidence,
    source,
  });
  const onboarding = new Onboarding(ws, clock);
  assert.equal(
    onboarding.promote(
      'USER.md',
      store,
      personal.id,
      source,
      evidence,
      'Occupation',
    ),
    'created',
  );
  const other = await store.create({
    category: 'facts',
    title: 'Linocut class',
    body: 'I teach a linocut class on Wednesdays.',
    source: 'owner:fixture',
  });
  const unit = (id) => {
    const [claim] = store.claimUnits(id);
    return {
      id: claim.id,
      record: claim.record,
      revision: claim.revision,
      text: claim.text,
    };
  };
  await store.consolidate({
    participants: [
      { id: personal.id, revision: store.show(personal.id).revision },
      { id: other.id, revision: other.revision },
    ],
    survivor: personal.id,
    title: 'Print shop and linocut class',
    relations: [
      {
        left: unit(personal.id),
        right: unit(other.id),
        relation: 'compatible',
      },
    ],
  });
  const inspect = await onboarding.profile({
    target: 'USER.md',
    action: 'inspect',
  });
  assert.ok(
    inspect.items.some((item) => item.bullet === '- Occupation: Illustrator'),
  );
  assert.match(
    onboarding.projection('USER.md', 2048),
    /- Occupation: Illustrator/,
  );
});

test('Review fix interrupted profile promotion recovers idempotently', async (t) => {
  const { ws } = fixture(t);
  const store = new MemoryStore(ws);
  const source = `pi:${ws.binding.workspace}:${ws.identity}:4`;
  const body = 'I prefer concise answers.';
  const fact = await store.create({
    category: 'facts',
    title: body,
    body,
    source,
  });
  let interrupted = false;
  const crashing = new Onboarding(ws, clock, (step) => {
    if (step === 'profile-write' && !interrupted) {
      interrupted = true;
      throw new Error('interrupted promotion');
    }
  });
  assert.throws(
    () => crashing.promote('USER.md', store, fact.id, source, body),
    /interrupted promotion/,
  );
  const markerDir = join(ws.state, 'onboarding', 'promotions');
  assert.equal(existsSync(markerDir) ? readdirSync(markerDir).length : 0, 0);
  const recovered = new Onboarding(ws, clock);
  assert.equal(
    recovered.promote('USER.md', store, fact.id, source, body),
    'unchanged',
  );
  assert.equal(readdirSync(markerDir).length, 1);
  const inspect = await recovered.profile({
    target: 'USER.md',
    action: 'inspect',
  });
  assert.equal(
    inspect.items.filter((item) => item.bullet === `- ${body}`).length,
    1,
  );
});

test('Review fix Sleep ignores hand-edited and deleted saved sentences', async (t) => {
  const seedTurn = async (store, prompt, requestId) => {
    const runtime = await openRuntime(store, scriptedRef, clock);
    try {
      const result = await runtime.turn({ request: requestId, prompt });
      assert.equal(result.status, 'done');
    } finally {
      await runtime.close();
    }
  };

  // Hand edit removes the saved sentence from the Markdown file.
  const edited = fixture(t);
  const editedStore = new MemoryStore(edited.ws);
  const saved = await editedStore.create({
    category: 'facts',
    title: 'Morning drink',
    body: 'I prefer green tea in the morning.',
    source:
      'pi:' + edited.ws.binding.workspace + ':' + edited.ws.identity + ':1:1',
  });
  const savedPath = join(edited.ws.identityRoot, 'memory', 'facts', saved.name);
  writeFileSync(
    savedPath,
    readFileSync(savedPath, 'utf8').replace(
      'I prefer green tea in the morning.',
      'I prefer coffee in the morning.',
    ),
  );
  await seedTurn(
    new MemoryStore(edited.ws),
    'I prefer green tea in the morning.',
    'edited-old',
  );
  await seedTurn(
    new MemoryStore(edited.ws),
    'I water the balcony plants on Sunday.',
    'edited-new',
  );
  const editedPlan = await prepareSleep(new MemoryStore(edited.ws));
  assert.ok(editedPlan.prompt);
  assert.ok(!editedPlan.prompt.includes('green tea in the morning'));
  assert.ok(editedPlan.prompt.includes('balcony plants'));

  // Deleting the record file must not let its sentence be learned again.
  const deleted = fixture(t);
  const deletedStore = new MemoryStore(deleted.ws);
  const removed = await deletedStore.create({
    category: 'facts',
    title: 'Dog walk',
    body: 'I walk my dog after dinner.',
    source:
      'pi:' + deleted.ws.binding.workspace + ':' + deleted.ws.identity + ':2:1',
  });
  unlinkSync(join(deleted.ws.identityRoot, 'memory', 'facts', removed.name));
  await seedTurn(
    new MemoryStore(deleted.ws),
    'I walk my dog after dinner.',
    'deleted-old',
  );
  await seedTurn(
    new MemoryStore(deleted.ws),
    'I keep my bicycle in the hallway.',
    'deleted-new',
  );
  const deletedPlan = await prepareSleep(new MemoryStore(deleted.ws));
  assert.ok(deletedPlan.prompt);
  assert.ok(!deletedPlan.prompt.includes('walk my dog after dinner'));
  assert.ok(deletedPlan.prompt.includes('bicycle in the hallway'));
});

test('Review fix Sleep backfills saved history for existing records', async (t) => {
  const { ws } = fixture(t);
  const id = '11111111-1111-4111-8111-111111111111';
  const dir = join(ws.identityRoot, 'memory', 'facts');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'legacy.md');
  writeFileSync(
    path,
    `---\nid: ${id}\ntitle: Commute\ntype: facts\n---\nI take the bus to work.\n`,
  );
  const runTurn = async (prompt, requestId) => {
    const runtime = await openRuntime(new MemoryStore(ws), scriptedRef, clock);
    try {
      const result = await runtime.turn({ request: requestId, prompt });
      assert.equal(result.status, 'done');
    } finally {
      await runtime.close();
    }
  };
  await runTurn('I take the bus to work.', 'legacy-old');
  await runTurn('I read before bed.', 'legacy-new');
  await prepareSleep(new MemoryStore(ws));
  const store = new MemoryStore(ws);
  assert.ok(
    store
      .historyBodies()
      .some((body) => body.includes('I take the bus to work.')),
  );
  unlinkSync(path);
  const plan = await prepareSleep(new MemoryStore(ws));
  assert.ok(plan.prompt);
  assert.ok(!plan.prompt.includes('I take the bus to work'));
  assert.ok(plan.prompt.includes('I read before bed'));
});

test('Review fix forgotten material cannot re-enter embedded in saves or corrections', async (t) => {
  const { ws } = fixture(t);
  const store = new MemoryStore(ws);
  const secret = await store.create({
    category: 'facts',
    title: 'Residence',
    body: 'I live in Lisbon.',
    source: 'owner:fixture',
  });
  await store.forget(secret.id);
  await assert.rejects(
    () =>
      store.create({
        category: 'facts',
        title: 'Mixed details',
        body: 'I live in Lisbon. I also like coffee.',
        source: 'owner:new',
      }),
    (error) => error instanceof Refusal && error.code === 'suppressed',
  );
  const note = await store.create({
    category: 'facts',
    title: 'Tea',
    body: 'I prefer tea.',
    source: 'owner:fixture',
  });
  await assert.rejects(
    () =>
      store.correct(
        note.id,
        note.revision,
        'I live in Lisbon.',
        undefined,
        'owner:new',
        {
          append: true,
        },
      ),
    (error) => error instanceof Refusal && error.code === 'suppressed',
  );
  const unrelated = await store.create({
    category: 'facts',
    title: 'Coffee',
    body: 'I also like coffee.',
    source: 'owner:new',
  });
  assert.equal(unrelated.status, 'created');
});

test('Review fix Sleep related-note overflow keeps notes and claimBindings aligned', async (t) => {
  const { ws } = fixture(t);
  const store = new MemoryStore(ws);
  const note = await store.create({
    category: 'facts',
    title: 'Zebra notes',
    body: `Zebra notes ${'zebra '.repeat(400)}`,
    source: 'owner:fixture',
  });
  const runTurn = async (prompt, n) => {
    const runtime = await openRuntime(store, scriptedRef, clock);
    try {
      const result = await runtime.turn({
        request: `overflow-${n}`,
        prompt,
      });
      assert.equal(result.status, 'done');
    } finally {
      await runtime.close();
    }
  };
  for (let i = 0; i < 30; i++)
    await runTurn(`Zebra note ${i}: ${'detail '.repeat(180)}`, i);
  const plan = await prepareSleep(new MemoryStore(ws));
  assert.ok(plan.prompt);
  assert.equal(plan.claimBindings.length, plan.notes.length);
  const evidence = JSON.parse(plan.prompt);
  assert.equal(evidence.notes.length, plan.notes.length);
  assert.ok(
    plan.notes.every((row) => row.id !== note.id) || plan.notes.length === 1,
  );
});

test('docs match the Sleep cap, truthful task-link preview and Index.md workflow', () => {
  const docs = (name) =>
    readFileSync(new URL(`../docs/${name}`, import.meta.url), 'utf8');
  assert.match(docs('privacy-and-security.md'), /16,384 tokens/);
  assert.doesNotMatch(docs('privacy-and-security.md'), /2,048 tokens/);
  assert.match(docs('advanced/memory-and-learning.md'), /16,384 output tokens/);
  assert.doesNotMatch(
    docs('advanced/memory-and-learning.md'),
    /2,048 output tokens/,
  );
  for (const name of ['docs/reference/tools.md', 'docs/known-limitations.md'])
    assert.doesNotMatch(
      docs(name.replace(/^docs\//, '')),
      /exact approved sentence/,
    );
  for (const name of [
    'user-guide/reminders.md',
    'advanced/automation.md',
    'reference/tools.md',
  ])
    assert.match(
      docs(name),
      /task already exists|cancelling leaves the existing task unchanged|No reminder is created/i,
    );
  assert.match(
    docs('user-guide/obsidian.md'),
    /If `Index\.md` is not present yet, generate it with `hc index rebuild`/,
  );
});

test('profile forget records long and hand-edited bullets and refuses only unsafe lines', async (t) => {
  const { ws } = fixture(t);
  const path = join(ws.identityRoot, 'USER.md');
  const long = '- ' + 'long preference '.repeat(20) + 'end';
  writeFileSync(path, `# User\n\n## Onboarding Insights\n${long}\n`);
  const ob = new Onboarding(ws, clock);
  const view = await ob.profile({ target: 'USER.md', action: 'inspect' });
  assert.ok(view.items.length);
  await ob.profile({
    target: 'USER.md',
    action: 'forget',
    id: view.items[0].id,
    revision: view.revision,
  });
  // The long bullet is forgotten and removed from the profile.
  assert.doesNotMatch(readFileSync(path, 'utf8'), /long preference/);
  // A hand-edited spacing stays forgettable.
  writeFileSync(path, '# User\n\n## Onboarding Insights\n- Likes  coffee\n');
  const spaced = await ob.profile({ target: 'USER.md', action: 'inspect' });
  await ob.profile({
    target: 'USER.md',
    action: 'forget',
    id: spaced.items[0].id,
    revision: spaced.revision,
  });
  assert.doesNotMatch(readFileSync(path, 'utf8'), /Likes  coffee/);
  // An unbounded line is still refused.
  writeFileSync(
    path,
    `# User\n\n## Onboarding Insights\n- ${'x'.repeat(1200)}\n`,
  );
  const huge = await ob.profile({ target: 'USER.md', action: 'inspect' });
  await assert.rejects(
    ob.profile({
      target: 'USER.md',
      action: 'forget',
      id: huge.items[0].id,
      revision: huge.revision,
    }),
    /cannot be recorded for suppression/,
  );
});
