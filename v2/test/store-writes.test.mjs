import assert from 'node:assert/strict';
import { scripting } from './cli-fixture.mjs';
import { spawn, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { sha } from '../dist/workspace.js';
import { zone } from '../dist/policy.js';
import { Workspace } from '../dist/workspace.js';
import { MemoryStore } from '../dist/memory/store.js';
import { Journal } from '../dist/stores.js';

const base = fileURLToPath(new URL('.', import.meta.url));
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const id = '448cede0-ec61-42b1-83c0-95bd861533a4';
const deskId = '448cede0-ec61-42b1-83c0-95bd861533b5';
const teaBody = 'ALPHA_PRIVATE prefers black tea. See [[fixture-note]].\n';
const env = { ...process.env, OPENROUTER_API_KEY: '', NODE_OPTIONS: '' };
const fixture = (t, owner) => {
  const root = mkdtempSync(join(tmpdir(), 'hc-store-writes-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(join(base, 'fixture'), root, { recursive: true });
  if (owner) {
    const path = join(root, 'workspace.json');
    const config = JSON.parse(readFileSync(path, 'utf8'));
    config.owner = owner;
    writeFileSync(path, JSON.stringify(config));
  }
  return root;
};
const identity = (root, slug = 'alpha') => join(root, 'identities', slug);
const facts = (root, slug = 'alpha') =>
  join(identity(root, slug), 'memory', 'facts');
const versions = (root, factId = id) =>
  join(root, 'system/hermitcrab/alpha/memory/versions', factId);

const run = (root, slug, args, options = {}) =>
  spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      cli,
      '--workspace',
      root,
      '--identity',
      slug,
      ...scripting(args),
    ],
    { encoding: 'utf8', timeout: 20000, env, ...options },
  );
const ok = (root, slug, args) => {
  const result = run(root, slug, args);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
};
const refused = (root, slug, args, pattern) => {
  const result = run(root, slug, args);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, pattern);
  return result;
};
const snapshotCount = (root, factId = id) => {
  const dir = versions(root, factId);
  return existsSync(dir) ? readdirSync(dir).length : 0;
};

test('explicit save allocates a UUID record, retries without writes, and attaches a new source once', (t) => {
  const root = fixture(t);
  const created = ok(root, 'alpha', [
    'save',
    'facts',
    'Deployment rule',
    'Deploy on Fridays only after review.',
  ]);
  assert.equal(created.status, 'created');
  assert.equal(created.category, 'facts');
  assert.equal(created.name, `deployment-rule-${created.id}.md`);
  const raw = readFileSync(join(facts(root), created.name), 'utf8');
  assert.match(raw, /^---\nid: [0-9a-f-]{36}\n/m);
  assert.match(raw, /type: facts/);
  assert.match(raw, /source: owner:cli/);
  assert.match(raw, /Deploy on Fridays only/);
  assert.equal(
    ok(root, 'alpha', [
      'save',
      'facts',
      'Deployment rule',
      'Deploy on Fridays only after review.',
    ]).status,
    'unchanged',
  );
  assert.equal(readdirSync(facts(root)).length, 3);

  const before = snapshotCount(root);
  const attached = ok(root, 'alpha', [
    'save',
    'facts',
    'Tea preference',
    teaBody,
  ]);
  assert.equal(attached.status, 'attached');
  assert.equal(attached.id, id);
  assert.equal(snapshotCount(root), before + 1);
  assert.equal(
    ok(root, 'alpha', ['save', 'facts', 'Tea preference', teaBody]).status,
    'unchanged',
  );
  assert.equal(snapshotCount(root), before + 1);
  assert.equal(
    (readFileSync(join(facts(root), 'tea.md'), 'utf8').match(/source:/g) ?? [])
      .length,
    2,
  );
});

test('a shared title with different content goes to review unwritten', (t) => {
  const root = fixture(t);
  const review = ok(root, 'alpha', [
    'save',
    'facts',
    'Tea preference',
    'ALPHA_PRIVATE prefers espresso now.\n',
  ]);
  assert.equal(review.status, 'review');
  assert.equal(review.candidates[0].id, id);
  assert.equal(readdirSync(facts(root)).length, 2);
  assert.equal(
    ok(root, 'alpha', [
      'save',
      'facts',
      'Tea liking',
      'ALPHA_PRIVATE enjoys espresso.\n',
    ]).status,
    'created',
  );
});

test('suppressed content cannot be saved again', (t) => {
  const root = fixture(t);
  ok(root, 'alpha', ['forget', id]);
  refused(
    root,
    'alpha',
    ['save', 'facts', 'Tea preference', teaBody],
    /content was forgotten/,
  );
  assert.equal(readdirSync(facts(root)).length, 1);
});

test('a concurrent writer is refused while the workspace lock is held', async (t) => {
  const root = fixture(t);
  const holder = spawn('flock', [root, 'sleep', '5'], { stdio: 'ignore' });
  let holderError;
  holder.on('error', (error) => {
    holderError = error;
  });
  t.after(() => holder.kill('SIGKILL'));
  for (let attempt = 0; attempt < 50; attempt++) {
    assert.ifError(holderError);
    const trial = run(root, 'alpha', ['save', 'facts', 'Held', 'Body']);
    if (/already has a writer/.test(trial.stderr)) {
      assert.equal(trial.status, 1);
      assert.equal(readdirSync(facts(root)).length, 2);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail('workspace lock was never held by the competing process');
});

test('recall finds saved records across invocations and never crosses identities', (t) => {
  const root = fixture(t);
  ok(root, 'alpha', [
    'save',
    'decisions',
    'Review cadence',
    'Review deploys weekly.',
  ]);
  const found = ok(root, 'alpha', ['recall', 'review deploys']);
  assert.equal(found.length, 1);
  assert.equal(found[0].category, 'decisions');
  assert.match(found[0].excerpt, /Review deploys weekly/);
  assert.equal(ok(root, 'alpha', ['recall', 'deploys', 'facts']).length, 0);
  assert.equal(ok(root, 'beta', ['recall', 'review deploys']).length, 0);
  ok(root, 'alpha', ['forget', found[0].id]);
  assert.equal(ok(root, 'alpha', ['recall', 'review deploys']).length, 0);
});

test('a model turn saves a record and a new session recalls it', (t) => {
  const root = fixture(t);
  const saved = ok(root, 'alpha', [
    'turn',
    'scripted',
    'fixture',
    'save-1',
    JSON.stringify({
      call: {
        name: 'memory_save',
        arguments: {
          category: 'facts',
          title: 'Oolong preference',
          body: 'ALPHA_PRIVATE now prefers oolong tea.',
        },
      },
    }),
  ]);
  assert.equal(saved.status, 'done');
  const stored = ok(root, 'alpha', ['recall', 'oolong']);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].title, 'Oolong preference');
  assert.match(
    readFileSync(
      join(facts(root), `oolong-preference-${stored[0].id}.md`),
      'utf8',
    ),
    /source: pi:/,
  );

  const session = ok(root, 'alpha', ['session', 'new', 'scripted', 'fixture']);
  const recited = ok(root, 'alpha', [
    'session',
    'turn',
    session.ref,
    'scripted',
    'fixture',
    'recall-1',
    JSON.stringify({
      call: {
        name: 'memory_recall',
        arguments: { query: 'oolong' },
      },
    }),
  ]);
  assert.equal(recited.status, 'done');
  const answer = JSON.stringify(recited.answer);
  assert.match(answer, /Oolong preference/);
  assert.doesNotMatch(answer, /beta|BETA_PRIVATE/);
});

test('everyday stores write records, journal appends, and removals move to trash', (t) => {
  const root = fixture(t);
  const knowledge = ok(root, 'alpha', [
    'store',
    'knowledge',
    'save',
    'Deploy notes',
    'Blue-green deploys need a warm pool.',
  ]);
  assert.equal(knowledge.status, 'created');
  assert.equal(
    ok(root, 'alpha', ['store', 'knowledge', 'show', knowledge.id]).title,
    'Deploy notes',
  );
  assert.equal(ok(root, 'alpha', ['store', 'knowledge', 'list']).length, 1);
  for (const store of [
    'people',
    'lists',
    'projects',
    'reminders',
    'scratchpads',
  ])
    assert.equal(
      ok(root, 'alpha', [
        'store',
        store,
        'save',
        `${store} record`,
        `${store} body`,
      ]).status,
      'created',
    );
  const person = ok(root, 'alpha', ['store', 'people', 'list'])[0];
  ok(root, 'alpha', ['store', 'people', 'remove', person.id]);
  assert.equal(ok(root, 'alpha', ['store', 'people', 'list']).length, 0);
  assert.ok(
    readdirSync(join(root, 'system', 'hermitcrab', 'trash', 'alpha')).some(
      (name) => name.startsWith(`people-${person.id}-`),
    ),
  );
  refused(
    root,
    'alpha',
    ['store', 'people', 'remove', person.id],
    /record not found/,
  );

  ok(root, 'alpha', ['journal', 'append', 'Reviewed the deploy notes.']);
  const [day] = ok(root, 'alpha', ['journal', 'list']);
  const first = readFileSync(
    join(identity(root), 'journal', `${day}.md`),
    'utf8',
  );
  ok(root, 'alpha', [
    'journal',
    'append',
    'Second entry stays on the same day.',
  ]);
  const second = readFileSync(
    join(identity(root), 'journal', `${day}.md`),
    'utf8',
  );
  assert.match(
    first,
    /^---\ntype: journal\ndate: \d{4}-\d{2}-\d{2}\n---\n\n# Journal /,
  );
  assert.ok(second.startsWith(first));
  assert.equal(second.match(/^type: journal$/gm).length, 1);
  assert.match(second, /Second entry stays on the same day/);
  assert.equal(ok(root, 'alpha', ['journal', 'list']).length, 1);

  const legacy = '# My journal\n\nOwner text and properties stay untouched.\n';
  const journal = new Journal(
    new Workspace(root, 'alpha'),
    () => new Date('2026-01-02T23:59:00Z'),
  );
  writeFileSync(join(identity(root), 'journal', '2026-01-02.md'), legacy);
  const key = 'a'.repeat(64);
  assert.equal(journal.append('Grounded recap.', key).status, 'appended');
  const appended = journal.show().body;
  assert.ok(appended.startsWith(legacy));
  assert.ok(!appended.includes('type: journal'));
  assert.equal(journal.append('Grounded recap.', key).status, 'unchanged');
  assert.equal(journal.show().body, appended);
});

test('non-owner identities cannot purge, approve, or reach past their root', (t) => {
  const root = fixture(t, 'alpha');
  refused(
    root,
    'beta',
    ['approve', 'purge', 'facts', id],
    /requires the owner identity/,
  );
  refused(
    root,
    'beta',
    ['purge', 'facts', id, '00000000-0000-4000-8000-000000000000'],
    /requires the owner identity/,
  );
  const beta = new Workspace(root, 'beta');
  assert.equal(zone(beta, join(beta.identityRoot, 'memory')), 'identity');
  assert.equal(zone(beta, join(beta.identityRoot, '..notes')), 'identity');
  assert.throws(
    () => zone(beta, join(root, 'system')),
    /outside this identity workspace/,
  );
  assert.throws(() => zone(beta, '/tmp'), /outside this identity workspace/);
  const alpha = new Workspace(root, 'alpha');
  assert.equal(zone(alpha, join(root, 'system')), 'workspace');
  assert.equal(zone(alpha, join(root, '..notes')), 'workspace');
  assert.equal(zone(alpha, tmpdir()), 'outside');
  assert.throws(() => zone(alpha, '/etc/passwd'), /outside every allowed root/);
  const bundle = join(tmpdir(), `hc-store-bundle-${process.pid}.json`);
  refused(
    root,
    'beta',
    ['archive', 'export', bundle],
    /outside this identity workspace/,
  );
  assert.equal(existsSync(bundle), false);
});

test('purge needs a matching single-use owner approval', (t) => {
  const root = fixture(t, 'alpha');
  refused(
    root,
    'alpha',
    ['purge', 'facts', id, '00000000-0000-4000-8000-000000000000'],
    /not found|already used/,
  );
  const other = ok(root, 'alpha', ['approve', 'purge', 'facts', deskId]);
  refused(
    root,
    'alpha',
    ['purge', 'facts', id, other.id],
    /does not match this action/,
  );
  const token = ok(root, 'alpha', ['approve', 'purge', 'facts', id]);
  const tokenPath = join(
    root,
    'system/hermitcrab/approvals',
    `${token.id}.json`,
  );
  const tokenBytes = readFileSync(tokenPath, 'utf8');
  writeFileSync(tokenPath, tokenBytes + ' '.repeat(8192));
  refused(
    root,
    'alpha',
    ['purge', 'facts', id, token.id],
    /file exceeds size limit/,
  );
  assert.ok(existsSync(join(facts(root), 'tea.md')));
  writeFileSync(tokenPath, tokenBytes);
  assert.equal(
    ok(root, 'alpha', ['purge', 'facts', id, token.id]).status,
    'purged',
  );
  assert.equal(existsSync(join(facts(root), 'tea.md')), false);
  assert.equal(existsSync(versions(root)), false);
  ok(root, 'alpha', ['approve', 'purge', 'facts', deskId]);
  refused(
    root,
    'alpha',
    ['purge', 'facts', id, token.id],
    /already used|not found/,
  );
});

test('archive covers stores and journal, merges only under approval, and reports divergence', (t) => {
  const source = fixture(t);
  ok(source, 'alpha', [
    'store',
    'knowledge',
    'save',
    'Runbook',
    'Restart the daemon.',
  ]);
  ok(source, 'alpha', ['journal', 'append', 'Wrote the runbook.']);
  const [journalDay] = ok(source, 'alpha', ['journal', 'list']);
  const bundle = join(
    mkdtempSync(join(tmpdir(), 'hc-store-bundle-')),
    'alpha.json',
  );
  t.after(() => rmSync(join(bundle, '..'), { recursive: true, force: true }));
  const exported = ok(source, 'alpha', ['archive', 'export', bundle]);
  assert.equal(exported.stores, 2);
  const raw = JSON.parse(readFileSync(bundle, 'utf8'));
  assert.deepEqual(
    raw.stores.map((row) => row.path).sort(),
    [`journal/${journalDay}.md`, 'knowledge/notes/runbook.md'].sort(),
  );

  const target = mkdtempSync(join(tmpdir(), 'hc-store-target-'));
  t.after(() => rmSync(target, { recursive: true, force: true }));
  ok(target, 'alpha', ['init', '--empty']);
  assert.equal(
    ok(target, 'alpha', ['archive', 'import', bundle]).status,
    'imported',
  );
  assert.equal(
    readFileSync(
      join(identity(target), 'knowledge', 'notes', 'runbook.md'),
      'utf8',
    ),
    readFileSync(
      join(identity(source), 'knowledge', 'notes', 'runbook.md'),
      'utf8',
    ),
  );
  assert.equal(
    ok(target, 'alpha', ['archive', 'import', bundle]).status,
    'unchanged',
  );

  ok(source, 'alpha', [
    'store',
    'knowledge',
    'save',
    'Second runbook',
    'Drain the queue.',
  ]);
  const second = join(bundle, '..', 'second.json');
  ok(source, 'alpha', ['archive', 'export', second]);
  refused(
    target,
    'alpha',
    ['archive', 'import', second],
    /owner approval is required/,
  );
  const config = JSON.parse(
    readFileSync(join(target, 'workspace.json'), 'utf8'),
  );
  config.owner = 'alpha';
  writeFileSync(join(target, 'workspace.json'), JSON.stringify(config));
  const token = ok(target, 'alpha', ['approve', 'import', second]);
  const merged = ok(target, 'alpha', ['archive', 'import', second, token.id]);
  assert.equal(merged.status, 'merged');
  assert.equal(merged.imported, 1);
  assert.equal(ok(target, 'alpha', ['store', 'knowledge', 'list']).length, 2);

  const divergent = join(bundle, '..', 'divergent.json');
  const altered = JSON.parse(readFileSync(second, 'utf8'));
  const row = altered.stores.find(
    (item) => item.path === 'knowledge/notes/runbook.md',
  );
  const changed = Buffer.from(
    Buffer.from(row.file.base64, 'base64')
      .toString()
      .replace('Restart', 'Reboot'),
  );
  row.file = {
    bytes: changed.length,
    sha256: sha(changed),
    base64: changed.toString('base64'),
  };
  writeFileSync(divergent, JSON.stringify(altered));
  refused(
    target,
    'alpha',
    ['archive', 'import', divergent],
    /archive conflict knowledge\/notes\/runbook\.md/,
  );
  assert.match(
    readFileSync(
      join(identity(target), 'knowledge', 'notes', 'runbook.md'),
      'utf8',
    ),
    /Restart the daemon/,
  );
  assert.equal(existsSync(join(target, 'system', 'hermitcrab', 'audit')), true);
});

test('record creation rejects unusable provenance and journals stay authorized', async (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  for (const source of ['', '   ', 'two\nlines', 'x'.repeat(501)]) {
    await assert.rejects(
      store.create({
        category: 'facts',
        title: 'Bad provenance',
        body: 'body',
        source,
      }),
      /invalid fact provenance/,
    );
  }
  assert.equal(readdirSync(facts(root)).length, 2);
  const journal = new Journal(new Workspace(root, 'alpha'));
  assert.deepEqual(journal.dates(), []);
  const config = JSON.parse(readFileSync(join(root, 'workspace.json'), 'utf8'));
  config.identities.alpha.active = false;
  writeFileSync(join(root, 'workspace.json'), JSON.stringify(config));
  assert.throws(() => journal.dates(), /identity disabled/);
});

test('a merge writes each record key once when two archive paths share bytes', (t) => {
  const root = fixture(t);
  const bundle = join(
    mkdtempSync(join(tmpdir(), 'hc-store-alias-')),
    'alias.json',
  );
  t.after(() => rmSync(join(bundle, '..'), { recursive: true, force: true }));
  const shared = readFileSync(join(facts(root), 'tea.md'));
  const pack = (raw) => ({
    bytes: raw.length,
    sha256: sha(raw),
    base64: raw.toString('base64'),
  });
  writeFileSync(
    bundle,
    JSON.stringify({
      version: 1,
      workspace: '11111111-1111-4111-8111-111111111111',
      identity: 'alpha',
      memory: [
        { path: 'facts/tea.md', file: pack(shared) },
        { path: `versions/${id}/000000000001.md`, file: pack(shared) },
      ],
      history: pack(Buffer.from('[]')),
    }),
  );
  const target = mkdtempSync(join(tmpdir(), 'hc-store-import-'));
  t.after(() => rmSync(target, { recursive: true, force: true }));
  ok(target, 'alpha', ['init', '--empty']);
  assert.equal(
    ok(target, 'alpha', ['archive', 'import', bundle]).status,
    'imported',
  );
  assert.equal(snapshotCount(target), 1);
  rmSync(versions(target), { recursive: true });
  refused(
    target,
    'alpha',
    ['archive', 'import', bundle],
    /owner approval is required/,
  );
  const token = ok(target, 'alpha', ['approve', 'import', bundle]);
  const merged = ok(target, 'alpha', ['archive', 'import', bundle, token.id]);
  assert.equal(merged.status, 'merged');
  assert.equal(merged.imported, 1);
  assert.equal(snapshotCount(target), 1);
  assert.deepEqual(
    readFileSync(join(facts(target), 'tea.md')),
    readFileSync(join(facts(root), 'tea.md')),
  );
});

test('guidance and record state stay separate before and after reset', (t) => {
  const root = fixture(t);
  mkdirSync(join(identity(root), 'skills', 'fixture'), { recursive: true });
  writeFileSync(join(identity(root), 'GUIDANCE.md'), 'alpha-guidance');
  ok(root, 'alpha', [
    'save',
    'facts',
    'Guidance fact',
    'Guidance stays separate.',
  ]);
  assert.equal(ok(root, 'alpha', ['recall', 'guidance stays']).length, 1);
  assert.match(
    readFileSync(join(identity(root), 'GUIDANCE.md'), 'utf8'),
    /alpha-guidance/,
  );
  assert.equal(ok(root, 'beta', ['recall', 'guidance stays']).length, 0);
});

test('knowledge is a library: collections place records, hand-filed folders count, and doctor reports strays', (t) => {
  const root = fixture(t);
  const books = join(identity(root), 'knowledge', 'books');
  const created = ok(root, 'alpha', [
    'store',
    'knowledge',
    'save',
    'Shipping manifest',
    'MANIFEST_551 teal crates.',
    '--collection',
    'docs',
  ]);
  assert.equal(created.status, 'created');
  assert.equal(created.collection, 'docs');
  const raw = readFileSync(
    join(identity(root), 'knowledge', 'docs', 'shipping-manifest.md'),
    'utf8',
  );
  assert.match(raw, /collection: docs/);
  assert.match(raw, /journal: ['"]?\[\[\d{4}-\d{2}-\d{2}\]\]['"]?/);
  const defaulted = ok(root, 'alpha', [
    'store',
    'knowledge',
    'save',
    'Loose note',
    'LOOSE_882 body.',
  ]);
  assert.equal(defaulted.collection, 'notes');
  assert.ok(
    existsSync(join(identity(root), 'knowledge', 'notes', 'loose-note.md')),
  );
  refused(
    root,
    'alpha',
    [
      'store',
      'knowledge',
      'save',
      'Bad collection',
      'BAD_663 body.',
      '--collection',
      'papers',
    ],
    /invalid knowledge collection/,
  );

  // A record filed by hand, with no collection field, follows its folder.
  const handId = '448cede0-ec61-42b1-83c0-95bd861533c1';
  mkdirSync(books, { recursive: true });
  writeFileSync(
    join(books, 'filed.md'),
    `---\nid: ${handId}\ntitle: Filed by hand\n---\n\nBOOK_732 body.\n`,
  );
  const listed = ok(root, 'alpha', ['store', 'knowledge', 'list']);
  assert.equal(listed.find((row) => row.id === handId).collection, 'books');
  assert.equal(
    ok(root, 'alpha', ['store', 'knowledge', 'show', handId]).collection,
    'books',
  );
  const filed = join(books, 'filed.md');
  const filedBytes = readFileSync(filed);
  assert.equal(
    ok(root, 'alpha', ['store', 'knowledge', 'remove', handId]).status,
    'removed',
  );
  assert.equal(existsSync(filed), false);
  assert.deepEqual(
    readFileSync(
      join(
        root,
        'system/hermitcrab/trash/alpha',
        `knowledge-${handId}-books-filed.md`,
      ),
    ),
    filedBytes,
  );

  // A malformed record is reported instead of being skipped, and doctor names it.
  writeFileSync(join(identity(root), 'knowledge', 'stray.txt'), 'not a record');
  writeFileSync(
    join(identity(root), 'knowledge', 'unreadable.md'),
    'no frontmatter here',
  );
  mkdirSync(join(identity(root), 'knowledge', 'notes', 'deeper'), {
    recursive: true,
  });
  writeFileSync(
    join(identity(root), 'knowledge', 'notes', 'deeper', 'buried.md'),
    '---\nid: 448cede0-ec61-42b1-83c0-95bd861533c2\ntitle: Buried\n---\n\nBURIED_481 body.\n',
  );
  refused(root, 'alpha', ['store', 'knowledge', 'list'], /frontmatter/);
  const model = run(root, 'alpha', [
    'model',
    'add',
    'local',
    'ollama',
    'lfm3:1.7b',
    '--default',
    '--json',
  ]);
  assert.equal(model.status, 0, model.stderr);
  const report = ok(root, 'alpha', ['doctor', '--json']);
  const tidy = report.checks.find((row) => row.id === 'workspace-tidy');
  assert.equal(tidy.status, 'warn');
  assert.match(tidy.detail, /unreadable\.md/);
  assert.match(tidy.detail, /stray\.txt/);
  assert.match(tidy.detail, /deeper/);
  rmSync(join(identity(root), 'knowledge', 'unreadable.md'));
  assert.equal(
    ok(root, 'alpha', ['store', 'knowledge', 'list']).some(
      (row) => row.title === 'Buried',
    ),
    false,
    'a record below a collection stays out of view',
  );
});
