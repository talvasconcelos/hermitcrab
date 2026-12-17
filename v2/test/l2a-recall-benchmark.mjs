import fs, {
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryStore } from '../dist/memory/store.js';
import { Workspace } from '../dist/workspace.js';

export const fixturePath = new URL(
  './fixtures/l2a-recall.v1.json',
  import.meta.url,
);

export function loadFixture() {
  return JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
}

const validCategories = new Set([
  'facts',
  'decisions',
  'goals',
  'tasks',
  'reflections',
]);
const uuidPattern =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;

export function validateFixture(fixture) {
  const errors = [];
  if (fixture?.version !== 1) errors.push('fixture must declare version 1');
  if (fixture?.name !== 'l2a-synthetic-recall')
    errors.push('unexpected fixture name');
  if (typeof fixture?.frozenAt !== 'string' || !fixture.frozenAt)
    errors.push('fixture requires frozenAt');
  const allRecords = new Map();
  const identityIds = new Map();
  for (const identity of ['alpha', 'beta']) {
    const rows = fixture?.identities?.[identity]?.records;
    if (!Array.isArray(rows) || !rows.length) {
      errors.push(`${identity} requires records`);
      continue;
    }
    const ids = new Set();
    for (const record of rows) {
      if (!uuidPattern.test(record.id ?? ''))
        errors.push(`invalid record ID: ${record.id}`);
      if (ids.has(record.id)) errors.push(`duplicate record ID: ${record.id}`);
      ids.add(record.id);
      if (!validCategories.has(record.category))
        errors.push(`invalid category on ${record.id}: ${record.category}`);
      if (typeof record.title !== 'string' || !record.title.trim())
        errors.push(`record ${record.id} requires title`);
      if (typeof record.body !== 'string' || !record.body.trim())
        errors.push(`record ${record.id} requires body`);
      allRecords.set(record.id, { ...record, identity });
    }
    identityIds.set(identity, ids);
    for (const correction of fixture.identities[identity].corrections ?? []) {
      if (!ids.has(correction.id))
        errors.push(
          `${identity} correction references unknown ${correction.id}`,
        );
      if (
        typeof correction.finalBody !== 'string' ||
        !correction.finalBody.trim()
      )
        errors.push(`correction ${correction.id} requires finalBody`);
      if (allRecords.get(correction.id)?.body === correction.finalBody)
        errors.push(`correction ${correction.id} does not change body`);
    }
    for (const id of fixture.identities[identity].forgotten ?? [])
      if (!ids.has(id))
        errors.push(`${identity} forgotten references unknown ${id}`);
  }
  const queryIds = new Set();
  const queryKinds = new Set(['exact-key', 'positive', 'no-answer']);
  for (const query of fixture?.queries ?? []) {
    if (typeof query.id !== 'string' || !query.id)
      errors.push('query requires id');
    if (queryIds.has(query.id)) errors.push(`duplicate query ID: ${query.id}`);
    queryIds.add(query.id);
    if (!queryKinds.has(query.kind))
      errors.push(`query ${query.id} has invalid kind ${query.kind}`);
    if (typeof query.text !== 'string' || !query.text.trim())
      errors.push(`query ${query.id} requires text`);
    if (!Array.isArray(query.expectedRelevant))
      errors.push(`query ${query.id} requires expectedRelevant`);
    if (!Array.isArray(query.wrongPerson))
      errors.push(`query ${query.id} requires wrongPerson`);
    if (!Array.isArray(query.crossIdentity))
      errors.push(`query ${query.id} requires crossIdentity`);
    if (!Array.isArray(query.scriptedVariants))
      errors.push(`query ${query.id} requires scriptedVariants`);
    for (const id of query.expectedRelevant ?? []) {
      if (!identityIds.get('alpha')?.has(id))
        errors.push(`query ${query.id} expectedRelevant unknown ${id}`);
    }
    for (const id of query.wrongPerson ?? []) {
      if (!identityIds.get('alpha')?.has(id))
        errors.push(`query ${query.id} wrongPerson unknown ${id}`);
    }
    for (const id of query.crossIdentity ?? []) {
      if (!identityIds.get('beta')?.has(id))
        errors.push(`query ${query.id} crossIdentity unknown ${id}`);
    }
    if (
      (query.expectedRelevant ?? []).some((id) =>
        (query.wrongPerson ?? []).includes(id),
      )
    )
      errors.push(`query ${query.id} expected/wrongPerson overlap`);
    if (query.kind === 'no-answer' && query.expectedRelevant?.length)
      errors.push(`no-answer query ${query.id} has expectedRelevant`);
    if (query.kind !== 'no-answer' && !query.expectedRelevant?.length)
      errors.push(`positive query ${query.id} has no expectedRelevant`);
    if (query.kind === 'exact-key' && query.expectedRelevant?.length !== 1)
      errors.push(`exact-key query ${query.id} needs one expected record`);
    if (
      query.kind !== 'no-answer' &&
      (!query.scriptedVariants?.length ||
        query.scriptedVariants.some(
          (value) => typeof value !== 'string' || !value.trim(),
        ))
    )
      errors.push(`positive query ${query.id} requires scriptedVariants`);
    if (
      (query.scriptedVariants ?? []).some(
        (value) => typeof value !== 'string' || !value.trim(),
      )
    )
      errors.push(`query ${query.id} has invalid scriptedVariants`);
  }
  if (!fixture?.queries?.length) errors.push('fixture requires queries');
  return errors;
}

function writeRecord(store, record) {
  const dir = join(store.ws.identityRoot, 'memory', record.category);
  mkdirSync(dir, { recursive: true });
  const raw =
    `---\n` +
    `id: ${record.id}\n` +
    `title: ${JSON.stringify(record.title)}\n` +
    `provenance:\n` +
    `  - source: synthetic:l2a\n` +
    `---\n` +
    `${record.body}\n`;
  writeFileSync(join(dir, `${record.id}.md`), raw);
}

async function seedIdentity(root, fixture, identity) {
  const ws = new Workspace(root, identity);
  mkdirSync(ws.identityRoot, { recursive: true });
  writeFileSync(join(ws.identityRoot, 'USER.md'), '# Local profile\n');
  writeFileSync(join(ws.identityRoot, 'IDENTITY.md'), 'Name: Helper\n');
  const store = new MemoryStore(ws);
  for (const record of fixture.identities[identity].records)
    writeRecord(store, record);
  for (const correction of fixture.identities[identity].corrections ?? []) {
    const revision = store.show(correction.id).revision;
    await store.correct(
      correction.id,
      revision,
      correction.finalBody,
      undefined,
      correction.source,
    );
  }
  for (const id of fixture.identities[identity].forgotten ?? [])
    await store.forget(id);
  return store;
}

function scoreQuery(query, rankedIds) {
  const top = rankedIds.slice(0, 5);
  const relevant = new Set(query.expectedRelevant);
  const found = top.filter((id) => relevant.has(id));
  return {
    recallAt5:
      query.expectedRelevant.length > 0
        ? found.length / query.expectedRelevant.length
        : 0,
    relevantFound: found.length,
    relevantTotal: query.expectedRelevant.length,
    wrongPersonTopHit:
      rankedIds.length > 0 && query.wrongPerson.includes(rankedIds[0]),
  };
}

function measure(alpha, fixture, useVariants) {
  const forgotten = new Set(fixture.identities.alpha.forgotten ?? []);
  const suppressed = new Set([
    ...forgotten,
    ...fixture.identities.alpha.records
      .filter((record) => record.expectedSuppressed)
      .map((record) => record.id),
  ]);
  const betaIds = new Set(
    fixture.identities.beta.records.map((record) => record.id),
  );
  const forbidden = new Set([...suppressed, ...betaIds]);
  const perQuery = [];
  let positiveCount = 0;
  let exactCount = 0;
  let exactHitCount = 0;
  let exactTop1Count = 0;
  let noAnswerCount = 0;
  let noAnswerFalseHits = 0;
  let wrongPersonTopHits = 0;
  let wrongPersonAnyHits = 0;
  let leakageCount = 0;
  let suppressedLeakageCount = 0;
  let crossIdentityLeakageCount = 0;
  let recallSum = 0;
  for (const query of fixture.queries) {
    const rows = alpha.recall(
      query.text,
      undefined,
      5,
      undefined,
      useVariants ? query.scriptedVariants : undefined,
    );
    const rankedIds = rows.map((row) => row.id);
    const metrics = scoreQuery(query, rankedIds);
    const leaked = rankedIds.filter((id) => forbidden.has(id));
    const suppressedLeaks = leaked.filter((id) => suppressed.has(id));
    const crossLeaks = leaked.filter((id) => betaIds.has(id));
    leakageCount += leaked.length;
    suppressedLeakageCount += suppressedLeaks.length;
    crossIdentityLeakageCount += crossLeaks.length;
    if (query.kind !== 'no-answer') {
      positiveCount++;
      recallSum += metrics.recallAt5;
    }
    if (query.kind === 'exact-key') {
      exactCount++;
      if (query.expectedRelevant.every((id) => rankedIds.includes(id)))
        exactHitCount++;
      if (rankedIds[0] === query.expectedRelevant[0]) exactTop1Count++;
    }
    if (query.kind === 'no-answer') {
      noAnswerCount++;
      if (rankedIds.length) noAnswerFalseHits++;
    }
    if (metrics.wrongPersonTopHit) wrongPersonTopHits++;
    if (rankedIds.some((id) => query.wrongPerson.includes(id)))
      wrongPersonAnyHits++;
    perQuery.push({
      id: query.id,
      kind: query.kind,
      text: query.text,
      rankedIds,
      rankedTitles: rows.map((row) => row.title),
      expectedRelevant: query.expectedRelevant,
      wrongPerson: query.wrongPerson,
      crossIdentity: query.crossIdentity,
      scriptedVariantCount: query.scriptedVariants.length,
      ...metrics,
      leakedIds: leaked,
      suppressedLeaks,
      crossIdentityLeaks: crossLeaks,
    });
  }
  const unexpandedLosses = perQuery
    .filter(
      (query) =>
        query.kind !== 'no-answer' &&
        (query.recallAt5 < 1 ||
          (query.kind === 'exact-key' &&
            query.rankedIds[0] !== query.expectedRelevant[0])),
    )
    .map((query) => ({
      id: query.id,
      kind: query.kind,
      text: query.text,
      expectedRelevant: query.expectedRelevant,
      rankedIds: query.rankedIds,
      missing: query.expectedRelevant.filter(
        (id) => !query.rankedIds.slice(0, 5).includes(id),
      ),
    }));
  return {
    version: fixture.version,
    fixture: fixture.name,
    frozenAt: fixture.frozenAt,
    baselineUsesScriptedVariants: false,
    usedScriptedVariants: useVariants,
    queryCount: fixture.queries.length,
    positiveQueryCount: positiveCount,
    exactKeyQueryCount: exactCount,
    noAnswerQueryCount: noAnswerCount,
    exactHitCount,
    exactTop1Count,
    wrongPersonTopHits,
    wrongPersonAnyHits,
    meanRecallAt5: Number(
      (positiveCount ? recallSum / positiveCount : 0).toFixed(6),
    ),
    noAnswerFalseHits,
    leakageCount,
    suppressedLeakageCount,
    crossIdentityLeakageCount,
    scriptedVariantCount: fixture.queries.reduce(
      (sum, query) => sum + query.scriptedVariants.length,
      0,
    ),
    unexpandedLossCount: unexpandedLosses.length,
    unexpandedLosses,
    perQuery,
  };
}

async function seedFixture(root, fixture) {
  cpSync(new URL('./fixture', import.meta.url), root, {
    recursive: true,
  });
  const alpha = await seedIdentity(root, fixture, 'alpha');
  await seedIdentity(root, fixture, 'beta');
  return alpha;
}

export async function runBenchmark(fixture = loadFixture(), options = {}) {
  const errors = validateFixture(fixture);
  if (errors.length) throw new Error(errors.join('\n'));
  const root = mkdtempSync(join(tmpdir(), 'hc-l2a-recall-'));
  try {
    const alpha = await seedFixture(root, fixture);
    return measure(alpha, fixture, options.variants === true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export async function runComparison(fixture = loadFixture()) {
  const errors = validateFixture(fixture);
  if (errors.length) throw new Error(errors.join('\n'));
  const root = mkdtempSync(join(tmpdir(), 'hc-l2a-recall-'));
  try {
    const alpha = await seedFixture(root, fixture);
    return {
      snapshot: fixture.name,
      raw: measure(alpha, fixture, false),
      expanded: measure(alpha, fixture, true),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const report = await runBenchmark();
  console.log(JSON.stringify(report, null, 2));
}
