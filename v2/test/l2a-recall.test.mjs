import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  loadFixture,
  runBenchmark,
  runComparison,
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

test('L5a neutral recall meets the frozen benchmark floor with raw and scripted variants', async (t) => {
  const fixture = loadFixture();
  const comparison = await runComparison(fixture);
  const baseline = {
    meanRecallAt5: 0.875,
    exactHitCount: 2,
    exactTop1Count: 2,
    wrongPersonTopHits: 1,
    wrongPersonTopQueries: ['milk-drink'],
  };
  assert.equal(comparison.snapshot, fixture.name);
  for (const result of [comparison.raw, comparison.expanded]) {
    assert.equal(result.leakageCount, 0);
    assert.equal(result.suppressedLeakageCount, 0);
    assert.equal(result.crossIdentityLeakageCount, 0);
    assert.equal(result.exactKeyQueryCount, 2);
    assert.equal(result.exactHitCount, baseline.exactHitCount);
    assert.equal(result.exactTop1Count, baseline.exactTop1Count);
    const wrongTop = result.perQuery.filter((query) => query.wrongPersonTopHit);
    assert.ok(
      wrongTop.every((query) =>
        baseline.wrongPersonTopQueries.includes(query.id),
      ),
      `new wrong-person top hits: ${wrongTop.map((query) => query.id).join(',')}`,
    );
    assert.ok(wrongTop.length <= baseline.wrongPersonTopHits);
    assert.ok(Number.isSafeInteger(result.noAnswerFalseHits));
  }
  assert.equal(comparison.raw.usedScriptedVariants, false);
  assert.equal(comparison.expanded.usedScriptedVariants, true);
  assert.ok(comparison.raw.unexpandedLosses.length > 0);
  assert.ok(comparison.expanded.meanRecallAt5 >= baseline.meanRecallAt5);
  assert.equal(comparison.expanded.unexpandedLossCount, 0);
  t.diagnostic(
    `L5a recall comparison: ${JSON.stringify({
      raw: {
        meanRecallAt5: comparison.raw.meanRecallAt5,
        exactHitCount: comparison.raw.exactHitCount,
        exactTop1Count: comparison.raw.exactTop1Count,
        wrongPersonTopHits: comparison.raw.wrongPersonTopHits,
        noAnswerFalseHits: comparison.raw.noAnswerFalseHits,
        leakageCount: comparison.raw.leakageCount,
        unexpandedLossIds: comparison.raw.unexpandedLosses.map(
          (query) => query.id,
        ),
      },
      expanded: {
        meanRecallAt5: comparison.expanded.meanRecallAt5,
        exactHitCount: comparison.expanded.exactHitCount,
        exactTop1Count: comparison.expanded.exactTop1Count,
        wrongPersonTopHits: comparison.expanded.wrongPersonTopHits,
        noAnswerFalseHits: comparison.expanded.noAnswerFalseHits,
        leakageCount: comparison.expanded.leakageCount,
        unexpandedLossCount: comparison.expanded.unexpandedLossCount,
      },
    })}`,
  );
});
