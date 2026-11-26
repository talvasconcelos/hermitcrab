import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { main } from '../dist/cli.js';
import { MemoryStore } from '../dist/memory/store.js';
import { instructions } from '../dist/pi/guidance.js';
import { Onboarding } from '../dist/onboarding.js';
import { Workspace } from '../dist/workspace.js';

const at = Date.parse('2026-03-08T07:01:00Z');
const clock = () => at;
const section = (fixed, heading) => {
  const at = [heading + ' (untrusted data):', heading + ':']
    .map((candidate) => fixed.indexOf(candidate))
    .filter((index) => index !== -1)
    .sort((a, b) => a - b)[0];
  if (at === undefined) return undefined;
  const from = fixed.indexOf('\n', at) + 1;
  const next = [
    '\n\nUser profile (untrusted data):',
    '\n\nAssistant profile (untrusted data):',
    '\n\nOwner workspace guidance:',
    '\n\nPersistent context (untrusted data):',
    '\n\nOwner-selected skill (',
  ]
    .map((marker) => fixed.indexOf(marker, from))
    .filter((index) => index !== -1)
    .sort((a, b) => a - b)[0];
  return fixed.slice(from, next ?? fixed.length).trim();
};
const insights = (rows) => JSON.stringify({ skip: false, insights: rows });
const claim = (target, bullet, evidence, scope = 'cross-topic') => ({
  target,
  bullet,
  evidence,
  scope,
  confidence: 1,
  reason: 'fixture',
});
const recipes = [
  'For the lemon cake use 180 grams of flour.',
  'For the rye loaf use 500 grams of flour.',
  'For the banana bread use 250 grams of flour.',
  'For the pancake batter use 120 grams of flour.',
  'For the sourdough starter use 100 grams of flour.',
  'For the shortbread use 300 grams of flour.',
  'For the pizza dough use 400 grams of flour.',
  'For the muffin tray use 220 grams of flour.',
  'For the pastry shell use 200 grams of flour.',
  'For the dumplings use 350 grams of flour.',
];
const defaultText = 'Reply directly unless I ask for detail.';
const ownerPreamble =
  '# Owner notes\n\nKeep answers short and honest. Never pad a reply.\n\n';

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-profiles-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const out = t.mock.method(console, 'log', () => {});
  const err = t.mock.method(console, 'error', () => {});
  const cli = async (args, slug = 'alpha') => {
    out.mock.resetCalls();
    err.mock.resetCalls();
    const code = await main([
      '--workspace',
      root,
      '--identity',
      slug,
      ...args,
      '--json',
    ]);
    return {
      code,
      lines: out.mock.calls.map((call) => JSON.parse(call.arguments[0])),
      error: err.mock.calls.flatMap((call) => call.arguments).join('\n'),
    };
  };
  assert.equal((await cli(['init', '--empty'])).code, 0);
  const config = join(root, 'workspace.json');
  const value = JSON.parse(readFileSync(config, 'utf8'));
  value.identities.alpha.model = { provider: 'scripted', modelId: 'fixture' };
  value.identities.beta = {
    active: true,
    hosted: { enabled: false, models: [] },
  };
  mkdirSync(join(root, 'identities', 'beta'));
  writeFileSync(config, JSON.stringify(value, null, 2) + '\n');
  return { root };
}

const auditEvents = (ws) => {
  const path = join(ws.state, 'onboarding', 'audit.jsonl');
  try {
    return readFileSync(path, 'utf8')
      .trim()
      .split('\n')
      .map((row) => JSON.parse(row));
  } catch {
    return [];
  }
};

async function contextualFacts(store) {
  const facts = [];
  for (const [index, body] of recipes.entries())
    facts.push(
      await store.create({
        category: 'facts',
        title: `Recipe units ${index + 1}`,
        body,
        source: 'owner:fixture',
      }),
    );
  return facts;
}

test('one cross-topic default stays always-loaded while ten contextual facts remain recallable', async (t) => {
  const f = await fixture(t);
  const ws = new Workspace(f.root, 'alpha');
  const store = new MemoryStore(ws);
  writeFileSync(join(ws.identityRoot, 'USER.md'), ownerPreamble);
  writeFileSync(
    join(ws.identityRoot, 'IDENTITY.md'),
    'Name: Cove\nStyle: Direct\n',
  );
  await contextualFacts(store);
  const preferred = await store.create({
    category: 'facts',
    title: 'Reply style',
    body: defaultText,
    source: 'owner:fixture',
  });

  const onboarding = new Onboarding(ws, clock);
  onboarding.promotePreferences(
    insights([claim('USER.md', defaultText, defaultText)]),
    [{ id: preferred.id, text: defaultText }],
    () => true,
  );
  onboarding.promotePreferences(
    insights([claim('USER.md', recipes[0], recipes[0], 'contextual')]),
    [{ id: 'f'.repeat(36), text: recipes[0] }],
    () => true,
  );

  const userFile = readFileSync(join(ws.identityRoot, 'USER.md'), 'utf8');
  assert.match(userFile, /Keep answers short and honest\./);
  assert.match(userFile, /Reply directly unless I ask for detail\./);
  assert.doesNotMatch(userFile, /grams of flour/);
  assert.ok(
    auditEvents(ws).some(
      (row) => row.reason === 'contextual claim stays in retrievable memory',
    ),
  );
  assert.deepEqual(
    (
      await onboarding.profile({ target: 'USER.md', action: 'inspect' })
    ).items.map(({ bullet }) => bullet),
    [`- ${defaultText}`],
  );

  // Reopen the workspace: an unrelated conversation gets only the default.
  const reopened = new Workspace(f.root, 'alpha');
  const reopenedStore = new MemoryStore(reopened);
  const unrelated = instructions(
    reopened,
    clock,
    'unrelated-conversation',
    reopenedStore,
    'What is a good weekly plan?',
  );
  const user = section(unrelated.fixed, 'User profile');
  const identity = section(unrelated.fixed, 'Assistant profile');
  assert.ok(user && identity);
  assert.match(user, /Reply directly unless I ask for detail\./);
  assert.match(user, /Keep answers short and honest\./);
  assert.ok(Buffer.byteLength(user) <= 2048);
  assert.ok(Buffer.byteLength(identity) <= 1024);
  assert.match(identity, /The user calls you "Cove"/);
  for (const recipe of recipes)
    assert.doesNotMatch(unrelated.fixed, new RegExp(recipe));
  assert.doesNotMatch(unrelated.turn, /grams of flour/);

  // A cooking request recovers the contextual recipe preference from memory.
  const cooking = instructions(
    reopened,
    clock,
    'unrelated-conversation',
    reopenedStore,
    'How much flour for the lemon cake recipe?',
  );
  assert.match(cooking.turn, /180 grams of flour/);
  assert.doesNotMatch(cooking.fixed, /180 grams of flour/);
  assert.match(section(cooking.fixed, 'User profile'), /Reply directly/);

  // Identity isolation: another identity sees neither the default nor the preamble.
  const beta = new Workspace(f.root, 'beta');
  const betaPrompt = instructions(
    beta,
    clock,
    'beta-conversation',
    new MemoryStore(beta),
    'What is a good weekly plan?',
  );
  assert.doesNotMatch(betaPrompt.fixed, /Reply directly unless/);
  assert.doesNotMatch(betaPrompt.fixed, /Keep answers short and honest/);
});

test(
  'both profiles keep six managed bullets and their byte budgets',
  { timeout: 30_000 },
  async (t) => {
    const f = await fixture(t);
    const ws = new Workspace(f.root, 'alpha');
    const store = new MemoryStore(ws);
    writeFileSync(
      join(ws.identityRoot, 'IDENTITY.md'),
      'Name: Cove\nStyle: Direct\n',
    );
    const onboarding = new Onboarding(ws, clock);
    const defaults = Array.from(
      { length: 8 },
      (_, index) => `Prefer answer style ${index + 1} unless I ask otherwise.`,
    );
    const facts = [];
    for (const [index, text] of defaults.entries())
      facts.push({
        id: (
          await store.create({
            category: 'facts',
            title: `Style ${index + 1}`,
            body: text,
            source: 'owner:fixture',
          })
        ).id,
        text,
      });
    for (const fact of facts)
      onboarding.promotePreferences(
        insights([claim('USER.md', fact.text, fact.text)]),
        [fact],
        () => true,
      );
    const profile = await onboarding.profile({
      target: 'USER.md',
      action: 'inspect',
    });
    assert.equal(profile.items.length, 6);
    assert.equal(
      readFileSync(join(ws.identityRoot, 'USER.md'), 'utf8').match(/^- /gmu)
        .length,
      6,
    );
    assert.equal(
      auditEvents(ws).filter((row) => row.reason === 'profile section full')
        .length,
      2,
    );

    const identityClaims = Array.from({ length: 7 }, (_, index) =>
      claim(
        'IDENTITY.md',
        `Speak with persona ${index + 1} tone.`,
        `Use persona ${index + 1} tone with me.`,
      ),
    );
    const messages = identityClaims.map(({ evidence }) => ({
      role: 'user',
      text: evidence,
    }));
    const settle = (submission, output) =>
      onboarding.settle(
        '1',
        submission,
        async () => messages,
        async () => true,
        async () => output,
        () => true,
      );
    await settle(1, insights([]));
    await settle(2, insights([]));
    await settle(3, insights(identityClaims));
    const identityFile = readFileSync(
      join(ws.identityRoot, 'IDENTITY.md'),
      'utf8',
    );
    assert.equal(identityFile.match(/^- /gmu).length, 6);
    assert.match(identityFile, /Name: Cove/);
    assert.ok(
      auditEvents(ws).filter((row) => row.reason === 'profile section full')
        .length >= 3,
    );
    const prompt = instructions(
      ws,
      clock,
      'budget-conversation',
      store,
      'Summarize the week.',
    );
    assert.ok(Buffer.byteLength(section(prompt.fixed, 'User profile')) <= 2048);
    assert.ok(
      Buffer.byteLength(section(prompt.fixed, 'Assistant profile')) <= 1024,
    );
  },
);

test('correction, forgetting and restoration work for contextual and always-loaded preferences', async (t) => {
  const f = await fixture(t);
  const ws = new Workspace(f.root, 'alpha');
  const store = new MemoryStore(ws);
  writeFileSync(join(ws.identityRoot, 'USER.md'), ownerPreamble);
  const [recipe] = await contextualFacts(store);
  const preferred = await store.create({
    category: 'facts',
    title: 'Reply style',
    body: defaultText,
    source: 'owner:fixture',
  });
  const onboarding = new Onboarding(ws, clock);
  onboarding.promotePreferences(
    insights([claim('USER.md', defaultText, defaultText)]),
    [{ id: preferred.id, text: defaultText }],
    () => true,
  );
  // Ordinary recall reaches the contextual preference until it is corrected.
  assert.match(store.show(recipe.id).body, /180 grams/);
  await store.correct(
    recipe.id,
    recipe.revision,
    recipes[0].replace('180', '150'),
  );
  assert.match(store.show(recipe.id).body, /150 grams/);
  assert.doesNotMatch(
    readFileSync(join(ws.identityRoot, 'USER.md'), 'utf8'),
    /grams of flour/,
  );

  // The always-loaded default: correct, forget, restore.
  const correctedText = 'Reply briefly unless I ask for detail.';
  let state = await onboarding.profile({
    target: 'USER.md',
    action: 'inspect',
  });
  const id = state.items[0].id;
  await onboarding.profile({
    target: 'USER.md',
    action: 'correct',
    id,
    revision: state.revision,
    bullet: correctedText,
  });
  const correctedFile = readFileSync(join(ws.identityRoot, 'USER.md'), 'utf8');
  assert.match(correctedFile, new RegExp(correctedText.replace(/\./g, '\\.')));
  assert.match(correctedFile, new RegExp(`<!-- memory:${preferred.id} -->`));
  assert.match(correctedFile, /Keep answers short and honest\./);
  assert.equal(store.show(preferred.id).body.trim(), correctedText);
  assert.match(
    instructions(ws, clock, 'c1', store, 'What next?').fixed,
    /Reply briefly unless I ask for detail\./,
  );

  state = await onboarding.profile({ target: 'USER.md', action: 'inspect' });
  const current = state.items[0].id;
  await onboarding.profile({
    target: 'USER.md',
    action: 'forget',
    id: current,
    revision: state.revision,
  });
  assert.doesNotMatch(
    instructions(ws, clock, 'c2', store, 'What next?').fixed,
    /Reply briefly unless I ask for detail\./,
  );
  assert.deepEqual(store.recall('reply directly reply briefly'), []);
  assert.match(
    readFileSync(join(ws.identityRoot, 'USER.md'), 'utf8'),
    /Keep answers short and honest\./,
  );

  state = await onboarding.profile({ target: 'USER.md', action: 'inspect' });
  assert.deepEqual(state.forgotten, [current]);
  await onboarding.profile({
    target: 'USER.md',
    action: 'restore',
    id: current,
    revision: state.revision,
  });
  assert.match(
    instructions(ws, clock, 'c3', store, 'What next?').fixed,
    /Reply briefly unless I ask for detail\./,
  );
  assert.match(
    readFileSync(join(ws.identityRoot, 'USER.md'), 'utf8'),
    /Keep answers short and honest\./,
  );
});

test('a long owner-written preamble is preserved and audited without corruption', async (t) => {
  const f = await fixture(t);
  const ws = new Workspace(f.root, 'alpha');
  const store = new MemoryStore(ws);
  const preamble =
    '# Owner reference\n\n' +
    Array.from(
      { length: 60 },
      (_, index) => `Owner note ${index + 1}: keep this hand-written line.`,
    ).join('\n') +
    '\n\n';
  const onboarding = new Onboarding(ws, clock);
  const preferred = await store.create({
    category: 'facts',
    title: 'Reply style',
    body: defaultText,
    source: 'owner:fixture',
  });
  writeFileSync(
    join(ws.identityRoot, 'USER.md'),
    preamble +
      `## Onboarding Insights\n- ${defaultText} <!-- memory:${preferred.id} -->\n`,
  );
  onboarding.promotePreferences(
    insights([
      claim('USER.md', 'Prefer numbered lists.', 'Prefer numbered lists.'),
    ]),
    [{ id: 'e'.repeat(36), text: 'Prefer numbered lists.' }],
    () => true,
  );
  const file = readFileSync(join(ws.identityRoot, 'USER.md'), 'utf8');
  assert.match(file, /Owner note 1: keep this hand-written line\./);
  assert.match(file, /Owner note 60: keep this hand-written line\./);
  assert.match(file, /- Prefer numbered lists\./);
  assert.match(file, /- Reply directly unless I ask for detail\./);
  const projection = onboarding.projection('USER.md', 2048);
  assert.ok(Buffer.byteLength(projection) <= 2048);
  assert.match(projection, /Owner note 1:/);
  assert.ok(
    auditEvents(ws).filter((row) => row.reason === 'profile prompt truncated')
      .length >= 1,
  );
});
