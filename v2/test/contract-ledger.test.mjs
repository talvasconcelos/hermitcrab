import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ledger = JSON.parse(
  readFileSync(
    new URL('./fixtures/contract-ledger.v1.json', import.meta.url),
    'utf8',
  ),
);
const contracts = JSON.parse(
  readFileSync(
    new URL('./fixtures/contract-inventory.v1.json', import.meta.url),
    'utf8',
  ),
);
const allowedSlices = [
  'failures',
  'ordering',
  'receipts',
  'privacy',
  'corrections',
  'review',
  'linking',
  'capture',
  'supersession',
  'merging',
  'recall',
  'deduplication',
  'interface',
];

test('contract ledger references existing tests for each behavior', () => {
  assert.equal(ledger.version, 1);
  assert.ok(Array.isArray(ledger.entries) && ledger.entries.length > 0);
  assert.ok(Array.isArray(ledger.helpers) && ledger.helpers.length > 0);
  assert.ok(Array.isArray(ledger.gaps) && ledger.gaps.length > 0);
  const files = new Set();
  const seen = new Set();
  const slices = new Set();
  const sources = new Map();
  for (const entry of ledger.entries) {
    assert.match(entry.file, /^v2\/test\/.+\.mjs$/u);
    assert.ok(
      existsSync(
        fileURLToPath(
          new URL(`../${entry.file.replace(/^v2\//, '')}`, import.meta.url),
        ),
      ),
    );
    const source =
      sources.get(entry.file) ??
      readFileSync(
        fileURLToPath(
          new URL(`../${entry.file.replace(/^v2\//, '')}`, import.meta.url),
        ),
        'utf8',
      );
    sources.set(entry.file, source);
    assert.ok(
      source.includes(entry.test),
      `${entry.file}: test title not found: ${entry.test}`,
    );
    const key = `${entry.file}\0${entry.test}`;
    assert.equal(seen.has(key), false, `duplicate ledger entry: ${key}`);
    seen.add(key);
    files.add(entry.file);
    assert.ok(Array.isArray(entry.slices) && entry.slices.length);
    for (const slice of entry.slices) {
      assert.ok(allowedSlices.includes(slice), `${entry.file}: ${slice}`);
      slices.add(slice);
    }
    assert.ok(['migrate', 'preserve'].includes(entry.action));
    assert.ok(entry.contract.length > 20);
  }
  assert.ok(files.size >= 16, `only ${files.size} affected test files`);
  assert.deepEqual([...slices].sort(), [...allowedSlices].sort());
  for (const helper of ledger.helpers) {
    const path = fileURLToPath(
      new URL(`../${helper.file.replace(/^v2\//, '')}`, import.meta.url),
    );
    assert.ok(existsSync(path), helper.file);
    const source = readFileSync(path, 'utf8');
    assert.ok(
      source.includes(helper.symbol),
      `${helper.file}: ${helper.symbol}`,
    );
    assert.ok(Array.isArray(helper.slices) && helper.slices.length);
    for (const slice of helper.slices)
      assert.ok(allowedSlices.includes(slice), `${helper.file}: ${slice}`);
    assert.ok(helper.contract.length > 20);
  }
  for (const gap of ledger.gaps) {
    assert.ok(allowedSlices.includes(gap.slice));
    assert.ok(gap.note.length > 20);
  }
  assert.equal(contracts.version, 1);
  assert.ok(Array.isArray(contracts.contracts) && contracts.contracts.length);
  const contractSlices = new Set();
  for (const contract of contracts.contracts) {
    assert.ok(allowedSlices.includes(contract.slice));
    contractSlices.add(contract.slice);
    for (const list of [
      contract.producers,
      contract.consumers,
      contract.renderers,
      contract.tests,
    ])
      assert.ok(Array.isArray(list) && list.length, contract.name);
    for (const site of [...contract.producers, ...contract.consumers]) {
      if (!site.startsWith('v2/')) continue;
      const file = site.split(':')[0];
      assert.ok(
        existsSync(
          fileURLToPath(
            new URL(`../${file.replace(/^v2\//, '')}`, import.meta.url),
          ),
        ),
        site,
      );
    }
    assert.ok(contract.replay.length > 20);
    assert.ok(contract.notes.length > 20);
  }
  assert.deepEqual([...contractSlices].sort(), [...allowedSlices].sort());
  assert.ok(
    Array.isArray(contracts.schemaReview) && contracts.schemaReview.length > 0,
  );
  for (const item of contracts.schemaReview) {
    assert.ok(item.slice && item.topic && item.question && item.notes);
    assert.ok(Array.isArray(item.sites) && item.sites.length);
  }
});
