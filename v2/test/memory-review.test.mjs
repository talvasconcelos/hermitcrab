import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { estimateTokens } from '@earendil-works/pi-coding-agent';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import {
  memoryReviewChat,
  memoryReviews,
  pairInstructions,
  runSleep,
  sleepInstructions,
  tickBackground,
} from '../dist/background.js';
import { createBackup, restoreBackup } from '../dist/backup.js';
import { FileCredentialStore } from '../dist/auth.js';
import { runGateway } from '../dist/channel.js';
import { main } from '../dist/cli.js';
import { MemoryStore } from '../dist/memory/store.js';
import { enqueueReview, reviewQueue } from '../dist/memory/review.js';
import { openRuntime } from '../dist/pi/runtime.js';
import { scriptedRef } from '../dist-test/scripted.js';
import { lockWorkspace, Refusal, sha, Workspace } from '../dist/workspace.js';
import { sse } from './helpers.mjs';
import { reviewFixture } from './review-fixture.mjs';

const self = fileURLToPath(import.meta.url);

const clock = () => Date.parse('2026-12-14T20:00:00Z');
const request = 'sleep:2026-12-14';
const input = { request, prompt: 'Synthetic evidence' };
const model = {
  provider: 'openrouter',
  modelId: 'deepseek/deepseek-v4.1-flash',
};
const models = [
  model,
  {
    provider: 'openrouter',
    modelId: 'thinkingmachines/inkling-2-mini',
  },
];

async function fixture(t, chosen = model) {
  const root = mkdtempSync(join(tmpdir(), 'hc-sleep-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('./fixture', import.meta.url), root, { recursive: true });
  const path = join(root, 'workspace.json');
  const config = JSON.parse(readFileSync(path));
  config.identities.alpha.hosted = {
    enabled: true,
    models: [`${chosen.provider}/${chosen.modelId}`],
  };
  writeFileSync(path, JSON.stringify(config));
  await new FileCredentialStore(new Workspace(root, 'alpha')).modify(
    'openrouter',
    async () => ({ type: 'api_key', key: 'synthetic-only' }),
  );
  return root;
}

async function sleepFixture(t, chosen = model) {
  const root = await fixture(t, chosen);
  rmSync(join(root, 'identities', 'alpha', 'memory'), {
    recursive: true,
    force: true,
  });
  const ws = new Workspace(root, 'alpha');
  writeFileSync(join(ws.identityRoot, 'USER.md'), '# Local profile\n');
  writeFileSync(join(ws.identityRoot, 'IDENTITY.md'), 'Name: Helper\n');
  return root;
}

function sleepNote(store, n, title, text) {
  const id = '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
  const dir = join(store.ws.identityRoot, 'memory', 'facts');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'seed-' + n + '.md'),
    [
      '---',
      'id: ' + id,
      'title: ' + title,
      'type: facts',
      '---',
      text,
      '',
    ].join('\n'),
  );
  return id;
}

async function seedTurn(store, prompt, requestId) {
  const runtime = await openRuntime(store, scriptedRef, clock);
  try {
    await runtime.turn({ request: requestId, prompt });
  } finally {
    await runtime.close();
  }
}

function userPrompt(payload) {
  const message = payload.messages.findLast((item) => item.role === 'user');
  return typeof message.content === 'string'
    ? message.content
    : message.content
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join('');
}

function readAdmission(store, day = '2026-12-14', identity = 'alpha') {
  return JSON.parse(
    readFileSync(
      join(
        new Workspace(store.ws.root, identity).state,
        'sleep',
        'admissions',
        `${day}.json`,
      ),
      'utf8',
    ),
  );
}

function consumedKeys(store) {
  const dir = join(store.ws.state, 'sleep', 'consumed');
  return existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => /^[a-f0-9]{64}\.json$/u.test(name))
        .map((name) => name.slice(0, -5))
    : [];
}

const localRef = { provider: 'ollama', modelId: 'lfm3:1.7b' };
const emptySleep = JSON.stringify({
  facts: [],
  merges: [],
  lesson: null,
  journal: null,
});

function cliRunner(t, root) {
  const log = t.mock.method(console, 'log', () => {});
  const error = t.mock.method(console, 'error', () => {});
  return async (args, time, identity = 'alpha') => {
    log.mock.resetCalls();
    error.mock.resetCalls();
    const code = await main(
      ['--workspace', root, '--identity', identity, ...args],
      undefined,
      time,
    );
    const lines = log.mock.calls.map((call) => call.arguments[0]);
    return {
      code,
      lines,
      out: lines.join('\n'),
      err: error.mock.calls.flatMap((call) => call.arguments).join('\n'),
    };
  };
}

async function seedTurnAt(store, prompt, requestId, time) {
  const runtime = await openRuntime(store, scriptedRef, () => time);
  try {
    const result = await runtime.turn({ request: requestId, prompt });
    assert.equal(result.status, 'done');
  } finally {
    await runtime.close();
  }
}

function writeModels(root, config) {
  const path = join(root, 'workspace.json');
  const value = JSON.parse(readFileSync(path, 'utf8'));
  config(value);
  writeFileSync(path, JSON.stringify(value));
  return path;
}

function codePayload(modelRef, envelope) {
  return sse(JSON.stringify(envelope), 'stop', modelRef.modelId);
}

function claimRelations(evidence, notes, relation = 'compatible') {
  const claims = notes.flatMap((label) => {
    const note = evidence.notes.find((row) => row.note === label);
    return (note?.claims ?? []).map((claim) => ({
      note: label,
      claim: claim.id,
      text: claim.text,
    }));
  });
  const canonical = (text) =>
    text.normalize('NFC').trim().replace(/\s+/gu, ' ');
  const rows = [];
  for (let i = 0; i < claims.length; i++)
    for (let j = i + 1; j < claims.length; j++)
      if (canonical(claims[i].text) !== canonical(claims[j].text))
        rows.push({ left: claims[i], right: claims[j], relation });
  return rows;
}

function responseEnvelope(evidence) {
  const factTurn = evidence.turns.find((turn) => /oolong/u.test(turn.user));
  const lessonTurn = evidence.turns.find((turn) => /workshop/u.test(turn.user));
  const factSentence = factTurn.sentences.find((row) =>
    /oolong/u.test(row.text),
  );
  const lessonSentence = lessonTurn.sentences.find((row) =>
    /workshop/u.test(row.text),
  );
  const morning = evidence.notes.find((note) =>
    /oolong morning/iu.test(note.title),
  );
  const afternoon = evidence.notes.find((note) =>
    /oolong afternoon/iu.test(note.title),
  );
  const pair = evidence.pairs.find(
    ([a, b]) =>
      (a === morning.note && b === afternoon.note) ||
      (a === afternoon.note && b === morning.note),
  );
  return {
    facts: [
      {
        turn: factTurn.turn,
        sentence: factSentence.sentence,
        decision: 'store',
        sensitivity: 'ordinary',
        consent: 'explicit',
        profile: 'USER.md',
      },
    ],
    merges: [
      {
        notes: pair,
        title: 'Oolong routine',
        relations: claimRelations(evidence, pair),
      },
    ],
    lesson: {
      turn: lessonTurn.turn,
      sentence: lessonSentence.sentence,
      topic: 'Check memory ids',
      text: 'Verify a memory ID before inspecting it.',
    },
    journal: {
      day: factTurn.day,
      turns: [factTurn.turn, lessonTurn.turn],
      text: 'We discussed an oolong breakfast routine and a workshop time correction.',
    },
  };
}

async function cycle(root, signal, admitted, replay = false) {
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const options = {
    kind: 'sleep',
    signal,
    instructions: 'Return JSON.',
    authorize: () => store.ws.authorize(),
    validateRequest: () => {},
    propose: () => assert.fail('unexpected tool'),
  };
  const start = await openRuntime(store, model, clock, options);
  let id;
  try {
    if (replay) {
      const { tasks, submissions } = await start.harness.inspect(ctx);
      assert.equal(tasks.length, 0);
      assert.equal(submissions.length, 0);
    }
    id = await start.jobSession(request);
  } finally {
    await start.close();
  }
  const runtime = await openRuntime(store, model, clock, options);
  try {
    const result = await runtime.turn(input, admitted, id, true);
    assert.deepEqual(runtime.tools(), []);
    return result;
  } finally {
    await runtime.close();
  }
}

if (process.argv[2] === '--crash-sleep') {
  // Exit without closing Pi or SQLite, exactly at the mocked send boundary.
  globalThis.fetch = async () => process.exit(77);
  await cycle(process.argv[3]);
  assert.fail('never reached fetch');
} else if (process.argv[2] === '--crash-sleep-run') {
  globalThis.fetch = async () => process.exit(77);
  await runSleep(
    new MemoryStore(new Workspace(process.argv[3], 'alpha')),
    clock,
    () => model,
    { authorize: () => {} },
  );
  assert.fail('never reached fetch');
} else {
  test('a route change before egress blocks dispatch until the pinned route returns', async (t) => {
    const root = await sleepFixture(t);
    const store = new MemoryStore(new Workspace(root, 'alpha'));
    await seedTurn(store, 'I prefer quiet reading rooms.', 'changed-route');
    let selected = model;
    const fetch = t.mock.method(globalThis, 'fetch', async () => {
      return codePayload(model, {
        facts: [
          {
            turn: 1,
            sentence: 1,
            decision: 'store',
            sensitivity: 'ordinary',
            consent: 'explicit',
          },
        ],
      });
    });
    await assert.rejects(
      runSleep(store, clock, () => selected, {
        boundary: (step) => {
          if (step === 'egress') selected = localRef;
        },
      }),
      /route changed/,
    );
    assert.equal(fetch.mock.callCount(), 0);
    assert.deepEqual(store.list('facts'), []);
    selected = model;
    const result = await runSleep(store, clock, () => selected);
    assert.equal(result.outcomes['fact:0'].status, 'applied');
    assert.equal(fetch.mock.callCount(), 1);
    // A completed pair-only admission must still reserve its day.
    const admission = readAdmission(store);
    admission.instructions = sha(pairInstructions);
    writeFileSync(
      join(store.ws.state, 'sleep', 'admissions', '2026-12-14.json'),
      JSON.stringify(admission),
    );
    assert.equal(
      (await runSleep(store, clock, () => selected)).status,
      'budget',
    );
  });

  test('unrelated pairs cannot authorize a disconnected group', async (t) => {
    const root = await sleepFixture(t);
    const store = new MemoryStore(new Workspace(root, 'alpha'));
    sleepNote(store, 1, 'Tea morning', 'I drink tea at breakfast.');
    sleepNote(store, 2, 'Tea evening', 'I drink decaf tea after four.');
    sleepNote(store, 3, 'Music choice', 'I enjoy music.');
    sleepNote(store, 4, 'Music lessons', 'I study classical music.');
    t.mock.method(globalThis, 'fetch', async () =>
      codePayload(model, { merges: [{ notes: [1, 2, 3, 4] }] }),
    );
    const result = await runSleep(store, clock, () => model);
    assert.equal(readAdmission(store).pairs.length, 2);
    assert.equal(result.outcomes['merge:0'].reason, 'unknown_pair');
    assert.equal(store.list('facts').length, 4);
  });
  test('overlapping proposals leave both originals intact and independent facts apply', async (t) => {
    const root = await sleepFixture(t);
    const store = new MemoryStore(new Workspace(root, 'alpha'));
    sleepNote(store, 1, 'Tea morning', 'I drink tea at breakfast.');
    sleepNote(store, 2, 'Tea evening', 'I drink decaf tea after four.');
    await seedTurn(store, 'I prefer quiet reading rooms.', 'independent');
    t.mock.method(globalThis, 'fetch', async () =>
      codePayload(model, {
        facts: [
          {
            turn: 1,
            sentence: 1,
            decision: 'store',
            sensitivity: 'ordinary',
            consent: 'explicit',
          },
        ],
        merges: [
          { notes: [1, 2], title: 'Tea routine' },
          { notes: [2, 1], title: 'Different routine' },
        ],
      }),
    );
    const result = await runSleep(store, clock, () => model);
    assert.deepEqual(
      store
        .list('facts')
        .map((n) => n.title)
        .sort(),
      ['I prefer quiet reading rooms.', 'Tea evening', 'Tea morning'],
    );
    for (const key of ['merge:0', 'merge:1'])
      assert.equal(result.outcomes[key].status, 'rejected');
  });

  for (const origin of ['chat', 'files'])
    test(
      'tea from ' +
        origin +
        ' through idle, restart, correction, forget, restore and undo',
      async (t) => {
        const root = await sleepFixture(t);
        writeModels(root, (c) => {
          c.identities.alpha.background = { sleep: true };
        });
        const open = () =>
          new MemoryStore(
            new Workspace(root, 'alpha'),
            undefined,
            undefined,
            () => new Date(clock()),
          );
        const store = open();
        const tea = [
          ['Tea choice', 'I prefer Earl Grey.'],
          ['Tea timing', 'I drink tea at breakfast.'],
          ['Tea sugar', 'I take my tea without sugar.'],
          ['Tea milk', 'I add oat milk only on weekends.'],
          ['Tea afternoon', 'I switch to decaf after 4 pm.'],
        ];
        const idle = () => clock() + 1800001;
        const question = 'What do I put in my tea on Saturday?';
        const { promptContext } = await import('../dist/overview.js');
        const metrics = (s) => {
          const prompt = promptContext(s, idle, question);
          const hits = [
            s.recall(question),
            s.recall('What about after four?', undefined, 10, {
              previous: question,
            }),
          ];
          return {
            files: s.list('facts').filter((n) => n.title.startsWith('Tea '))
              .length,
            relevantTopHits: hits.filter((rows) =>
              rows[0]?.title.startsWith('Tea '),
            ).length,
            irrelevant: [
              'My friend prefers',
              'cappuccino',
              'Buy oat milk',
            ].filter((x) => prompt.includes(x)).length,
            retained: tea.filter(([, body]) =>
              s.list('facts').some((n) => s.show(n.id).body.includes(body)),
            ).length,
          };
        };
        let calls = 0;
        let estimatedTokens;
        t.mock.method(globalThis, 'fetch', async (_url, init) => {
          calls++;
          const payload = JSON.parse(init.body);
          const e = JSON.parse(userPrompt(payload));
          const fact = e.turns.find((x) => x.user.includes('oolong'));
          const correction = e.turns.find((x) => x.user.includes('workshop'));
          const notes = e.notes
            .filter((n) => n.title.startsWith('Tea '))
            .map((n) => n.note);
          if (calls === 2)
            return codePayload(model, {
              merges: [
                {
                  notes,
                  title: 'Tea preferences',
                  relations: claimRelations(e, notes),
                },
              ],
            });
          const answer = {
            facts: [
              {
                turn: fact.turn,
                sentence: 1,
                decision: 'store',
                sensitivity: 'ordinary',
                consent: 'explicit',
                profile: 'USER.md',
              },
            ],
            merges: [
              {
                notes,
                title: 'Tea preferences',
                relations: claimRelations(e, notes),
              },
            ],
            lesson: {
              turn: correction.turn,
              sentence: 1,
              topic: 'Workshop time',
              text: 'Check the corrected workshop time before scheduling.',
            },
            journal: {
              day: fact.day,
              turns: [fact.turn, correction.turn],
              text: 'We discussed oolong and corrected the workshop time.',
            },
          };
          estimatedTokens = {
            input: payload.messages.reduce(
              (total, m) => total + estimateTokens(m),
              0,
            ),
            output: estimateTokens({
              role: 'assistant',
              content: [{ type: 'text', text: JSON.stringify(answer) }],
            }),
          };
          return codePayload(model, answer);
        });
        for (const [i, [title, body]] of tea.entries()) {
          if (origin === 'chat')
            await seedTurn(
              store,
              JSON.stringify({
                call: {
                  name: 'memory_save',
                  arguments: { category: 'facts', title, body },
                },
              }),
              'tea-' + i,
            );
          else sleepNote(store, i + 1, title, body);
          assert.equal(store.list('facts').length, i + 1);
          assert.equal(
            store
              .show(store.list('facts').find((n) => n.title === title).id)
              .body.trim(),
            body,
          );
        }
        const originals = store.list('facts');
        sleepNote(
          store,
          20,
          'Friend tea',
          'My friend prefers Earl Grey at breakfast.',
        );
        sleepNote(
          store,
          21,
          'Café order',
          'Yesterday I had a cappuccino at a café.',
        );
        sleepNote(
          store,
          22,
          'Shopping',
          'Buy oat milk and coffee for the weekend.',
        );
        await seedTurn(
          store,
          'I prefer oolong at breakfast every morning.',
          'routine',
        );
        await seedTurn(
          store,
          'The workshop actually starts at nine.',
          'correction',
        );
        const before = metrics(store);
        assert.deepEqual(await tickBackground(store, clock, () => model), {
          sleep: 'waiting',
        });
        assert.equal(calls, 0);
        assert.deepEqual(await tickBackground(open(), idle, () => model), {
          sleep: 'complete',
        });
        const s = open();
        const a = readAdmission(s);
        assert.equal(
          a.outcomes['merge:0'].status,
          'applied',
          JSON.stringify([a.outcomes, JSON.parse(a.prompt).pairs]),
        );
        assert.deepEqual(await tickBackground(s, idle, () => model), {
          sleep: 'budget',
        });
        assert.equal(calls, 1);
        assert.equal(a.attempts, 1);
        const after = metrics(s);
        t.diagnostic(
          JSON.stringify({
            origin,
            before,
            after,
            attempts: a.attempts,
            estimatedTokens,
          }),
        );
        assert.equal(after.files, 1);
        assert.equal(after.retained, 5);
        assert.equal(after.relevantTopHits, 2);
        assert.equal(after.irrelevant, 0);
        const note = s.show(a.outcomes['merge:0'].id);
        assert.equal(note.claims.length, 5);
        assert.deepEqual(
          note.claims.map((c) => c.record).sort(),
          originals.map((n) => n.id).sort(),
        );
        assert.match(s.recall(question)[0].excerpt, /only on weekends/);
        assert.match(
          s.recall('What about after four?', undefined, 10, {
            previous: question,
          })[0].excerpt,
          /decaf after 4 pm/,
        );
        const prompt = promptContext(s, idle, question);
        for (const [, body] of tea) assert.ok(prompt.includes(body), prompt);
        assert.doesNotMatch(note.body, /friend|cappuccino|Buy oat/);
        const read = (path) =>
          readFileSync(join(s.ws.identityRoot, path), 'utf8');
        assert.match(read('USER.md'), /oolong.*<!-- memory:/);
        assert.match(
          read('journal/2026-12-14.md'),
          /corrected the workshop time.*\s+Partial day:/,
        );
        assert.match(
          s.show(s.list('reflections')[0].id).body,
          /Check the corrected workshop time/,
        );
        s.rebuildIndex();
        const archived = originals.filter((n) => n.id !== note.id);
        assert.equal(
          readdirSync(join(s.ws.identityRoot, 'memory/archive/2026/facts'))
            .length,
          4,
        );
        for (const n of archived) {
          assert.ok(!read('Index.md').includes(n.id));
          assert.ok(!prompt.includes(n.id));
          assert.ok(!s.recall(question).some((row) => row.id === n.id));
        }
        const dir = mkdtempSync(join(tmpdir(), 'hc-undo-'));
        t.after(() => rmSync(dir, { recursive: true, force: true }));
        const copy = join(dir, 'undo-copy');
        mkdirSync(copy);
        const backup = join(dir, 'backup-copy');
        createBackup(s.ws, backup);
        await restoreBackup(copy, backup, 'alpha');
        const restored = new MemoryStore(new Workspace(copy, 'alpha'));
        await restored.undo(note.id);
        assert.equal(metrics(restored).files, 5);
        if (origin === 'files') {
          sleepNote(s, 30, 'Tea evening', 'I switch to herbal tea after 9 pm.');
          const tomorrow = () => idle() + 86400000;
          assert.deepEqual(
            await tickBackground(open(), tomorrow, () => model),
            { sleep: 'complete' },
          );
          assert.equal(calls, 2);
          assert.equal(metrics(open()).files, 1);
          const updated = open().show(note.id);
          assert.equal(updated.claims.length, 6);
          assert.match(updated.body, /herbal tea after 9 pm/);
          await open().undo(note.id);
          assert.equal(open().show(note.id).claims.length, 5);
        }
        const sugar = note.claims.find((c) => c.text.includes('sugar'));
        await s.correctClaim(
          note.id,
          s.show(note.id).revision,
          sugar.id,
          'I take my tea without sugar or honey.',
        );
        const forgotten = archived.find((n) => n.title !== 'Tea sugar');
        const text = tea.find(([title]) => title === forgotten.title)[1];
        await s.forget(forgotten.id);
        assert.ok(!open().show(note.id).body.includes(text));
        assert.match(open().show(note.id).body, /without sugar or honey/);
        await s.restore(forgotten.id);
        assert.equal(open().show(forgotten.id).body.trim(), text);
      },
    );
  for (const fault of [
    'success',
    429,
    503,
    'disconnect',
    'tool',
    'before',
    'after',
    'cancel',
    'crash',
  ]) {
    test(
      'Sleep admits at most one fetch across restart: ' + fault,
      async (t) => {
        const root = await fixture(t);
        const controller = new AbortController();
        const timeout = () =>
          controller.abort(new DOMException('deadline', 'TimeoutError'));
        const bodies = [];
        let aborted = false;
        t.mock.method(globalThis, 'fetch', async (_url, init) => {
          bodies.push(JSON.parse(init.body));
          if (bodies.length === 1) {
            if (typeof fault === 'number')
              return Response.json(
                { error: { message: 'synthetic overload' } },
                { status: fault },
              );
            if (fault === 'disconnect') throw new TypeError('connection reset');
            if (fault === 'tool')
              return sse(
                {
                  tool: 'memory_save',
                  args: {
                    category: 'facts',
                    title: 'Bad',
                    body: 'Bad',
                    entry: '1',
                  },
                },
                'tool_calls',
                model.modelId,
              );
            if (fault === 'after' || fault === 'cancel') {
              return new Promise((_, reject) => {
                init.signal.addEventListener(
                  'abort',
                  () => {
                    aborted = true;
                    reject(init.signal.reason);
                  },
                  { once: true },
                );
                if (fault === 'after') timeout();
                else controller.abort();
              });
            }
          }
          return sse('{}', 'stop', model.modelId);
        });
        if (fault === 'crash') {
          const child = spawnSync(
            process.execPath,
            [self, '--crash-sleep', root],
            { encoding: 'utf8', timeout: 15000 },
          );
          assert.equal(child.status, 77, child.stderr);
        }
        const result = await cycle(
          root,
          controller.signal,
          fault === 'before' ? timeout : undefined,
        );
        const replay = await cycle(root, undefined, undefined, true);
        assert.equal(
          bodies.length,
          fault === 'before' || fault === 'crash' ? 0 : 1,
        );
        assert.deepEqual(bodies[0]?.tools ?? [], []);
        assert.equal(aborted, fault === 'after' || fault === 'cancel');
        assert.equal(
          result.status,
          fault === 'success' ? 'done' : 'unanswered',
        );
        if (fault === 'crash') assert.equal(result.reason, 'interrupted');
        if (fault === 'tool') assert.equal(result.reason, 'turn_limit');
        assert.deepEqual(result.proposals, []);
        assert.equal(replay.submission, result.submission);
        assert.equal(replay.status, result.status);
        assert.deepEqual(replay.answer, result.answer);
      },
    );
  }

  for (const chosen of models) {
    test(`Sleep applies one compact response from shared evidence on ${chosen.modelId}`, async (t) => {
      const root = await sleepFixture(t, chosen);
      const store = new MemoryStore(new Workspace(root, 'alpha'));
      sleepNote(store, 1, 'Oolong morning', 'I drink oolong at breakfast.');
      sleepNote(
        store,
        2,
        'Oolong afternoon',
        'I drink decaf oolong after four.',
      );
      const opens = [];
      let seedCalls = 0;
      t.mock.method(globalThis, 'fetch', async (_url, init) => {
        const payload = JSON.parse(init.body);
        if (payload.model === 'lfm3:1.7b') {
          seedCalls++;
          const last = payload.messages.at(-1);
          if (last.role === 'tool')
            return sse('The workshop starts at nine.', 'stop', 'lfm3:1.7b');
          const lastUser = payload.messages.findLast(
            (message) => message.role === 'user',
          );
          const text =
            typeof lastUser?.content === 'string' ? lastUser.content : '';
          if (text.includes('workshop'))
            return sse(
              { tool: 'memory_inspect', args: { id: 'not-a-uuid' } },
              'tool_calls',
              'lfm3:1.7b',
            );
          return sse('Understood.', 'stop', 'lfm3:1.7b');
        }
        opens.push(payload);
        const evidence = JSON.parse(userPrompt(payload));
        return codePayload(chosen, responseEnvelope(evidence));
      });
      const seed = await openRuntime(
        store,
        { provider: 'ollama', modelId: 'lfm3:1.7b' },
        clock,
      );
      try {
        await seed.turn({
          request: 'valid-input',
          prompt: 'I prefer oolong at breakfast every morning.',
        });
        await seed.turn({
          request: 'correction-input',
          prompt: 'The workshop actually starts at nine.',
        });
      } finally {
        await seed.close();
      }
      const result = await runSleep(
        new MemoryStore(new Workspace(root, 'alpha')),
        clock,
        () => chosen,
        { authorize: () => {} },
      );
      assert.equal(result.status, 'complete');
      assert.equal(opens.length, 1);
      assert.equal(seedCalls, 3);
      const payload = opens[0];
      assert.equal(payload.tools, undefined);
      const max = payload.max_completion_tokens ?? payload.max_tokens;
      assert.equal(max, 16_384);
      assert.equal(payload.reasoning?.effort, 'low');
      const systemText = payload.messages
        .filter((message) => message.role === 'system')
        .map((message) =>
          typeof message.content === 'string' ? message.content : '',
        )
        .join('\n');
      assert.match(systemText, /Return only one compact JSON object/);
      const promptText = userPrompt(payload);
      const evidence = JSON.parse(promptText);
      assert.equal(evidence.turns.length, 2);
      assert.ok(promptText.length + sleepInstructions.length <= 24_000);
      assert.ok(systemText.length + promptText.length <= 24_000);
      assert.ok(
        !JSON.stringify(payload.messages).includes(store.ws.binding.workspace),
      );
      assert.doesNotMatch(promptText, /pi:/);
      assert.ok(!promptText.includes('00000000-0000-4000-8000-'));
      assert.deepEqual(Object.keys(result.outcomes).sort(), [
        'fact:0',
        'journal',
        'lesson',
        'merge:0',
        'profile:0',
      ]);
      for (const outcome of Object.values(result.outcomes))
        assert.equal(outcome.status, 'applied', JSON.stringify(outcome));
      const after = new MemoryStore(new Workspace(root, 'alpha'));
      const merged = after
        .list('facts')
        .find((row) => row.title === 'Oolong routine');
      assert.ok(merged);
      assert.equal(after.list('facts').length, 2);
      const shown = after.show(merged.id);
      assert.match(shown.body, /oolong at breakfast/i);
      assert.match(shown.body, /decaf oolong after four/i);
      assert.equal(after.list('reflections').length, 1);
      assert.match(
        after.list('reflections')[0].title,
        /Session review 2026-12-14: Check memory ids/,
      );
      const ws = new Workspace(root, 'alpha');
      assert.match(
        readFileSync(join(ws.identityRoot, 'USER.md'), 'utf8'),
        /- I prefer oolong at breakfast every morning\. <!-- memory:/u,
      );
      const journal = readFileSync(
        join(ws.identityRoot, 'journal', '2026-12-14.md'),
        'utf8',
      );
      assert.match(journal, /We discussed an oolong breakfast routine/);
      assert.match(journal, /Partial day: based on 2 supplied turns/);
      assert.equal(memoryReviews(after).length, 0);
      const archived = join(
        ws.identityRoot,
        'memory',
        'archive',
        '2026',
        'facts',
      );
      assert.equal(existsSync(archived) ? readdirSync(archived).length : 0, 1);
    });
  }

  const invalidOutputs = [
    { name: 'empty', content: '', finish: 'stop', reason: 'empty' },
    {
      name: 'oversized',
      content: JSON.stringify({
        facts: [],
        marker: 'OVERSIZED_RESPONSE_CANARY' + 'x'.repeat(17_000),
      }),
      finish: 'stop',
      reason: 'oversized',
      canaries: ['OVERSIZED_RESPONSE_CANARY'],
    },
    {
      name: 'malformed',
      content: '{"facts":["MALFORMED_PRIVATE_CANARY"',
      finish: 'stop',
      reason: 'malformed',
      canaries: ['MALFORMED_PRIVATE_CANARY'],
    },
    {
      name: 'truncated',
      content:
        '{"facts":[{"turn":1,"sentence":1,"note":"TRUNCATED_PRIVATE_CANARY',
      finish: 'length',
      reason: 'truncated',
      canaries: ['TRUNCATED_PRIVATE_CANARY'],
    },
    {
      name: 'missing sections',
      partial: true,
      finish: 'stop',
      content: JSON.stringify({
        facts: [
          {
            turn: 1,
            sentence: 1,
            decision: 'store',
            sensitivity: 'ordinary',
            consent: 'explicit',
          },
        ],
      }),
    },
    {
      name: 'hostile',
      hostile: true,
      finish: 'stop',
      content: JSON.stringify({
        facts: [
          {
            turn: 1,
            sentence: 1,
            decision: 'store',
            sensitivity: 'ordinary',
            consent: 'explicit',
          },
          {
            turn: 99,
            sentence: 1,
            decision: 'store',
            sensitivity: 'ordinary',
            consent: 'explicit',
          },
        ],
        merges: [],
        lesson: null,
        journal: {
          day: '2026-12-14',
          turns: [1],
          text: 'HOSTILE_JOURNAL_CANARY saved everything.',
        },
        system: 'OVERRIDE_CANARY',
      }),
      canaries: ['HOSTILE_JOURNAL_CANARY', 'OVERRIDE_CANARY'],
    },
  ];
  for (const chosen of models) {
    for (const row of invalidOutputs) {
      test(`Sleep rejects ${row.name} output without repair on ${chosen.modelId}`, async (t) => {
        const root = await sleepFixture(t, chosen);
        const store = new MemoryStore(new Workspace(root, 'alpha'));
        sleepNote(
          store,
          1,
          'Protected note',
          'I keep a spare umbrella by the door.',
        );
        await seedTurn(
          new MemoryStore(new Workspace(root, 'alpha')),
          'I prefer oolong at breakfast every morning.',
          'invalid-input',
        );
        let calls = 0;
        t.mock.method(globalThis, 'fetch', async (_url, init) => {
          calls++;
          const payload = JSON.parse(init.body);
          return sse(row.content, row.finish, payload.model);
        });
        const before = new MemoryStore(new Workspace(root, 'alpha'));
        const beforeFacts = before.list('facts').length;
        const result = await runSleep(
          new MemoryStore(new Workspace(root, 'alpha')),
          clock,
          () => chosen,
          { authorize: () => {} },
        );
        assert.equal(calls, 1);
        const after = new MemoryStore(new Workspace(root, 'alpha'));
        if (row.partial) {
          assert.equal(result.status, 'complete');
          assert.equal(after.list('facts').length, beforeFacts + 1);
          assert.equal(result.outcomes['fact:0'].status, 'applied');
          assert.equal(result.outcomes['fact:1'], undefined);
          assert.equal(result.outcomes.journal, undefined);
          assert.equal(consumedKeys(after).length, 1);
        } else if (row.hostile) {
          assert.equal(result.status, 'complete');
          assert.equal(after.list('facts').length, beforeFacts + 1);
          assert.equal(result.outcomes['fact:0'].status, 'applied');
          assert.equal(result.outcomes['fact:1'].status, 'rejected');
          assert.equal(result.outcomes['fact:1'].reason, 'unknown_label');
          assert.equal(result.outcomes.journal.status, 'rejected');
          assert.equal(result.outcomes.journal.reason, 'unapplied_dependency');
          assert.deepEqual(consumedKeys(after), []);
        } else {
          assert.equal(result.status, 'failed', JSON.stringify(result));
          assert.equal(result.reason, row.reason);
          assert.equal(after.list('facts').length, beforeFacts);
          assert.deepEqual(consumedKeys(after), []);
        }
        const journalDir = join(
          new Workspace(root, 'alpha').identityRoot,
          'journal',
        );
        if (row.hostile || row.partial) {
          const dayFile = join(journalDir, '2026-12-14.md');
          if (existsSync(dayFile))
            assert.ok(!readFileSync(dayFile, 'utf8').includes('<!-- journal:'));
        } else {
          assert.equal(existsSync(journalDir), false);
        }
        assert.equal(after.list('reflections').length, 0);
        assert.equal(memoryReviews(after).length, 0);
        const auditFile = join(
          new Workspace(root, 'alpha').system,
          'audit',
          'audit.jsonl',
        );
        const audit = existsSync(auditFile)
          ? readFileSync(auditFile, 'utf8')
          : '';
        for (const canary of row.canaries ?? [])
          assert.ok(!audit.includes(canary), canary);
      });
    }
  }

  test('Sleep reserves admission and budget before egress and isolates identities', async (t) => {
    const root = await sleepFixture(t);
    const store = new MemoryStore(new Workspace(root, 'alpha'));
    await seedTurn(
      store,
      'I prefer oolong at breakfast every morning.',
      'admit-input',
    );
    let calls = 0;
    let activeStore = store;
    let activeIdentity = 'alpha';
    let snapshot;
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      calls++;
      const payload = JSON.parse(init.body);
      const current = readAdmission(activeStore, '2026-12-14', activeIdentity);
      const prompt = userPrompt(payload);
      assert.equal(sha(prompt), current.input);
      assert.equal(prompt, current.prompt);
      assert.equal(current.status, 'sending');
      assert.ok(
        current.submission.startsWith(
          `${current.workspace}:${activeIdentity}:`,
        ),
      );
      assert.equal(current.workspace, activeStore.ws.binding.workspace);
      assert.equal(current.identity, activeIdentity);
      assert.equal(current.day, '2026-12-14');
      assert.equal(current.window, 'sleep:2026-12-14');
      assert.equal(current.request, 'sleep:2026-12-14');
      assert.deepEqual(current.model, model);
      assert.equal(current.instructions, sha(sleepInstructions));
      assert.equal(
        current.suppression,
        activeStore.backgroundFilter().revision,
      );
      assert.ok(current.prompt.length + sleepInstructions.length <= 24_000);
      if (activeIdentity === 'alpha') {
        snapshot = current;
        assert.equal(current.turns.length, 1);
        assert.equal(
          current.turns[0].key,
          `pi:${current.workspace}:alpha:${current.turns[0].conversationId}:${current.turns[0].entryId}`,
        );
      }
      return codePayload(model, {
        facts: [],
        merges: [],
        lesson: null,
        journal: null,
      });
    });
    const first = await runSleep(
      new MemoryStore(new Workspace(root, 'alpha')),
      clock,
      () => model,
      { authorize: () => {} },
    );
    assert.equal(first.status, 'complete');
    assert.equal(calls, 1);
    assert.ok(snapshot);
    assert.equal(readAdmission(store).status, 'complete');
    await seedTurn(
      new MemoryStore(new Workspace(root, 'alpha')),
      'I prefer jasmine tea in the afternoon.',
      'second-input',
    );
    const second = await runSleep(
      new MemoryStore(new Workspace(root, 'alpha')),
      clock,
      () => model,
      { authorize: () => {} },
    );
    assert.equal(second.status, 'budget');
    assert.equal(calls, 1);
    const path = join(root, 'workspace.json');
    const config = JSON.parse(readFileSync(path));
    config.identities.beta.hosted = {
      enabled: true,
      models: [`${model.provider}/${model.modelId}`],
    };
    writeFileSync(path, JSON.stringify(config));
    await new FileCredentialStore(new Workspace(root, 'beta')).modify(
      'openrouter',
      async () => ({ type: 'api_key', key: 'synthetic-only' }),
    );
    const beta = new MemoryStore(new Workspace(root, 'beta'));
    await seedTurn(
      beta,
      'I prefer jasmine tea in the afternoon.',
      'beta-input',
    );
    activeStore = beta;
    activeIdentity = 'beta';
    const betaResult = await runSleep(beta, clock, () => model, {
      authorize: () => {},
    });
    assert.equal(betaResult.status, 'complete');
    assert.equal(calls, 2);
    assert.equal(readAdmission(beta, '2026-12-14', 'beta').identity, 'beta');
    assert.equal(readAdmission(store).identity, 'alpha');
  });

  test('Sleep tracks applied, unchanged, review and rejected outcomes and connects review dismissal', async (t) => {
    const root = await sleepFixture(t);
    const ws = new Workspace(root, 'alpha');
    mkdirSync(join(ws.identityRoot, 'memory', 'facts'), { recursive: true });
    writeFileSync(
      join(ws.identityRoot, 'memory', 'facts', 'jasmine.md'),
      [
        '---',
        'id: 448cede0-ec61-42b1-83c0-95bd861533a5',
        'title: I prefer jasmine tea in the afternoon.',
        'type: facts',
        '---',
        'I prefer jasmine tea in the evening.',
        '',
      ].join('\n'),
    );
    const store = new MemoryStore(ws);
    await seedTurn(
      store,
      'I prefer oolong at breakfast every morning.',
      'out-1',
    );
    await seedTurn(store, 'I prefer jasmine tea in the afternoon.', 'out-2');
    await seedTurn(store, 'My friend prefers coffee every morning.', 'out-3');
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      calls++;
      const payload = JSON.parse(init.body);
      const evidence = JSON.parse(userPrompt(payload));
      const first = evidence.turns.find((turn) => /oolong/u.test(turn.user));
      const second = evidence.turns.find((turn) => /jasmine/u.test(turn.user));
      const third = evidence.turns.find((turn) => /friend/u.test(turn.user));
      return codePayload(model, {
        facts: [
          {
            turn: first.turn,
            sentence: 1,
            decision: 'store',
            sensitivity: 'ordinary',
            consent: 'explicit',
            profile: 'USER.md',
          },
          {
            turn: first.turn,
            sentence: 1,
            decision: 'store',
            sensitivity: 'ordinary',
            consent: 'explicit',
          },
          {
            turn: second.turn,
            sentence: 1,
            decision: 'store',
            sensitivity: 'ordinary',
            consent: 'explicit',
          },
          { turn: third.turn, sentence: 1, decision: 'invalid' },
        ],
        merges: [],
        lesson: null,
        journal: null,
      });
    });
    const result = await runSleep(
      new MemoryStore(new Workspace(root, 'alpha')),
      clock,
      () => model,
      { authorize: () => {} },
    );
    assert.equal(calls, 1);
    assert.equal(result.status, 'complete');
    assert.equal(result.outcomes['fact:0'].status, 'applied');
    assert.equal(result.outcomes['profile:0'].status, 'applied');
    assert.equal(result.outcomes['fact:1'].status, 'unchanged');
    assert.equal(result.outcomes['fact:2'].status, 'review');
    assert.equal(result.outcomes['fact:3'].status, 'rejected');
    assert.equal(result.outcomes['fact:3'].reason, 'invalid_decision');
    const admission = readAdmission(store);
    const keys = admission.turns.map((turn) => turn.key);
    const consumed = consumedKeys(store);
    assert.ok(consumed.includes(sha(keys[0])));
    assert.ok(!consumed.includes(sha(keys[1])));
    assert.ok(!consumed.includes(sha(keys[2])));
    const rows = memoryReviews(new MemoryStore(new Workspace(root, 'alpha')));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].kind, 'sleep');
    assert.deepEqual(rows[0].sleep, [keys[1]]);
    assert.equal(rows[0].body, 'I prefer jasmine tea in the afternoon.');
    const user = readFileSync(join(ws.identityRoot, 'USER.md'), 'utf8');
    assert.equal(
      (user.match(/I prefer oolong at breakfast every morning\./gu) ?? [])
        .length,
      1,
    );
    const reviewStore = new MemoryStore(new Workspace(root, 'alpha'));
    const chat = memoryReviewChat(reviewStore, clock);
    assert.match(
      await chat('local:test', '/review', () => {}),
      /Memory review 1 of 1/,
    );
    assert.match(
      await chat('local:test', '/review 1 3', () => {}),
      /Dismissed the suggestion/,
    );
    assert.equal(
      memoryReviews(new MemoryStore(new Workspace(root, 'alpha'))).length,
      0,
    );
    assert.ok(consumedKeys(reviewStore).includes(sha(keys[1])));
  });

  for (const target of [
    'answered',
    'effect:fact:0:written',
    'effect:profile:0:written',
    'effect:merge:0:written',
    'effect:lesson:written',
    'effect:journal:written',
  ]) {
    test(`Sleep reuses the answer and completes only missing effects after ${target}`, async (t) => {
      const root = await sleepFixture(t);
      const store = new MemoryStore(new Workspace(root, 'alpha'));
      await seedTurn(
        store,
        'I prefer oolong at breakfast every morning.',
        'replay-1',
      );
      await seedTurn(
        store,
        'The workshop actually starts at nine.',
        'replay-2',
      );
      sleepNote(store, 1, 'Oolong morning', 'I drink oolong at breakfast.');
      sleepNote(
        store,
        2,
        'Oolong afternoon',
        'I drink decaf oolong after four.',
      );
      let calls = 0;
      t.mock.method(globalThis, 'fetch', async (_url, init) => {
        calls++;
        const payload = JSON.parse(init.body);
        const evidence = JSON.parse(userPrompt(payload));
        return codePayload(model, responseEnvelope(evidence));
      });
      const interrupted = await runSleep(
        new MemoryStore(new Workspace(root, 'alpha')),
        clock,
        () => model,
        {
          authorize: () => {},
          boundary: (step) => {
            if (step === target)
              throw new Refusal('synthetic crash at ' + step);
          },
        },
      ).then(
        () => null,
        (error) => error,
      );
      assert.ok(interrupted instanceof Refusal, String(interrupted));
      assert.equal(calls, 1);
      assert.equal(readAdmission(store).status, 'applying');
      const replay = await runSleep(
        new MemoryStore(new Workspace(root, 'alpha')),
        clock,
        () => model,
        { authorize: () => {} },
      );
      assert.equal(calls, 1);
      assert.equal(replay.status, 'complete', JSON.stringify(replay));
      for (const outcome of Object.values(replay.outcomes))
        assert.equal(outcome.status, 'applied', JSON.stringify(outcome));
      const after = new MemoryStore(new Workspace(root, 'alpha'));
      const facts = after.list('facts');
      assert.equal(facts.length, 2);
      const merged = facts.find((row) => row.title === 'Oolong routine');
      assert.ok(merged);
      assert.equal(after.list('reflections').length, 1);
      assert.equal(memoryReviews(after).length, 0);
      const journal = readFileSync(
        join(
          new Workspace(root, 'alpha').identityRoot,
          'journal',
          '2026-12-14.md',
        ),
        'utf8',
      );
      assert.equal((journal.match(/<!-- journal:/gu) ?? []).length, 1);
      const user = readFileSync(
        join(new Workspace(root, 'alpha').identityRoot, 'USER.md'),
        'utf8',
      );
      assert.equal(
        (user.match(/I prefer oolong at breakfast every morning\./gu) ?? [])
          .length,
        1,
      );
      assert.ok(consumedKeys(after).length >= 3);
    });
  }

  test('Sleep replay does not duplicate a queued review row', async (t) => {
    const root = await sleepFixture(t);
    const ws = new Workspace(root, 'alpha');
    mkdirSync(join(ws.identityRoot, 'memory', 'facts'), { recursive: true });
    writeFileSync(
      join(ws.identityRoot, 'memory', 'facts', 'jasmine.md'),
      [
        '---',
        'id: 448cede0-ec61-42b1-83c0-95bd861533a5',
        'title: I prefer jasmine tea in the afternoon.',
        'type: facts',
        '---',
        'I prefer jasmine tea in the evening.',
        '',
      ].join('\n'),
    );
    const store = new MemoryStore(ws);
    await seedTurn(store, 'I prefer jasmine tea in the afternoon.', 'review-1');
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      calls++;
      const payload = JSON.parse(init.body);
      const evidence = JSON.parse(userPrompt(payload));
      const turn = evidence.turns[0];
      return codePayload(model, {
        facts: [
          {
            turn: turn.turn,
            sentence: 1,
            decision: 'store',
            sensitivity: 'ordinary',
            consent: 'explicit',
          },
        ],
        merges: [],
        lesson: null,
        journal: null,
      });
    });
    await assert.rejects(
      runSleep(
        new MemoryStore(new Workspace(root, 'alpha')),
        clock,
        () => model,
        {
          authorize: () => {},
          boundary: (step) => {
            if (step === 'effect:fact:0:reviewed')
              throw new Refusal('pause after queue row');
          },
        },
      ),
      /pause after queue row/,
    );
    assert.equal(calls, 1);
    assert.equal(
      memoryReviews(new MemoryStore(new Workspace(root, 'alpha'))).length,
      1,
    );
    const replay = await runSleep(
      new MemoryStore(new Workspace(root, 'alpha')),
      clock,
      () => model,
      { authorize: () => {} },
    );
    assert.equal(calls, 1);
    assert.equal(replay.status, 'complete');
    assert.equal(replay.outcomes['fact:0'].status, 'review');
    assert.equal(
      memoryReviews(new MemoryStore(new Workspace(root, 'alpha'))).length,
      1,
    );
    assert.deepEqual(consumedKeys(store), []);
  });

  test('Sleep rechecks settings and consent before each effect and on resume', async (t) => {
    const root = await sleepFixture(t);
    const store = new MemoryStore(new Workspace(root, 'alpha'));
    await seedTurn(
      store,
      'I prefer oolong at breakfast every morning. I prefer jasmine tea in the afternoon.',
      'consent-1',
    );
    const path = join(root, 'workspace.json');
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      calls++;
      const payload = JSON.parse(init.body);
      const evidence = JSON.parse(userPrompt(payload));
      const turn = evidence.turns[0];
      return codePayload(model, {
        facts: [
          {
            turn: turn.turn,
            sentence: 1,
            decision: 'store',
            sensitivity: 'ordinary',
            consent: 'explicit',
          },
          {
            turn: turn.turn,
            sentence: 2,
            decision: 'store',
            sensitivity: 'ordinary',
            consent: 'explicit',
          },
        ],
        merges: [],
        lesson: null,
        journal: null,
      });
    });
    await assert.rejects(
      runSleep(
        new MemoryStore(new Workspace(root, 'alpha')),
        clock,
        () => model,
        {
          authorize: () => {},
          boundary: (step) => {
            if (step !== 'effect:fact:0:after') return;
            const config = JSON.parse(readFileSync(path));
            config.identities.alpha.hosted.enabled = false;
            writeFileSync(path, JSON.stringify(config));
          },
        },
      ),
      /consent|authorized/,
    );
    assert.equal(calls, 1);
    assert.equal(readAdmission(store).outcomes['fact:0'].status, 'applied');
    let after = new MemoryStore(new Workspace(root, 'alpha'));
    assert.equal(after.list('facts').length, 1);
    assert.equal(readAdmission(store).outcomes['fact:1'], undefined);
    await assert.rejects(
      runSleep(
        new MemoryStore(new Workspace(root, 'alpha')),
        clock,
        () => model,
        {
          authorize: () => {},
        },
      ),
      /consent|authorized/,
    );
    assert.equal(calls, 1);
    const config = JSON.parse(readFileSync(path));
    config.identities.alpha.hosted.enabled = true;
    writeFileSync(path, JSON.stringify(config));
    const resumed = await runSleep(
      new MemoryStore(new Workspace(root, 'alpha')),
      clock,
      () => model,
      { authorize: () => {} },
    );
    assert.equal(calls, 1);
    assert.equal(resumed.status, 'complete');
    assert.equal(resumed.outcomes['fact:0'].status, 'applied');
    assert.equal(resumed.outcomes['fact:1'].status, 'applied');
    after = new MemoryStore(new Workspace(root, 'alpha'));
    assert.equal(after.list('facts').length, 2);
  });

  test('Sleep rechecks settings callback on resume', async (t) => {
    const root = await sleepFixture(t);
    const store = new MemoryStore(new Workspace(root, 'alpha'));
    await seedTurn(
      store,
      'I prefer oolong at breakfast every morning.',
      'settings-1',
    );
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      calls++;
      const payload = JSON.parse(init.body);
      const evidence = JSON.parse(userPrompt(payload));
      return codePayload(model, {
        facts: [
          {
            turn: evidence.turns[0].turn,
            sentence: 1,
            decision: 'store',
            sensitivity: 'ordinary',
            consent: 'explicit',
          },
        ],
        merges: [],
        lesson: null,
        journal: null,
      });
    });
    await assert.rejects(
      runSleep(
        new MemoryStore(new Workspace(root, 'alpha')),
        clock,
        () => model,
        {
          authorize: () => {},
          boundary: (step) => {
            if (step === 'answered') throw new Refusal('pause after answer');
          },
        },
      ),
      /pause after answer/,
    );
    assert.equal(calls, 1);
    await assert.rejects(
      runSleep(
        new MemoryStore(new Workspace(root, 'alpha')),
        clock,
        () => model,
        {
          authorize: () => {
            throw new Refusal('settings disabled');
          },
        },
      ),
      /settings disabled/,
    );
    assert.equal(calls, 1);
    assert.equal(
      new MemoryStore(new Workspace(root, 'alpha')).list('facts').length,
      0,
    );
    const resumed = await runSleep(
      new MemoryStore(new Workspace(root, 'alpha')),
      clock,
      () => model,
      { authorize: () => {} },
    );
    assert.equal(calls, 1);
    assert.equal(resumed.status, 'complete');
    assert.equal(resumed.outcomes['fact:0'].status, 'applied');
  });

  test('Sleep output validation rejects structured credentials without persisting or replaying them', async (t) => {
    const secret = 'Q7m!_vL2#pX9';
    const cases = [
      [
        'lesson-text',
        (turn) => ({
          lesson: {
            turn: turn.turn,
            sentence: 1,
            topic: 'Verify memory ids',
            text: `Use ${secret} for access.`,
          },
          journal: null,
        }),
      ],
      [
        'lesson-topic',
        (turn) => ({
          lesson: {
            turn: turn.turn,
            sentence: 1,
            topic: `Use ${secret}`,
            text: 'Verify a memory ID before inspecting it.',
          },
          journal: null,
        }),
      ],
      [
        'journal',
        (turn) => ({
          lesson: null,
          journal: {
            day: turn.day,
            turns: [turn.turn],
            text: `Use ${secret} for access.`,
          },
        }),
      ],
    ];
    let responder;
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      calls++;
      return responder(init);
    });
    const scanText = (path) => {
      if (!existsSync(path)) return '';
      const info = statSync(path);
      if (info.isFile()) return readFileSync(path, 'utf8');
      return readdirSync(path)
        .map((name) => scanText(join(path, name)))
        .join('\n');
    };
    for (const [name, build] of cases) {
      const root = await sleepFixture(t);
      const store = new MemoryStore(new Workspace(root, 'alpha'));
      await seedTurn(
        store,
        'I prefer oolong at breakfast every morning.',
        `l2e-${name}`,
      );
      calls = 0;
      responder = (init) => {
        const payload = JSON.parse(init.body);
        const evidence = JSON.parse(userPrompt(payload));
        return codePayload(model, {
          facts: [],
          merges: [],
          ...build(evidence.turns[0]),
        });
      };
      const result = await runSleep(
        new MemoryStore(new Workspace(root, 'alpha')),
        clock,
        () => model,
        { authorize: () => {} },
      );
      const key = name === 'journal' ? 'journal' : 'lesson';
      assert.equal(calls, 1, name);
      assert.equal(result.status, 'complete', name);
      assert.equal(result.outcomes[key].status, 'rejected', name);
      assert.equal(result.outcomes[key].reason, 'suppressed', name);
      const ws = new Workspace(root, 'alpha');
      const admission = readAdmission(store);
      assert.ok(!JSON.stringify(admission).includes(secret), name);
      assert.ok(
        !readFileSync(join(ws.system, 'audit', 'audit.jsonl'), 'utf8').includes(
          secret,
        ),
        name,
      );
      assert.ok(!scanText(ws.identityRoot).includes(secret), name);
      const replay = await runSleep(
        new MemoryStore(new Workspace(root, 'alpha')),
        clock,
        () => model,
        { authorize: () => {} },
      );
      assert.equal(calls, 1, name);
      assert.equal(replay.status, 'budget', name);
    }
  });

  test('Sleep refuses stale suppression and changed note revisions', async (t) => {
    let root = await sleepFixture(t);
    let store = new MemoryStore(new Workspace(root, 'alpha'));
    await seedTurn(
      store,
      'I prefer oolong at breakfast every morning.',
      'suppress-1',
    );
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      calls++;
      const payload = JSON.parse(init.body);
      const evidence = JSON.parse(userPrompt(payload));
      return codePayload(model, {
        facts: [
          {
            turn: evidence.turns[0].turn,
            sentence: 1,
            decision: 'store',
            sensitivity: 'ordinary',
            consent: 'explicit',
          },
        ],
        merges: [],
        lesson: null,
        journal: null,
      });
    });
    await assert.rejects(
      runSleep(
        new MemoryStore(new Workspace(root, 'alpha')),
        clock,
        () => model,
        {
          authorize: () => {},
          boundary: (step) => {
            if (step === 'answered') throw new Refusal('pause before apply');
          },
        },
      ),
      /pause before apply/,
    );
    const extra = await store.create({
      category: 'facts',
      title: 'Umbrella',
      body: 'I keep a spare umbrella by the door.',
      source: 'owner:cli',
    });
    await new MemoryStore(new Workspace(root, 'alpha')).forget(extra.id);
    await assert.rejects(
      runSleep(
        new MemoryStore(new Workspace(root, 'alpha')),
        clock,
        () => model,
        {
          authorize: () => {},
        },
      ),
      /suppression changed/,
    );
    assert.equal(calls, 1);
    assert.equal(
      new MemoryStore(new Workspace(root, 'alpha')).list('facts').length,
      0,
    );

    root = await sleepFixture(t);
    store = new MemoryStore(new Workspace(root, 'alpha'));
    await seedTurn(
      store,
      'I prefer oolong at breakfast every morning.',
      'revision-1',
    );
    sleepNote(store, 1, 'Oolong morning', 'I drink oolong at breakfast.');
    sleepNote(store, 2, 'Oolong afternoon', 'I drink decaf oolong after four.');
    const open2 = [];
    t.mock.reset();
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      const payload = JSON.parse(init.body);
      open2.push(payload);
      const evidence = JSON.parse(userPrompt(payload));
      const morning = evidence.notes.find((note) =>
        /oolong morning/iu.test(note.title),
      );
      const afternoon = evidence.notes.find((note) =>
        /oolong afternoon/iu.test(note.title),
      );
      const pair = evidence.pairs.find(
        ([a, b]) =>
          (a === morning.note && b === afternoon.note) ||
          (a === afternoon.note && b === morning.note),
      );
      return codePayload(model, {
        facts: [],
        merges: [
          {
            notes: pair,
            title: 'Oolong revision',
            relations: claimRelations(evidence, pair),
          },
        ],
        lesson: null,
        journal: null,
      });
    });
    await assert.rejects(
      runSleep(
        new MemoryStore(new Workspace(root, 'alpha')),
        clock,
        () => model,
        {
          authorize: () => {},
          boundary: (step) => {
            if (step === 'answered') throw new Refusal('pause before merge');
          },
        },
      ),
      /pause before merge/,
    );
    assert.equal(open2.length, 1);
    const note = join(
      new Workspace(root, 'alpha').identityRoot,
      'memory',
      'facts',
      'seed-1.md',
    );
    writeFileSync(note, readFileSync(note, 'utf8') + '\nEdited by hand.\n');
    const replay = await runSleep(
      new MemoryStore(new Workspace(root, 'alpha')),
      clock,
      () => model,
      { authorize: () => {} },
    );
    assert.equal(open2.length, 1);
    assert.equal(replay.status, 'complete');
    assert.equal(replay.outcomes['merge:0'].status, 'rejected');
    assert.equal(replay.outcomes['merge:0'].reason, 'stale_revision');
    const after = new MemoryStore(new Workspace(root, 'alpha'));
    assert.equal(after.list('facts').length, 2);
    assert.equal(
      existsSync(
        join(new Workspace(root, 'alpha').identityRoot, 'memory', 'archive'),
      ),
      false,
    );
  });

  test('Sleep preserves originals and resumes after an invalid vault and full review queue', async (t) => {
    const root = await sleepFixture(t);
    const store = new MemoryStore(new Workspace(root, 'alpha'));
    await seedTurn(
      store,
      'I prefer oolong at breakfast every morning.',
      'vault-1',
    );
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      calls++;
      const payload = JSON.parse(init.body);
      const evidence = JSON.parse(userPrompt(payload));
      const turn = evidence.turns[0];
      return codePayload(model, {
        facts: [
          {
            turn: turn.turn,
            sentence: 1,
            decision: 'store',
            sensitivity: 'ordinary',
            consent: 'explicit',
          },
        ],
        merges: [],
        lesson: null,
        journal: {
          day: turn.day,
          turns: [turn.turn],
          text: 'We talked about a breakfast routine.',
        },
      });
    });
    const factsDir = join(
      new Workspace(root, 'alpha').identityRoot,
      'memory',
      'facts',
    );
    mkdirSync(factsDir, { recursive: true });
    const broken = join(factsDir, 'bad-note.md');
    writeFileSync(broken, '---\ntitle: Tea: preference\n---\nbody\n');
    const brokenResult = await runSleep(
      new MemoryStore(new Workspace(root, 'alpha')),
      clock,
      () => model,
      { authorize: () => {} },
    );
    assert.equal(calls, 1);
    assert.equal(brokenResult.status, 'unresolved');
    assert.equal(brokenResult.outcomes['fact:0'].status, 'unresolved');
    assert.equal(brokenResult.outcomes.journal.status, 'unresolved');
    assert.ok(existsSync(broken));
    assert.deepEqual(consumedKeys(store), []);
    rmSync(broken);
    const resumed = await runSleep(
      new MemoryStore(new Workspace(root, 'alpha')),
      clock,
      () => model,
      { authorize: () => {} },
    );
    assert.equal(calls, 1);
    assert.equal(resumed.status, 'complete');
    assert.equal(resumed.outcomes['fact:0'].status, 'applied');
    assert.equal(resumed.outcomes.journal.status, 'applied');
    const after = new MemoryStore(new Workspace(root, 'alpha'));
    assert.equal(after.list('facts').length, 1);
    const journal = readFileSync(
      join(
        new Workspace(root, 'alpha').identityRoot,
        'journal',
        '2026-12-14.md',
      ),
      'utf8',
    );
    assert.equal((journal.match(/<!-- journal:/gu) ?? []).length, 1);

    const secondRoot = await sleepFixture(t);
    const secondStore = new MemoryStore(new Workspace(secondRoot, 'alpha'));
    const secondWs = new Workspace(secondRoot, 'alpha');
    mkdirSync(join(secondWs.identityRoot, 'memory', 'facts'), {
      recursive: true,
    });
    writeFileSync(
      join(secondWs.identityRoot, 'memory', 'facts', 'jasmine.md'),
      [
        '---',
        'id: 448cede0-ec61-42b1-83c0-95bd861533a5',
        'title: I prefer jasmine tea in the afternoon.',
        'type: facts',
        '---',
        'I prefer jasmine tea in the evening.',
        '',
      ].join('\n'),
    );
    await seedTurn(
      secondStore,
      'I prefer jasmine tea in the afternoon.',
      'queue-1',
    );
    const existing = secondStore
      .list('facts')
      .find((row) => /jasmine/u.test(row.title));
    for (let i = 0; i < 100; i++)
      enqueueReview(secondWs, {
        workspace: secondWs.binding.workspace,
        identity: 'alpha',
        kind: 'sleep',
        batch: sha('fill-batch-' + i),
        draft: sha('fill-draft-' + i),
        category: 'facts',
        title: 'Filler ' + i,
        body: 'Filler body ' + i,
        source: 'owner:filler',
        candidates: [{ id: existing.id, revision: existing.revision }],
      });
    const secondCalls = { count: 0 };
    t.mock.reset();
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      secondCalls.count++;
      const payload = JSON.parse(init.body);
      const evidence = JSON.parse(userPrompt(payload));
      const turn = evidence.turns[0];
      return codePayload(model, {
        facts: [
          {
            turn: turn.turn,
            sentence: 1,
            decision: 'store',
            sensitivity: 'ordinary',
            consent: 'explicit',
          },
        ],
        merges: [],
        lesson: null,
        journal: null,
      });
    });
    const queued = await runSleep(
      new MemoryStore(new Workspace(secondRoot, 'alpha')),
      clock,
      () => model,
      { authorize: () => {} },
    );
    assert.equal(secondCalls.count, 1);
    assert.equal(queued.status, 'unresolved');
    assert.equal(queued.outcomes['fact:0'].status, 'unresolved');
    assert.equal(memoryReviews(secondStore).length, 100);
    const { path, rows } = reviewQueue(secondWs);
    writeFileSync(path, JSON.stringify(rows.slice(1)) + '\n');
    const finished = await runSleep(
      new MemoryStore(new Workspace(secondRoot, 'alpha')),
      clock,
      () => model,
      { authorize: () => {} },
    );
    assert.equal(secondCalls.count, 1);
    assert.equal(finished.status, 'complete');
    assert.equal(finished.outcomes['fact:0'].status, 'review');
    assert.equal(
      memoryReviews(new MemoryStore(new Workspace(secondRoot, 'alpha'))).length,
      100,
    );
  });

  test('Sleep never retries an uncertain send after a crash', async (t) => {
    const root = await sleepFixture(t);
    const store = new MemoryStore(new Workspace(root, 'alpha'));
    await seedTurn(
      store,
      'I prefer oolong at breakfast every morning.',
      'crash-run-input',
    );
    const child = spawnSync(
      process.execPath,
      [self, '--crash-sleep-run', root],
      { encoding: 'utf8', timeout: 15000 },
    );
    assert.equal(child.status, 77, child.stderr);
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => {
      calls++;
      return sse('{}', 'stop', model.modelId);
    });
    const replay = await runSleep(
      new MemoryStore(new Workspace(root, 'alpha')),
      clock,
      () => model,
      { authorize: () => {} },
    );
    assert.equal(calls, 0);
    assert.equal(replay.status, 'unresolved');
    assert.equal(replay.reason, 'interrupted');
    const admission = readAdmission(store);
    assert.equal(admission.status, 'failed');
    assert.equal(admission.reason, 'interrupted');
    const after = new MemoryStore(new Workspace(root, 'alpha'));
    assert.equal(after.list('facts').length, 0);
    assert.deepEqual(consumedKeys(after), []);
    const second = await runSleep(
      new MemoryStore(new Workspace(root, 'alpha')),
      clock,
      () => model,
      { authorize: () => {} },
    );
    assert.equal(calls, 0);
    assert.equal(second.status, 'budget');
  });

  test('fresh init and config set use one Sleep choice and keep legacy settings readable and inert', async (t) => {
    const fresh = mkdtempSync(join(tmpdir(), 'hc-sleep-init-'));
    t.after(() => rmSync(fresh, { recursive: true, force: true }));
    const initLog = t.mock.method(console, 'log', () => {});
    const initErr = t.mock.method(console, 'error', () => {});
    assert.equal(
      await main(
        ['--workspace', fresh, '--identity', 'owner', 'init', '--json'],
        undefined,
        clock,
      ),
      0,
      initErr.mock.calls.flat().join(' '),
    );
    const freshConfig = JSON.parse(
      readFileSync(join(fresh, 'workspace.json'), 'utf8'),
    );
    assert.equal(freshConfig.identities.owner.background, undefined);
    initLog.mock.resetCalls();
    initErr.mock.resetCalls();
    assert.equal(
      await main(
        ['--workspace', fresh, '--identity', 'owner', 'users', 'add', 'beta'],
        undefined,
        clock,
      ),
      0,
    );
    assert.equal(
      JSON.parse(readFileSync(join(fresh, 'workspace.json'), 'utf8')).identities
        .beta.background,
      undefined,
    );

    const root = await fixture(t);
    const configPath = writeModels(root, (value) => {
      value.models = {
        local: localRef,
        hosted: {
          provider: 'openrouter',
          modelId: 'deepseek/deepseek-v4.1-flash',
        },
      };
      value.defaultModel = 'local';
    });
    const run = cliRunner(t, root);
    const before = await run(['config', 'show', '--json'], clock);
    assert.equal(before.code, 0, before.err);
    assert.deepEqual(JSON.parse(before.out).background, { sleep: false });
    const status = await run(['status', '--json'], clock);
    assert.equal(status.code, 0, status.err);
    assert.equal(JSON.parse(status.out).background, 'off');
    const help = await run(['config', 'set', '--help'], clock);
    assert.equal(help.code, 0);
    assert.match(help.out, /background\.sleep NAME\|--default\|--off/);
    assert.doesNotMatch(help.out, /JOB is extraction/);
    const globalHelp = await run(['help'], clock);
    assert.match(globalHelp.out, /Sleep/);

    const named = await run(
      ['config', 'set', 'background.sleep', 'local', '--json'],
      clock,
    );
    assert.equal(named.code, 0, named.err);
    assert.equal(
      JSON.parse(readFileSync(configPath, 'utf8')).identities.alpha.background
        .sleep,
      'local',
    );
    assert.deepEqual(
      JSON.parse((await run(['config', 'show', '--json'], clock)).out)
        .background,
      { sleep: 'local' },
    );
    assert.match(
      JSON.parse((await run(['status', '--json'], clock)).out).background,
      /^sleep: ollama\/lfm3:1\.7b \(local\)$/u,
    );
    const follow = await run(
      ['config', 'set', 'background.sleep', '--default', '--json'],
      clock,
    );
    assert.equal(follow.code, 0, follow.err);
    assert.equal(
      JSON.parse(readFileSync(configPath, 'utf8')).identities.alpha.background
        .sleep,
      true,
    );
    assert.match(
      JSON.parse((await run(['status', '--json'], clock)).out).background,
      /^sleep: ollama\/lfm3:1\.7b \(local\)$/u,
    );
    const off = await run(
      ['config', 'set', 'background.sleep', '--off', '--json'],
      clock,
    );
    assert.equal(off.code, 0, off.err);
    assert.equal(
      JSON.parse((await run(['status', '--json'], clock)).out).background,
      'off',
    );
    const refused = await run(
      ['config', 'set', 'background.extraction', 'local', '--json'],
      clock,
    );
    assert.equal(refused.code, 1);
    assert.match(refused.err, /unknown background job/);
    writeModels(root, (value) => {
      value.models.sleepy = localRef;
    });
    assert.equal(
      (
        await run(
          ['config', 'set', 'background.sleep', 'sleepy', '--json'],
          clock,
        )
      ).code,
      0,
    );
    const removal = await run(['model', 'remove', 'sleepy'], clock);
    assert.equal(removal.code, 1);
    assert.match(removal.err, /selected by identity alpha/);
    assert.equal(
      (
        await run(
          ['config', 'set', 'background.sleep', '--off', '--json'],
          clock,
        )
      ).code,
      0,
    );
    assert.equal((await run(['model', 'remove', 'sleepy'], clock)).code, 0);

    const legacy = {
      extraction: true,
      reflection: 'local',
      journal: false,
      heartbeat: true,
    };
    writeModels(root, (value) => {
      value.models = { local: localRef };
      value.defaultModel = 'local';
      value.identities.alpha.background = legacy;
    });
    assert.equal(
      JSON.parse((await run(['config', 'show', '--json'], clock)).out)
        .background.sleep,
      false,
    );
    assert.equal(
      JSON.parse((await run(['status', '--json'], clock)).out).background,
      'off',
    );
    const legacyTick = await run(['tick', '--json'], clock);
    assert.equal(legacyTick.code, 0, legacyTick.err);
    assert.deepEqual(JSON.parse(legacyTick.out).background, {});
    const stored = JSON.parse(readFileSync(configPath, 'utf8'));
    assert.deepEqual(stored.identities.alpha.background, legacy);
  });

  test('corrupt workspace backgrounds and Sleep admission state fail closed', async (t) => {
    const root = await fixture(t);
    const path = join(root, 'workspace.json');
    const original = readFileSync(path, 'utf8');
    for (const background of [
      { sleep: 1 },
      { sleep: 'missing' },
      { unknown: true },
      { sleep: 'local', extraction: 2 },
    ]) {
      const value = JSON.parse(original);
      value.models = { local: localRef };
      value.identities.alpha.background = background;
      writeFileSync(path, JSON.stringify(value));
      assert.throws(
        () => new Workspace(root, 'alpha').config(),
        /invalid identities\.background/,
      );
    }
    writeFileSync(path, original);
    const store = new MemoryStore(new Workspace(root, 'alpha'));
    await seedTurnAt(
      store,
      'I prefer a corrupt admission canary.',
      'corrupt-input',
      clock() - 31 * 60_000,
    );
    writeModels(root, (value) => {
      value.identities.alpha.background = { sleep: true };
      value.identities.alpha.model = localRef;
    });
    const dir = join(store.ws.state, 'sleep', 'admissions');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '2026-12-14.json'), '{not-json');
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => {
      calls++;
      return sse(emptySleep);
    });
    await assert.rejects(
      tickBackground(
        new MemoryStore(new Workspace(root, 'alpha')),
        clock,
        () => localRef,
      ),
      /invalid Sleep admission/,
    );
    assert.equal(calls, 0);
  });

  test('legacy pending batches and both backup directions preserve state across the cutover', async (t) => {
    const root = await fixture(t);
    writeModels(root, (value) => {
      value.models = { local: localRef };
      value.defaultModel = 'local';
      value.identities.alpha.background = {
        extraction: true,
        reflection: 'local',
        journal: true,
      };
    });
    const ws = new Workspace(root, 'alpha');
    const legacyFiles = [];
    for (const kind of ['extraction', 'reflection', 'journal']) {
      const key = sha('legacy-' + kind);
      const dir = join(ws.state, kind);
      mkdirSync(dir, { recursive: true });
      const file = join(dir, key + '.json');
      const row = {
        key,
        workspace: ws.binding.workspace,
        identity: 'alpha',
        kind,
        refs: [`pi:${ws.binding.workspace}:alpha:1:1`],
        input: sha('legacy input'),
        suppression: sha('legacy suppression'),
        model: localRef,
        state: kind === 'extraction' ? 'pending' : 'unanswered',
        ...(kind === 'extraction' ? {} : { replay: true }),
      };
      writeFileSync(file, JSON.stringify(row) + '\n');
      legacyFiles.push([file, readFileSync(file, 'utf8')]);
    }
    const bundle = mkdtempSync(join(tmpdir(), 'hc-sleep-backup-'));
    t.after(() => rmSync(bundle, { recursive: true, force: true }));
    createBackup(ws, bundle);
    const restoredRoot = mkdtempSync(join(tmpdir(), 'hc-sleep-restored-'));
    t.after(() => rmSync(restoredRoot, { recursive: true, force: true }));
    await restoreBackup(restoredRoot, bundle, 'alpha');
    const restored = new Workspace(restoredRoot, 'alpha');
    assert.deepEqual(restored.config().policy.background, {
      extraction: true,
      reflection: 'local',
      journal: true,
    });
    for (const [file, content] of legacyFiles) {
      assert.equal(
        readFileSync(file.replace(root, restoredRoot), 'utf8'),
        content,
      );
    }
    let calls = 0;
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      calls++;
      const payload = JSON.parse(init.body);
      requests.push({ host: new URL(url).hostname, payload });
      return sse(emptySleep, 'stop', localRef.modelId);
    });
    const local = () => localRef;
    assert.deepEqual(
      await tickBackground(new MemoryStore(restored), clock, local),
      {},
    );
    assert.equal(calls, 0);
    for (const [file, content] of legacyFiles) {
      assert.equal(
        readFileSync(file.replace(root, restoredRoot), 'utf8'),
        content,
      );
    }
    const turnTime = Date.parse('2026-12-14T18:00:00Z');
    writeModels(restoredRoot, (value) => {
      value.identities.alpha.background = {
        extraction: true,
        sleep: 'local',
      };
      value.identities.alpha.timezone = 'UTC';
    });
    await seedTurnAt(
      new MemoryStore(restored),
      'I prefer opt-in Sleep after restore.',
      'after-restore',
      turnTime,
    );
    const sleepAt = () => Date.parse('2026-12-14T19:00:00Z');
    assert.deepEqual(
      await tickBackground(new MemoryStore(restored), sleepAt, local),
      { sleep: 'complete' },
    );
    assert.equal(calls, 1);
    assert.equal(requests[0].host, 'localhost');
    for (const [file, content] of legacyFiles) {
      assert.equal(
        readFileSync(file.replace(root, restoredRoot), 'utf8'),
        content,
      );
    }
    const admission = readFileSync(
      join(restored.state, 'sleep', 'admissions', '2026-12-14.json'),
      'utf8',
    );
    const secondBundle = mkdtempSync(join(tmpdir(), 'hc-sleep-backup2-'));
    t.after(() => rmSync(secondBundle, { recursive: true, force: true }));
    createBackup(new Workspace(restoredRoot, 'alpha'), secondBundle);
    const secondRoot = mkdtempSync(join(tmpdir(), 'hc-sleep-restored2-'));
    t.after(() => rmSync(secondRoot, { recursive: true, force: true }));
    await restoreBackup(secondRoot, secondBundle, 'alpha');
    const again = new Workspace(secondRoot, 'alpha');
    assert.equal(
      readFileSync(
        join(again.state, 'sleep', 'admissions', '2026-12-14.json'),
        'utf8',
      ),
      admission,
    );
    assert.deepEqual(
      await tickBackground(new MemoryStore(again), sleepAt, local),
      { sleep: 'budget' },
    );
    assert.equal(calls, 1);
  });

  test('Sleep true follows the effective chat model and refuses unauthorized hosted routes without fallback', async (t) => {
    const root = await fixture(t);
    const hosted = {
      provider: 'openrouter',
      modelId: 'deepseek/deepseek-v4.1-flash',
    };
    writeModels(root, (value) => {
      value.models = { local: localRef, hosted };
      value.defaultModel = 'hosted';
      value.identities.alpha.hosted = { enabled: false, models: [] };
      value.identities.alpha.background = { sleep: true };
    });
    const store = new MemoryStore(new Workspace(root, 'alpha'));
    const seedTime = Date.parse('2026-12-14T18:00:00Z');
    await seedTurnAt(
      store,
      'I prefer an authorized route for Sleep.',
      'hosted-consent',
      seedTime,
    );
    const sleepAt = () => Date.parse('2026-12-14T19:00:00Z');
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      calls++;
      const payload = JSON.parse(init.body);
      assert.equal(new URL(url).hostname, 'openrouter.ai');
      return sse(emptySleep, 'stop', payload.model);
    });
    await assert.rejects(
      tickBackground(
        new MemoryStore(new Workspace(root, 'alpha')),
        sleepAt,
        () => hosted,
      ),
      /consent|authorized/,
    );
    assert.equal(calls, 0);
    writeModels(root, (value) => {
      value.identities.alpha.hosted = {
        enabled: true,
        models: ['openrouter/deepseek/deepseek-v4.1-flash'],
      };
    });
    await new FileCredentialStore(new Workspace(root, 'alpha')).modify(
      'openrouter',
      async () => ({ type: 'api_key', key: 'synthetic-only' }),
    );
    assert.deepEqual(
      await tickBackground(
        new MemoryStore(new Workspace(root, 'alpha')),
        sleepAt,
        () => hosted,
      ),
      { sleep: 'complete' },
    );
    assert.equal(calls, 1);
    assert.equal(
      JSON.parse(
        readFileSync(
          join(
            new Workspace(root, 'alpha').state,
            'sleep',
            'admissions',
            '2026-12-14.json',
          ),
          'utf8',
        ),
      ).model.modelId,
      hosted.modelId,
    );
    const missingRoot = await fixture(t);
    writeModels(missingRoot, (value) => {
      value.identities.alpha.background = { sleep: true };
    });
    const missingStore = new MemoryStore(new Workspace(missingRoot, 'alpha'));
    await seedTurnAt(
      missingStore,
      'I prefer a configured model before Sleep.',
      'missing-model',
      seedTime,
    );
    await assert.rejects(
      tickBackground(missingStore, sleepAt, () => {
        throw new Refusal('no model configured');
      }),
      /no model configured/,
    );
  });

  test('gateway and CLI share one Sleep admission and never run legacy jobs alongside it', async (t) => {
    const root = await fixture(t);
    writeModels(root, (value) => {
      value.models = { local: localRef };
      value.defaultModel = 'local';
      value.identities.alpha.model = localRef;
      value.identities.alpha.background = { sleep: true };
    });
    const store = new MemoryStore(new Workspace(root, 'alpha'));
    const seedTime = Date.parse('2026-12-14T18:00:00Z');
    await seedTurnAt(
      store,
      'I prefer one shared Sleep reservation.',
      'gateway-sleep',
      seedTime,
    );
    const legacyDir = join(store.ws.state, 'extraction');
    mkdirSync(legacyDir, { recursive: true });
    const legacyFile = join(legacyDir, sha('pending-legacy') + '.json');
    writeFileSync(legacyFile, '{"pending":true}\n');
    const legacyBefore = readFileSync(legacyFile, 'utf8');
    const sleepAt = () => Date.parse('2026-12-14T19:00:00Z');
    const run = cliRunner(t, root);
    const lease = lockWorkspace(root);
    const blocked = await run(['tick', '--json'], sleepAt);
    lease.close();
    assert.equal(blocked.code, 1);
    assert.match(blocked.err, /already has a writer/);
    assert.equal(existsSync(join(store.ws.state, 'sleep')), false);

    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => {
      calls++;
      return sse(emptySleep, 'stop', localRef.modelId);
    });
    const stop = new AbortController();
    let releaseListen;
    const listening = new Promise((resolve) => {
      releaseListen = resolve;
    });
    const admissionPath = join(
      store.ws.state,
      'sleep',
      'admissions',
      '2026-12-14.json',
    );
    const running = runGateway(
      store,
      [
        {
          name: 'telegram',
          account: '900',
          async listen() {
            await listening;
          },
          async send() {
            return 'delivered';
          },
        },
      ],
      () => Date.parse('2026-12-14T19:00:00Z'),
      () => localRef,
      stop.signal,
    );
    let admission;
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      if (existsSync(admissionPath)) {
        try {
          admission = JSON.parse(readFileSync(admissionPath, 'utf8'));
          if (admission?.status === 'complete') break;
        } catch {
          // The admission may be between writes; retry briefly.
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    releaseListen();
    stop.abort();
    await running;
    assert.equal(calls, 1);
    assert.equal(
      admission?.status,
      'complete',
      `Sleep admission did not complete: ${JSON.stringify(admission)}`,
    );
    assert.equal(admission.attempts, 1);
    assert.equal(readFileSync(legacyFile, 'utf8'), legacyBefore);
    assert.deepEqual(readdirSync(join(store.ws.state, 'extraction')), [
      sha('pending-legacy') + '.json',
    ]);
    const cliTick = await run(['tick', '--json'], sleepAt);
    assert.equal(cliTick.code, 0, cliTick.err);
    assert.deepEqual(JSON.parse(cliTick.out).background, { sleep: 'budget' });
    assert.equal(calls, 1);
  });

  test('manual tick honors idle, local midnight, DST and the daily budget', async (t) => {
    const root = await fixture(t);
    writeModels(root, (value) => {
      value.models = { local: localRef };
      value.defaultModel = 'local';
      value.identities.alpha.model = localRef;
      value.identities.alpha.timezone = 'America/New_York';
      value.identities.alpha.background = { sleep: true };
    });
    const store = new MemoryStore(new Workspace(root, 'alpha'));
    await seedTurnAt(
      store,
      'I prefer a first local-day Sleep record.',
      'dst-one',
      Date.parse('2026-03-08T04:50:00Z'),
    );
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      const payload = JSON.parse(init.body);
      requests.push(payload);
      return sse(emptySleep, 'stop', localRef.modelId);
    });
    const run = cliRunner(t, root);
    const tick = async (time) => {
      const result = await run(['tick', '--json'], () => time);
      assert.equal(result.code, 0, result.err);
      return JSON.parse(result.out).background;
    };
    assert.deepEqual(await tick(Date.parse('2026-03-08T05:10:00Z')), {
      sleep: 'waiting',
    });
    assert.equal(requests.length, 0);
    assert.deepEqual(await tick(Date.parse('2026-03-08T05:25:00Z')), {
      sleep: 'complete',
    });
    assert.equal(requests.length, 1);
    assert.equal(
      JSON.parse(
        requests[0].messages.findLast((m) => m.role === 'user').content,
      ).turns[0].day,
      '2026-03-07',
    );
    assert.equal(requests[0].tools, undefined);
    assert.ok(
      (requests[0].max_completion_tokens ?? requests[0].max_tokens) <= 2048,
    );
    assert.deepEqual(await tick(Date.parse('2026-03-08T06:55:00Z')), {
      sleep: 'budget',
    });
    assert.deepEqual(await tick(Date.parse('2026-03-08T20:00:00Z')), {
      sleep: 'budget',
    });
    assert.equal(requests.length, 1);
    await seedTurnAt(
      new MemoryStore(new Workspace(root, 'alpha')),
      'I prefer a second local-day Sleep record.',
      'dst-two',
      Date.parse('2026-03-08T22:00:00Z'),
    );
    assert.deepEqual(await tick(Date.parse('2026-03-09T04:05:00Z')), {
      sleep: 'complete',
    });
    assert.equal(requests.length, 2);
    assert.equal(
      JSON.parse(
        requests[1].messages.findLast((m) => m.role === 'user').content,
      ).turns[0].day,
      '2026-03-08',
    );
    const admissions = join(store.ws.state, 'sleep', 'admissions');
    assert.deepEqual(readdirSync(admissions).sort(), [
      '2026-03-08.json',
      '2026-03-09.json',
    ]);
  });

  test('identity-local windows and budgets stay isolated across identities and timezones', async (t) => {
    const root = await fixture(t);
    writeModels(root, (value) => {
      value.models = { local: localRef };
      value.defaultModel = 'local';
      value.identities.alpha.timezone = 'UTC';
      value.identities.alpha.background = { sleep: true };
      value.identities.beta = {
        active: true,
        hosted: { enabled: false, models: [] },
        timezone: 'Asia/Tokyo',
        background: { sleep: true },
      };
    });
    const firstAt = Date.parse('2026-03-08T19:00:00Z');
    const alpha = new MemoryStore(new Workspace(root, 'alpha'));
    const beta = new MemoryStore(new Workspace(root, 'beta'));
    await seedTurnAt(
      alpha,
      'I prefer an alpha local day.',
      'alpha-day',
      firstAt,
    );
    await seedTurnAt(beta, 'I prefer a beta local day.', 'beta-day', firstAt);
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => {
      calls++;
      return sse(emptySleep, 'stop', localRef.modelId);
    });
    const at = (time, store) =>
      tickBackground(
        store,
        () => time,
        () => localRef,
      );
    assert.deepEqual(await at(Date.parse('2026-03-08T20:00:00Z'), alpha), {
      sleep: 'complete',
    });
    assert.deepEqual(await at(Date.parse('2026-03-08T20:00:00Z'), beta), {
      sleep: 'complete',
    });
    assert.equal(calls, 2);
    assert.deepEqual(await at(Date.parse('2026-03-08T21:00:00Z'), alpha), {
      sleep: 'budget',
    });
    assert.deepEqual(await at(Date.parse('2026-03-08T21:00:00Z'), beta), {
      sleep: 'budget',
    });
    assert.equal(calls, 2);
    await seedTurnAt(
      new MemoryStore(new Workspace(root, 'alpha')),
      'I prefer a new alpha local day.',
      'alpha-day-two',
      Date.parse('2026-03-09T00:00:00Z'),
    );
    assert.deepEqual(await at(Date.parse('2026-03-09T01:00:00Z'), alpha), {
      sleep: 'complete',
    });
    assert.deepEqual(await at(Date.parse('2026-03-09T01:00:00Z'), beta), {
      sleep: 'budget',
    });
    assert.equal(calls, 3);
    assert.equal(
      existsSync(
        join(alpha.ws.state, 'sleep', 'admissions', '2026-03-08.json'),
      ),
      true,
    );
    assert.equal(
      existsSync(
        join(alpha.ws.state, 'sleep', 'admissions', '2026-03-09.json'),
      ),
      true,
    );
    assert.equal(
      existsSync(join(beta.ws.state, 'sleep', 'admissions', '2026-03-09.json')),
      true,
    );
    assert.equal(
      existsSync(join(beta.ws.state, 'sleep', 'admissions', '2026-03-08.json')),
      false,
    );
  });

  test('records attempts, usage and enforces 240s, output and input bounds', async (t) => {
    const root = await fixture(t);
    writeModels(root, (value) => {
      value.models = { local: localRef };
      value.defaultModel = 'local';
      value.identities.alpha.background = { sleep: true };
    });
    const store = new MemoryStore(new Workspace(root, 'alpha'));
    await seedTurnAt(
      store,
      'I prefer compact bounded usage records.',
      'usage-input',
      Date.parse('2026-12-14T18:00:00Z'),
    );
    const original = AbortSignal.timeout;
    const timeouts = [];
    t.mock.method(AbortSignal, 'timeout', (ms) => {
      timeouts.push(ms);
      return original.call(AbortSignal, ms);
    });
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      const payload = JSON.parse(init.body);
      requests.push(payload);
      const chunk = {
        id: 'usage-fixture',
        object: 'chat.completion.chunk',
        created: 0,
        model: localRef.modelId,
        choices: [
          {
            index: 0,
            delta: { role: 'assistant', content: emptySleep },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 120, completion_tokens: 25, total_tokens: 145 },
      };
      return new Response(
        `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    });
    const sleepAt = () => Date.parse('2026-12-14T19:00:00Z');
    assert.deepEqual(
      await tickBackground(
        new MemoryStore(new Workspace(root, 'alpha')),
        sleepAt,
        () => localRef,
      ),
      { sleep: 'complete' },
    );
    assert.ok(timeouts.includes(240_000), JSON.stringify(timeouts));
    assert.ok(!timeouts.includes(90_000), JSON.stringify(timeouts));
    const request = requests[0];
    assert.equal(request.tools, undefined);
    assert.ok((request.max_completion_tokens ?? request.max_tokens) <= 2048);
    const raw = request.messages.findLast((m) => m.role === 'user').content;
    const promptText =
      typeof raw === 'string' ? raw : raw.map((part) => part.text).join('');
    assert.ok(promptText.length + sleepInstructions.length <= 24_000);
    const admission = JSON.parse(
      readFileSync(
        join(store.ws.state, 'sleep', 'admissions', '2026-12-14.json'),
        'utf8',
      ),
    );
    assert.equal(admission.attempts, 1);
    assert.equal(admission.status, 'complete');
    const usage = admission.usage?.models?.['ollama/lfm3:1.7b'];
    assert.ok(usage, JSON.stringify(admission.usage));
    assert.equal(usage.input, 120);
    assert.equal(usage.output, 25);
    const audit = readFileSync(
      join(store.ws.system, 'audit', 'audit.jsonl'),
      'utf8',
    );
    assert.match(audit, /"event":"background\.usage"/);
    assert.match(audit, /"input":120/);
    assert.deepEqual(
      await tickBackground(
        new MemoryStore(new Workspace(root, 'alpha')),
        sleepAt,
        () => localRef,
      ),
      { sleep: 'budget' },
    );
    assert.equal(requests.length, 1);
  });

  test('backlog drains oldest first one batch per local day without catch-up bursts', async (t) => {
    const root = await fixture(t);
    writeModels(root, (value) => {
      value.models = { local: localRef };
      value.defaultModel = 'local';
      value.identities.alpha.background = { sleep: true };
    });
    const store = new MemoryStore(new Workspace(root, 'alpha'));
    for (let i = 0; i < 15; i++)
      await seedTurnAt(
        store,
        `I prefer backlog item number ${i}.`,
        'backlog-' + i,
        Date.parse('2026-03-08T10:00:00Z') + i * 1000,
      );
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      const payload = JSON.parse(init.body);
      requests.push(payload);
      return sse(emptySleep, 'stop', localRef.modelId);
    });
    const tick = (time) =>
      tickBackground(
        new MemoryStore(new Workspace(root, 'alpha')),
        () => time,
        () => localRef,
      );
    assert.deepEqual(await tick(Date.parse('2026-03-09T12:00:00Z')), {
      sleep: 'complete',
    });
    assert.equal(requests.length, 1);
    const first = JSON.parse(
      requests[0].messages.findLast((m) => m.role === 'user').content,
    );
    assert.equal(first.turns.length, 15);
    assert.deepEqual(
      first.turns.map((turn) => turn.user),
      Array.from(
        { length: 15 },
        (_, index) => `I prefer backlog item number ${index}.`,
      ),
    );
    assert.deepEqual(await tick(Date.parse('2026-03-09T13:00:00Z')), {
      sleep: 'budget',
    });
    assert.equal(requests.length, 1);
    assert.deepEqual(await tick(Date.parse('2026-03-10T12:00:00Z')), {
      sleep: 'unchanged',
    });
    assert.equal(requests.length, 1);
    assert.deepEqual(await tick(Date.parse('2026-03-11T12:00:00Z')), {
      sleep: 'unchanged',
    });
    assert.equal(requests.length, 1);
    assert.deepEqual(
      readdirSync(join(store.ws.state, 'sleep', 'admissions')).sort(),
      ['2026-03-09.json'],
    );
  });
}

test('memory review grammar binds route, expiry, one-use preview and restart', async (t) => {
  const root = await fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  await reviewFixture(store);
  let now = clock();
  const chat = memoryReviewChat(store, () => now);
  const preview = await chat('route:a', '/review', () => {});
  assert.match(preview, /\/review 1 2 — Keep both/);
  assert.equal(
    await chat('route:b', '/review 1 2', () => {}),
    'Send /review first to see the memory.',
  );
  assert.match(await chat('route:a', '/review 2 2', () => {}), /first number/i);
  await chat('route:a', '/review', () => {});
  const restarted = memoryReviewChat(store, () => now);
  assert.equal(
    await restarted('route:a', '/review 1 2', () => {}),
    'Send /review first to see the memory.',
  );
  await chat('route:a', '/review', () => {});
  now += 300001;
  assert.match(await chat('route:a', '/review 1 2', () => {}), /expired/);
  await chat('route:a', '/review', () => {});
  assert.match(await chat('route:a', '/review 1 3', () => {}), /Dismissed/);
  assert.equal(
    await chat('route:a', '/review 1 3', () => {}),
    'Send /review first to see the memory.',
  );
  assert.equal(memoryReviews(store).length, 0);
});

test('Sleep merges preserve every source claim from note labels and title alone', async (t) => {
  const root = await sleepFixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  sleepNote(store, 1, 'Tea morning', 'I drink tea at breakfast.');
  sleepNote(store, 2, 'Tea evening', 'I drink decaf tea after four.');
  assert.ok(!sleepInstructions.includes('"relations"'));
  assert.ok(!sleepInstructions.includes('"claims"'));
  t.mock.method(globalThis, 'fetch', async () =>
    codePayload(model, {
      merges: [{ notes: [1, 2], title: 'Tea merged' }],
    }),
  );
  const result = await runSleep(store, clock, () => model);
  assert.equal(result.status, 'complete');
  assert.equal(result.outcomes['merge:0'].status, 'applied');
  const after = new MemoryStore(new Workspace(root, 'alpha'));
  assert.equal(after.list('facts').length, 1);
  const merged = after.show(result.outcomes['merge:0'].id);
  assert.match(merged.body, /breakfast/);
  assert.match(merged.body, /after four/);
  assert.equal(merged.claims.length, 2);
  assert.deepEqual(
    merged.claims.map((claim) => claim.record).sort(),
    [1, 2]
      .map((n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0'))
      .sort(),
  );
});

test('Sleep merges validate structured claim relations against admitted claims', async (t) => {
  const cases = [
    {
      name: 'reversed pair order',
      notes: [1, 2],
      reverse: true,
      outcome: 'applied',
    },
    {
      name: 'foreign label',
      notes: [1, 2],
      relationNotes: [1, 3],
      outcome: 'rejected',
      reason: 'foreign_label',
    },
    {
      name: 'conflicting relation labels',
      notes: [1, 2],
      duplicate: true,
      outcome: 'rejected',
      reason: 'conflicting_relation',
    },
    {
      name: 'forged claim text',
      notes: [1, 2],
      forged: true,
      outcome: 'rejected',
      reason: 'invalid_relations',
    },
    {
      name: 'incomplete group',
      notes: [1, 2, 3],
      drop: 1,
      outcome: 'rejected',
      reason: 'unsupported_proposal',
    },
  ];
  for (const entry of cases) {
    const root = await sleepFixture(t);
    const store = new MemoryStore(new Workspace(root, 'alpha'));
    sleepNote(store, 1, 'Tea morning', 'I drink tea at breakfast.');
    sleepNote(store, 2, 'Tea evening', 'I drink decaf tea after four.');
    sleepNote(store, 3, 'Tea sugar', 'I take tea without sugar.');
    let captured;
    t.mock.reset();
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      const payload = JSON.parse(init.body);
      const evidence = JSON.parse(userPrompt(payload));
      const notes = entry.notes;
      let relations = claimRelations(evidence, entry.relationNotes ?? notes);
      if (entry.reverse)
        relations = relations.map((row) => ({
          ...row,
          left: row.right,
          right: row.left,
        }));
      if (entry.forged && relations[0])
        relations[0] = {
          ...relations[0],
          left: { ...relations[0].left, text: 'Forged claim text.' },
        };
      if (entry.duplicate && relations[0]) {
        relations.push({
          ...relations[0],
          left: relations[0].right,
          right: relations[0].left,
          relation: 'contradiction',
        });
      }
      if (entry.drop) relations = relations.slice(entry.drop);
      const response = {
        facts: [],
        merges: [{ notes, title: 'Tea merged', relations }],
        lesson: null,
        journal: null,
      };
      captured = response;
      return codePayload(model, response);
    });
    const result = await runSleep(
      new MemoryStore(new Workspace(root, 'alpha')),
      clock,
      () => model,
      { authorize: () => {} },
    );
    assert.equal(result.status, 'complete', entry.name);
    const outcome = result.outcomes['merge:0'];
    assert.equal(
      outcome.status,
      entry.outcome,
      `${entry.name}: ${JSON.stringify(outcome)}`,
    );
    if (entry.reason) assert.equal(outcome.reason, entry.reason, entry.name);
    const after = new MemoryStore(new Workspace(root, 'alpha'));
    if (entry.outcome === 'applied') {
      assert.equal(after.list('facts').length, 2, entry.name);
      const merged = after.show(outcome.id);
      assert.match(merged.body, /breakfast/);
      assert.match(merged.body, /after four/);
      assert.equal(merged.claims.length, 2);
    } else {
      assert.equal(after.list('facts').length, 3, entry.name);
    }
    assert.ok(captured, entry.name);
  }
});
