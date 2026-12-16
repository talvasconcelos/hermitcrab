import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  evaluatePolicy,
  isStructuralRegex,
  scanSource,
  scanTree,
  siteKey,
} from './language-marker-guard.mjs';

const srcDir = fileURLToPath(new URL('../src', import.meta.url));
const policy = JSON.parse(
  readFileSync(
    new URL('./fixtures/l2a-language-markers.v1.json', import.meta.url),
    'utf8',
  ),
);

let scanned;
const scanSources = () => (scanned ??= scanTree(srcDir));

const allowedSlices = [
  'L2b',
  'L2c',
  'L2d',
  'L2e',
  'L3a',
  'L3b',
  'L3c',
  'L4a',
  'L4b',
  'L4c',
  'L5a',
  'L5b',
  'L6a',
];

const emptyPolicy = { protocol: [], violations: [] };

const violationEntry = (candidate) => ({
  file: candidate.file,
  symbol: candidate.symbol,
  kind: candidate.kind,
  operation: candidate.operation,
  fingerprint: candidate.fingerprint,
  occurrence: candidate.occurrence,
});

test('L2a source guard accounts for every v2/src marker site with narrow fingerprints', () => {
  const candidates = scanSources();
  const result = evaluatePolicy(candidates, policy);
  assert.ok(result.ok, result.errors.join('\n'));
  assert.equal(result.unexpected.length, 0);
  assert.ok(policy.protocol.length > 0);
  assert.ok(policy.violations.length > 0);
  assert.deepEqual(
    [...new Set(policy.violations.map((entry) => entry.slice))].sort(),
    [...allowedSlices].sort(),
  );
  for (const entry of [...policy.protocol, ...policy.violations]) {
    assert.match(entry.file, /^src\/.+\.ts$/u);
    assert.ok(
      existsSync(fileURLToPath(new URL(`../${entry.file}`, import.meta.url))),
    );
    assert.ok(entry.symbol);
    assert.ok(entry.kind);
    assert.ok(entry.operation);
    assert.match(entry.fingerprint, /^[a-f0-9]{16}$/u);
    assert.ok(Number.isSafeInteger(entry.occurrence) && entry.occurrence > 0);
  }
  for (const entry of policy.protocol) {
    assert.ok(entry.field && entry.field !== '*');
    assert.ok(entry.note && !/^file$/iu.test(entry.note));
  }
  for (const entry of policy.violations) {
    assert.ok(allowedSlices.includes(entry.slice));
    assert.ok(entry.category);
    assert.ok(entry.input);
    assert.ok(entry.decision);
    assert.ok(entry.replacement);
    assert.ok(Array.isArray(entry.tests) && entry.tests.length);
  }
  assert.ok(policy.manualViolations.length >= 8);
  for (const entry of policy.manualViolations) {
    assert.ok(allowedSlices.includes(entry.slice));
    assert.ok(entry.file && entry.symbol && entry.category);
    assert.ok(entry.input && entry.decision && entry.replacement);
    assert.ok(Array.isArray(entry.tests) && entry.tests.length);
    assert.ok(
      existsSync(fileURLToPath(new URL(`../${entry.file}`, import.meta.url))),
    );
  }
  for (const candidate of result.autoProtocol) {
    if (candidate.kind === 'regex-literal')
      assert.equal(
        candidate.autoProtocol,
        'structural-unicode-or-ascii-pattern',
      );
    else if (candidate.kind === 'equality')
      assert.match(
        candidate.autoProtocol,
        /^(?:typeof-js-type|protocol-field:[a-zA-Z]+:(?:===|!==)|slash-command-literal|cli-flag-literal)$/u,
      );
    else assert.fail(`unexpected auto protocol kind: ${candidate.kind}`);
  }
  for (const candidate of result.reviewedProtocol)
    assert.ok(
      policy.protocol.some((entry) => siteKey(entry) === siteKey(candidate)),
    );
  for (const candidate of result.reviewedViolations)
    assert.ok(
      policy.violations.some((entry) => siteKey(entry) === siteKey(candidate)),
    );
  for (const candidate of candidates) {
    if (
      candidate.kind === 'regex-literal' &&
      candidate.autoProtocol &&
      !policy.violations.some((entry) => siteKey(entry) === siteKey(candidate))
    )
      assert.equal(isStructuralRegex(candidate.pattern), true);
  }
});

test('L2a guard accepts schema enums, user-derived equality, prompt literals and Unicode boundaries', () => {
  const source = `type Status = 'open' | 'done';
export function clean(input: string, expected: string, row: { status: Status }) {
  const prompt = "Explain the result in the user's language.";
  const normalized = input.normalize('NFKC');
  const words = [...new Intl.Segmenter('und', { granularity: 'word' }).segment(normalized)];
  const index = new Map<string, number>();
  index.get(normalized);
  if (row.status === 'done') return prompt.length + words.length;
  if (normalized === expected) return 0;
  return /[\\p{L}\\p{N}]+/u.test(normalized) ? 1 : 0;
}
export function classify(status: Status) {
  switch (status) {
    case 'done':
      return 1;
    default:
      return 0;
  }
}
`;
  const candidates = scanSource({
    file: 'src/synthetic-clean.ts',
    text: source,
  });
  const result = evaluatePolicy(candidates, emptyPolicy);
  assert.equal(result.ok, true, result.errors.join('\n'));
  assert.equal(result.unexpected.length, 0);
  assert.equal(result.reviewedProtocol.length, 0);
  assert.equal(result.reviewedViolations.length, 0);
  assert.ok(
    result.autoProtocol.some(
      (candidate) =>
        candidate.kind === 'equality' &&
        candidate.autoProtocol === 'protocol-field:status:===',
    ),
  );
  assert.ok(
    result.autoProtocol.some(
      (candidate) =>
        candidate.kind === 'regex-literal' &&
        candidate.autoProtocol === 'structural-unicode-or-ascii-pattern',
    ),
  );
  assert.ok(
    result.autoProtocol.some(
      (candidate) =>
        candidate.kind === 'switch' &&
        candidate.autoProtocol === 'protocol-field:status:switch',
    ),
  );
  assert.equal(
    candidates.some(
      (candidate) =>
        candidate.kind === 'equality' &&
        candidate.literalValue === undefined &&
        candidate.subjectText === 'normalized',
    ),
    false,
  );
});

test('L2a guard rejects synthetic injected regex, equality, lookup and matching rules in previously clean code, including another script and an aliased input', () => {
  const clean =
    'export function echo(input: string) {\n' +
    "  const normalized = input.normalize('NFKC');\n" +
    '  return normalized;\n' +
    '}\n';
  assert.deepEqual(scanSource({ file: 'src/clean.ts', text: clean }), []);
  const injections = [
    {
      label: 'regex with Japanese literal',
      kind: 'regex-literal',
      source: clean.replace(
        'return normalized;',
        "return /こんにちは/u.test(normalized) ? 'hit' : 'miss';",
      ),
    },
    {
      label: 'aliased equality with Japanese literal',
      kind: 'equality',
      source: clean.replace(
        'return normalized;',
        "const alias = normalized.toLowerCase();\n  return alias === 'こんにちは';",
      ),
    },
    {
      label: 'lookup object with Japanese and Arabic literals',
      kind: 'lookup-object',
      source: clean.replace(
        'return normalized;',
        "const alias = normalized.toLowerCase();\n  const table = { 'こんにちは': 'greeting', 'مرحبا': 'greeting' };\n  const aliasTable = table;\n  return aliasTable[alias];",
      ),
    },
    {
      label: 'lookup Set with Arabic literal',
      kind: 'lookup-collection',
      source: clean.replace(
        'return normalized;',
        "const alias = normalized.toLowerCase();\n  const words = new Set(['مرحبا', 'こんにちは']);\n  return words.has(alias);",
      ),
    },
    {
      label: 'substring matching call with Japanese literal',
      kind: 'call',
      source: clean.replace(
        'return normalized;',
        "return normalized.includes('こんにちは');",
      ),
    },
    {
      label: 'switch with Japanese literal',
      kind: 'switch',
      source: clean.replace(
        'return normalized;',
        "switch (normalized) {\n    case 'こんにちは':\n      return true;\n    default:\n      return false;\n  }",
      ),
    },
  ];
  for (const injection of injections) {
    const candidates = scanSource({
      file: 'src/clean.ts',
      text: injection.source,
    });
    const relevant = candidates.filter(
      (candidate) => candidate.kind === injection.kind,
    );
    assert.equal(relevant.length, 1, injection.label);
    assert.equal(relevant[0].autoProtocol, undefined, injection.label);
    const result = evaluatePolicy(candidates, emptyPolicy);
    assert.equal(result.ok, false, injection.label);
    assert.equal(result.unexpected.length, candidates.length, injection.label);
    assert.ok(
      result.errors.some((error) =>
        error.includes('unregistered language-marker site'),
      ),
      injection.label,
    );
  }
});

test('L2a guard fails on new, moved, changed and stale violation entries', () => {
  const base = `export function alpha(input: string) {
  const alias = input.normalize('NFKC').toLowerCase();
  return alias === 'こんにちは';
}
export function beta(input: string) {
  return input.length;
}
`;
  const candidates = scanSource({ file: 'src/rules.ts', text: base });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].kind, 'equality');
  const entry = violationEntry(candidates[0]);
  const accepted = evaluatePolicy(candidates, {
    protocol: [],
    violations: [entry],
  });
  assert.equal(accepted.ok, true, accepted.errors.join('\n'));
  assert.equal(accepted.reviewedViolations.length, 1);

  const changed = scanSource({
    file: 'src/rules.ts',
    text: base.replace('こんにちは', 'مرحبا'),
  });
  const changedResult = evaluatePolicy(changed, {
    protocol: [],
    violations: [entry],
  });
  assert.equal(changedResult.ok, false);
  assert.ok(
    changedResult.errors.some((error) =>
      error.includes('violation entry changed, moved, or fixed'),
    ),
  );
  assert.ok(
    changedResult.errors.some((error) =>
      error.includes('unregistered language-marker site'),
    ),
  );

  const movedFunction = scanSource({
    file: 'src/rules.ts',
    text: `export function alpha(input: string) {
  return input.length;
}
export function beta(input: string) {
  const alias = input.normalize('NFKC').toLowerCase();
  return alias === 'こんにちは';
}
`,
  });
  const movedResult = evaluatePolicy(movedFunction, {
    protocol: [],
    violations: [entry],
  });
  assert.equal(movedResult.ok, false);
  assert.ok(
    movedResult.errors.some((error) =>
      error.includes('violation entry changed, moved, or fixed'),
    ),
  );

  const movedFile = scanSource({ file: 'src/other.ts', text: base });
  const movedFileResult = evaluatePolicy(movedFile, {
    protocol: [],
    violations: [entry],
  });
  assert.equal(movedFileResult.ok, false);

  const fixed = scanSource({
    file: 'src/rules.ts',
    text: `export function alpha(input: string) {
  return input.normalize('NFKC');
}
`,
  });
  const fixedResult = evaluatePolicy(fixed, {
    protocol: [],
    violations: [entry],
  });
  assert.equal(fixedResult.ok, false);
  assert.ok(
    fixedResult.errors.some((error) =>
      error.includes('violation entry changed, moved, or fixed'),
    ),
  );

  const added = scanSource({
    file: 'src/rules.ts',
    text: `${base}export function gamma(input: string) {
  return input === 'مرحبا';
}
`,
  });
  const addedResult = evaluatePolicy(added, {
    protocol: [],
    violations: [entry],
  });
  assert.equal(addedResult.ok, false);
  assert.equal(addedResult.unexpected.length, 1);
  assert.ok(
    addedResult.errors.some((error) =>
      error.includes('unregistered language-marker site'),
    ),
  );

  // Reviewed protocol exemptions are also exact and must be re-reviewed when changed.
  const clean = scanSource({
    file: 'src/protocol.ts',
    text: "export function check(row: { status: string }) { return row.status === 'done'; }\n",
  });
  assert.equal(clean.length, 1);
  const protocolEntry = {
    file: clean[0].file,
    symbol: clean[0].symbol,
    kind: clean[0].kind,
    operation: clean[0].operation,
    field: 'status',
    fingerprint: clean[0].fingerprint,
    occurrence: clean[0].occurrence,
    note: 'synthetic protocol check',
  };
  const protocolOk = evaluatePolicy(clean, {
    protocol: [protocolEntry],
    violations: [],
  });
  assert.equal(protocolOk.ok, true, protocolOk.errors.join('\n'));
  const protocolChanged = scanSource({
    file: 'src/protocol.ts',
    text: "export function check(row: { status: string }) { return row.state === 'done'; }\n",
  });
  const protocolChangedResult = evaluatePolicy(protocolChanged, {
    protocol: [protocolEntry],
    violations: [],
  });
  assert.equal(protocolChangedResult.ok, false);
  assert.ok(
    protocolChangedResult.errors.some((error) =>
      error.includes('protocol entry changed, moved, or removed'),
    ),
  );
});
