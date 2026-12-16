import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  loadFixture,
  runBenchmark,
  validateFixture,
} from './l2a-recall-benchmark.mjs';

test('L2a frozen synthetic recall fixture is valid and versioned', () => {
  const fixture = loadFixture();
  assert.deepEqual(validateFixture(fixture), []);
  assert.equal(fixture.version, 1);
  assert.equal(fixture.name, 'l2a-synthetic-recall');
  assert.ok(
    fixture.identities.alpha.records.some(
      (record) => record.expectedSuppressed,
    ),
    'fixture includes a fingerprint-suppressed active record',
  );
  assert.ok(
    fixture.queries.some((query) => query.kind === 'exact-key'),
    'fixture includes exact-key queries',
  );
  assert.ok(
    fixture.queries.some((query) => query.crossIdentity.length > 0),
    'fixture includes cross-identity distractors',
  );
  assert.ok(
    fixture.queries.some((query) => query.scriptedVariants.length > 0),
    'fixture freezes scripted query variants for L5a',
  );
});

test('L2a recall baseline is deterministic and has zero suppressed or cross-identity leakage', async (t) => {
  const fixture = loadFixture();
  const first = await runBenchmark(fixture);
  const second = await runBenchmark(fixture);
  assert.deepEqual(
    first.perQuery.map((query) => ({
      id: query.id,
      rankedIds: query.rankedIds,
    })),
    second.perQuery.map((query) => ({
      id: query.id,
      rankedIds: query.rankedIds,
    })),
    'recall ranking is deterministic on identical snapshots',
  );
  assert.equal(first.baselineUsesScriptedVariants, false);
  assert.equal(
    first.leakageCount,
    0,
    JSON.stringify(first.perQuery.filter((query) => query.leakedIds.length)),
  );
  assert.equal(first.suppressedLeakageCount, 0);
  assert.equal(first.crossIdentityLeakageCount, 0);
  assert.equal(first.unexpandedLossCount, first.unexpandedLosses.length);
  t.diagnostic(
    `L2a recall baseline metrics: ${JSON.stringify({
      queryCount: first.queryCount,
      positiveQueryCount: first.positiveQueryCount,
      exactKeyQueryCount: first.exactKeyQueryCount,
      exactHitCount: first.exactHitCount,
      exactTop1Count: first.exactTop1Count,
      wrongPersonTopHits: first.wrongPersonTopHits,
      wrongPersonAnyHits: first.wrongPersonAnyHits,
      meanRecallAt5: first.meanRecallAt5,
      noAnswerFalseHits: first.noAnswerFalseHits,
      leakageCount: first.leakageCount,
      suppressedLeakageCount: first.suppressedLeakageCount,
      crossIdentityLeakageCount: first.crossIdentityLeakageCount,
      unexpandedLossCount: first.unexpandedLossCount,
      scriptedVariantCount: first.scriptedVariantCount,
    })}`,
  );
});
