import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  loadFixture,
  runBenchmark,
  runComparison,
  validateFixture,
} from './recall-benchmark.mjs';

const FLOORS = {
  raw: {
    meanRecallAt5: 0.9,
    exactHitCount: 2,
    exactTop1Count: 2,
    wrongPersonTopHits: 0,
    noAnswerFalseHits: 2,
  },
  scripted: {
    meanRecallAt5: 0.95,
    exactHitCount: 2,
    exactTop1Count: 2,
    wrongPersonTopHits: 0,
    noAnswerFalseHits: 2,
  },
};

function evaluateMode(result, floors, label) {
  assert.equal(result.leakageCount, 0, `${label}: forbidden leakage`);
  assert.equal(result.suppressedLeakageCount, 0, `${label}: suppressed`);
  assert.equal(result.crossIdentityLeakageCount, 0, `${label}: cross identity`);
  assert.equal(result.exactKeyQueryCount, 2, `${label}: exact queries`);
  assert.ok(
    result.exactHitCount >= floors.exactHitCount,
    `${label}: exact hits ${result.exactHitCount}`,
  );
  assert.ok(
    result.exactTop1Count >= floors.exactTop1Count,
    `${label}: exact top-1 ${result.exactTop1Count}`,
  );
  assert.ok(
    result.wrongPersonTopHits <= floors.wrongPersonTopHits,
    `${label}: wrong-person top hits ${result.wrongPersonTopHits}`,
  );
  assert.ok(
    result.noAnswerFalseHits <= floors.noAnswerFalseHits,
    `${label}: no-answer false hits ${result.noAnswerFalseHits}`,
  );
  assert.ok(
    result.meanRecallAt5 >= floors.meanRecallAt5,
    `${label}: mean Recall@5 ${result.meanRecallAt5}`,
  );
}

test('frozen synthetic recall fixture is valid and versioned', () => {
  const fixture = loadFixture();
  assert.deepEqual(validateFixture(fixture), []);
  assert.equal(fixture.version, 1);
  assert.equal(fixture.name, 'synthetic-recall');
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
    'fixture freezes scripted query variants',
  );
});

test('recall baseline is deterministic and has zero suppressed or cross-identity leakage', async (t) => {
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
    `recall baseline metrics: ${JSON.stringify({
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

test('neutral recall meets synthetic raw and scripted regression floors', async (t) => {
  const fixture = loadFixture();
  const comparison = await runComparison(fixture);
  assert.equal(comparison.snapshot, fixture.name);
  assert.equal(comparison.raw.usedScriptedVariants, false);
  assert.equal(comparison.expanded.usedScriptedVariants, true);
  evaluateMode(comparison.raw, FLOORS.raw, 'raw');
  evaluateMode(comparison.expanded, FLOORS.scripted, 'scripted');
  const summary = (result) => ({
    meanRecallAt5: result.meanRecallAt5,
    exactHitCount: result.exactHitCount,
    exactTop1Count: result.exactTop1Count,
    wrongPersonTopHits: result.wrongPersonTopHits,
    noAnswerFalseHits: result.noAnswerFalseHits,
    leakageCount: result.leakageCount,
    unexpandedLossCount: result.unexpandedLossCount,
  });
  t.diagnostic(
    `recall evaluation modes: ${JSON.stringify({
      raw: summary(comparison.raw),
      modelGenerated: {
        status: 'not_run',
        reason:
          'This offline suite has no live model-generated query variants; scripted variants are fixture-authored.',
      },
      scripted: summary(comparison.expanded),
    })}`,
  );
});

test('neutral recall regression snapshot documents raw losses and scripted recovery', async (t) => {
  const fixture = loadFixture();
  const comparison = await runComparison(fixture);
  assert.equal(comparison.snapshot, fixture.name);
  assert.equal(comparison.expanded.unexpandedLossCount, 0);
  assert.ok(
    comparison.expanded.meanRecallAt5 >= comparison.raw.meanRecallAt5,
    'fixture-authored scripted variants do not reduce Recall@5',
  );
  const rawWrong = comparison.raw.perQuery.filter(
    (query) => query.wrongPersonTopHit,
  );
  const scriptedWrong = comparison.expanded.perQuery.filter(
    (query) => query.wrongPersonTopHit,
  );
  assert.equal(rawWrong.length, 0);
  assert.equal(scriptedWrong.length, 0);
  t.diagnostic(
    `recall regression snapshot: ${JSON.stringify({
      raw: {
        meanRecallAt5: comparison.raw.meanRecallAt5,
        unexpandedLossIds: comparison.raw.unexpandedLosses.map(
          (query) => query.id,
        ),
      },
      scripted: {
        meanRecallAt5: comparison.expanded.meanRecallAt5,
        unexpandedLossCount: comparison.expanded.unexpandedLossCount,
      },
    })}`,
  );
});
