import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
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
import { createInterface } from 'node:readline';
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
import { sessionView } from '../dist/pi/sessions.js';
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
const memory = (root, ...parts) => join(identity(root), 'memory', ...parts);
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
  const dir = mkdtempSync(join(tmpdir(), 'hc-m2-'));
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
  ...args,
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

async function pause(t, root, step, args, input = '') {
  const child = spawn(process.execPath, argv(root, 'alpha', args), {
    env: { ...env, HC_TEST_PAUSE: step },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  if (input) child.stdin.write(input);
  const exit = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    await exit;
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const lines = createInterface({ input: child.stdout });
  try {
    assert.equal(
      await Promise.race([
        once(lines, 'line').then(([line]) => line),
        exit.then(() => stderr),
      ]),
      `BOUNDARY ${step}`,
    );
  } finally {
    lines.close();
  }
  return async () => {
    child.kill('SIGKILL');
    assert.deepEqual(await exit, [null, 'SIGKILL']);
    return stderr;
  };
}

test(
  'chat uses a configured model once, continues the same session, and resumes an interrupted correction',
  { timeout: 25_000 },
  async (t) => {
    const root = temp(t, fixture);
    const config = join(root, 'workspace.json');
    const settings = readJson(config);
    const selected = { provider: 'scripted', modelId: 'fixture' };
    settings.identities.alpha.model = selected;
    writeFileSync(config, JSON.stringify(settings));
    const send = (input, ...args) => {
      const r = spawnSync(
        process.execPath,
        argv(root, 'alpha', ['chat', ...args]),
        { env, input, encoding: 'utf8', timeout: 10_000 },
      );
      assert.ifError(r.error);
      assert.doesNotMatch(r.stderr, /NETWORK_ATTEMPT/);
      assert.equal(r.status, 0, r.stderr);
      return r;
    };
    assert.equal(
      send('first line\nsecond line\n/exit\n').stdout,
      'No fixture action requested.\nNo fixture action requested.\n',
    );
    const [{ ref }] = ok(root, 'session', 'list');

    const original = readFileSync(fact(root));
    const snapshots = memory(root, 'versions', id);
    const kill = await pause(
      t,
      root,
      'rename',
      ['chat'],
      JSON.stringify({ id, body: 'Synthetic interactive correction.\n' }) +
        '\n',
    );
    await kill();
    const changed = readFileSync(fact(root));
    assert.notDeepEqual(changed, original);
    assert.deepEqual(
      readFileSync(join(snapshots, '000000000002.md')),
      original,
    );

    // Updating the default must not affect the existing conversation or its pending work.
    settings.identities.alpha.model = {
      provider: 'openrouter',
      modelId: 'openai/gpt-4.1-mini',
    };
    writeFileSync(config, JSON.stringify(settings));
    assert.match(
      send('blocked until resume\n/exit\n').stderr,
      /Enter \/resume before/,
    );
    assert.doesNotMatch(
      JSON.stringify(ok(root, 'session', 'show', ref)),
      /blocked until resume/,
    );
    assert.match(
      send('/resume\nthird line\n', ref).stdout,
      /"status":"corrected".*\nNo fixture action requested\./,
    );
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
        JSON.stringify({ id, body: 'Synthetic interactive correction.\n' }),
        'third line',
      ],
    );

    const denied = runAt(root, 'alpha', 'session', 'new');
    refused(denied, /OpenRouter consent required/);
    assert.equal(ok(root, 'session', 'list').length, 1);
    settings.identities.alpha.model = selected;
    writeFileSync(config, JSON.stringify(settings));
    const other = ok(root, 'session', 'new').ref;
    assert.equal(
      send('second session\n', other).stdout,
      'No fixture action requested.\n',
    );
    refused(runAt(root, 'beta', 'chat', other), /live session not found/);
  },
);

test('chat rejects absent, malformed, and unknown model defaults without admitting a turn', (t) => {
  const root = temp(t, fixture);
  const config = join(root, 'workspace.json');
  const settings = readJson(config);
  refused(runAt(root, 'alpha', 'chat'), /set identities/);
  settings.identities.alpha.model = {
    provider: 'scripted',
    modelId: 'fixture',
    secret: 'synthetic-secret',
  };
  writeFileSync(config, JSON.stringify(settings));
  const invalid = runAt(root, 'alpha', 'chat');
  refused(invalid, /invalid identities.model/);
  assert.doesNotMatch(invalid.stderr, /synthetic-secret/);
  settings.identities.alpha.model = { provider: 'ollama', modelId: 'unknown' };
  writeFileSync(config, JSON.stringify(settings));
  refused(
    runAt(root, 'alpha', 'session', 'new'),
    /model not in pinned catalog/,
  );
  assert.deepEqual(ok(root, 'session', 'list'), []);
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
      existsSync(join(target, 'system', 'hermitcrab-v2', 'pi.sqlite')),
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
    const seedPath = join(identity(target), 'onboarding', 'state.json');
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
      assert.deepEqual(readdirSync(identity(target)), ['onboarding']);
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
      assert.deepEqual(readdirSync(identity(target)), ['onboarding']);
      assert.deepEqual(readFileSync(seedPath), seed);
    }
    symlinkSync(bundle, join(paths, 'symlink'));
    refused(
      runAt(target, 'alpha', 'archive', 'import', join(paths, 'symlink')),
      /unsafe workspace path/,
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
    const seedPath = join(identity(target), 'onboarding', 'state.json');
    const seed = readFileSync(seedPath);
    const kill = await pause(t, target, 'archive-staged', [
      'archive',
      'import',
      bundle,
    ]);
    assert.deepEqual(readdirSync(identity(target)), ['onboarding']);
    assert.deepEqual(readFileSync(seedPath), seed);
    refused(runAt(target, 'alpha', 'session', 'list'), /already has a writer/);
    await kill();
    assert.deepEqual(ok(target, 'session', 'list'), []);
    assert.deepEqual(readFileSync(seedPath), seed);
    assert.equal(ok(target, 'archive', 'import', bundle).status, 'imported');
    assert.equal(existsSync(seedPath), false);
    assert.equal(ok(target, 'onboarding', 'status').status, 'completed');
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
    try {
      const conv = await harness.conversation(ROOT_CONVERSATION_ID, ctx);
      await conv.commit(async (tx) => {
        for (let i = 0; i < 215; i++)
          await tx.appendEntry(conv.id, {
            kind: 'pi.user',
            model: [
              { role: 'user', content: `page-record-${i}`, timestamp: 0 },
            ],
          });
      }, ctx);
    } finally {
      await harness.close(ctx);
    }
    const [late] = ok(root, 'session', 'search', 'page-record-214');
    assert.equal(ok(root, 'session', 'show', late.ref).text, 'page-record-214');
    const boundary = await pause(t, root, 'rename', [
      'session',
      'turn',
      ref,
      'scripted',
      'fixture',
      'pending',
      JSON.stringify({ id, body: 'Synthetic change.\n' }),
    ]);
    const stopped = await boundary();
    const token = /^submission (.+)$/m.exec(stopped)[1];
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
    const token = /^submission (.+)$/m.exec(await stop())[1];
    writeFileSync(guide, 'alpha-new-guidance');
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      assert.equal(String(input), 'http://localhost:11434/v1/chat/completions');
      assert.equal(init.redirect, 'error');
      const request = JSON.parse(init.body);
      assert.equal(request.model, ollama);
      assert.equal(request.reasoning_effort, 'none');
      requests.push(request);
      assert.deepEqual(
        request.tools.map((tool) => tool.function.name),
        [
          'assistant_name',
          'profile_manage',
          'whats_left',
          'memory_inspect',
          'memory_recall',
          'source_inspect',
          'record_status',
          'memory_save',
          'memory_correct',
          'store_list',
          'store_read',
          'list_items',
          'follow_ups',
          'store_save',
          'list_add',
          'list_check',
          'list_uncheck',
          'list_remove',
          'store_correct',
          'journal_append',
          'reminder_list',
          'reminder_change',
          'reminder_reschedule',
          'reminder_create',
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
    await assert.rejects(
      turn('alpha', { request: 'denied', prompt: 'do-not-send' }),
      /unsafe workspace path/,
    );
    assert.equal(
      (await turn('alpha', { request: 'next', prompt: 'ignored-on-retry' }))
        .status,
      'done',
    );
    assert.equal(requests.length, 3);
    const bundle = join(temp(t), 'prompt-export.json');
    ok(root, 'archive', 'export', bundle);
    assert.doesNotMatch(
      Buffer.from(readJson(bundle).history.base64, 'base64').toString(),
      /alpha-old-guidance|alpha-new-guidance|alpha-only-skill/,
    );
  },
);
