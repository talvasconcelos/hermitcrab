import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  unlinkSync,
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
import { sourceSentence } from '../dist/pi/provenance.js';
import { Workspace } from '../dist/workspace.js';

const at = Date.parse('2026-03-08T07:01:00Z');
const clock = () => at;
const section = (fixed, heading) => {
  const headingAt = [heading + ' (untrusted data):', heading + ':']
    .map((candidate) => fixed.indexOf(candidate))
    .filter((index) => index !== -1)
    .sort((a, b) => a - b)[0];
  if (headingAt === undefined) return undefined;
  const from = fixed.indexOf('\n', headingAt) + 1;
  const next = [
    '\n\nUser profile:',
    '\n\nAssistant profile:',
    '\n\nOwner workspace guidance:',
    '\n\nPersistent context:',
    '\n\nOwner-selected skill (',
  ]
    .map((marker) => fixed.indexOf(marker, from))
    .filter((index) => index !== -1)
    .sort((a, b) => a - b)[0];
  return fixed.slice(from, next ?? fixed.length).trim();
};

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

async function fixture(t, initOptions = ['--empty']) {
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
  assert.equal((await cli(['init', ...initOptions])).code, 0);
  const config = join(root, 'workspace.json');
  const value = JSON.parse(readFileSync(config, 'utf8'));
  value.identities.alpha.model = { provider: 'scripted', modelId: 'fixture' };
  value.identities.beta = {
    active: true,
    hosted: { enabled: false, models: [] },
  };
  mkdirSync(join(root, 'identities', 'beta'));
  writeFileSync(config, JSON.stringify(value, null, 2) + '\n');
  return { root, cli };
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

test('init and users add seed a private personality with legacy fallback only for missing identity files', async (t) => {
  const { root } = await fixture(t, []);
  assert.equal(
    await main([
      '--workspace',
      root,
      '--identity',
      'alpha',
      'users',
      'add',
      'gamma',
    ]),
    0,
  );
  const alpha = new Workspace(root, 'alpha');
  const gamma = new Workspace(root, 'gamma');
  for (const ws of [alpha, gamma]) {
    const read = (file) => readFileSync(join(ws.identityRoot, file), 'utf8');
    assert.match(read('USER.md'), /## About the person/);
    assert.match(read('GUIDANCE.md'), /# Guidance/);
    const seed = read('IDENTITY.md');
    assert.match(seed, /^Name:.*\nStyle:/m);
    for (const heading of ['Voice', 'Values', 'Operating principles'])
      assert.ok(seed.includes(`## ${heading}\n`));
  }
  const prompt = (ws) => instructions(ws, clock).fixed;
  const fallback = /Help first\. Be warm, direct, and curious/;
  const soul = join(alpha.identityRoot, 'IDENTITY.md');
  writeFileSync(soul, '');
  assert.doesNotMatch(prompt(alpha), fallback);
  rmSync(soul);
  assert.match(prompt(alpha), fallback);
  writeFileSync(soul, '## Voice\nSpeak with the ORCHID_PERSONA cadence.\n');
  assert.match(prompt(alpha), /Speak with the ORCHID_PERSONA cadence/);
  assert.doesNotMatch(prompt(alpha), fallback);
  assert.doesNotMatch(prompt(gamma), /ORCHID_PERSONA/);
  assert.match(
    prompt(alpha),
    /only the current user request and runtime policy do/,
  );
});

test('legacy sourced personal facts carry into a fresh session and follow profile corrections', async (t) => {
  const { root } = await fixture(t);
  const ws = new Workspace(root, 'alpha');
  const store = new MemoryStore(ws);
  const onboarding = new Onboarding(ws, clock);
  const person = 'I consistently work nights at the Orchid observatory.';
  const ref = `pi:${ws.binding.workspace}:alpha:1:42`;
  const userPath = join(ws.identityRoot, 'USER.md');
  const fact = await store.create({
    category: 'facts',
    title: 'Observatory schedule',
    body: person,
    source: ref,
  });
  writeFileSync(
    userPath,
    ownerPreamble +
      `## About the person\n- ${person} <!-- memory:${fact.id} -->\n\n## Onboarding Insights\n- ${defaultText}\n`,
  );
  const profile = () =>
    onboarding.profile({ target: 'USER.md', action: 'inspect' });
  const guide = () =>
    instructions(ws, clock, 'fresh-session', store, 'Help me plan.');
  const saved = await profile();
  const item = saved.items.find(({ bullet }) => bullet === '- ' + person);
  assert.ok(item);
  const markdown = readFileSync(userPath, 'utf8');
  assert.ok(
    markdown.startsWith(ownerPreamble + '## About the person\n- ' + person),
  );
  assert.match(markdown, /## Onboarding Insights\n- Reply directly/);
  assert.match(guide().fixed, /Orchid observatory/);
  assert.doesNotMatch(guide().fixed, /scuba|boat/);
  assert.deepEqual(store.provenance(fact.id), [ref]);
  const beta = new Workspace(root, 'beta');
  assert.doesNotMatch(
    instructions(beta, clock, 'beta', new MemoryStore(beta)).fixed,
    /Orchid/,
  );
  await assert.rejects(
    new Onboarding(beta, clock).profile({
      target: 'USER.md',
      action: 'forget',
      id: item.id,
      revision: saved.revision,
    }),
    /stale profile revision/,
  );
  const change = (action, current, id, bullet) =>
    onboarding.profile({
      target: 'USER.md',
      action,
      revision: current.revision,
      id,
      bullet,
    });
  await change(
    'correct',
    saved,
    item.id,
    'I now work mornings at the Orchid observatory.',
  );
  const corrected = await profile();
  const replacement = corrected.items.find(({ bullet }) =>
    bullet.includes('mornings'),
  );
  assert.ok(replacement);
  assert.match(guide().fixed, /work mornings/);
  assert.doesNotMatch(guide().fixed, /work nights/);
  assert.match(store.show(fact.id).body, /work mornings/);
  await change('forget', corrected, replacement.id);
  assert.doesNotMatch(guide().fixed, /Orchid/);
  assert.deepEqual(store.recall('Orchid observatory'), []);
  await change('restore', await profile(), replacement.id);
  assert.match(guide().fixed, /work mornings/);
  assert.match(
    readFileSync(userPath, 'utf8'),
    /## About the person\n- I now work mornings/,
  );
  onboarding.control('complete');
  const normal = guide();
  assert.match(normal.fixed, /work mornings/);
  assert.match(normal.fixed, /Help first\. Be warm, direct, and curious/);
  assert.doesNotMatch(
    normal.turn,
    /Get to know the person while helping|Across sessions, occasionally ask/,
  );
});

test('a relevant saved fact is surfaced once in the turn context with attribution', async (t) => {
  const { root } = await fixture(t);
  const ws = new Workspace(root, 'alpha');
  const store = new MemoryStore(ws);
  const fact =
    'I work every Tuesday and Thursday from 6 p.m. to midnight at the Orchid observatory.';
  const record = await store.create({
    category: 'facts',
    title: fact,
    body: fact,
    source: 'owner:turn-context',
  });
  writeFileSync(
    join(ws.identityRoot, 'USER.md'),
    '## About the person\n- ' + fact + ' <!-- memory:' + record.id + ' -->\n',
  );
  const spare = 'The spare key is with the neighbour.';
  await store.create({
    category: 'facts',
    title: spare,
    body: spare,
    source: 'owner:turn-context',
  });
  const asked = instructions(
    ws,
    clock,
    'planning',
    store,
    'When should I run errands on Tuesday or Wednesday around my Orchid observatory shift, and where is the spare key?',
  );
  assert.equal(
    asked.turn.split(fact).length - 1,
    1,
    'the retrieved fact is printed once, not as both title and excerpt',
  );
  assert.match(asked.turn, /Relevant memory records \(saved by the user\):/);
  assert.doesNotMatch(asked.turn, /"Memory used" note|Say "Saved"/u);
  assert.match(asked.fixed, /Keep successful memory saves silent/u);
  assert.ok(asked.turn.includes(`${fact} (record ${record.id})`));
  assert.equal(
    asked.turn.split(spare).length - 1,
    1,
    'a stored sentence is printed once, not as both title and excerpt',
  );
  await store.forget(record.id);
  const after = instructions(
    ws,
    clock,
    'planning',
    store,
    'Orchid observatory shift',
  );
  assert.ok(!after.turn.includes(record.id));
  assert.doesNotMatch(after.turn, /Orchid observatory/);
});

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
  writeFileSync(
    join(ws.identityRoot, 'USER.md'),
    ownerPreamble +
      `## Onboarding Insights\n- ${defaultText} <!-- memory:${preferred.id} -->\n`,
  );

  const userFile = readFileSync(join(ws.identityRoot, 'USER.md'), 'utf8');
  assert.match(userFile, /Keep answers short and honest\./);
  assert.match(userFile, /Reply directly unless I ask for detail\./);
  assert.doesNotMatch(userFile, /grams of flour/);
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
  assert.ok(user);
  assert.match(user, /Reply directly unless I ask for detail\./);
  assert.match(user, /Keep answers short and honest\./);
  assert.ok(Buffer.byteLength(user) <= 2048);
  assert.equal(identity, undefined);
  assert.match(unrelated.fixed, /The user calls you "Cove"/);
  for (const recipe of recipes)
    assert.ok(
      !unrelated.fixed.includes(recipe),
      `unexpected recipe: ${recipe}`,
    );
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
    const defaults = Array.from(
      { length: 6 },
      (_, index) =>
        `- Prefer answer style ${index + 1} unless I ask otherwise.\n`,
    ).join('');
    writeFileSync(
      join(ws.identityRoot, 'USER.md'),
      '## Onboarding Insights\n' + defaults,
    );
    writeFileSync(
      join(ws.identityRoot, 'IDENTITY.md'),
      'Name: Cove\nStyle: Direct\n\n## Onboarding Insights\n' + defaults,
    );
    const onboarding = new Onboarding(ws, clock);
    for (const target of ['USER.md', 'IDENTITY.md']) {
      const profile = await onboarding.profile({ target, action: 'inspect' });
      assert.equal(profile.items.length, 6);
    }
    const prompt = instructions(
      ws,
      clock,
      'budget-conversation',
      store,
      'Summarize the week.',
    );
    assert.ok(Buffer.byteLength(section(prompt.fixed, 'User profile')) <= 2048);
    assert.ok(
      Buffer.byteLength(section(prompt.fixed, 'Assistant profile')) <= 4096,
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
  writeFileSync(
    join(ws.identityRoot, 'USER.md'),
    ownerPreamble +
      `## Onboarding Insights\n- ${defaultText} <!-- memory:${preferred.id} -->\n`,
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
  const file = readFileSync(join(ws.identityRoot, 'USER.md'), 'utf8');
  assert.match(file, /Owner note 1: keep this hand-written line\./);
  assert.match(file, /Owner note 60: keep this hand-written line\./);
  assert.match(file, /- Reply directly unless I ask for detail\./);
  const projection = onboarding.projection('USER.md', 2048);
  assert.ok(Buffer.byteLength(projection) <= 2048);
  assert.match(projection, /Owner note 1:/);
  assert.ok(
    auditEvents(ws).filter((row) => row.reason === 'profile prompt truncated')
      .length >= 1,
  );
  const identity = join(ws.identityRoot, 'IDENTITY.md');
  const longLine = 'Owner style: ' + '界'.repeat(2000);
  writeFileSync(identity, longLine + '\n');
  const clipped = onboarding.projection('IDENTITY.md', 4096);
  assert.match(clipped, /^Owner style: 界+$/u);
  assert.ok(Buffer.byteLength(clipped) <= 4096);
  writeFileSync(identity, `${longLine} <!-- memory:${preferred.id} -->\n`);
  assert.equal(onboarding.projection('IDENTITY.md', 4096), '');
});

test('invalid optional instructions leave the baseline and valid skills available', async (t) => {
  const { root } = await fixture(t);
  const ws = new Workspace(root, 'alpha');
  const skills = join(ws.identityRoot, 'skills');
  const guide = join(ws.identityRoot, 'GUIDANCE.md');
  const manifest = join(skills, 'enabled.json');
  mkdirSync(join(skills, 'valid'), { recursive: true });
  writeFileSync(join(skills, 'valid', 'SKILL.md'), 'VALID_SKILL_CANARY');
  writeFileSync(guide, Buffer.from([255]));
  writeFileSync(manifest, '{');
  const bad = instructions(ws, clock);
  assert.match(bad.fixed, /Be honest about being AI/);
  assert.doesNotMatch(bad.fixed, /VALID_SKILL_CANARY/);
  assert.deepEqual(
    bad.warnings.map((line) => line.split('.')[0]),
    ['Could not load GUIDANCE', 'Could not load skills/enabled'],
  );
  writeFileSync(manifest, JSON.stringify(['missing', 'valid']));
  const partial = instructions(ws, clock);
  assert.match(partial.fixed, /VALID_SKILL_CANARY/);
  assert.deepEqual(partial.warnings, [
    'Could not load GUIDANCE.md. Chat is using the remaining guidance.',
    'Could not load enabled skill missing. Chat is using the remaining guidance.',
  ]);
});

test('provenance admits complete English and CJK sentences, not fragments or quotations', () => {
  const cases = [
    [
      'The weather is wet. I always prefer concise replies.',
      'I always prefer concise replies.',
      true,
    ],
    [
      '明日は雨です。私はいつも短い回答を好みます。',
      '私はいつも短い回答を好みます。',
      true,
    ],
    ['明天会下雨。我总是喜欢简短的回答。', '我总是喜欢简短的回答。', true],
    [
      '明日は雨です。私はいつも短い回答を好みます。',
      '短い回答を好みます。',
      false,
    ],
    [
      'I always prefer concise replies.',
      'I always prefer detailed replies.',
      false,
    ],
    [
      '「私はいつも短い回答を好みます。」',
      '「私はいつも短い回答を好みます。」',
      false,
    ],
    [
      '> 私はいつも短い回答を好みます。',
      '私はいつも短い回答を好みます。',
      false,
    ],
    [
      '```text\n私はいつも短い回答を好みます。\n```',
      '私はいつも短い回答を好みます。',
      false,
    ],
  ];
  for (const [source, evidence, accepted] of cases)
    assert.equal(sourceSentence(source, evidence), accepted, source);
});

for (const reversal of ['undo', 'forget']) {
  test(`review keeps absorbed profile evidence across reopen and ${reversal}`, async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: at });
    let next = 0;
    const ids = t.mock.method(
      crypto,
      'randomUUID',
      () => `10000000-0000-4000-8000-${String(++next).padStart(12, '0')}`,
    );
    syncBuiltinESMExports();
    t.after(() => {
      ids.mock.restore();
      syncBuiltinESMExports();
    });
    const { root, cli } = await fixture(t);
    const ws = new Workspace(root, 'alpha');
    const store = new MemoryStore(ws);
    const user = join(ws.identityRoot, 'USER.md');
    const identity = join(ws.identityRoot, 'IDENTITY.md');
    writeFileSync(user, '## Onboarding Insights\n- Café curto.\n');
    writeFileSync(identity, 'Name: Cove\n');
    const source = `pi:${ws.binding.workspace}:alpha:1:42`;
    const body = 'Chamo-me Ana.';
    const a = await store.create({
      category: 'facts',
      title: 'Name: Ana',
      body,
      source,
    });
    const b = await store.create({
      category: 'facts',
      title: 'Ofício',
      body: 'Faço cerâmica.',
      source: 'owner:fixture',
    });
    assert.equal(
      new Onboarding(ws, clock).promote(
        'USER.md',
        store,
        a.id,
        source,
        body,
        'Name',
      ),
      'created',
    );
    const read = async (...args) => {
      const result = await cli(['profile', ...args]);
      assert.equal(result.code, 0, result.error);
      return result.lines[0];
    };
    const before = await read('review', 'USER.md');
    const cited = before.items.find((item) => item.source);
    assert.deepEqual(cited.source, { id: a.id, refs: [source] });
    assert.equal(cited.bullet, '- Name: Ana');
    assert.ok(before.items.some((item) => item.bullet === '- Café curto.'));
    const merged = await store.consolidate({
      participants: [a, b].map(({ id, revision }) => ({ id, revision })),
      survivor: b.id,
      preserveAll: true,
    });
    assert.equal(merged.id, b.id);
    assert.deepEqual(merged.archived, [a.id]);
    const reopened = new MemoryStore(new Workspace(root, 'alpha'));
    assert.deepEqual(
      reopened.recall('Ana').map((row) => row.id),
      [b.id],
    );
    assert.throws(() => reopened.provenance(a.id), /fact not found/);
    const files = () =>
      [user, identity].map((path) => readFileSync(path, 'utf8'));
    const snapshot = files();
    const both = await read('review');
    assert.deepEqual(
      both.find((row) => row.target === 'USER.md'),
      before,
    );
    assert.deepEqual(await read('review', 'USER.md'), before);
    assert.deepEqual(
      await read('review', 'IDENTITY.md'),
      both.find((row) => row.target === 'IDENTITY.md'),
    );
    assert.deepEqual(
      (await read('show')).items,
      before.items.map(({ source, ...item }) => item),
    );
    assert.deepEqual(files(), snapshot);
    const foreign = new Workspace(root, 'beta');
    writeFileSync(join(foreign.identityRoot, 'USER.md'), snapshot[0]);
    assert.throws(
      () => new MemoryStore(foreign).showSource(a.id),
      /fact not found/,
    );
    const hidden = async (slug) => {
      const result = await cli(['profile', 'review', 'USER.md'], slug);
      assert.equal(result.code, 0, result.error);
      assert.deepEqual(
        result.lines[0].items.map((item) => item.bullet),
        ['- Café curto.'],
      );
      assert.ok(!JSON.stringify(result.lines).includes(source));
    };
    await hidden('beta');
    const archive = join(ws.identityRoot, 'memory', 'archive');
    const path = join(
      archive,
      readdirSync(archive, { recursive: true }).find((name) =>
        name.endsWith(`-${a.id}.md`),
      ),
    );
    const original = readFileSync(path, 'utf8');
    unlinkSync(path);
    await hidden('alpha');
    writeFileSync(path, original.replaceAll(a.id, 'invalid-id'));
    await hidden('alpha');
    writeFileSync(path, original);
    if (reversal === 'undo') {
      await reopened.undoMerge(merged.merge);
      assert.deepEqual(reopened.provenance(a.id), [source]);
    } else {
      await reopened.forget(a.id);
      await hidden('alpha');
      await reopened.restore(a.id);
    }
    assert.deepEqual(await read('review', 'USER.md'), before);
  });
}
