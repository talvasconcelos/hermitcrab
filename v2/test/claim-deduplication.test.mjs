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
import { MemoryStore, fingerprint } from '../dist/memory/store.js';
import * as notes from '../dist/memory/notes.js';
import {
  canonicalClaim,
  claimIdOf,
  dedupeClaims,
  dedupeClaimsDetailed,
} from '../dist/memory/notes.js';
import { Workspace } from '../dist/workspace.js';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-claim-deduplication-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('./fixture', import.meta.url), root, { recursive: true });
  const path = join(root, 'workspace.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  delete config.identities.alpha.background;
  writeFileSync(path, JSON.stringify(config));
  const ws = new Workspace(root, 'alpha');
  mkdirSync(ws.identityRoot, { recursive: true });
  writeFileSync(join(ws.identityRoot, 'USER.md'), '# Local profile\n');
  writeFileSync(join(ws.identityRoot, 'IDENTITY.md'), 'Name: Helper\n');
  return { root, store: new MemoryStore(ws) };
}

function currentSource(root, n) {
  const id = JSON.parse(readFileSync(join(root, 'workspace.json'), 'utf8')).id;
  return `pi:${id}:alpha:1:${n}`;
}

const claim = (id, text, source) => ({
  id,
  text,
  record: '00000000-0000-4000-8000-000000000001',
  revision: 'b'.repeat(64),
  sources: [source],
});

const claimRef = (unit) => ({
  id: unit.id,
  record: unit.record,
  revision: unit.revision,
  text: unit.text,
});

test('dedupe keeps exact canonical evidence only and preserves distinct statements', () => {
  assert.equal(canonicalClaim('  Café\n au   lait  '), 'Café au lait');
  assert.equal(
    claimIdOf(
      '00000000-0000-4000-8000-000000000001',
      'a'.repeat(64),
      0,
      'I prefer tea.',
    ),
    '7fd71378151334d2',
  );
  const duplicate = dedupeClaimsDetailed([
    claim('aaaaaaaaaaaaaaaa', 'I prefer tea.', 'owner:first'),
    claim('bbbbbbbbbbbbbbbb', '  I prefer   tea.  ', 'owner:second'),
  ]);
  assert.equal(duplicate.combined.length, 1);
  assert.equal(duplicate.combined[0].text, 'I prefer tea.');
  assert.deepEqual(duplicate.combined[0].sources, [
    'owner:first',
    'owner:second',
  ]);
  assert.equal(
    duplicate.byOriginalId.get('bbbbbbbbbbbbbbbb'),
    duplicate.combined[0],
  );
  for (const [label, left, right] of [
    ['reversed roles', 'I pay Alice before Bob.', 'I pay Bob before Alice.'],
    ['signed numbers', 'I keep -18°C.', 'I keep 18°C.'],
    ['accents', 'I prefer café au lait.', 'I prefer cafe au lait.'],
    ['punctuation', 'I prefer tea.', 'I prefer tea!'],
    [
      'reordered time',
      'I buy coffee every morning.',
      'Every morning I buy coffee.',
    ],
    ['different time', 'I drink tea at 4 pm.', 'I drink tea at 16:00.'],
    ['conditions', 'I take tea with sugar.', 'I take tea without sugar.'],
  ]) {
    assert.notEqual(canonicalClaim(left), canonicalClaim(right), label);
    const rows = dedupeClaims([
      claim('aaaaaaaaaaaaaaaa', left, 'owner:left'),
      claim('bbbbbbbbbbbbbbbb', right, 'owner:right'),
    ]);
    assert.equal(rows.length, 2, label);
    assert.deepEqual(
      rows.map((row) => row.text),
      [left, right],
      label,
    );
    assert.deepEqual(
      rows.map((row) => row.sources),
      [['owner:left'], ['owner:right']],
      label,
    );
    assert.notEqual(
      claimIdOf(
        '00000000-0000-4000-8000-000000000001',
        'c'.repeat(64),
        0,
        left,
      ),
      claimIdOf(
        '00000000-0000-4000-8000-000000000001',
        'c'.repeat(64),
        0,
        right,
      ),
      label,
    );
  }
  assert.equal('analyzeClaim' in notes, false);
  assert.equal('claimRelation' in notes, false);
});

test('consolidation dedupes exact canonical evidence while keeping distinct claims and archive recovery', async (t) => {
  const { root, store } = fixture(t);
  const sourceA = currentSource(root, 1);
  const sourceB = currentSource(root, 2);
  const a = await store.create({
    category: 'facts',
    title: 'Tea A',
    body: 'I prefer tea. I take it hot.',
    source: sourceA,
  });
  const b = await store.create({
    category: 'facts',
    title: 'Tea B',
    body: 'I prefer tea.',
    source: sourceB,
  });
  const unitsA = store.claimUnits(a.id);
  assert.equal(unitsA.length, 2);
  const result = await store.consolidate({
    participants: [
      { id: a.id, revision: a.revision },
      { id: b.id, revision: b.revision },
    ],
    survivor: a.id,
    relations: [
      {
        left: claimRef(unitsA[0]),
        right: claimRef(unitsA[1]),
        relation: 'compatible',
      },
    ],
  });
  assert.equal(result.status, 'corrected');
  const note = store.show(a.id);
  assert.equal(note.claims.length, 2);
  const tea = note.claims.find((row) => row.text === 'I prefer tea.');
  assert.ok(tea);
  assert.deepEqual(tea.sources, [sourceA, sourceB]);
  assert.equal(tea.id, unitsA[0].id);
  assert.deepEqual(
    note.claims.find((row) => row.text === 'I take it hot.')?.sources,
    [sourceA],
  );
  assert.match(note.body, /I prefer tea\. I take it hot\./);
  // The absorbed original is archived intact with its source evidence.
  const archiveRoot = join(
    new Workspace(root, 'alpha').identityRoot,
    'memory',
    'archive',
  );
  const archived = readdirSync(archiveRoot, { recursive: true })
    .map(String)
    .filter((name) => name.endsWith(`-${b.id}.md`));
  assert.equal(archived.length, 1);
  const archivedText = readFileSync(join(archiveRoot, archived[0]), 'utf8');
  assert.match(archivedText, /I prefer tea\./);
  assert.match(
    archivedText,
    new RegExp(sourceB.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
  );
  // Undo restores both original records and their claim IDs.
  const undone = await store.undoMerge(result.merge);
  assert.equal(undone.status, 'corrected');
  assert.equal(store.show(a.id).body, 'I prefer tea. I take it hot.');
  assert.equal(store.show(b.id).body, 'I prefer tea.');
  assert.deepEqual(
    store.claimUnits(a.id).map((unit) => unit.id),
    unitsA.map((unit) => unit.id),
  );
});

test('legacy claim IDs and suppression fingerprints stay exact', async (t) => {
  const { store } = fixture(t);
  const legacy = await store.create({
    category: 'facts',
    title: 'Legacy note',
    body: 'I prefer jasmine tea.',
    source: 'owner:legacy',
  });
  assert.equal(store.show(legacy.id).claims, undefined);
  const units = store.claimUnits(legacy.id);
  assert.equal(units.length, 1);
  assert.equal(
    units[0].id,
    claimIdOf(legacy.id, legacy.revision, 0, 'I prefer jasmine tea.'),
  );
  assert.match(units[0].id, /^[a-f0-9]{16}$/u);
  const comma = await store.create({
    category: 'facts',
    title: 'Budget comma',
    body: 'The budget is €6,500.',
    source: 'owner:comma',
  });
  const plain = await store.create({
    category: 'facts',
    title: 'Budget plain',
    body: 'The budget is €6500.',
    source: 'owner:plain',
  });
  assert.notEqual(
    fingerprint('The budget is €6,500.'),
    fingerprint('The budget is €6500.'),
  );
  await store.forget(comma.id);
  assert.equal(
    store.list('facts').some((row) => row.id === comma.id),
    false,
  );
  assert.equal(
    store.list('facts').some((row) => row.id === plain.id),
    true,
  );
  const recalled = store.recall('budget');
  assert.ok(recalled.some((row) => row.id === plain.id));
  assert.ok(!recalled.some((row) => row.id === comma.id));
  const restored = await store.restore(comma.id);
  assert.equal(restored.status, 'restored');
  assert.equal(store.show(comma.id).body, 'The budget is €6,500.');
});
