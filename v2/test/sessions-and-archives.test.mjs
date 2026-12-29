import assert from 'node:assert/strict';
import { pauseChild, scripting } from './cli-fixture.mjs';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import {
  createRegistry,
  Harness,
  ROOT_CONVERSATION_ID,
} from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { MemoryStore } from '../dist/memory/store.js';
import { openRuntime, prefixFor } from '../dist/pi/runtime.js';
import {
  historyBytes,
  readTranscriptEntry,
  sessionView,
  sourceEntry,
} from '../dist/pi/sessions.js';
import { sha, Workspace } from '../dist/workspace.js';

const childHost = fileURLToPath(new URL('child.mjs', import.meta.url));
const fixture = fileURLToPath(new URL('fixture', import.meta.url));
const id = '448cede0-ec61-42b1-83c0-95bd861533a4';
const desk = '448cede0-ec61-42b1-83c0-95bd861533b5';
const env = {
  ...process.env,
  OPENROUTER_API_KEY: '',
  NODE_OPTIONS: '',
  HC_TEST_NETWORK: 'deny',
  HC_TEST_PAUSE: '',
};
const ollama = 'lfm3:1.7b';
const identity = (root, slug = 'alpha') => join(root, 'identities', slug);
const memory = (root, ...parts) =>
  join(
    ['versions', 'forgotten', 'forgotten.md'].includes(parts[0])
      ? join(root, 'system/hermitcrab/alpha')
      : identity(root),
    'memory',
    ...parts,
  );
const fact = (root, name = 'tea.md') => memory(root, 'facts', name);
const manifest = (root) =>
  readdirSync(memory(root), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => [
      join(e.parentPath, e.name).slice(memory(root).length + 1),
      sha(readFileSync(join(e.parentPath, e.name))),
    ])
    .sort();
const temp = (t, source) => {
  const dir = mkdtempSync(join(tmpdir(), 'hc-sessions-and-archives-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  if (source) cpSync(source, dir, { recursive: true });
  return dir;
};

const argv = (root, slug, args) => [
  '--disable-warning=ExperimentalWarning',
  childHost,
  '--workspace',
  root,
  '--identity',
  slug,
  ...scripting(args),
];
function runAt(root, slug, ...args) {
  const r = spawnSync(process.execPath, argv(root, slug, args), {
    env,
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.ifError(r.error);
  assert.doesNotMatch(r.stderr, /NETWORK_ATTEMPT/);
  return r;
}
function ok(root, ...args) {
  return json(runAt(root, 'alpha', ...args));
}
function json(result) {
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
function refused(result, pattern) {
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, pattern);
  assert.equal(result.stdout, '');
}
const readJson = (file) => JSON.parse(readFileSync(file));
const pack = (raw) => ({
  bytes: raw.length,
  sha256: sha(raw),
  base64: raw.toString('base64'),
});

function pause(t, root, step, args) {
  return pauseChild(t, argv(root, 'alpha', args), env, step);
}

test(
  'a configured model runs turns in one session, keeps its binding, and resumes an interrupted correction',
  { timeout: 25_000 },
  async (t) => {
    const root = temp(t, fixture);
    const config = join(root, 'workspace.json');
    const settings = readJson(config);
    const selected = { provider: 'scripted', modelId: 'fixture' };
    settings.identities.alpha.model = selected;
    writeFileSync(config, JSON.stringify(settings));
    const turn = (request, prompt) =>
      json(
        runAt(root, 'alpha', 'turn', 'scripted', 'fixture', request, prompt),
      );
    assert.equal(turn('chat-1', 'first line').status, 'done');
    assert.equal(turn('chat-2', 'second line').status, 'done');
    const [{ ref }] = ok(root, 'session', 'list');

    const original = readFileSync(fact(root));
    const snapshots = memory(root, 'versions', id);
    const kill = await pause(t, root, 'rename', [
      'turn',
      'scripted',
      'fixture',
      'chat-3',
      JSON.stringify({
        id,
        body: 'Synthetic interactive correction.',
        replace: 'ALPHA_PRIVATE prefers black tea.',
        reason: 'The user corrected the tea preference.',
      }),
    ]);
    await kill();
    const changed = readFileSync(fact(root));
    assert.notDeepEqual(changed, original);
    assert.match(changed.toString('utf8'), /See \[\[fixture-note\]\]\./);
    assert.deepEqual(
      readFileSync(join(snapshots, '000000000002.md')),
      original,
    );

    const reader = await openRuntime(
      new MemoryStore(new Workspace(root, 'alpha')),
      undefined,
    );
    let token;
    try {
      const pending = (await reader.harness.inspect(ctx)).submissions.find(
        (row) => row.type === 'input',
      );
      assert.ok(pending, 'interrupted submission is missing');
      token = `${new Workspace(root, 'alpha').binding.workspace}:alpha:${pending.id}`;
    } finally {
      await reader.close();
    }
    const resumed = json(
      runAt(root, 'alpha', 'resume', 'scripted', 'fixture', token),
    );
    assert.equal(resumed.status, 'done');
    assert.deepEqual(readdirSync(snapshots).sort(), [
      '000000000001.md',
      '000000000002.md',
    ]);
    assert.deepEqual(readFileSync(fact(root)), changed);
    const view = ok(root, 'session', 'show', ref);
    assert.deepEqual(
      view.entries.filter((e) => e.kind === 'user').map((e) => e.text),
      [
        'first line',
        'second line',
        JSON.stringify({
          id,
          body: 'Synthetic interactive correction.',
          replace: 'ALPHA_PRIVATE prefers black tea.',
          reason: 'The user corrected the tea preference.',
        }),
      ],
    );

    // Updating the default must not affect the existing conversation or its pending work.
    settings.identities.alpha.model = {
      provider: 'openrouter',
      modelId: 'openai/gpt-4.1-mini',
    };
    writeFileSync(config, JSON.stringify(settings));
    refused(
      runAt(root, 'alpha', 'session', 'new'),
      /OpenRouter consent required/,
    );
    assert.equal(ok(root, 'session', 'list').length, 1);
    settings.identities.alpha.model = selected;
    writeFileSync(config, JSON.stringify(settings));
    const other = ok(root, 'session', 'new', 'scripted', 'fixture').ref;
    assert.equal(
      json(
        runAt(
          root,
          'alpha',
          'session',
          'turn',
          other,
          'scripted',
          'fixture',
          'chat-4',
          'second session',
        ),
      ).status,
      'done',
    );
    refused(
      runAt(
        root,
        'beta',
        'session',
        'turn',
        other,
        'scripted',
        'fixture',
        'chat-5',
        'foreign',
      ),
      /live session not found/,
    );
  },
);

test('chat rejects absent and malformed defaults; explicit sessions accept configured ids', (t) => {
  const root = temp(t, fixture);
  const config = join(root, 'workspace.json');
  const settings = readJson(config);
  // No model yet: chat walks through setup instead of refusing.
  const bare = runAt(root, 'alpha', 'chat');
  assert.equal(bare.status, 1);
  assert.match(bare.stderr, /Where should your assistant run its model/);
  assert.doesNotMatch(bare.stderr, /no model configured/);
  settings.identities.alpha.model = {
    provider: 'scripted',
    modelId: 'fixture',
    secret: 'synthetic-secret',
  };
  writeFileSync(config, JSON.stringify(settings));
  const invalid = runAt(root, 'alpha', 'chat');
  refused(invalid, /invalid model ref/);
  assert.doesNotMatch(invalid.stderr, /synthetic-secret/);
  settings.identities.alpha.model = {
    provider: 'ollama',
    modelId: 'local/custom:tag',
  };
  writeFileSync(config, JSON.stringify(settings));
  assert.match(ok(root, 'session', 'new').ref, /:alpha:/);
  assert.equal(ok(root, 'session', 'list').length, 1);
});

test(
  'offline archive preserves exact memory, suppression and a Pi entry across reset, relocation and re-export',
  { timeout: 30_000 },
  (t) => {
    const source = temp(t, fixture);
    const target = temp(t);
    const bundle = join(temp(t), 'alpha.json');
    ok(
      source,
      'turn',
      'scripted',
      'fixture',
      'source-a',
      'source-alpha-canary',
    );
    json(
      runAt(
        source,
        'beta',
        'turn',
        'scripted',
        'fixture',
        'source-b',
        'source-beta-canary',
      ),
    );
    const [{ ref, live }] = ok(
      source,
      'session',
      'search',
      'source-alpha-canary',
    );
    assert.equal(live, true);
    const session = ref.slice(0, ref.lastIndexOf(':'));
    refused(runAt(source, 'beta', 'session', 'show', ref), /session not found/);
    const path = fact(source);
    const original = readFileSync(path, 'utf8')
      .replace('fixture:synthetic-note', `pi:${ref}`)
      .replaceAll('\n', '\r\n');
    writeFileSync(path, original);
    renameSync(path, fact(source, 'renamed.md'));
    let view = ok(source, 'show', id);
    assert.match(view.frontmatter, new RegExp(ref));
    ok(
      source,
      'correct',
      id,
      view.revision,
      'Synthetic updated tea preference.\n',
    );
    ok(source, 'forget', desk);
    assert.equal(ok(source, 'session', 'reset', session).status, 'reset');
    assert.equal(
      ok(source, 'session', 'show', ref).text,
      'source-alpha-canary',
    );
    assert.equal(
      ok(source, 'session', 'export', session).entries.at(-1).kind,
      'reset',
    );
    const before = manifest(source);
    const exported = ok(source, 'archive', 'export', bundle);
    assert.equal(exported.unresolvedReferences, 0);
    assert.equal(exported.sessions, 1);
    const archive = readJson(bundle);
    const payload = Buffer.from(archive.history.base64, 'base64').toString();
    assert.doesNotMatch(
      payload,
      /source-beta-canary|pi.system|pi.provider|byTaskId/,
    );
    assert.deepEqual(Object.keys(archive).sort(), [
      'history',
      'identity',
      'memory',
      'version',
      'workspace',
    ]);
    const { id: destination } = ok(target, 'init', '--empty');
    assert.notEqual(destination, archive.workspace);
    assert.equal(ok(target, 'archive', 'import', bundle).status, 'imported');
    assert.equal(
      existsSync(join(target, 'system', 'hermitcrab', 'pi.sqlite')),
      false,
    );
    assert.deepEqual(manifest(target), before);
    assert.deepEqual(
      ok(target, 'list').map((r) => r.id),
      [id],
    );
    refused(runAt(target, 'alpha', 'show', desk), /fact not found/);
    view = ok(target, 'session', 'show', ref);
    assert.deepEqual(view, {
      kind: 'user',
      text: 'source-alpha-canary',
      id: Number(ref.split(':').at(-1)),
      live: false,
      ref,
    });
    const imported = ok(target, 'session', 'export', session);
    assert.equal(imported.ref, session);
    assert.equal(imported.live, false);
    refused(
      runAt(
        target,
        'alpha',
        'session',
        'show',
        ref.replace(archive.workspace, destination),
      ),
      /session not found/,
    );
    refused(
      runAt(
        target,
        'alpha',
        'session',
        'export',
        session.replace(archive.workspace, destination),
      ),
      /session not found/,
    );
    refused(
      runAt(target, 'alpha', 'session', 'reset', session),
      /live session not found/,
    );
    refused(
      runAt(
        target,
        'alpha',
        'session',
        'turn',
        session,
        'scripted',
        'fixture',
        'bad',
        'no',
      ),
      /live session not found/,
    );
    assert.equal(ok(target, 'archive', 'import', bundle).status, 'unchanged');
    assert.deepEqual(manifest(target), before);
    const relocated = fact(target, 'different-filename.md');
    renameSync(fact(target, 'renamed.md'), relocated);
    assert.equal(ok(target, 'archive', 'import', bundle).status, 'unchanged');
    assert.equal(existsSync(fact(target, 'renamed.md')), false);
    const copy = join(temp(t), 're-export.json');
    assert.equal(ok(target, 'archive', 'export', copy).unresolvedReferences, 0);
    assert.equal(
      Buffer.from(readJson(copy).history.base64, 'base64').toString(),
      payload,
    );
    const snapshot = readFileSync(
      memory(target, 'versions', id, '000000000002.md'),
    );
    assert.deepEqual(snapshot, Buffer.from(original));
    assert.equal(ok(target, 'undo', id, '2').status, 'corrected');
    assert.deepEqual(readFileSync(relocated), snapshot);
    assert.equal(ok(target, 'restore', desk).status, 'restored');
    assert.equal(ok(target, 'show', desk).id, desk);
  },
);

test(
  'archive merges disjoint histories with evidence, idempotence and interrupted-write preservation',
  { timeout: 45_000 },
  async (t) => {
    const source = temp(t, fixture);
    ok(source, 'turn', 'scripted', 'fixture', 'first', 'FIRST_HISTORY_CANARY');
    const [{ ref: firstRef }] = ok(
      source,
      'session',
      'search',
      'FIRST_HISTORY_CANARY',
    );
    const { ref: secondSession } = ok(
      source,
      'session',
      'new',
      'scripted',
      'fixture',
    );
    ok(
      source,
      'session',
      'turn',
      secondSession,
      'scripted',
      'fixture',
      'second',
      'SECOND_HISTORY_CANARY',
    );
    const [{ ref: secondRef }] = ok(
      source,
      'session',
      'search',
      'SECOND_HISTORY_CANARY',
    );
    for (const [name, ref] of [
      ['tea.md', firstRef],
      ['desk.md', secondRef],
    ]) {
      const path = fact(source, name);
      writeFileSync(
        path,
        readFileSync(path, 'utf8').replace(
          'fixture:synthetic-note',
          `pi:${ref}`,
        ),
      );
    }
    const full = join(temp(t), 'full.json');
    assert.equal(ok(source, 'archive', 'export', full).unresolvedReferences, 0);
    const value = readJson(full);
    const rows = JSON.parse(Buffer.from(value.history.base64, 'base64'));
    assert.equal(rows.length, 2);
    const bundles = rows.map((row, i) => {
      const path = join(temp(t), `${i}.json`);
      writeFileSync(
        path,
        JSON.stringify({
          ...value,
          memory: value.memory.filter(
            ({ path }) => path === `facts/${i ? 'desk' : 'tea'}.md`,
          ),
          history: pack(Buffer.from(JSON.stringify([row]))),
        }),
      );
      return path;
    });
    const target = temp(t);
    ok(target, 'init', '--empty');
    assert.equal(
      ok(target, 'archive', 'import', bundles[0]).status,
      'imported',
    );
    ok(target, 'users', 'add', 'beta', '--json');
    const historyPath = join(target, 'system/hermitcrab/alpha/history.json');
    const before = readFileSync(historyPath);
    const beforeMemory = manifest(target);
    const conflict = join(temp(t), 'conflict.json');
    writeFileSync(
      conflict,
      JSON.stringify({
        ...readJson(bundles[1]),
        history: pack(
          Buffer.from(
            JSON.stringify([
              {
                ...rows[0],
                entries: [{ ...rows[0].entries[0], text: 'CONFLICT' }],
              },
              rows[1],
            ]),
          ),
        ),
      }),
    );
    const conflictToken = ok(target, 'approve', 'import', conflict).id;
    refused(
      runAt(target, 'alpha', 'archive', 'import', conflict, conflictToken),
      /archive conflict session/,
    );
    assert.deepEqual(readFileSync(historyPath), before);
    assert.deepEqual(manifest(target), beforeMemory);

    // Exercise the real atomic-publish seam in a disposable CLI process, both a
    // failed rename (rollback) and SIGKILL after the replacement is staged.
    const interrupt = (mode, token) =>
      spawnSync(
        process.execPath,
        [
          '--disable-warning=ExperimentalWarning',
          '--input-type=module',
          '-e',
          `
        import fs from 'node:fs';
        import { syncBuiltinESMExports } from 'node:module';
        import { main } from ${JSON.stringify(new URL('../dist/cli.js', import.meta.url).href)};
        const rename = fs.renameSync;
        fs.renameSync = (from, to) => {
          if (to === ${JSON.stringify(historyPath)}) {
            if (${JSON.stringify(mode)} === 'kill') process.kill(process.pid, 'SIGKILL');
            throw new Error('synthetic history rename failure');
          }
          return rename(from, to);
        };
        syncBuiltinESMExports();
        process.exitCode = await main(${JSON.stringify(['--workspace', target, '--identity', 'alpha', 'archive', 'import', bundles[1], token])});
      `,
        ],
        { env, encoding: 'utf8', timeout: 10_000 },
      );
    const failedToken = ok(target, 'approve', 'import', bundles[1]).id;
    const failed = interrupt('fail', failedToken);
    assert.ifError(failed.error);
    refused(failed, /archive merge failed; additions rolled back/);
    assert.deepEqual(readFileSync(historyPath), before);
    assert.deepEqual(manifest(target), beforeMemory);
    refused(
      runAt(target, 'alpha', 'archive', 'import', bundles[1], failedToken),
      /already used/,
    );
    const killedToken = ok(target, 'approve', 'import', bundles[1]).id;
    const killed = interrupt('kill', killedToken);
    assert.ifError(killed.error);
    assert.equal(killed.signal, 'SIGKILL', killed.stderr);
    assert.deepEqual(readFileSync(historyPath), before);
    assert.equal(
      ok(target, 'session', 'show', firstRef).text,
      'FIRST_HISTORY_CANARY',
    );
    refused(
      runAt(target, 'alpha', 'session', 'show', secondRef),
      /session not found/,
    );

    const token = ok(target, 'approve', 'import', bundles[1]).id;
    const merged = ok(target, 'archive', 'import', bundles[1], token);
    assert.equal(merged.status, 'merged');
    assert.ok(merged.imported > 0);
    assert.equal(merged.unresolvedReferences, 0);
    assert.equal(ok(target, 'session', 'list').length, 2);
    for (const [recordId, ref, text] of [
      [id, firstRef, 'FIRST_HISTORY_CANARY'],
      [desk, secondRef, 'SECOND_HISTORY_CANARY'],
    ]) {
      const record = ok(target, 'show', recordId);
      assert.match(record.frontmatter, new RegExp(`pi:${ref}`));
      assert.deepEqual(ok(target, 'session', 'show', ref), {
        kind: 'user',
        text,
        id: Number(ref.split(':').at(-1)),
        live: false,
        ref,
      });
      assert.deepEqual(
        await sourceEntry(
          new Workspace(target, 'alpha'),
          undefined,
          `pi:${ref}`,
        ),
        {
          status: 'resolved',
          ref,
          live: false,
          entry: text,
        },
      );
      assert.deepEqual(
        await sourceEntry(
          new Workspace(target, 'beta'),
          undefined,
          `pi:${ref}`,
        ),
        {
          status: 'unresolved',
          reason: 'foreign source',
        },
      );
      refused(
        runAt(target, 'beta', 'session', 'show', ref),
        /session not found/,
      );
    }
    const after = readFileSync(historyPath);
    const afterMemory = manifest(target);
    assert.equal(
      ok(target, 'archive', 'import', bundles[1]).status,
      'unchanged',
    );
    assert.equal(
      ok(target, 'archive', 'import', bundles[0]).status,
      'unchanged',
    );
    assert.deepEqual(readFileSync(historyPath), after);
    assert.deepEqual(manifest(target), afterMemory);

    // Individually valid incoming histories must also fit after merging.
    const extra = { ref: `${value.workspace}:alpha:999`, entries: [] };
    const large = { ...extra, entries: [{ id: 1, kind: 'user', text: '' }] };
    large.entries[0].text = 'x'.repeat(
      historyBytes - Buffer.byteLength(JSON.stringify([large])),
    );
    const limits = [
      [
        Array.from({ length: 499 }, (_, i) => ({
          ...extra,
          ref: `${value.workspace}:alpha:${i + 1000}`,
        })),
        /invalid portable history/,
      ],
      [
        [
          {
            ...extra,
            entries: Array.from({ length: 20_000 }, (_, i) => ({
              id: i + 1,
              kind: 'user',
              text: 'x',
            })),
          },
        ],
        /invalid portable history entry/,
      ],
      [[large], /archive history exceeds limits/],
    ];
    for (const [history, error] of limits) {
      const path = join(temp(t), 'limit.json');
      writeFileSync(
        path,
        JSON.stringify({
          ...readJson(bundles[1]),
          history: pack(Buffer.from(JSON.stringify(history))),
        }),
      );
      const approval = ok(target, 'approve', 'import', path).id;
      refused(
        runAt(target, 'alpha', 'archive', 'import', path, approval),
        error,
      );
      assert.deepEqual(readFileSync(historyPath), after);
      assert.deepEqual(manifest(target), afterMemory);
    }
    const copy = join(temp(t), 'copy.json');
    assert.equal(ok(target, 'archive', 'export', copy).unresolvedReferences, 0);
    assert.equal(
      existsSync(join(target, 'system/hermitcrab/pi.sqlite')),
      false,
    );
  },
);

test(
  'native archive preflight rejects unsafe targets, malformed records and divergent same-ID data',
  { timeout: 20_000 },
  (t) => {
    const source = temp(t, fixture);
    const target = temp(t);
    const paths = temp(t);
    const bundle = join(paths, 'good.json');
    ok(source, 'archive', 'export', bundle);
    refused(
      runAt(source, 'alpha', 'archive', 'export', bundle),
      /workspace operation failed/,
    );
    const original = readFileSync(bundle);
    ok(target, 'init', '--empty');
    const seedPath = join(
      target,
      'system/hermitcrab/alpha/onboarding/state.json',
    );
    const seed = readFileSync(seedPath);
    const altered = join(paths, 'altered.json');
    const missing = join(paths, 'missing', 'archive.json');
    refused(
      runAt(source, 'alpha', 'archive', 'export', missing),
      /canonical parent/,
    );
    refused(
      runAt(target, 'alpha', 'archive', 'import', missing),
      /canonical parent/,
    );
    for (const invalid of [
      'provenance: null',
      'provenance: [true]',
      'provenance: [{ source: " " }]',
    ]) {
      const raw = readFileSync(fact(source), 'utf8').replace(
        'provenance:\n  - source: fixture:synthetic-note',
        invalid,
      );
      writeFileSync(fact(source), raw);
      refused(
        runAt(source, 'alpha', 'archive', 'export', altered),
        /invalid fact provenance/,
      );
      assert.equal(existsSync(altered), false);
      const value = JSON.parse(original);
      const row = value.memory.find((row) => row.path === 'facts/tea.md');
      const restore = Buffer.from(row.file.base64, 'base64');
      row.file = pack(Buffer.from(raw));
      writeFileSync(altered, JSON.stringify(value));
      refused(
        runAt(target, 'alpha', 'archive', 'import', altered),
        /invalid fact provenance/,
      );
      assert.deepEqual(readdirSync(identity(target)), []);
      assert.deepEqual(readFileSync(seedPath), seed);
      writeFileSync(fact(source), restore);
      rmSync(altered);
    }
    for (const [edit, error] of [
      [
        (b) => {
          b.version++;
        },
        /version or scope/,
      ],
      [
        (b) => {
          b.identity = 'beta';
        },
        /version or scope/,
      ],
      [
        (b) => {
          b.memory[0].path = 'facts/../bad.md';
        },
        /archive path/,
      ],
      [
        (b) => {
          b.memory[0].path = 'facts/back\\slash.md';
        },
        /unsupported memory record/,
      ],
      [
        (b) => {
          b.memory[0].file.sha256 = '0'.repeat(64);
        },
        /integrity mismatch/,
      ],
      [
        (b) => {
          b.memory[0].file.base64 = b.memory[0].file.base64.replace(/^./, ' ');
        },
        /integrity mismatch/,
      ],
      [
        (b) => {
          b.memory.push({ ...b.memory[0], path: 'facts/duplicate.md' });
        },
        /ambiguous memory record/,
      ],
      [
        (b) => {
          b.history = pack(
            Buffer.from(
              JSON.stringify([{ ref: `${b.workspace}:beta:1`, entries: [] }]),
            ),
          );
        },
        /invalid history scope/,
      ],
      [
        (b) => {
          b.history = pack(
            Buffer.from(
              JSON.stringify([
                {
                  ref: `${b.workspace}:alpha:1`,
                  entries: [{ id: 1, kind: 'user', text: 'x', task: 'y' }],
                },
              ]),
            ),
          );
        },
        /invalid portable history entry/,
      ],
    ]) {
      const value = JSON.parse(original);
      edit(value);
      writeFileSync(altered, JSON.stringify(value));
      refused(runAt(target, 'alpha', 'archive', 'import', altered), error);
      assert.deepEqual(readdirSync(identity(target)), []);
      assert.deepEqual(readFileSync(seedPath), seed);
    }
    symlinkSync(bundle, join(paths, 'symlink'));
    refused(
      runAt(target, 'alpha', 'archive', 'import', join(paths, 'symlink')),
      /archive path must be outside the workspace with a canonical parent/,
    );
    assert.equal(ok(target, 'archive', 'import', bundle).status, 'imported');
    const edited = readFileSync(fact(target), 'utf8').replace(
      'black tea',
      'coffee',
    );
    writeFileSync(fact(target), edited);
    const before = manifest(target);
    refused(
      runAt(target, 'alpha', 'archive', 'import', bundle),
      /archive conflict fact:.*existing.*incoming/,
    );
    assert.deepEqual(manifest(target), before);
    assert.deepEqual(readFileSync(bundle), original);
    const snapshot = memory(target, 'versions', id, '000000000001.md');
    const exactSnapshot = readFileSync(snapshot);
    writeFileSync(
      fact(target),
      Buffer.from(
        readJson(bundle).memory.find((row) => row.path === 'facts/tea.md').file
          .base64,
        'base64',
      ),
    );
    writeFileSync(snapshot, exactSnapshot.toString().replace('tea', 'coffee'));
    refused(
      runAt(target, 'alpha', 'archive', 'import', bundle),
      /archive conflict version:/,
    );
    writeFileSync(snapshot, exactSnapshot);
    ok(target, 'forget', id);
    const forgotten = manifest(target);
    refused(
      runAt(target, 'alpha', 'archive', 'import', bundle),
      /different suppression state/,
    );
    assert.deepEqual(manifest(target), forgotten);
  },
);

test(
  'SIGKILL at archive staging preserves the init seed and retry publishes suppressed state once',
  { timeout: 20_000 },
  async (t) => {
    const source = temp(t, fixture);
    const target = temp(t);
    const bundle = join(temp(t), 'forgotten.json');
    const partial = await pause(t, source, 'forget-ledger', ['forget', id]);
    await partial();
    refused(
      runAt(source, 'alpha', 'archive', 'export', bundle),
      /unresolved suppression state/,
    );
    assert.equal(existsSync(bundle), false);
    ok(source, 'forget', id);
    ok(source, 'archive', 'export', bundle);
    ok(target, 'init', '--empty');
    const seedPath = join(
      target,
      'system/hermitcrab/alpha/onboarding/state.json',
    );
    const seed = readFileSync(seedPath);
    const kill = await pause(t, target, 'archive-staged', [
      'archive',
      'import',
      bundle,
    ]);
    assert.deepEqual(readdirSync(identity(target)), []);
    assert.deepEqual(readFileSync(seedPath), seed);
    refused(
      runAt(target, 'alpha', 'save', 'facts', 'Concurrent', 'write'),
      /already has a writer/,
    );
    await kill();
    assert.deepEqual(ok(target, 'session', 'list'), []);
    assert.deepEqual(readFileSync(seedPath), seed);
    assert.equal(ok(target, 'archive', 'import', bundle).status, 'imported');
    assert.deepEqual(readFileSync(seedPath), seed);
    assert.equal(ok(target, 'onboarding', 'status').status, 'active');
    assert.equal(ok(target, 'archive', 'import', bundle).status, 'unchanged');
    assert.deepEqual(manifest(target), manifest(source));
    refused(runAt(target, 'alpha', 'show', id), /fact not found/);
  },
);

test(
  'owner can use multiple Pi sessions, page beyond 200 entries, and reset without changing original recoverable work',
  { timeout: 25_000 },
  async (t) => {
    const root = temp(t, fixture);
    ok(root, 'turn', 'scripted', 'fixture', 'root-request', 'root-only');
    const [rootSession] = ok(root, 'session', 'list');
    const { ref } = ok(root, 'session', 'new', 'scripted', 'fixture');
    assert.notEqual(ref, rootSession.ref);
    for (const [operation, args] of [
      ['turn', ['req', 'text']],
      ['resume', ['token']],
    ]) {
      refused(
        runAt(
          root,
          'alpha',
          'session',
          operation,
          '',
          'scripted',
          'fixture',
          ...args,
        ),
        /usage:.*session turn REF/,
      );
      refused(
        runAt(
          root,
          'alpha',
          'session',
          operation,
          'not-a-ref',
          'scripted',
          'fixture',
          ...args,
        ),
        /invalid session or entry reference/,
      );
      refused(
        runAt(
          root,
          'beta',
          'session',
          operation,
          ref,
          'scripted',
          'fixture',
          ...args,
        ),
        /live session not found/,
      );
    }
    assert.equal(
      ok(
        root,
        'session',
        'turn',
        ref,
        'scripted',
        'fixture',
        'root-request',
        'second-session-only',
      ).status,
      'done',
    );
    let view = ok(root, 'session', 'show', ref);
    assert.match(JSON.stringify(view), /second-session-only/);
    assert.doesNotMatch(JSON.stringify(view), /root-only/);
    const ws = new Workspace(root, 'alpha');
    const storage = await openNodeSqliteStorage(ws.database, {
      prefix: prefixFor('alpha'),
    });
    const harness = await Harness.open(
      storage,
      { registry: createRegistry(), models: createModels() },
      ctx,
    );
    let forkRef;
    try {
      const conv = await harness.conversation(ROOT_CONVERSATION_ID, ctx);
      const last = await conv.commit(async (tx) => {
        for (let i = 0; i < 215; i++)
          await tx.appendEntry(conv.id, {
            kind: 'pi.user',
            model: [
              { role: 'user', content: `page-record-${i}`, timestamp: 0 },
            ],
          });
        return tx.appendEntry(conv.id, {
          kind: 'pi.user',
          model: [{ role: 'user', content: 'fork-seed', timestamp: 0 }],
        });
      }, ctx);
      const fork = await conv.fork(
        last.id,
        { ownership: { kind: 'ownerless' } },
        ctx,
      );
      forkRef = `${ws.binding.workspace}:alpha:${fork.id}`;
    } finally {
      await harness.close(ctx);
    }
    const [late] = ok(root, 'session', 'search', 'page-record-214');
    assert.equal(ok(root, 'session', 'show', late.ref).text, 'page-record-214');
    assert.ok(ok(root, 'session', 'list').every((row) => row.ref !== forkRef));
    refused(
      runAt(root, 'alpha', 'session', 'show', forkRef),
      /session not found/,
    );
    const boundary = await pause(t, root, 'rename', [
      'session',
      'turn',
      ref,
      'scripted',
      'fixture',
      'pending',
      JSON.stringify({
        id,
        body: 'Synthetic change.',
        replace: 'ALPHA_PRIVATE prefers black tea.',
        reason: 'The user corrected the tea preference.',
      }),
    ]);
    const stopped = await boundary();
    const token = /^submission (.+)$/m.exec(stopped)?.[1];
    assert.ok(token, 'submission marker missing');
    refused(runAt(root, 'alpha', 'session', 'reset', ref), /pending turn/);
    refused(
      runAt(
        root,
        'alpha',
        'archive',
        'export',
        join(temp(t), 'while-pending.json'),
      ),
      /pending turn/,
    );
    refused(
      runAt(root, 'alpha', 'resume', 'scripted', 'fixture', token),
      /wrong conversation binding/,
    );
    assert.equal(
      ok(root, 'session', 'resume', ref, 'scripted', 'fixture', token).status,
      'done',
    );
    assert.equal(ok(root, 'session', 'reset', ref).status, 'reset');
    view = ok(root, 'session', 'show', ref);
    assert.equal(view.entries.at(-1).kind, 'reset');
  },
);

test('session views count raw scans separately from projected history', async (t) => {
  const ws = new Workspace(temp(t, fixture), 'alpha');
  let raw = 20_001;
  const harness = {
    commit: (fn) =>
      fn({
        scanConversations: () => ({ items: [{ id: ROOT_CONVERSATION_ID }] }),
      }),
    conversation: () => ({
      entries: (_, limit, start = 0) => {
        const end = Math.min(start + limit, raw + 1);
        const items = Array.from({ length: end - start }, (_, i) =>
          start + i < raw
            ? { kind: 'pi.system' }
            : {
                id: raw + 1,
                kind: 'pi.user',
                model: [{ role: 'user', content: 'projected canary' }],
              },
        );
        return { items, next: end <= raw ? end : undefined };
      },
    }),
  };
  const [session] = await sessionView(ws, harness, 'list');
  assert.equal(session.entries, 1);
  const [entry] = await sessionView(ws, harness, 'search', 'projected canary');
  assert.equal(entry.ref, `${session.ref}:${raw + 1}`);
  raw = 100_001;
  await assert.rejects(
    sessionView(ws, harness, 'list'),
    /raw entry scan limit/,
  );
});

test(
  'Pi resumes with persisted owner guidance; fresh requests are scoped and reset excludes prior context',
  { timeout: 20_000 },
  async (t) => {
    const root = temp(t, fixture);
    const guide = join(identity(root), 'GUIDANCE.md');
    const skill = join(identity(root), 'skills', 'fixture');
    mkdirSync(skill, { recursive: true });
    writeFileSync(guide, 'alpha-old-guidance');
    writeFileSync(join(identity(root, 'beta'), 'GUIDANCE.md'), 'beta-guidance');
    writeFileSync(join(skill, 'SKILL.md'), 'alpha-only-skill');
    writeFileSync(join(skill, '..', 'enabled.json'), '["fixture"]');
    const stop = await pause(t, root, 'fetch', [
      'turn',
      'ollama',
      ollama,
      'guide-restart',
      'before-reset-context',
    ]);
    const token = /^submission (.+)$/m.exec(await stop())?.[1];
    assert.ok(token, 'submission marker missing');
    writeFileSync(guide, 'alpha-new-guidance');
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      assert.equal(String(input), 'http://localhost:11434/v1/chat/completions');
      assert.equal(init.redirect, 'error');
      const request = JSON.parse(init.body);
      assert.equal(request.model, ollama);
      assert.equal(request.reasoning_effort, 'low');
      requests.push(request);
      assert.deepEqual(
        request.tools.map((tool) => tool.function.name),
        [
          'whats_left',
          'memory_inspect',
          'memory_recall',
          'session_read',
          'remember',
          'memory_save',
          'memory_correct',
          'list_items',
          'list_add',
          'list_check',
          'list_uncheck',
          'web_search',
          'reminder_list',
          'reminder_create',
          'tool_search',
        ],
      );
      const chunk = {
        id: 'fixture',
        object: 'chat.completion.chunk',
        created: 0,
        model: ollama,
        choices: [
          {
            index: 0,
            delta: { role: 'assistant', content: 'Synthetic answer.' },
            finish_reason: 'stop',
          },
        ],
      };
      return new Response(
        `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    });
    const turn = async (slug, input) => {
      const runtime = await openRuntime(
        new MemoryStore(new Workspace(root, slug)),
        { provider: 'ollama', modelId: ollama },
      );
      try {
        return await runtime.turn(input);
      } finally {
        await runtime.close();
      }
    };
    assert.equal((await turn('alpha', { resume: token })).status, 'done');
    const [session] = ok(root, 'session', 'list');
    ok(root, 'session', 'reset', session.ref);
    assert.equal(
      (await turn('alpha', { request: 'next', prompt: 'fresh-context' }))
        .status,
      'done',
    );
    assert.equal(
      (await turn('beta', { request: 'beta', prompt: 'beta-user' })).status,
      'done',
    );
    const [resume, fresh, beta] = requests.map((r) =>
      JSON.stringify(r.messages),
    );
    assert.match(resume, /alpha-old-guidance.*alpha-only-skill/);
    assert.doesNotMatch(resume, /alpha-new-guidance|beta-guidance/);
    assert.match(fresh, /alpha-new-guidance.*alpha-only-skill/);
    assert.doesNotMatch(
      fresh,
      /before-reset-context|alpha-old-guidance|beta-guidance/,
    );
    assert.match(beta, /beta-guidance/);
    assert.doesNotMatch(beta, /alpha-|fresh-context/);
    rmSync(guide);
    symlinkSync(join(identity(root, 'beta'), 'GUIDANCE.md'), guide);
    const warning = t.mock.method(console, 'error', () => {});
    assert.equal(
      (
        await turn('alpha', {
          request: 'unsafe-guidance',
          prompt: 'Continue safely.',
        })
      ).status,
      'done',
    );
    assert.match(
      warning.mock.calls[0]?.arguments[0],
      /Could not load GUIDANCE\.md/,
    );
    const safe = JSON.stringify(requests.at(-1).messages);
    assert.match(safe, /alpha-only-skill/);
    assert.doesNotMatch(safe, /beta-guidance|alpha-new-guidance/);
    assert.equal(
      (await turn('alpha', { request: 'next', prompt: 'ignored-on-retry' }))
        .status,
      'done',
    );
    assert.equal(requests.length, 4);
    const bundle = join(temp(t), 'prompt-export.json');
    ok(root, 'archive', 'export', bundle);
    assert.doesNotMatch(
      Buffer.from(readJson(bundle).history.base64, 'base64').toString(),
      /alpha-old-guidance|alpha-new-guidance|alpha-only-skill/,
    );
  },
);

test('import approval binds the reviewed bytes and leaves changed bundles unapplied', (t) => {
  const source = temp(t, fixture);
  const target = temp(t);
  const bundle = join(temp(t), 'approved.json');
  ok(source, 'archive', 'export', bundle);
  ok(target, 'init', '--empty');
  ok(target, 'archive', 'import', bundle);
  // A disjoint, internally valid replacement at the same path needs a new approval.
  ok(source, 'save', 'facts', 'Later', 'ADDED_AFTER_REVIEW');
  const { id: forgotten } = ok(
    source,
    'save',
    'facts',
    'Hidden',
    'FORGOTTEN_CANARY',
  );
  ok(source, 'forget', forgotten);
  const replacement = join(temp(t), 'replacement.json');
  ok(source, 'archive', 'export', replacement);
  const token = ok(target, 'approve', 'import', bundle).id;
  const before = manifest(target);
  const history = readFileSync(
    join(target, 'system/hermitcrab/alpha/history.json'),
  );
  writeFileSync(bundle, readFileSync(replacement));
  refused(
    runAt(target, 'alpha', 'archive', 'import', bundle, token),
    /approval does not match/,
  );
  assert.deepEqual(manifest(target), before);
  assert.deepEqual(
    readFileSync(join(target, 'system/hermitcrab/alpha/history.json')),
    history,
  );
  const approved = ok(target, 'approve', 'import', bundle).id;
  assert.equal(
    ok(target, 'archive', 'import', bundle, approved).status,
    'merged',
  );
  assert.ok(ok(target, 'recall', 'ADDED_AFTER_REVIEW').length);
  assert.deepEqual(ok(target, 'recall', 'FORGOTTEN_CANARY'), []);
  // A used token must not authorize a subsequent addition, even with the same path.
  ok(source, 'save', 'facts', 'Another', 'NEXT_ADDITION');
  const next = join(temp(t), 'next.json');
  ok(source, 'archive', 'export', next);
  writeFileSync(bundle, readFileSync(next));
  refused(
    runAt(target, 'alpha', 'archive', 'import', bundle, approved),
    /already used/,
  );
  assert.equal(ok(target, 'restore', forgotten).status, 'restored');
  assert.ok(ok(target, 'recall', 'FORGOTTEN_CANARY').length);
});

test('session read distinguishes a whole-conversation ref from an invalid offset', async () => {
  await assert.rejects(
    readTranscriptEntry(
      {},
      {},
      '448cede0-ec61-42b1-83c0-95bd861533a4:alpha:1',
      0,
      1,
      () => true,
    ),
    /transcript entry reference.*whole-conversation/,
  );
  await assert.rejects(
    readTranscriptEntry(
      {},
      {},
      '448cede0-ec61-42b1-83c0-95bd861533a4:alpha:1:2',
      -1,
      1,
      () => true,
    ),
    /offset must be a nonnegative integer/,
  );
});

test('approval binds empty-destination import and the same reviewed buffer is parsed despite replacement', async (t) => {
  const { approve } = await import('../dist/approvals.js');
  const { archive } = await import('../dist/archive.js');
  const { Audit } = await import('../dist/audit.js');
  const source = temp(t, fixture);
  const bundle = join(temp(t), 'empty-import.json');
  ok(source, 'archive', 'export', bundle);
  const reviewed = readFileSync(bundle);
  const target = temp(t);
  ok(target, 'init', '--empty');
  const ws = new Workspace(target, 'alpha');
  const audit = new Audit(join(ws.system, 'audit'));
  const approval = approve(ws, audit, 'import', [bundle]);
  ok(source, 'save', 'facts', 'Replacement', 'UNREVIEWED_BYTES');
  const replacement = join(temp(t), 'replacement.json');
  ok(source, 'archive', 'export', replacement);
  writeFileSync(bundle, readFileSync(replacement));
  await assert.rejects(
    archive(
      new MemoryStore(ws),
      undefined,
      'import',
      bundle,
      undefined,
      approval.id,
    ),
    /approval does not match/,
  );
  assert.deepEqual(readdirSync(ws.identityRoot), []);
  writeFileSync(bundle, reviewed);
  const token = approve(ws, audit, 'import', [bundle]);
  await archive(
    new MemoryStore(ws),
    undefined,
    'import',
    bundle,
    async (phase) => {
      assert.equal(phase, 'archive-staged');
      writeFileSync(bundle, readFileSync(replacement));
    },
    token.id,
  );
  assert.equal(ok(target, 'recall', 'UNREVIEWED_BYTES').length, 0);
  assert.ok(ok(target, 'recall', 'black tea').length);
  assert.ok(existsSync(join(ws.system, 'approvals', token.id + '.json.used')));
  const expired = approve(ws, audit, 'import', [bundle]);
  const path = join(ws.system, 'approvals', expired.id + '.json');
  writeFileSync(
    path,
    JSON.stringify({ ...readJson(path), expires: '2000-01-01T00:00:00Z' }),
  );
  refused(
    runAt(target, 'alpha', 'archive', 'import', bundle, expired.id),
    /approval does not match/,
  );
  ok(target, 'users', 'add', 'beta', '--json');
  refused(runAt(target, 'beta', 'approve', 'import', bundle), /owner|admin/);
  refused(
    runAt(target, 'beta', 'archive', 'import', bundle, approval.id),
    /outside|permission|denied/,
  );
});
