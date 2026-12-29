import assert from 'node:assert/strict';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { MemoryStore, validateMemory } from '../dist/memory/store.js';
import {
  claimIdOf,
  rankRelated,
  splitSentences,
} from '../dist/memory/notes.js';
import { Refusal, sha, Workspace } from '../dist/workspace.js';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-capture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('./fixture', import.meta.url), root, { recursive: true });
  const path = join(root, 'workspace.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  delete config.identities.alpha.background;
  writeFileSync(path, JSON.stringify(config));
  return root;
}
function currentSource(root, n) {
  const id = JSON.parse(readFileSync(join(root, 'workspace.json'), 'utf8')).id;
  return `pi:${id}:alpha:1:${n}`;
}
const canonical = (text) => text.normalize('NFC').trim().replace(/\s+/gu, ' ');
function claimRefsOf(store, participant) {
  const shown = store.show(participant.id);
  if (shown.claims?.length)
    return shown.claims.map((claim) => ({
      id: claim.id,
      record: claim.record,
      revision: claim.revision,
      text: claim.text,
    }));
  return splitSentences(shown.body).map((text, index) => ({
    id: claimIdOf(shown.id, shown.revision, index, text),
    record: shown.id,
    revision: shown.revision,
    text,
  }));
}
function relationsFor(store, participants, relation = 'compatible') {
  const refs = participants.flatMap((participant) =>
    claimRefsOf(store, participant),
  );
  const out = [];
  for (let i = 0; i < refs.length; i++)
    for (let j = i + 1; j < refs.length; j++)
      if (canonical(refs[i].text) !== canonical(refs[j].text))
        out.push({ left: refs[i], right: refs[j], relation });
  return out;
}

async function fiveTea(store, root) {
  const claims = [
    ['Tea choice', 'I prefer Earl Grey at breakfast.'],
    ['Breakfast routine', 'I have breakfast every morning.'],
    ['Sugar preference', 'I take my tea without sugar.'],
    ['Milk timing', 'I add oat milk only on weekends.'],
    ['Afternoon drink', 'I switch to decaf after 4 pm.'],
  ];
  const saved = [];
  for (const [index, [title, body]] of claims.entries()) {
    const result = await store.create({
      category: 'facts',
      title,
      body,
      source: currentSource(root, index + 1),
    });
    assert.equal(result.status, 'created');
    saved.push(store.show(result.id));
    // Immediate explicit saves exist before any consolidation or background work.
    assert.equal(
      store.list('facts').some(({ id }) => id === result.id),
      true,
    );
  }
  return saved;
}

test('explicit one-offs and corrections save without host semantic guessing', async (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  // The store validates structure, provenance and suppression. Semantic
  // eligibility belongs to the model/tool decision in the caller; wording alone
  // never changes what MemoryStore accepts.
  const bodies = [
    'Yesterday I had a great matcha at a café.',
    'My friend prefers coffee.',
    'Actually, cancel that.',
    'Use a table for this answer.',
    'I prefer Earl Grey at breakfast.',
    'I do not drink coffee.',
    'I need to call the dentist tomorrow.',
  ];
  for (const [index, body] of bodies.entries()) {
    const result = await store.create(
      {
        category: 'facts',
        title: `Accepted ${index}`,
        body,
        source: currentSource(root, 20 + index),
      },
      'background:test',
    );
    assert.equal(result.status, 'created');
  }
  // Explicit one-offs and corrections keep working with background disabled.
  const oneOff = await store.create({
    category: 'facts',
    title: 'One-off preference',
    body: 'Use a compact table for this answer.',
    source: 'owner:cli',
  });
  assert.equal(oneOff.status, 'created');
  const corrected = await store.create({
    category: 'facts',
    title: 'Explicit correction',
    body: 'Actually, I do not like coffee.',
    source: 'owner:cli',
  });
  assert.equal(corrected.status, 'created');
  // Structural boundaries still reject invalid titles, bodies and provenance.
  await assert.rejects(
    store.create({
      category: 'facts',
      title: 'bad\ntitle',
      body: 'valid body',
      source: 'owner:cli',
    }),
    /invalid record title/,
  );
  await assert.rejects(
    store.create({
      category: 'facts',
      title: 'Empty body',
      body: '   ',
      source: 'owner:cli',
    }),
    /invalid record body/,
  );

  // Repeated evidence under another title attaches to one record.
  const first = await store.create({
    category: 'facts',
    title: 'Tea first title',
    body: 'I prefer oolong in the afternoon.',
    source: currentSource(root, 40),
  });
  const second = await store.create({
    category: 'facts',
    title: 'Oolong preference',
    body: 'I prefer oolong in the afternoon.',
    source: currentSource(root, 41),
  });
  assert.equal(second.status, 'attached');
  assert.equal(second.id, first.id);

  // Restating an open task reuses it instead of creating a duplicate.
  const taskA = await store.create({
    category: 'tasks',
    title: 'Call the bank',
    body: 'Call the bank about the card.',
    source: currentSource(root, 50),
  });
  const taskB = await store.create({
    category: 'tasks',
    title: 'Call the bank',
    body: 'Call the bank about the card.',
    source: currentSource(root, 51),
  });
  assert.equal(taskA.status, 'created');
  assert.equal(taskB.status, 'attached');
  assert.equal(taskB.id, taskA.id);
  // A same-source replay still returns the original task.
  const replay = await store.create({
    category: 'tasks',
    title: 'Call the bank',
    body: 'Call the bank about the card.',
    source: currentSource(root, 50),
  });
  assert.equal(replay.status, 'unchanged');
  assert.equal(replay.id, taskA.id);
  // A same open task with a different schedule asks instead of adding a copy.
  const rescheduled = await store.create({
    category: 'tasks',
    title: 'Call the bank',
    body: 'Call the bank about the card.',
    due: '2027-01-08',
    source: currentSource(root, 52),
  });
  assert.equal(rescheduled.status, 'review');
  assert.equal(rescheduled.candidates[0].id, taskA.id);
  // Once the original is closed, the same text can be a new commitment.
  await store.setStatus(taskA.id, 'done');
  const reopened = await store.create({
    category: 'tasks',
    title: 'Call the bank',
    body: 'Call the bank about the card.',
    source: currentSource(root, 53),
  });
  assert.equal(reopened.status, 'created');
  assert.notEqual(reopened.id, taskA.id);
});

test('local candidate selection bounds hits and ranks relevant notes ahead of low-overlap distractors', async (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const rows = [
    ['Chá', 'Eu prefiro chá verde à tarde.'],
    ['Morning tea', 'I prefer Earl Grey with breakfast.'],
    ['Milk', 'I add oat milk only on weekends.'],
    ['Decaf', 'I switch to decaf after 4 pm.'],
    ['Chá preto', 'Bebo chá preto sem açúcar.'],
    ['Coffee', 'I prefer strong coffee in the morning.'],
    ['Bike', 'My bicycle route follows the river.'],
    ['Compras', 'Comprar leite e pão para o café da manhã.'],
  ];
  const saved = [];
  for (const [index, [title, body]] of rows.entries()) {
    const result = await store.create({
      category: 'facts',
      title,
      body,
      source: `owner:capture-${index}`,
    });
    saved.push(result);
  }
  const coffee = saved[5];
  const bike = saved[6];
  const tea = store.relatedCandidates(
    {
      title: 'Tea',
      body: 'I prefer Earl Grey at breakfast with oat milk.',
      category: 'facts',
    },
    { limit: 4 },
  );
  assert.equal(tea.candidates.length <= 4, true);
  const ids = tea.candidates.map(({ id }) => id);
  assert.ok(ids.includes(saved[1].id));
  assert.ok(ids.includes(saved[2].id));
  assert.ok(!ids.includes(bike.id));
  t.diagnostic(
    `english top-k=${JSON.stringify(tea.candidates.map(({ title, score, matched }) => ({ title, score, matched })))}`,
  );
  const pt = store.relatedCandidates(
    { title: 'Chá', body: 'Prefiro chá preto à tarde.', category: 'facts' },
    { limit: 3 },
  );
  assert.ok(pt.candidates.some(({ id }) => id === saved[4].id));
  assert.ok(!pt.candidates.some(({ id }) => id === bike.id));
  t.diagnostic(
    `portuguese top-k=${JSON.stringify(pt.candidates.map(({ title, score }) => ({ title, score })))}`,
  );
  const mixed = store.relatedCandidates(
    {
      title: 'Tea preference',
      body: 'I prefer chá verde at breakfast.',
      category: 'facts',
    },
    { limit: 5 },
  );
  assert.ok(
    mixed.candidates.some(({ id }) => id === saved[0].id || id === saved[1].id),
  );
  assert.ok(!mixed.candidates.some(({ id }) => id === bike.id));
  const mixedIds = mixed.candidates.map(({ id }) => id);
  const relevantIndex = Math.min(
    mixedIds.indexOf(saved[0].id),
    mixedIds.indexOf(saved[1].id),
  );
  const coffeeIndex = mixedIds.indexOf(coffee.id);
  assert.ok(relevantIndex >= 0);
  assert.ok(coffeeIndex === -1 || relevantIndex < coffeeIndex);
  t.diagnostic(
    `mixed top-k=${JSON.stringify(mixed.candidates.map(({ title, score }) => ({ title, score })))}`,
  );
  // Similarity is advisory: rankRelated is a pure selector, not a write.
  const before = store.list('facts').length;
  const pure = rankRelated({ title: 'Tea', body: 'I prefer Earl Grey.' }, [
    {
      id: saved[1].id,
      category: 'facts',
      title: 'Morning tea',
      body: 'I prefer Earl Grey at breakfast.',
      revision: saved[1].revision,
    },
  ]);
  assert.equal(pure.candidates.length, 1);
  assert.equal(store.list('facts').length, before);
});

test('claim evidence keeps source revisions and legacy provenance round-trip safe', async (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const legacy = await store.create({
    category: 'facts',
    title: 'Legacy note',
    body: 'I prefer jasmine tea.',
    source: 'owner:legacy',
  });
  assert.equal(store.show(legacy.id).claims, undefined);
  const facts = await fiveTea(store, root);
  const merged = await store.consolidate({
    participants: facts.map(({ id, revision }) => ({ id, revision })),
    survivor: facts[0].id,
    title: 'Tea preferences',
    relations: relationsFor(store, facts),
    claims: [
      {
        record: facts[0].id,
        revision: facts[0].revision,
        text: 'I prefer Earl Grey at breakfast.',
      },
      {
        record: facts[1].id,
        revision: facts[1].revision,
        text: 'I have breakfast every morning.',
      },
      {
        record: facts[2].id,
        revision: facts[2].revision,
        text: 'I take my tea without sugar.',
      },
      {
        record: facts[3].id,
        revision: facts[3].revision,
        text: 'I add oat milk only on weekends.',
      },
      {
        record: facts[4].id,
        revision: facts[4].revision,
        text: 'I switch to decaf after 4 pm.',
      },
    ],
  });
  assert.equal(merged.status, 'corrected');
  const shown = store.show(facts[0].id);
  assert.equal(shown.claims.length, 5);
  assert.ok(
    shown.claims.every((claim) => /^[a-f0-9]{64}$/u.test(claim.revision)),
  );
  const evidence = store.claimEvidence(facts[0].id);
  assert.equal(evidence.consistent, true);
  assert.ok(
    evidence.claims.every((claim) =>
      ['archived', 'version'].includes(claim.sourceState),
    ),
  );
  assert.ok(evidence.claims.some((claim) => claim.sourceMatches === true));
  // Archived originals keep a backlink; survivor keeps journal and archived links.
  const survivorRaw = readFileSync(
    join(
      new Workspace(root, 'alpha').identityRoot,
      'memory',
      'facts',
      `${facts[0].title.toLowerCase().replace(/[^a-z0-9]+/gu, '-')}-${facts[0].id}.md`,
    ),
    'utf8',
  );
  assert.match(survivorRaw, /journal:|\[\[\d{4}-\d{2}-\d{2}\]\]/);
  assert.match(survivorRaw, /related:/);
  // Ambiguous hand edit: claims stop matching body, and consolidation refuses.
  const dir = join(
    new Workspace(root, 'alpha').identityRoot,
    'memory',
    'facts',
  );
  const file = readdirSync(dir).find((name) => name.includes(facts[0].id));
  const original = readFileSync(join(dir, file), 'utf8');
  const bodyStart = original.lastIndexOf('---\n') + 4;
  writeFileSync(
    join(dir, file),
    original.slice(0, bodyStart) +
      original.slice(bodyStart).replace('without sugar', 'with honey'),
  );
  const edited = store.show(facts[0].id);
  assert.equal(store.claimEvidence(edited.id).consistent, false);
  const staleClaim = edited.claims.find((claim) =>
    claim.text.includes('without sugar'),
  );
  await assert.rejects(
    store.correctClaim(
      edited.id,
      edited.revision,
      staleClaim.id,
      'I take my tea without sugar or honey.',
    ),
    /hand-edited|claim not found/,
  );
  // Restore the hand edit, then round-trip editing keeps ID and filename.
  writeFileSync(join(dir, file), original);
  const clean = store.show(facts[0].id);
  await store.correctClaim(
    clean.id,
    clean.revision,
    clean.claims.find((claim) => claim.text.includes('without sugar')).id,
    'I take my tea without sugar or honey.',
  );
  assert.equal(store.show(clean.id).id, facts[0].id);
  assert.equal(
    readdirSync(dir).filter((name) => name.includes(facts[0].id)).length,
    1,
  );
  // Index rebuild excludes archived duplicates, archive validation accepts claims.
  store.rebuildIndex();
  const index = readFileSync(
    join(new Workspace(root, 'alpha').identityRoot, 'Index.md'),
    'utf8',
  );
  for (const fact of facts.slice(1))
    assert.ok(
      !index.includes(fact.id),
      `archived duplicate in index: ${fact.id}`,
    );
  assert.ok(index.includes(facts[0].id));
  const memoryRoot = join(new Workspace(root, 'alpha').identityRoot, 'memory');
  const files = new Map();
  const walk = (path, prefix) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const name = entry.name;
      const full = join(path, name);
      if (entry.isDirectory()) walk(full, prefix ? `${prefix}/${name}` : name);
      else if (name.endsWith('.md'))
        files.set(prefix ? `${prefix}/${name}` : name, readFileSync(full));
    }
  };
  for (const entry of readdirSync(memoryRoot, { withFileTypes: true })) {
    const path = join(memoryRoot, entry.name);
    if (entry.isDirectory()) walk(path, entry.name);
    else if (entry.name.endsWith('.md'))
      files.set(entry.name, readFileSync(path));
  }
  assert.doesNotThrow(() => validateMemory(files));
  // Full native backup/restore retains claim metadata, revisions and archives.
  const { createBackup, restoreBackup } = await import('../dist/backup.js');
  const backupDir = join(
    mkdtempSync(join(tmpdir(), 'hc-capture-backup-')),
    'copy',
  );
  mkdirSync(backupDir);
  t.after(() =>
    rmSync(join(backupDir, '..'), { recursive: true, force: true }),
  );
  createBackup(new Workspace(root, 'alpha'), backupDir);
  const restoredRoot = mkdtempSync(join(tmpdir(), 'hc-capture-restore-'));
  t.after(() => rmSync(restoredRoot, { recursive: true, force: true }));
  const restored = await restoreBackup(restoredRoot, backupDir, 'alpha');
  assert.equal(restored.verified, true);
  const restoredStore = new MemoryStore(new Workspace(restoredRoot, 'alpha'));
  assert.equal(restoredStore.show(clean.id).claims.length, 5);
  assert.equal(restoredStore.claimEvidence(clean.id).consistent, true);
  assert.equal(restoredStore.list('facts').length, store.list('facts').length);
});

test('group merge is reversible, interruption-safe, idempotent and restores the whole group', async (t) => {
  const root = fixture(t);
  const steps = [];
  const store = new MemoryStore(new Workspace(root, 'alpha'), async (step) => {
    steps.push(step);
  });
  const facts = await fiveTea(store, root);
  const input = {
    participants: facts.map(({ id, revision }) => ({ id, revision })),
    survivor: facts[0].id,
    title: 'Tea',
  };
  const relations = relationsFor(store, facts);
  // Crash after the replacement write but before archiving absorbed originals.
  const killing = new MemoryStore(
    new Workspace(root, 'alpha'),
    async (step) => {
      steps.push(step);
      if (step === 'merge-write') throw new Refusal('simulated interruption');
    },
  );
  await assert.rejects(
    killing.consolidate({
      participants: input.participants,
      survivor: input.survivor,
      title: 'Tea',
      relations,
      key: '1'.repeat(64),
    }),
    /simulated interruption/,
  );
  // Readers see the merged survivor only: no duplicate active recall, no hidden facts.
  const afterCrash = new MemoryStore(new Workspace(root, 'alpha'));
  const visible = afterCrash.list('facts');
  assert.equal(
    visible.filter(({ id }) => facts.some((fact) => fact.id === id)).length,
    1,
  );
  assert.ok(visible.some(({ id }) => id === facts[0].id));
  assert.match(afterCrash.show(facts[0].id).body, /Earl Grey/);
  assert.match(afterCrash.show(facts[0].id).body, /decaf after 4 pm/);
  for (const fact of facts.slice(1))
    assert.ok(!visible.some(({ id }) => id === fact.id));
  // Retry with the same key resumes without duplicating or requiring another write.
  const resumed = await afterCrash.consolidate({
    participants: input.participants,
    survivor: input.survivor,
    title: 'Tea',
    relations,
    key: '1'.repeat(64),
  });
  assert.equal(resumed.status, 'corrected');
  assert.equal(resumed.merge, '1'.repeat(64));
  assert.equal(
    afterCrash
      .list('facts')
      .filter(({ id }) => facts.some((fact) => fact.id === id)).length,
    1,
  );
  assert.ok(afterCrash.list('facts').some(({ id }) => id === facts[0].id));
  // Idempotent repeat leaves bytes unchanged.
  const revision = afterCrash.show(facts[0].id).revision;
  const repeat = await afterCrash.consolidate({
    participants: input.participants,
    survivor: input.survivor,
    title: 'Tea',
    relations,
    key: '1'.repeat(64),
  });
  assert.equal(repeat.status, 'unchanged');
  assert.equal(afterCrash.show(facts[0].id).revision, revision);

  // Stale edits refuse before writing.
  const extra = await afterCrash.create({
    category: 'facts',
    title: 'Green tea',
    body: 'I drink green tea in the afternoon.',
    source: currentSource(root, 70),
  });
  await assert.rejects(
    afterCrash.consolidate({
      participants: [
        { id: facts[0].id, revision: '0'.repeat(64) },
        { id: extra.id, revision: extra.revision },
      ],
      survivor: facts[0].id,
    }),
    /stale revision/,
  );
  // Undo restores every absorbed original and the survivor before state.
  const undone = await afterCrash.undoMerge(resumed.merge);
  assert.equal(undone.status, 'corrected');
  assert.equal(
    afterCrash.list('facts').filter(({ id }) => facts.some((f) => f.id === id))
      .length,
    5,
  );
  for (const fact of facts)
    assert.equal(afterCrash.show(fact.id).body, fact.body);
  // Restart sees the same restored state.
  const reopened = new MemoryStore(new Workspace(root, 'alpha'));
  assert.equal(
    reopened.list('facts').filter(({ id }) => facts.some((f) => f.id === id))
      .length,
    5,
  );
  assert.equal(reopened.show(facts[0].id).body, facts[0].body);
  t.diagnostic(`boundary steps=${JSON.stringify([...new Set(steps)])}`);
});

test('interruption at every merge step keeps one consistent view and resumes', async (t) => {
  const steps = [
    'merge-snapshot',
    'merge-intent',
    'merge-write',
    'merge-archive',
    'merge-remove',
    'merge-verify',
  ];
  const phrases = [
    'Earl Grey',
    'breakfast every morning',
    'without sugar',
    'oat milk only on weekends',
    'decaf after 4 pm',
  ];
  for (const [index, target] of steps.entries()) {
    const root = fixture(t);
    const base = new MemoryStore(new Workspace(root, 'alpha'));
    const facts = await fiveTea(base, root);
    const relations = relationsFor(base, facts);
    const key = String(index + 1).repeat(64);
    let thrown = false;
    const killing = new MemoryStore(
      new Workspace(root, 'alpha'),
      async (step) => {
        if (step === target) {
          thrown = true;
          throw new Refusal(`interrupted at ${target}`);
        }
      },
    );
    await assert.rejects(
      killing.consolidate({
        participants: facts.map(({ id, revision }) => ({ id, revision })),
        survivor: facts[0].id,
        title: 'Tea',
        relations,
        key,
      }),
      new RegExp(`interrupted at ${target}`),
    );
    assert.equal(thrown, true, target);
    const reader = new MemoryStore(new Workspace(root, 'alpha'));
    const visible = reader
      .list('facts')
      .filter(({ id }) => facts.some((fact) => fact.id === id));
    assert.ok(
      visible.length === 5 || visible.length === 1,
      `${target}:${visible.length}`,
    );
    const bodies = visible.map(({ id }) => reader.show(id).body).join(' ');
    for (const phrase of phrases)
      assert.match(bodies, new RegExp(phrase, 'i'), `${target}:${phrase}`);
    if (visible.length === 1) {
      assert.equal(
        reader
          .recall('oat milk weekends')
          .filter(({ id }) => facts.slice(1).some((fact) => fact.id === id))
          .length,
        0,
      );
    }
    const resumed = await new MemoryStore(
      new Workspace(root, 'alpha'),
    ).consolidate({
      participants: facts.map(({ id, revision }) => ({ id, revision })),
      survivor: facts[0].id,
      title: 'Tea',
      relations,
      key,
    });
    assert.equal(resumed.status, 'corrected', target);
    const final = new MemoryStore(new Workspace(root, 'alpha'));
    assert.equal(
      final
        .list('facts')
        .filter(({ id }) => facts.some((fact) => fact.id === id)).length,
      1,
      target,
    );
    for (const phrase of phrases)
      assert.match(final.show(facts[0].id).body, new RegExp(phrase, 'i'));
  }
});

test('an archive write failure preserves originals and the consistent merged view', async (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const facts = await fiveTea(store, root);
  const key = 'f'.repeat(64);
  const ws = new Workspace(root, 'alpha');
  const failing = new MemoryStore(ws, async (step) => {
    if (step !== 'merge-intent') return;
    const manifest = JSON.parse(
      readFileSync(
        join(ws.state, 'memory', 'merges', 'pending', `${sha(key)}.json`),
        'utf8',
      ),
    );
    const row = manifest.absorbed[0];
    const target = join(ws.root, row.archive);
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, 'synthetic archive write failure');
  });
  await assert.rejects(
    failing.consolidate({
      participants: facts.map(({ id, revision }) => ({ id, revision })),
      survivor: facts[0].id,
      title: 'Tea',
      relations: relationsFor(store, facts),
      key,
    }),
    /archive changed|unresolved memory merge/,
  );
  // Originals remain on disk and the reader sees only the complete merged note.
  const factsDir = join(ws.identityRoot, 'memory', 'facts');
  for (const fact of facts)
    assert.ok(
      readdirSync(factsDir).some((name) => name.includes(fact.id)),
      `original removed before archive succeeded: ${fact.id}`,
    );
  const reader = new MemoryStore(new Workspace(root, 'alpha'));
  const visible = reader
    .list('facts')
    .filter(({ id }) => facts.some((fact) => fact.id === id));
  assert.equal(visible.length, 1);
  assert.match(reader.show(facts[0].id).body, /decaf after 4 pm/);
  // Clear the failed archive path and recover from the durable manifest.
  const manifest = JSON.parse(
    readFileSync(
      join(ws.state, 'memory', 'merges', 'pending', `${sha(key)}.json`),
      'utf8',
    ),
  );
  rmSync(join(ws.root, manifest.absorbed[0].archive));
  assert.equal(await reader.recoverMerges(), 1);
  const recovered = new MemoryStore(new Workspace(root, 'alpha'));
  assert.equal(
    recovered
      .list('facts')
      .filter(({ id }) => facts.some((fact) => fact.id === id)).length,
    1,
  );
  assert.match(recovered.show(facts[0].id).body, /oat milk only on weekends/);
});

test('forgetting a source after two consolidations removes its contribution and undo does not resurrect it', async (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const facts = await fiveTea(store, root);
  // First consolidation: 5 → one note.
  const first = await store.consolidate({
    participants: facts.map(({ id, revision }) => ({ id, revision })),
    survivor: facts[0].id,
    title: 'Tea preferences',
    relations: relationsFor(store, facts),
  });
  assert.equal(first.status, 'corrected');
  // Second consolidation: merge the survivor with a sixth detail.
  const sixth = await store.create({
    category: 'facts',
    title: 'Evening tea',
    body: 'I switch to herbal tea after 9 pm.',
    source: currentSource(root, 80),
  });
  const survivor = store.show(facts[0].id);
  const second = await store.consolidate({
    participants: [
      { id: survivor.id, revision: survivor.revision },
      { id: sixth.id, revision: sixth.revision },
    ],
    survivor: survivor.id,
    title: 'Tea routine',
    relations: relationsFor(store, [survivor, sixth]),
  });
  assert.equal(second.status, 'corrected');
  const beforeForget = store.show(second.id).body;
  assert.match(beforeForget, /oat milk only on weekends/);
  // Forget an absorbed source from the first consolidation after both merges.
  const forgotten = await store.forget(facts[3].id);
  assert.equal(forgotten.status, 'forgotten');
  const after = store.show(second.id);
  assert.doesNotMatch(after.body, /oat milk/);
  assert.match(after.body, /Earl Grey/);
  assert.match(after.body, /decaf after 4 pm/);
  assert.match(after.body, /herbal tea/);
  assert.equal(
    store
      .recall('oat milk weekend', undefined, 5, undefined)
      .some((row) => /oat milk/.test(row.excerpt)),
    false,
  );
  assert.ok(
    !store
      .claimEvidence(second.id)
      .claims.some((claim) => claim.record === facts[3].id),
  );
  // Rebuild index and profile projection cannot resurrect the forgotten claim.
  store.rebuildIndex();
  const index = readFileSync(
    join(new Workspace(root, 'alpha').identityRoot, 'Index.md'),
    'utf8',
  );
  assert.ok(!index.includes(facts[3].id));
  // Undo must not resurrect the forgotten source.
  const undo = await store.undoMerge(second.merge);
  assert.equal(undo.status, 'corrected');
  const reverted = store.show(second.id);
  assert.doesNotMatch(reverted.body, /oat milk/);
  assert.match(reverted.body, /Earl Grey/);
  assert.ok(!store.list('facts').some(({ id }) => id === facts[3].id));
  assert.ok(store.list('facts').some(({ id }) => id === sixth.id));
  // Explicit restore brings the forgotten source back; restart retains it.
  const restored = await store.restore(facts[3].id);
  assert.equal(restored.status, 'restored');
  const reopened = new MemoryStore(new Workspace(root, 'alpha'));
  assert.match(reopened.show(facts[3].id).body, /oat milk only on weekends/);
  // Hand-edited ambiguous derivation is withheld rather than partially rewritten.
  const again = await reopened.create({
    category: 'facts',
    title: 'Nested base',
    body: 'I prefer loose leaf tea.',
    source: currentSource(root, 90),
  });
  const again2 = await reopened.create({
    category: 'facts',
    title: 'Nested detail',
    body: 'I use a glass teapot.',
    source: currentSource(root, 91),
  });
  const nested = await reopened.consolidate({
    participants: [
      { id: again.id, revision: again.revision },
      { id: again2.id, revision: again2.revision },
    ],
    survivor: again.id,
    relations: relationsFor(reopened, [again, again2]),
  });
  const note = reopened.show(nested.id);
  const noteFile = join(
    new Workspace(root, 'alpha').identityRoot,
    'memory',
    'facts',
    readdirSync(
      join(new Workspace(root, 'alpha').identityRoot, 'memory', 'facts'),
    ).find((name) => name.includes(nested.id)),
  );
  const nestedRaw = readFileSync(noteFile, 'utf8');
  const nestedBody = nestedRaw.lastIndexOf('---\n') + 4;
  writeFileSync(
    noteFile,
    nestedRaw.slice(0, nestedBody) +
      nestedRaw
        .slice(nestedBody)
        .replace('I prefer loose leaf tea.', 'I prefer hand-edited prose.'),
  );
  const changed = reopened.show(note.id);
  assert.equal(reopened.claimEvidence(changed.id).consistent, false);
  await reopened.forget(again2.id);
  assert.ok(!reopened.list('facts').some(({ id }) => id === changed.id));
  await assert.rejects(
    reopened.restore(changed.id),
    /depends on a forgotten source/,
  );
});

test('equivalence and contradictions route ambiguity to review once', async (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  // Explicit correction applies immediately and keeps supersession history.
  const berlin = await store.create({
    category: 'facts',
    title: 'Residence',
    body: 'I live in Berlin.',
    source: 'owner:residence',
  });
  const lisbon = await store.correct(
    berlin.id,
    berlin.revision,
    'I live in Lisbon.',
  );
  assert.equal(lisbon.status, 'corrected');
  assert.equal(store.show(berlin.id).body, 'I live in Lisbon.');
  await store.undo(berlin.id);
  assert.equal(store.show(berlin.id).body, 'I live in Berlin.');
  await store.correct(
    berlin.id,
    store.show(berlin.id).revision,
    'I live in Lisbon.',
  );
  // Two records with ambiguous overlapping claims go to review once, never overwrite.
  const one = await store.create({
    category: 'facts',
    title: 'Morning drink',
    body: 'I prefer coffee at breakfast.',
    source: 'owner:one',
  });
  const two = await store.create({
    category: 'facts',
    title: 'Breakfast drink',
    body: 'I prefer tea at breakfast.',
    source: 'owner:two',
  });
  const review = await store.consolidate({
    participants: [
      { id: one.id, revision: one.revision },
      { id: two.id, revision: two.revision },
    ],
    survivor: one.id,
    relations: relationsFor(store, [one, two], 'ambiguous'),
  });
  assert.equal(review.status, 'review');
  const again = await store.consolidate({
    participants: [
      { id: one.id, revision: one.revision },
      { id: two.id, revision: two.revision },
    ],
    survivor: one.id,
    relations: relationsFor(store, [one, two], 'ambiguous'),
  });
  assert.equal(again.status, 'review');
  const { memoryReviews } = await import('../dist/background.js');
  const queue = memoryReviews(store);
  assert.equal(queue.length, 1);
  assert.equal(store.show(one.id).body, 'I prefer coffee at breakfast.');
  assert.equal(store.show(two.id).body, 'I prefer tea at breakfast.');
  // Replace/dismiss/keep-both review state survives restart.
  const reopened = new MemoryStore(new Workspace(root, 'alpha'));
  assert.equal(memoryReviews(reopened).length, 1);
});

test('tea acceptance story consolidates into one editable recallable note with evidence', async (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const facts = await fiveTea(store, root);
  // Add distractors that must not merge into the tea note.
  const distractors = [
    ['Friend tea', 'My friend prefers Earl Grey at breakfast.'],
    ['Café order', 'Yesterday I had a cappuccino at a café.'],
    ['Shopping', 'Buy oat milk and coffee for the weekend.'],
  ];
  for (const [index, [title, body]] of distractors.entries()) {
    await store.create({
      category: 'facts',
      title,
      body,
      source: currentSource(root, 100 + index),
    });
  }
  const result = await store.consolidate({
    participants: facts.map(({ id, revision }) => ({ id, revision })),
    survivor: facts[0].id,
    title: 'Tea preferences',
    relations: relationsFor(store, facts),
    claims: [
      {
        record: facts[0].id,
        revision: facts[0].revision,
        text: 'I prefer Earl Grey at breakfast.',
      },
      {
        record: facts[1].id,
        revision: facts[1].revision,
        text: 'I have breakfast every morning.',
      },
      {
        record: facts[2].id,
        revision: facts[2].revision,
        text: 'I take my tea without sugar.',
      },
      {
        record: facts[3].id,
        revision: facts[3].revision,
        text: 'I add oat milk only on weekends.',
      },
      {
        record: facts[4].id,
        revision: facts[4].revision,
        text: 'I switch to decaf after 4 pm.',
      },
    ],
  });
  assert.equal(result.status, 'corrected');
  const note = store.show(facts[0].id);
  assert.equal(
    store.list('facts').filter(({ id }) => facts.some((f) => f.id === id))
      .length,
    1,
  );
  for (const phrase of [
    'Earl Grey',
    'breakfast',
    'without sugar',
    'weekends',
    'decaf after 4',
  ])
    assert.match(note.body, new RegExp(phrase, 'i'));
  // Unsupported paraphrase rewrites are rejected.
  const unsupported = store.consolidate({
    participants: [
      { id: note.id, revision: note.revision },
      {
        id: store.list('facts').find(({ title }) => title === 'Shopping').id,
        revision: store.list('facts').find(({ title }) => title === 'Shopping')
          .revision,
      },
    ],
    survivor: note.id,
    claims: [
      { record: note.id, revision: note.revision, text: 'I only drink tea.' },
    ],
  });
  await assert.rejects(unsupported, /verbatim|preserve/);
  // Recall both natural questions and expose limits in excerpts and prompt context.
  const weekend = store.recall('What do I put in my tea on weekends?');
  assert.equal(weekend[0].id, note.id);
  assert.match(weekend[0].excerpt, /weekends/);
  const followup = store.recall('What about after four?', undefined, 10, {
    previous: 'What do I put in my tea on weekends?',
  });
  assert.equal(followup[0].id, note.id);
  assert.match(followup[0].excerpt, /decaf after 4 pm/);
  const { promptContext } = await import('../dist/overview.js');
  const prompt = promptContext(
    store,
    () => Date.now(),
    'What do I put in my tea on weekends?',
  );
  assert.match(prompt, /Tea preferences/);
  assert.match(prompt, /without sugar/);
  assert.match(prompt, /weekends/);
  assert.match(prompt, /decaf after 4 pm/);
  assert.doesNotMatch(note.body, /cappuccino|My friend prefers/);
  assert.doesNotMatch(prompt, /cappuccino/);
  // Sixth detail updates the note without a duplicate.
  const sixth = await store.create({
    category: 'facts',
    title: 'Evening tea',
    body: 'I switch to herbal tea after 9 pm.',
    source: currentSource(root, 110),
  });
  const repeatInput = {
    participants: [
      { id: note.id, revision: note.revision },
      { id: sixth.id, revision: sixth.revision },
    ],
    survivor: note.id,
    title: 'Tea preferences',
    relations: relationsFor(store, [note, sixth]),
  };
  const updated = await store.consolidate(repeatInput);
  assert.equal(updated.status, 'corrected');
  assert.equal(
    store.list('facts').filter(({ id }) => id === note.id).length,
    1,
  );
  assert.match(store.show(note.id).body, /herbal tea after 9 pm/);
  assert.match(store.show(note.id).body, /Earl Grey/);
  const repeat = await store.consolidate(repeatInput);
  assert.equal(repeat.status, 'unchanged');
  assert.equal(store.show(note.id).revision, updated.revision);
  // Changing one preference preserves the others and keeps claim evidence.
  const current = store.show(note.id);
  const sugar = current.claims.find((claim) =>
    claim.text.includes('without sugar'),
  );
  const changed = await store.correctClaim(
    note.id,
    current.revision,
    sugar.id,
    'I take my tea without sugar or honey.',
  );
  assert.equal(changed.status, 'corrected');
  const edited = store.show(note.id);
  assert.match(edited.body, /without sugar or honey/);
  assert.match(edited.body, /Earl Grey/);
  assert.match(edited.body, /weekends/);
  assert.match(edited.body, /decaf after 4 pm/);
  // Restart and repeat recall/correction.
  const reopened = new MemoryStore(new Workspace(root, 'alpha'));
  assert.equal(reopened.recall('tea weekends')[0].id, note.id);
  assert.match(reopened.show(note.id).body, /without sugar or honey/);
});

for (const nested of [false, true]) {
  test(`undo cannot restore forgotten claims in a ${nested ? 'nested absorbed note' : 'regular snapshot'}`, async (t) => {
    const root = fixture(t);
    const open = () =>
      new MemoryStore(
        new Workspace(root, 'alpha'),
        undefined,
        undefined,
        () => new Date('2026-03-01T12:00:00Z'),
      );
    const store = open();
    const [tea, , sugar, milk] = await fiveTea(store, root);
    await store.consolidate({
      participants: [tea, milk],
      survivor: tea.id,
      relations: relationsFor(store, [tea, milk]),
    });
    const outer =
      nested &&
      (await store.consolidate({
        participants: [sugar, store.show(tea.id)],
        survivor: sugar.id,
        relations: relationsFor(store, [sugar, store.show(tea.id)]),
      }));
    await store.forget(milk.id);
    const reopened = open();
    if (outer) await reopened.undoMerge(outer.merge);
    else await reopened.undo(tea.id);
    const restored = open().show(tea.id);
    assert.doesNotMatch(restored.body, /oat milk/);
    assert.match(restored.body, /Earl Grey/);
    assert.ok(!restored.claims.some((claim) => claim.record === milk.id));
    assert.ok(!open().provenance(tea.id).includes(currentSource(root, 4)));
    await reopened.restore(milk.id);
    assert.equal(open().show(milk.id).body, milk.body);
  });
}

for (const [label, left, right, expected] of [
  [
    'signed numbers',
    'I keep the freezer at -18°C.',
    'I keep the freezer at 18°C.',
    'review',
  ],
  [
    'different people',
    'I live in Berlin.',
    'My friend lives in Berlin.',
    'separate',
  ],
  [
    'reordered roles',
    'I pay Alice before Bob.',
    'I pay Bob before Alice.',
    'review',
  ],
  [
    'reordered frequency',
    'I buy coffee every morning.',
    'Every morning I buy coffee.',
    'compatible',
  ],
  [
    'accented wording',
    'I prefer café au lait.',
    'I prefer cafe au lait.',
    'compatible',
  ],
  ['punctuation', 'I prefer tea.', 'I prefer tea!', 'compatible'],
  ['time', 'I drink tea at 4 pm.', 'I drink tea at 16:00.', 'compatible'],
  [
    'conditions',
    'I take tea without sugar.',
    'I take tea with sugar.',
    'compatible',
  ],
]) {
  test(`consolidation protects evidence for ${label}`, async (t) => {
    const root = fixture(t);
    const store = new MemoryStore(
      new Workspace(root, 'alpha'),
      undefined,
      undefined,
      () => new Date('2026-03-01T12:00:00Z'),
    );
    const participants = [];
    for (const [index, body] of [left, right].entries()) {
      const row = await store.create({
        category: 'facts',
        title: 'Observation ' + index,
        body,
        source: currentSource(root, index + 1),
      });
      participants.push(store.show(row.id));
    }
    const survivor = participants[0].id;
    const pending = store.consolidate({
      participants,
      survivor,
      relations: relationsFor(
        store,
        participants,
        expected === 'separate'
          ? 'different-subject'
          : expected === 'review'
            ? 'ambiguous'
            : 'compatible',
      ),
    });
    if (expected === 'compatible') {
      const result = await pending;
      assert.equal(result.status, 'corrected');
      const note = store.show(survivor);
      assert.equal(note.claims.length, 2);
      assert.deepEqual(
        note.claims.map((claim) => claim.text).sort(),
        [left, right].sort(),
      );
      assert.deepEqual(
        note.claims.find((claim) => claim.text === left)?.sources,
        [currentSource(root, 1)],
      );
      assert.deepEqual(
        note.claims.find((claim) => claim.text === right)?.sources,
        [currentSource(root, 2)],
      );
      assert.match(
        note.body,
        new RegExp(left.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      );
      assert.match(
        note.body,
        new RegExp(right.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      );
      const undone = await store.undoMerge(result.merge);
      assert.equal(undone.status, 'corrected');
    } else if (expected === 'separate') {
      await assert.rejects(pending, /different subjects/);
    } else {
      assert.equal((await pending).status, 'review');
    }
    for (const row of participants)
      assert.equal(store.show(row.id).revision, row.revision);
  });
}

test('consolidation requires complete structured claim relation evidence', async (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const make = async (title, body) =>
    store.show(
      (
        await store.create({
          category: 'facts',
          title,
          body,
          source: `owner:${title}`,
        })
      ).id,
    );
  const a = await make('Drink A', 'I prefer coffee.');
  const b = await make('Drink B', 'I prefer tea.');
  const c = await make('Friend', 'My friend prefers tea.');
  const d = await make('Place A', 'I live in Berlin.');
  const e = await make('Place B', 'I live in Lisbon.');
  const participants = (rows) =>
    rows.map((row) => ({ id: row.id, revision: row.revision }));
  const pairRelation = (left, right, relation = 'compatible') => ({
    left,
    right,
    relation,
  });
  // Missing proof cannot authorize a merge.
  await assert.rejects(
    store.consolidate({
      participants: participants([a, b]),
      survivor: a.id,
    }),
    /relation evidence/,
  );
  // Foreign, forged and stale claim references are refused.
  const aRef = claimRefsOf(store, a)[0];
  const bRef = claimRefsOf(store, b)[0];
  await assert.rejects(
    store.consolidate({
      participants: participants([a, b]),
      survivor: a.id,
      relations: [pairRelation({ ...aRef, id: 'f'.repeat(16) }, bRef)],
    }),
    /selected current claims/,
  );
  await assert.rejects(
    store.consolidate({
      participants: participants([a, b]),
      survivor: a.id,
      relations: [pairRelation({ ...aRef, text: 'I prefer juice.' }, bRef)],
    }),
    /selected current claims/,
  );
  await assert.rejects(
    store.consolidate({
      participants: participants([a, b]),
      survivor: a.id,
      relations: [pairRelation({ ...aRef, revision: '0'.repeat(64) }, bRef)],
    }),
    /selected current claims/,
  );
  await assert.rejects(
    store.consolidate({
      participants: participants([a, b]),
      survivor: a.id,
      relations: [
        pairRelation(aRef, bRef, 'compatible'),
        pairRelation(bRef, aRef, 'contradiction'),
      ],
    }),
    /duplicate or conflicting/,
  );
  await assert.rejects(
    store.consolidate({
      participants: participants([a, b]),
      survivor: a.id,
      relations: [pairRelation(aRef, bRef, 'not-a-relation')],
    }),
    /invalid claim relation|invalid consolidation relation/,
  );
  // Three distinct claims need every unordered pair.
  const a3 = claimRefsOf(store, a)[0];
  const b3 = claimRefsOf(store, b)[0];
  const c3 = claimRefsOf(store, c)[0];
  await assert.rejects(
    store.consolidate({
      participants: participants([a, b, c]),
      survivor: a.id,
      relations: [pairRelation(a3, b3)],
    }),
    /every distinct claim pair/,
  );
  // Different subjects refuse and leave records untouched.
  await assert.rejects(
    store.consolidate({
      participants: participants([a, c]),
      survivor: a.id,
      relations: [pairRelation(aRef, c3, 'different-subject')],
    }),
    /different subjects/,
  );
  assert.equal(store.show(a.id).revision, a.revision);
  assert.equal(store.show(c.id).revision, c.revision);

  // Contradiction routes to the existing review queue once.
  const contradiction = await store.consolidate({
    participants: participants([d, e]),
    survivor: d.id,
    relations: [
      pairRelation(
        claimRefsOf(store, d)[0],
        claimRefsOf(store, e)[0],
        'contradiction',
      ),
    ],
  });
  assert.equal(contradiction.status, 'review');
  const contradictionAgain = await store.consolidate({
    participants: participants([d, e]),
    survivor: d.id,
    relations: [
      pairRelation(
        claimRefsOf(store, d)[0],
        claimRefsOf(store, e)[0],
        'contradiction',
      ),
    ],
  });
  assert.equal(contradictionAgain.status, 'review');
  const { memoryReviews } = await import('../dist/background.js');
  assert.equal(memoryReviews(store).length, 1);
  assert.equal(store.show(d.id).body, 'I live in Berlin.');
  assert.equal(store.show(e.id).body, 'I live in Lisbon.');

  // Reversed pair order and relation order normalize to one replay key.
  const f = await make('Tea F', 'I prefer green tea.');
  const g = await make('Tea G', 'I take tea without sugar.');
  const forward = [
    pairRelation(
      claimRefsOf(store, f)[0],
      claimRefsOf(store, g)[0],
      'compatible',
    ),
  ];
  const reversed = [
    {
      left: forward[0].right,
      right: forward[0].left,
      relation: 'compatible',
    },
  ];
  const merged = await store.consolidate({
    participants: participants([f, g]),
    survivor: f.id,
    title: 'Tea merged',
    relations: reversed,
  });
  assert.equal(merged.status, 'corrected');
  const note = store.show(f.id);
  assert.match(note.body, /green tea/);
  assert.match(note.body, /without sugar/);
  assert.equal(note.claims.length, 2);
  const repeat = await store.consolidate({
    participants: participants([f, g]),
    survivor: f.id,
    title: 'Tea merged',
    relations: forward,
  });
  assert.equal(repeat.status, 'unchanged');
  assert.equal(repeat.merge, merged.merge);
  assert.equal(store.show(f.id).revision, note.revision);
  await store.undoMerge(merged.merge);
  assert.equal(store.show(f.id).body, f.body);
  assert.equal(store.show(g.id).body, g.body);
});
