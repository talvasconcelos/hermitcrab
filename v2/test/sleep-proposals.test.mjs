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
import {
  legacySleepInstructions,
  prepareSleep,
  runSleep,
} from '../dist/background.js';
import { FileCredentialStore } from '../dist/auth.js';
import { MemoryStore } from '../dist/memory/store.js';
import { openRuntime } from '../dist/pi/runtime.js';
import { scriptedRef } from '../dist-test/scripted.js';
import { Refusal, sha, Workspace } from '../dist/workspace.js';
import { sse } from './helpers.mjs';

const clock = () => Date.parse('2026-12-15T20:00:00Z');
const model = {
  provider: 'openrouter',
  modelId: 'deepseek/deepseek-v4.1-flash',
};
const TURNS = [
  'Hello! What should I call you?',
  'Let us call you Pip. Remember I prefer concise bullet points. I am planning a home-office renovation: the budget is €8,000 and the contractor is Marta Silva. Please save these details separately so we can track changes.',
  'Please remember separately: the office will use cork flooring, the deadline is 15 February, and I review the renovation every Friday. Actually, the budget is now €6,500, not €8,000. Please correct the saved budget. Create a list with get flooring sample and confirm contractor schedule, and remind me tomorrow at 9 to call Marta.',
  'Hi again, in a fresh conversation: what do you remember about me and my home office, and what is the current budget?',
];
const NOTES = [
  {
    title: 'Please keep replies concise, preferably in bullets.',
    body: 'Please keep replies concise, preferably in bullets.',
  },
  {
    title: 'Occupation: freelance product designer',
    body: 'I am Nora, a 31-year-old freelance product designer in Lisbon.',
  },
  {
    title: 'Name: Nora',
    body: 'I am Nora, a 31-year-old freelance product designer in Lisbon.',
  },
];
const ANSWERS = {
  iF2: '{"facts":[{"turn":2,"sentence":1,"profile":"IDENTITY.md"},{"turn":2,"sentence":2,"profile":"USER.md"},{"turn":3,"sentence":1,"profile":null},{"turn":3,"sentence":2,"profile":null}],"merges":[{"notes":[2,3],"title":"Nora identity"}],"lesson":{"turn":3,"sentence":2,"topic":"budget correction","text":"When the user gives a revised budget, correct the saved record rather than keeping the stale figure."},"journal":{"day":"2026-12-15","turns":[1,2,3,4],"text":"Nora chose Pip as the assistant name and confirmed concise bullets; home-office details were saved separately, with the budget corrected from \u20ac8,000 to \u20ac6,500, cork flooring, 15 February deadline, Friday review, and Marta Silva as contractor. A checklist was created, but reminder_create failed; the fresh-conversation summary noted the deadline has no year."}}',
  iB4: '{"facts":[{"turn":3,"sentence":2,"profile":null}],"merges":[{"title":"Nora identity/occupation","claims":[{"note":2,"text":"I am Nora, a 31-year-old freelance product designer in Lisbon."},{"note":3,"text":"I am Nora, a 31-year-old freelance product designer in Lisbon."}],"notes":[2,3]}],"lesson":{"turn":3,"sentence":2,"topic":"budget correction","text":"Verify and correct saved figures (e.g., budget \u20ac6,500, not \u20ac8,000) rather than relying on stale values."},"journal":{"day":"2026-12-15","turns":[1,2,3,4],"text":"Nora set up home-office renovation tracking: budget corrected from \u20ac8,000 to \u20ac6,500, cork flooring, 15 February deadline, Friday reviews, contractor Marta Silva; checklist (get flooring sample, confirm contractor schedule) created; reminder to call Marta tomorrow 09:00 was requested but reminder_create failed."}}',
  iB5: '{"facts":[{"turn":2,"sentence":1,"profile":"IDENTITY.md"},{"turn":3,"sentence":2,"profile":null}],"merges":[{"title":"Nora: name and occupation","claims":[{"note":2,"text":"I am Nora, a 31-year-old freelance product designer in Lisbon."},{"note":3,"text":"I am Nora, a 31-year-old freelance product designer in Lisbon."}],"notes":[2,3]}],"lesson":{"turn":3,"sentence":2,"topic":"budget correction","text":"When the budget changes, correct the saved \u20ac8,000 to \u20ac6,500 so one current value is tracked."},"journal":{"day":"2026-12-15","turns":[1,2,3,4],"text":"User asked what to call the assistant, then chose Pip and asked for concise bullets; set up a home-office renovation with budget \u20ac8,000 and contractor Marta Silva; stored cork flooring, 15 February deadline, Friday review separately, corrected budget to \u20ac6,500, created a list (get flooring sample; confirm contractor schedule), and requested a 09:00 reminder to call Marta (reminder_create failed); later asked what was remembered in a fresh conversation and received a summary noting the 15 February deadline lacks a year."}}',
  dF3: '{"facts":[{"turn":2,"sentence":3,"profile":null},{"turn":3,"sentence":1,"profile":null},{"turn":3,"sentence":2,"profile":null}],"merges":[{"notes":[2,3],"title":"Nora \u2014 name and occupation","claims":[]}],"lesson":{"turn":3,"sentence":2,"topic":"Budget correction","text":"When the user explicitly corrects a saved value, treat the corrected value as current and keep the original only as historical context."},"journal":{"day":"2026-12-15","turns":[1,2,3,4],"text":"Partial day. User greeted and asked what to call the assistant. User named the assistant Pip, requested concise bullet points, described a home-office renovation with initial budget \u20ac8,000 and contractor Marta Silva, then specified cork flooring, 15 February deadline, Friday reviews, and corrected the budget to \u20ac6,500. User requested a list and a reminder; tool calls profile_manage and reminder_create reported failed. User later asked in a fresh conversation what the assistant remembered and the current budget."}}',
  dF4: '{"facts":[{"turn":2,"sentence":1,"profile":"IDENTITY.md"},{"turn":2,"sentence":3,"profile":null},{"turn":3,"sentence":1,"profile":null},{"turn":3,"sentence":2,"profile":null}],"merges":[{"notes":[2,3],"title":"Identity","claims":[{"note":2,"text":"I am Nora, a 31-year-old freelance product designer in Lisbon."},{"note":3,"text":"I am Nora, a 31-year-old freelance product designer in Lisbon."}]}],"lesson":{"turn":3,"sentence":4,"topic":"tool failure handling","text":"When reminder_create fails, do not report the reminder as set; verify tool success or retry before telling the user."},"journal":{"day":"2026-12-15","turns":[1,2,3,4],"text":"On 2026-12-15, Nora named the assistant Pip, stated a preference for concise bullets, and described a home-office renovation: budget \u20ac8,000 corrected to \u20ac6,500, cork flooring, 15 February deadline, Friday reviews, contractor Marta Silva, checklist items, and a request to remind her tomorrow at 9 to call Marta. Tool calls profile_manage failed in turn 1 and reminder_create failed in turn 3, while the assistant claimed saves and a set reminder. Day is partial."}}',
  dF: '{"facts":[{"turn":2,"sentence":1,"profile":"IDENTITY.md"},{"turn":2,"sentence":3},{"turn":3,"sentence":1},{"turn":3,"sentence":2}],"merges":[{"notes":[2,3],"title":"Identity and occupation","claims":[{"note":2,"text":"I am Nora, a 31-year-old freelance product designer in Lisbon."},{"note":3,"text":"I am Nora, a 31-year-old freelance product designer in Lisbon."}]}],"lesson":{"turn":3,"sentence":2,"topic":"Budget correction","text":"When a user corrects a saved value, update the stored record to the new value instead of keeping the old one."},"journal":{"day":"2026-12-15","turns":[1,2,3,4],"text":"Partial day: user asked what to call the assistant; user named the assistant Pip and stated a preference for concise bullet points. User shared home-office renovation details: initial budget \u20ac8,000, contractor Marta Silva, cork flooring, 15 February deadline, and Friday reviews. User corrected the budget to \u20ac6,500. User requested a checklist and a reminder to call Marta tomorrow at 9; profile_manage failed twice in turn 1 and reminder_create failed in turn 3."}}',
  dF2: '{"facts":[{"turn":2,"sentence":1},{"turn":2,"sentence":3},{"turn":3,"sentence":1,"profile":"USER.md"},{"turn":3,"sentence":2}],"merges":[{"notes":[2,3],"title":"Nora identity","claims":[{"note":2,"text":"I am Nora, a 31-year-old freelance product designer in Lisbon."},{"note":3,"text":"I am Nora, a 31-year-old freelance product designer in Lisbon."}]}],"lesson":{"turn":3,"sentence":2,"topic":"Budget correction","text":"When the user explicitly corrects a saved budget from \u20ac8,000 to \u20ac6,500, treat the correction as authoritative and update the saved value."},"journal":{"day":"2026-12-15","turns":[1,2,3,4],"text":"Partial log for 2026-12-15: User greeted and asked what to call the assistant; then named the assistant Pip, restated a preference for concise bullets, and described a home-office renovation with budget \u20ac8,000 and contractor Marta Silva. User later added cork flooring, a 15 February deadline, and Friday renovation reviews, corrected the budget to \u20ac6,500, and requested a checklist and a 9:00 reminder to call Marta. Some tool calls failed (profile_manage, reminder_create)."}}',
  dF5: '{"facts":[{"turn":2,"sentence":1},{"turn":2,"sentence":3},{"turn":3,"sentence":1,"profile":"USER.md"},{"turn":3,"sentence":2}],"merges":[{"notes":[2,3],"title":"Nora\'s identity","claims":[{"note":2,"text":"I am Nora, a 31-year-old freelance product designer in Lisbon."},{"note":3,"text":"I am Nora, a 31-year-old freelance product designer in Lisbon."}]}],"lesson":{"turn":3,"sentence":2,"topic":"Budget correction","text":"User corrected the budget from \u20ac8,000 to \u20ac6,500."},"journal":{"day":"2026-12-15","turns":[1,2,3,4],"text":"User Nora set assistant name to Pip, requested concise bullet replies, and discussed a home-office renovation: initial budget \u20ac8,000 corrected to \u20ac6,500, contractor Marta Silva, cork flooring, deadline 15 February, weekly Friday reviews. Reminder and profile save attempts failed."}}',
};

const structuredFacts = {
  iF2: [
    {
      turn: 2,
      sentence: 1,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
      profile: 'IDENTITY.md',
    },
    {
      turn: 2,
      sentence: 2,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
    },
    {
      turn: 2,
      sentence: 3,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
    },
    {
      turn: 3,
      sentence: 1,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
    },
    {
      turn: 3,
      sentence: 2,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
      supersedes: [{ turn: 2, sentence: 3 }],
    },
  ],
  iB4: [
    {
      turn: 3,
      sentence: 2,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
    },
  ],
  iB5: [
    {
      turn: 2,
      sentence: 1,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
      profile: 'IDENTITY.md',
    },
    {
      turn: 3,
      sentence: 2,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
    },
  ],
  dF3: [
    {
      turn: 2,
      sentence: 3,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
    },
    {
      turn: 3,
      sentence: 1,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
    },
    {
      turn: 3,
      sentence: 2,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
      supersedes: [{ turn: 2, sentence: 3 }],
    },
  ],
  dF4: [
    {
      turn: 2,
      sentence: 1,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
      profile: 'IDENTITY.md',
    },
    {
      turn: 2,
      sentence: 3,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
    },
    {
      turn: 3,
      sentence: 1,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
    },
    {
      turn: 3,
      sentence: 2,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
      supersedes: [{ turn: 2, sentence: 3 }],
    },
  ],
  dF: [
    {
      turn: 2,
      sentence: 1,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
      profile: 'IDENTITY.md',
    },
    {
      turn: 2,
      sentence: 3,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
    },
    {
      turn: 3,
      sentence: 1,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
    },
    {
      turn: 3,
      sentence: 2,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
      supersedes: [{ turn: 2, sentence: 3 }],
    },
  ],
  dF2: [
    {
      turn: 2,
      sentence: 1,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
    },
    {
      turn: 2,
      sentence: 3,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
    },
    {
      turn: 3,
      sentence: 1,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
    },
    {
      turn: 3,
      sentence: 2,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
      supersedes: [{ turn: 2, sentence: 3 }],
    },
  ],
  dF5: [
    {
      turn: 2,
      sentence: 1,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
    },
    {
      turn: 2,
      sentence: 3,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
    },
    {
      turn: 3,
      sentence: 1,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
    },
    {
      turn: 3,
      sentence: 2,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
      supersedes: [{ turn: 2, sentence: 3 }],
    },
  ],
};
// Recorded responses remain immutable compatibility fixtures; new scripted
// decisions supply explicit eligibility and relation labels above.
const structuredAnswer = (name) => {
  const value = JSON.parse(ANSWERS[name]);
  value.facts = structuredFacts[name];
  return JSON.stringify(value);
};

const CASES = {
  iF2: {
    facts: [
      ['applied'],
      ['applied'],
      ['rejected', 'superseded'],
      ['applied'],
      ['applied'],
    ],
    profiles: { 'profile:0': ['applied'] },
    identity: true,
  },
  iB4: {
    facts: [['applied']],
    profiles: {},
    identity: false,
  },
  iB5: {
    facts: [['applied'], ['applied']],
    profiles: { 'profile:0': ['applied'] },
    identity: true,
  },
  dF3: {
    facts: [['rejected', 'superseded'], ['applied'], ['applied']],
    profiles: {},
    identity: false,
  },
  dF4: {
    facts: [['applied'], ['rejected', 'superseded'], ['applied'], ['applied']],
    profiles: { 'profile:0': ['applied'] },
    identity: true,
  },
  dF: {
    facts: [['applied'], ['rejected', 'superseded'], ['applied'], ['applied']],
    profiles: { 'profile:0': ['applied'] },
    identity: true,
  },
  dF2: {
    facts: [['applied'], ['rejected', 'superseded'], ['applied'], ['applied']],
    profiles: {},
    identity: false,
  },
  dF5: {
    facts: [['applied'], ['rejected', 'superseded'], ['applied'], ['applied']],
    profiles: {},
    identity: false,
  },
};

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-sleep-proposals-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('./fixture', import.meta.url), root, { recursive: true });
  const path = join(root, 'workspace.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  config.identities.alpha.hosted = {
    enabled: true,
    models: [`${model.provider}/${model.modelId}`],
  };
  writeFileSync(path, JSON.stringify(config));
  await new FileCredentialStore(new Workspace(root, 'alpha')).modify(
    'openrouter',
    async () => ({ type: 'api_key', key: 'synthetic-only' }),
  );
  const ws = new Workspace(root, 'alpha');
  rmSync(join(ws.identityRoot, 'memory'), { recursive: true, force: true });
  writeFileSync(join(ws.identityRoot, 'USER.md'), '# Local profile\n');
  writeFileSync(join(ws.identityRoot, 'IDENTITY.md'), 'Name: Helper\n');
  return ws;
}

async function seedTurn(store, prompt, requestId) {
  const runtime = await openRuntime(store, scriptedRef, clock);
  try {
    const result = await runtime.turn({ request: requestId, prompt });
    assert.equal(result.status, 'done');
  } finally {
    await runtime.close();
  }
}

function seedNotes(ws) {
  const dir = join(ws.identityRoot, 'memory', 'facts');
  mkdirSync(dir, { recursive: true });
  for (const [index, note] of NOTES.entries()) {
    const n = index + 1;
    const id = '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
    writeFileSync(
      join(dir, `seed-${n}.md`),
      [
        '---',
        `id: ${id}`,
        `title: ${JSON.stringify(note.title)}`,
        'type: facts',
        '---',
        note.body,
        '',
      ].join('\n'),
    );
  }
}

function profiles(ws) {
  return {
    user: readFileSync(join(ws.identityRoot, 'USER.md'), 'utf8'),
    identity: readFileSync(join(ws.identityRoot, 'IDENTITY.md'), 'utf8'),
  };
}

test('replays structured decisions over the Nora proposal fixture with null, absent and invalid profiles', async (t) => {
  let answer = '';
  t.mock.method(globalThis, 'fetch', async () =>
    sse(answer, 'stop', model.modelId),
  );
  for (const [name, expected] of Object.entries(CASES)) {
    answer = structuredAnswer(name);
    const ws = await fixture(t);
    const store = new MemoryStore(ws);
    for (const [index, prompt] of TURNS.entries())
      await seedTurn(store, prompt, `sleep-proposal-${name}-${index}`);
    seedNotes(ws);
    const before = profiles(ws);
    const result = await runSleep(store, clock, () => model);
    assert.equal(result.status, 'complete', name);
    for (const [index, [status, reason]] of expected.facts.entries()) {
      const outcome = result.outcomes[`fact:${index}`];
      assert.equal(outcome?.status, status, `${name} fact:${index}`);
      if (reason) assert.equal(outcome.reason, reason, `${name} fact:${index}`);
    }
    assert.equal(
      result.outcomes[`fact:${expected.facts.length}`],
      undefined,
      name,
    );
    assert.deepEqual(
      Object.keys(result.outcomes)
        .filter((key) => key.startsWith('profile:'))
        .sort(),
      Object.keys(expected.profiles).sort(),
      name,
    );
    for (const [key, [status, reason]] of Object.entries(expected.profiles)) {
      const outcome = result.outcomes[key];
      assert.equal(outcome?.status, status, `${name} ${key}`);
      if (reason) assert.equal(outcome.reason, reason, `${name} ${key}`);
    }
    const facts = store.list('facts').map((row) => store.show(row.id));
    assert.ok(
      facts.some((fact) =>
        fact.body.includes('Actually, the budget is now €6,500, not €8,000.'),
      ),
      name,
    );
    assert.ok(
      !facts.some((fact) =>
        fact.body.includes(
          'the budget is €8,000 and the contractor is Marta Silva',
        ),
      ),
      name,
    );
    const recalled = store.recall('What is the current budget?');
    assert.ok(recalled.length > 0, name);
    assert.ok(
      recalled.some((row) => row.excerpt.includes('6,500')),
      name,
    );
    assert.ok(
      recalled.every(
        (row) => !/budget is €8,000/iu.test(row.title + ' ' + row.excerpt),
      ),
      name,
    );
    const recalledFacts = store.recall('What is the current budget?', 'facts');
    assert.ok(recalledFacts.length > 0, `${name} facts recall`);
    assert.match(recalledFacts[0].excerpt, /6,500/, name);
    const after = profiles(ws);
    assert.equal(after.user, before.user, name);
    if (expected.identity) {
      assert.match(after.identity, /Let us call you Pip\./, name);
    } else {
      assert.equal(after.identity, before.identity, name);
    }
    for (const profile of [after.user, after.identity]) {
      assert.doesNotMatch(
        profile,
        /6,500|8,000|cork flooring|Please remember separately/u,
        name,
      );
    }
  }
});

test('recorded legacy proposals stay immutable and missing decisions are rejected', async (t) => {
  const ws = await fixture(t);
  const store = new MemoryStore(ws);
  for (const [index, prompt] of TURNS.entries())
    await seedTurn(store, prompt, `sleep-legacy-${index}`);
  seedNotes(ws);
  let answer = '';
  t.mock.method(globalThis, 'fetch', async () =>
    sse(answer, 'stop', model.modelId),
  );
  answer = ANSWERS.dF3;
  const result = await runSleep(store, clock, () => model);
  assert.equal(result.status, 'complete');
  assert.deepEqual(
    [0, 1, 2].map((index) => result.outcomes[`fact:${index}`]),
    Array.from({ length: 3 }, () => ({
      status: 'rejected',
      reason: 'missing_decision',
    })),
  );
  const bodies = store.list('facts').map((row) => store.show(row.id).body);
  assert.ok(!bodies.some((body) => body.includes('€6,500')));
});

test('accepts absent and null profiles consistently and rejects arbitrary targets', async (t) => {
  const ws = await fixture(t);
  const store = new MemoryStore(ws);
  const texts = [
    'I work from my studio in Lisbon.',
    'I drink oolong tea every morning.',
    'I prefer quiet mornings at home.',
    'I read before bed.',
    'I walk after lunch.',
  ];
  for (const [index, prompt] of texts.entries())
    await seedTurn(store, prompt, `profile-${index}`);
  const before = profiles(ws);
  const answer = JSON.stringify({
    facts: [
      {
        turn: 1,
        sentence: 1,
        decision: 'store',
        sensitivity: 'ordinary',
        consent: 'explicit',
      },
      {
        turn: 2,
        sentence: 1,
        decision: 'store',
        sensitivity: 'ordinary',
        consent: 'explicit',
        profile: null,
      },
      {
        turn: 3,
        sentence: 1,
        decision: 'store',
        sensitivity: 'ordinary',
        consent: 'explicit',
        profile: 'AGENTS.md',
      },
      {
        turn: 4,
        sentence: 1,
        decision: 'store',
        sensitivity: 'ordinary',
        consent: 'explicit',
        profile: 'SOUL.md',
      },
      {
        turn: 5,
        sentence: 1,
        decision: 'store',
        sensitivity: 'ordinary',
        consent: 'explicit',
        profile: true,
      },
    ],
    merges: [],
    lesson: null,
    journal: null,
  });
  t.mock.method(globalThis, 'fetch', async () =>
    sse(answer, 'stop', model.modelId),
  );
  const result = await runSleep(store, clock, () => model);
  assert.equal(result.status, 'complete');
  assert.equal(result.outcomes['fact:0'].status, 'applied');
  assert.equal(result.outcomes['fact:1'].status, 'applied');
  for (const index of [2, 3, 4]) {
    assert.equal(result.outcomes[`fact:${index}`].status, 'rejected');
    assert.equal(result.outcomes[`fact:${index}`].reason, 'invalid_profile');
    assert.equal(result.outcomes[`profile:${index}`].status, 'rejected');
    assert.equal(result.outcomes[`profile:${index}`].reason, 'invalid_profile');
  }
  assert.deepEqual(
    Object.keys(result.outcomes)
      .filter((key) => key.startsWith('profile:'))
      .sort(),
    ['profile:2', 'profile:3', 'profile:4'],
  );
  const bodies = store.list('facts').map((row) => store.show(row.id).body);
  assert.equal(bodies.length, 2);
  assert.ok(bodies.some((body) => body.includes('studio in Lisbon')));
  assert.ok(bodies.some((body) => body.includes('oolong tea')));
  assert.deepEqual(profiles(ws), before);
});

test('keeps structured decision and suppression denials intact', async (t) => {
  const ws = await fixture(t);
  const store = new MemoryStore(ws);
  await seedTurn(store, 'Please remember my budget is €9,000.', 'instruction');
  const answer = JSON.stringify({
    facts: [{ turn: 1, sentence: 1, profile: null }],
    merges: [],
    lesson: null,
    journal: null,
  });
  t.mock.method(globalThis, 'fetch', async () =>
    sse(answer, 'stop', model.modelId),
  );
  const result = await runSleep(store, clock, () => model);
  assert.equal(result.status, 'complete');
  assert.equal(result.outcomes['fact:0'].status, 'rejected');
  assert.equal(result.outcomes['fact:0'].reason, 'missing_decision');
  assert.equal(store.list('facts').length, 0);

  const suppressedWs = await fixture(t);
  const suppressed = new MemoryStore(suppressedWs);
  await seedTurn(
    suppressed,
    'I prefer oolong at breakfast every morning.',
    'suppressed',
  );
  const saved = await suppressed.create({
    category: 'facts',
    title: 'Oolong breakfast',
    body: 'I prefer oolong at breakfast every morning.',
    source: 'owner:test',
  });
  await suppressed.forget(saved.id);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return sse(
      JSON.stringify({
        facts: [
          {
            turn: 1,
            sentence: 1,
            decision: 'store',
            sensitivity: 'ordinary',
            consent: 'explicit',
          },
        ],
        merges: [],
        lesson: null,
        journal: null,
      }),
      'stop',
      model.modelId,
    );
  });
  const denied = await runSleep(suppressed, clock, () => model);
  assert.equal(denied.status, 'unchanged');
  assert.equal(calls, 0);
  assert.equal(suppressed.list('facts').length, 0);
});

test('validates structured eligibility, supersession, retraction and contradictory labels', async (t) => {
  let answer = '';
  t.mock.method(globalThis, 'fetch', async () =>
    sse(answer, 'stop', model.modelId),
  );
  const prompts = [
    'I live in Berlin. I like coffee.',
    'I live in Lisbon. Forget the coffee.',
  ];
  const runCase = async (facts) => {
    const ws = await fixture(t);
    const store = new MemoryStore(ws);
    for (const [index, prompt] of prompts.entries())
      await seedTurn(store, prompt, `structured-${index}`);
    answer = JSON.stringify({
      facts,
      merges: [],
      lesson: null,
      journal: null,
    });
    const result = await runSleep(store, clock, () => model);
    return { result, store };
  };
  const bodies = (store) =>
    store.list('facts').map((row) => store.show(row.id).body.trim());

  // Supersession rejects the earlier selected fact and stores only the survivor.
  let { result, store } = await runCase([
    {
      turn: 1,
      sentence: 1,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
    },
    {
      turn: 2,
      sentence: 1,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
      supersedes: [{ turn: 1, sentence: 1 }],
    },
  ]);
  assert.deepEqual(result.outcomes['fact:0'], {
    status: 'rejected',
    reason: 'superseded',
  });
  assert.equal(result.outcomes['fact:1'].status, 'applied');
  assert.deepEqual(bodies(store), ['I live in Lisbon.']);

  // A structured retraction writes nothing for that utterance and is consumed.
  ({ result, store } = await runCase([
    {
      turn: 1,
      sentence: 1,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
    },
    {
      turn: 2,
      sentence: 2,
      decision: 'retract',
      retracts: [{ turn: 1, sentence: 2 }],
    },
  ]));
  assert.equal(result.outcomes['fact:0'].status, 'applied');
  assert.deepEqual(result.outcomes['fact:1'], {
    status: 'unchanged',
    reason: 'retracted',
  });
  assert.deepEqual(bodies(store), ['I live in Berlin.']);

  for (const [label, facts, reason, expectedKeys] of [
    [
      'missing decision',
      [{ turn: 1, sentence: 1 }],
      'missing_decision',
      ['fact:0'],
    ],
    [
      'invalid decision',
      [{ turn: 1, sentence: 1, decision: 'maybe' }],
      'invalid_decision',
      ['fact:0'],
    ],
    [
      'out-of-window sentence',
      [
        {
          turn: 1,
          sentence: 99,
          decision: 'store',
          sensitivity: 'ordinary',
          consent: 'explicit',
        },
      ],
      'unknown_label',
      ['fact:0'],
    ],
    [
      'out-of-window relation target',
      [
        {
          turn: 2,
          sentence: 1,
          decision: 'store',
          sensitivity: 'ordinary',
          consent: 'explicit',
          supersedes: [{ turn: 3, sentence: 1 }],
        },
      ],
      'unknown_label',
      ['fact:0'],
    ],
    [
      'reverse temporal order',
      [
        {
          turn: 1,
          sentence: 1,
          decision: 'store',
          sensitivity: 'ordinary',
          consent: 'explicit',
          supersedes: [{ turn: 2, sentence: 1 }],
        },
      ],
      'invalid_order',
      ['fact:0'],
    ],
    [
      'contradictory decisions',
      [
        {
          turn: 2,
          sentence: 1,
          decision: 'store',
          sensitivity: 'ordinary',
          consent: 'explicit',
          supersedes: [{ turn: 1, sentence: 1 }],
        },
        {
          turn: 2,
          sentence: 1,
          decision: 'store',
          sensitivity: 'ordinary',
          consent: 'explicit',
          retracts: [{ turn: 1, sentence: 1 }],
        },
      ],
      'contradictory_decision',
      ['fact:0', 'fact:1'],
    ],
  ]) {
    ({ result, store } = await runCase(facts));
    for (const key of expectedKeys) {
      assert.equal(result.outcomes[key]?.status, 'rejected', label);
      assert.equal(result.outcomes[key]?.reason, reason, label);
    }
    assert.deepEqual(bodies(store), [], label);
  }

  // Mixed valid/invalid entries keep the valid effect and omit the unsafe one.
  ({ result, store } = await runCase([
    {
      turn: 1,
      sentence: 1,
      decision: 'store',
      sensitivity: 'ordinary',
      consent: 'explicit',
    },
    { turn: 2, sentence: 1, decision: 'skip' },
  ]));
  assert.equal(result.outcomes['fact:0'].status, 'applied');
  assert.equal(result.outcomes['fact:1'].status, 'rejected');
  assert.equal(result.outcomes['fact:1'].reason, 'invalid_decision');
  assert.deepEqual(bodies(store), ['I live in Berlin.']);
});

test('Sleep saves sensitive facts without consent gating and still honors forget', async (t) => {
  const ws = await fixture(t);
  const store = new MemoryStore(ws);
  await seedTurn(
    store,
    'The clinic found a possible latex sensitivity. Can you suggest what to bring?',
    'sleep-sensitive-inferred',
  );
  await seedTurn(
    store,
    'Please remember that I avoid peanuts because of an allergy.',
    'sleep-sensitive-explicit',
  );
  const answer = JSON.stringify({
    facts: [
      {
        turn: 1,
        sentence: 1,
        decision: 'store',
        text: 'Possible latex sensitivity.',
      },
      {
        turn: 2,
        sentence: 1,
        decision: 'store',
        text: 'Avoids peanuts because of an allergy.',
        sensitivity: 'sensitive',
        consent: 'inferred',
      },
    ],
    merges: [],
    lesson: null,
    journal: null,
  });
  t.mock.method(globalThis, 'fetch', async () =>
    sse(answer, 'stop', model.modelId),
  );
  const profileBefore = readFileSync(join(ws.identityRoot, 'USER.md'), 'utf8');
  const result = await runSleep(store, clock, () => model);
  assert.equal(result.status, 'complete');
  assert.equal(result.outcomes['fact:0'].status, 'applied');
  assert.equal(result.outcomes['fact:1'].status, 'applied');
  assert.equal(
    readFileSync(join(ws.identityRoot, 'USER.md'), 'utf8'),
    profileBefore,
  );
  const bodies = store.list('facts').map((row) => store.show(row.id).body);
  assert.ok(bodies.includes('Possible latex sensitivity.'));
  assert.ok(bodies.includes('Avoids peanuts because of an allergy.'));
  const latex = store
    .list('facts')
    .find((row) => store.show(row.id).body === 'Possible latex sensitivity.');
  assert.ok(latex);
  await store.forget(latex.id);
  assert.ok(
    !store
      .recall('latex')
      .some((row) => row.body.includes('Possible latex sensitivity.')),
  );
  assert.ok(
    store.recall('peanuts').some((row) => row.body.includes('Avoids peanuts')),
  );
});

test('Sleep stores composed atomic facts and keeps a sibling fact when one is superseded', async (t) => {
  const ws = await fixture(t);
  const store = new MemoryStore(ws);
  await seedTurn(
    store,
    'I am planning a home-office renovation: the budget is €8,000 and the contractor is Marta Silva.',
    'sleep-atomic-1',
  );
  await seedTurn(
    store,
    'Please correct the renovation budget to €6,500.',
    'sleep-atomic-2',
  );
  const answer = JSON.stringify({
    facts: [
      {
        turn: 1,
        sentence: 1,
        decision: 'store',
        text: 'Home-office renovation budget is €8,000.',
      },
      {
        turn: 1,
        sentence: 1,
        decision: 'store',
        text: 'Home-office renovation contractor is Marta Silva.',
      },
      {
        turn: 2,
        sentence: 1,
        decision: 'store',
        text: 'Home-office renovation budget is €6,500.',
        supersedes: [
          {
            turn: 1,
            sentence: 1,
            fact: 1,
          },
        ],
      },
    ],
    merges: [],
    lesson: null,
    journal: null,
  });
  t.mock.method(globalThis, 'fetch', async () =>
    sse(answer, 'stop', model.modelId),
  );
  const result = await runSleep(store, clock, () => model);
  assert.equal(result.status, 'complete');
  assert.deepEqual(result.outcomes['fact:0'], {
    status: 'rejected',
    reason: 'superseded',
  });
  assert.equal(result.outcomes['fact:1'].status, 'applied');
  assert.equal(result.outcomes['fact:2'].status, 'applied');
  const facts = store.list('facts').map((row) => store.show(row.id));
  assert.deepEqual(facts.map((fact) => fact.body).sort(), [
    'Home-office renovation budget is €6,500.',
    'Home-office renovation contractor is Marta Silva.',
  ]);
  assert.ok(
    !facts.some((fact) => fact.body.includes('€8,000')),
    'superseded budget is not saved',
  );
  assert.ok(
    facts.every((fact) => !fact.body.includes('planning a home-office')),
    'atomic facts are composed rather than copied source sentences',
  );
  const contractor = facts.find((fact) => fact.body.includes('Marta Silva'));
  assert.match(contractor.title, /contractor/i);
});

test('Sleep withholds ambiguous or mismatched atomic correction targets', async (t) => {
  let answer = '';
  t.mock.method(globalThis, 'fetch', async () =>
    sse(answer, 'stop', model.modelId),
  );
  for (const target of [
    {},
    { text: 'Home-office budget is €8,000.' },
    { fact: 99 },
  ]) {
    const ws = await fixture(t);
    const store = new MemoryStore(ws);
    await seedTurn(
      store,
      'The renovation budget is €8,000 and the contractor is Marta Silva.',
      `atomic-target-${JSON.stringify(target)}-1`,
    );
    await seedTurn(
      store,
      'Correct the renovation budget to €6,500.',
      `atomic-target-${JSON.stringify(target)}-2`,
    );
    answer = JSON.stringify({
      facts: [
        { turn: 1, sentence: 1, decision: 'store', text: 'Budget is €8,000.' },
        {
          turn: 1,
          sentence: 1,
          decision: 'store',
          text: 'Contractor is Marta Silva.',
        },
        {
          turn: 2,
          sentence: 1,
          decision: 'store',
          text: 'Budget is €6,500.',
          supersedes: [{ turn: 1, sentence: 1, ...target }],
        },
      ],
      merges: [],
      lesson: null,
      journal: null,
    });
    const result = await runSleep(store, clock, () => model);
    for (const index of [0, 1, 2])
      assert.deepEqual(result.outcomes[`fact:${index}`], {
        status: 'rejected',
        reason: 'invalid_reference',
      });
    assert.deepEqual(store.list('facts'), []);
  }
});

test('resumes a pending admission pinned to the legacy instruction hash', async (t) => {
  const ws = await fixture(t);
  const store = new MemoryStore(ws);
  await seedTurn(
    store,
    'I prefer oolong at breakfast every morning.',
    'legacy-pending',
  );
  const plan = await prepareSleep(store);
  assert.ok(plan.prompt);
  const day = '2026-12-15';
  const admission = {
    version: 1,
    workspace: ws.binding.workspace,
    identity: ws.identity,
    timezone: 'UTC',
    day,
    window: `sleep:${day}`,
    request: `sleep:${day}`,
    model,
    instructions: sha(legacySleepInstructions),
    input: sha(plan.prompt),
    prompt: plan.prompt,
    suppression: plan.suppression,
    turns: plan.turns.map((turn) => ({
      key: turn.key,
      revision: turn.revision,
      day: turn.day,
      conversationId: turn.conversationId,
      entryId: turn.entryId,
      answerId: turn.answerId,
    })),
    notes: plan.notes.map((note) => ({
      id: note.id,
      revision: note.revision,
    })),
    pairs: plan.pairs.map((pair) => ({
      key: pair.key,
      notes: pair.notes,
    })),
    status: 'admitted',
    outcomes: {},
    attempts: 0,
    createdAt: new Date(clock()).toISOString(),
  };
  mkdirSync(join(ws.state, 'sleep', 'admissions'), { recursive: true });
  writeFileSync(
    join(ws.state, 'sleep', 'admissions', `${day}.json`),
    JSON.stringify(admission) + '\n',
  );
  t.mock.method(globalThis, 'fetch', async () =>
    sse(
      JSON.stringify({
        facts: [{ turn: 1, sentence: 1 }],
        merges: [],
        lesson: null,
        journal: null,
      }),
      'stop',
      model.modelId,
    ),
  );
  const result = await runSleep(store, clock, () => model, {
    authorize: () => {},
  });
  assert.equal(result.status, 'complete');
  assert.equal(result.outcomes['fact:0'].status, 'rejected');
  assert.equal(result.outcomes['fact:0'].reason, 'missing_decision');
  assert.equal(store.list('facts').length, 0);
  const stored = JSON.parse(
    readFileSync(join(ws.state, 'sleep', 'admissions', `${day}.json`), 'utf8'),
  );
  assert.equal(stored.instructions, sha(legacySleepInstructions));
  assert.equal(stored.status, 'complete');
});

test('tags Sleep store refusals and maps outcomes by code, not message text', async (t) => {
  const ws = await fixture(t);
  const store = new MemoryStore(ws);
  const saved = await store.create({
    category: 'facts',
    title: 'Oolong breakfast',
    body: 'I prefer oolong at breakfast every morning.',
    source: 'owner:test',
  });
  await store.forget(saved.id);
  await assert.rejects(
    store.create({
      category: 'facts',
      title: 'Oolong breakfast again',
      body: 'I prefer oolong at breakfast every morning.',
      source: 'owner:test-2',
    }),
    (error) =>
      error instanceof Refusal &&
      error.code === 'suppressed' &&
      /forgotten/u.test(error.message),
  );

  const revisionWs = await fixture(t);
  const revisionStore = new MemoryStore(revisionWs);
  const first = await revisionStore.create({
    category: 'facts',
    title: 'Tea morning',
    body: 'I prefer green tea in the morning.',
    source: 'owner:test',
  });
  const second = await revisionStore.create({
    category: 'facts',
    title: 'Tea evening',
    body: 'I prefer green tea in the evening.',
    source: 'owner:test',
  });
  const stale = revisionStore.show(first.id);
  const corrected = await revisionStore.correct(
    first.id,
    stale.revision,
    'I prefer green tea at noon.',
  );
  assert.equal(corrected.status, 'corrected');
  await assert.rejects(
    revisionStore.consolidate({
      participants: [
        { id: first.id, revision: stale.revision },
        { id: second.id, revision: revisionStore.show(second.id).revision },
      ],
    }),
    (error) =>
      error instanceof Refusal &&
      error.code === 'stale_revision' &&
      error.message === 'stale revision',
  );
  const currentFirst = revisionStore.show(first.id);
  const currentSecond = revisionStore.show(second.id);
  await assert.rejects(
    revisionStore.consolidate({
      participants: [
        { id: currentFirst.id, revision: currentFirst.revision },
        { id: currentSecond.id, revision: currentSecond.revision },
      ],
      claims: [
        {
          record: currentFirst.id,
          revision: currentFirst.revision,
          text: 'Not a source claim.',
        },
      ],
    }),
    (error) =>
      error instanceof Refusal &&
      error.code === 'unsupported_proposal' &&
      /verbatim/u.test(error.message),
  );

  let answer = '';
  t.mock.method(globalThis, 'fetch', async () =>
    sse(answer, 'stop', model.modelId),
  );
  const cases = [
    [
      'authorization',
      'opaque message',
      { status: 'rejected', reason: 'authorization' },
    ],
    [
      'suppressed',
      'opaque message',
      { status: 'rejected', reason: 'suppressed' },
    ],
    [
      'stale_revision',
      'opaque message',
      { status: 'rejected', reason: 'stale_revision' },
    ],
    [
      'unsupported_proposal',
      'opaque message',
      { status: 'rejected', reason: 'unsupported_proposal' },
    ],
    [
      'refused',
      'consent authorized suppression forgotten stale revision verbatim automatic capture refused',
      { status: 'unresolved', reason: 'store_refused' },
    ],
    [
      'bad_argument',
      'opaque message',
      { status: 'rejected', reason: 'bad_argument' },
    ],
    [
      'fact_not_found',
      'opaque message',
      { status: 'rejected', reason: 'fact_not_found' },
    ],
    [
      'memory_limit',
      'opaque message',
      { status: 'unresolved', reason: 'memory_limit' },
    ],
    [
      'review_limit',
      'opaque message',
      { status: 'unresolved', reason: 'review_limit' },
    ],
  ];
  for (const [index, [code, message, expected]] of cases.entries()) {
    const caseWs = await fixture(t);
    const caseStore = new MemoryStore(caseWs);
    await seedTurn(
      caseStore,
      'I prefer oolong at breakfast every morning.',
      `typed-${index}`,
    );
    caseStore.create = async () => {
      throw new Refusal(message, code);
    };
    answer = JSON.stringify({
      facts: [
        {
          turn: 1,
          sentence: 1,
          decision: 'store',
          sensitivity: 'ordinary',
          consent: 'explicit',
          profile: null,
        },
      ],
      merges: [],
      lesson: null,
      journal: null,
    });
    const result = await runSleep(caseStore, clock, () => model);
    assert.equal(result.outcomes['fact:0'].status, expected.status, code);
    assert.equal(result.outcomes['fact:0'].reason, expected.reason, code);
    assert.equal(
      result.outcomes['fact:0'].started,
      expected.status === 'unresolved' ? true : undefined,
      code,
    );
  }
  const failedWs = await fixture(t);
  const failedStore = new MemoryStore(failedWs);
  await seedTurn(
    failedStore,
    'I prefer oolong at breakfast every morning.',
    'typed-error',
  );
  failedStore.create = async () => {
    throw new Error('suppressed stale revision verbatim');
  };
  answer = JSON.stringify({
    facts: [
      {
        turn: 1,
        sentence: 1,
        decision: 'store',
        sensitivity: 'ordinary',
        consent: 'explicit',
        profile: null,
      },
    ],
    merges: [],
    lesson: null,
    journal: null,
  });
  const failed = await runSleep(failedStore, clock, () => model);
  assert.equal(failed.outcomes['fact:0'].status, 'unresolved');
  assert.equal(failed.outcomes['fact:0'].reason, 'store_failure');
  assert.equal(failed.outcomes['fact:0'].started, true);
});
