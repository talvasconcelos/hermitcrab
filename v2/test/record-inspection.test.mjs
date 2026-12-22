import { fixtureArgs } from '../dist-test/fixture-args.js';
import assert from 'node:assert/strict';
import { pauseChild, scripting } from './cli-fixture.mjs';
import { spawnSync } from 'node:child_process';
import fs, {
  cpSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
  symlinkSync,
  utimesSync,
  existsSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import {
  createRegistry,
  Harness,
  ROOT_CONVERSATION_ID,
} from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { openRuntime, prefixFor } from '../dist/pi/runtime.js';
import { MemoryStore, fingerprint } from '../dist/memory/store.js';
import { record } from '../dist/records.js';
import { Workspace, publish, sha } from '../dist/workspace.js';

const base = fileURLToPath(new URL('.', import.meta.url));
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const id = '448cede0-ec61-42b1-83c0-95bd861533a4';
const deskId = '448cede0-ec61-42b1-83c0-95bd861533b5';
const body = 'ALPHA_PRIVATE prefers oolong tea. See [[fixture-note]].';
const fixtureBody = 'ALPHA_PRIVATE prefers black tea. See [[fixture-note]].';
const config = 'workspace.json';
const system = 'system/hermitcrab';
const fixture = (t, source = join(base, 'fixture')) => {
  const root = mkdtempSync(join(tmpdir(), 'hc-record-inspection-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(source, root, { recursive: true });
  return root;
};
const memory = (root, identity = 'alpha') =>
  join(root, 'identities', identity, 'memory');
const fact = (root, name = 'tea.md', identity = 'alpha') =>
  join(memory(root, identity), 'facts', name);
const versions = (root) =>
  join(root, system, 'alpha', 'memory', 'versions', id);
const env = {
  ...process.env,
  OPENROUTER_API_KEY: '',
  NODE_OPTIONS: '',
  HC_TEST_NETWORK: 'deny',
};

const run = (
  root,
  identity,
  args,
  { env: overrides, testHost = false } = {},
) => {
  const r = spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      testHost ? join(base, 'child.mjs') : cli,
      '--workspace',
      root,
      '--identity',
      identity,
      ...scripting(args),
    ],
    { encoding: 'utf8', timeout: 10000, env: { ...env, ...overrides } },
  );
  assert.ifError(r.error);
  return r;
};
const json = (r, status = 0) => {
  assert.equal(r.status, status, r.stderr);
  return JSON.parse(r.stdout);
};
const turn = (commands, request = 'req1') => [
  'turn',
  'scripted',
  'fixture',
  request,
  JSON.stringify(commands),
];
const correctTurn = (bodyValue, request = 'req1') =>
  turn(
    {
      id,
      body: bodyValue,
      replace: fixtureBody,
      reason: 'The user corrected the fixture record.',
    },
    request,
  );
const resume = (token) => ['resume', 'scripted', 'fixture', token];
const tool = (entries, name) =>
  entries
    .flatMap((e) => (e.kind === 'pi.tool-result' ? e.model : []))
    .filter((e) => e.toolName === name);
// Every file a replay could write, keyed by its path so same-named files in
// different subdirectories stay distinct: records, version snapshots,
// suppression copies and correction intents.
const manifest = (root) =>
  [
    memory(root),
    join(root, system, 'alpha', 'memory'),
    join(root, system, 'alpha', 'corrections'),
  ]
    .flatMap((tree) => {
      if (!existsSync(tree)) return [];
      return (
        readdirSync(tree, { recursive: true, withFileTypes: true })
          // `.status` marks a correction as resumed; it is operational, not evidence.
          .filter((entry) => entry.isFile() && !entry.name.endsWith('.status'))
          .map((entry) => {
            const path = join(entry.parentPath, entry.name);
            return [relative(root, path), sha(readFileSync(path))];
          })
      );
    })
    .sort((a, b) => a[0].localeCompare(b[0]));

async function inspect(root, identity = 'alpha') {
  const storage = await openNodeSqliteStorage(join(root, system, 'pi.sqlite'), {
    prefix: prefixFor(identity),
  });
  const h = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry(), readOnly: true },
    ctx,
  );
  try {
    const conv = await h.conversation(ROOT_CONVERSATION_ID, ctx);
    return {
      ...(await h.inspect(ctx)),
      entries: conv
        ? (await conv.entries({ order: 'ascending' }, 200, undefined, ctx))
            .items
        : [],
    };
  } finally {
    await h.close(ctx);
  }
}

function paused(t, root, step, args = correctTurn(body), extraEnv = {}) {
  return pauseChild(
    t,
    [
      '--disable-warning=ExperimentalWarning',
      join(base, 'child.mjs'),
      '--workspace',
      root,
      '--identity',
      'alpha',
      ...scripting(args),
    ],
    { ...env, ...extraEnv },
    step,
  );
}
const tokenFor = (root, submission) =>
  `${JSON.parse(readFileSync(join(root, config))).id}:alpha:${submission.id}`;

for (const change of [
  'none',
  'owner-edit',
  'manual-revert',
  'missing-snapshot',
  'bad-snapshot',
  'moved-fact',
]) {
  test(`SIGKILL after rename: ${change}`, { timeout: 15000 }, async (t) => {
    const root = fixture(t);
    const original = readFileSync(fact(root));
    const snapshot = join(versions(root), '000000000002.md');
    const kill = await paused(t, root, 'rename');
    const boundary = await inspect(root);
    assert.equal(boundary.submissions.length, 1);
    assert.equal(
      boundary.entries.filter((e) => e.kind === 'pi.user').length,
      1,
    );
    assert.equal(tool(boundary.entries, 'memory_inspect').length, 1);
    assert.match(
      tool(boundary.entries, 'memory_inspect')[0].content[0].text,
      /synthetic-note/,
    );
    assert.equal(tool(boundary.entries, 'memory_correct').length, 0);
    assert.equal(
      boundary.tasks.filter((t) => t.record.kind === 'pi.tool').length,
      1,
    );
    assert.equal(readdirSync(versions(root)).length, 2);
    assert.deepEqual(readFileSync(snapshot), original);
    const updated = readFileSync(fact(root));
    assert.equal(record(updated).body, body);
    assert.match(updated.toString(), /source: fixture:synthetic-note/);
    assert.match(updated.toString(), /source: pi:/);
    assert.match(updated.toString(), /custom: keep-me/);
    assert.match(
      run(root, 'beta', ['save', 'facts', 'Concurrent', 'write']).stderr,
      /already has a writer/,
    );
    await kill();
    const token = tokenFor(root, boundary.submissions[0]);
    if (change === 'owner-edit')
      writeFileSync(
        fact(root),
        original.toString().replace('black tea', 'owner edit'),
      );
    if (change === 'manual-revert') writeFileSync(fact(root), original);
    if (change === 'missing-snapshot') rmSync(snapshot);
    if (change === 'bad-snapshot') writeFileSync(snapshot, 'competing bytes');
    if (change === 'moved-fact')
      renameSync(fact(root), fact(root, 'renamed.md'));
    writeFileSync(
      fact(root, 'desk.md'),
      readFileSync(fact(root, 'desk.md'), 'utf8').replace(
        'a pencil',
        'two pencils',
      ),
    );
    const stopped = manifest(root);
    assert.match(run(root, 'alpha', ['forget', id]).stderr, /pending turn/);
    if (change === 'none') {
      const beta = json(run(root, 'beta', turn({ id })));
      assert.match(JSON.stringify(beta.answer), /BETA_PRIVATE/);
      assert.doesNotMatch(
        JSON.stringify(json(run(root, 'beta', ['history']))),
        /ALPHA_PRIVATE|ALPHA_ONLY/,
      );
      assert.match(
        run(root, 'beta', resume(token)).stderr,
        /submission not found/,
      );
      assert.equal(
        tool((await inspect(root)).entries, 'memory_correct').length,
        0,
      );
    }
    const result = json(run(root, 'alpha', resume(token)));
    assert.equal(result.submission, token);
    assert.equal(result.status, 'done');
    const final = await inspect(root);
    const results = tool(final.entries, 'memory_correct');
    assert.equal(results.length, 1);
    assert.equal(results[0].isError, change !== 'none');
    assert.deepEqual(result.corrections, [
      { isError: results[0].isError, output: results[0].content },
    ]);
    assert.equal(
      JSON.parse(results[0].content[0].text).status,
      change === 'none' ? 'corrected' : 'unresolved',
    );
    assert.equal(final.submissions.length, 0);
    assert.deepEqual(manifest(root), stopped);
    assert.deepEqual(json(run(root, 'alpha', resume(token))), result);
    assert.deepEqual(await inspect(root), final);
    assert.deepEqual(manifest(root), stopped);
    if (change === 'none') {
      json(run(root, 'alpha', ['undo', id]));
      assert.deepEqual(readFileSync(fact(root)), original);
      json(run(root, 'alpha', ['forget', id]));
      assert.equal(run(root, 'alpha', ['show', id]).status, 1);
      json(run(root, 'alpha', ['restore', id]));
      assert.deepEqual(readFileSync(fact(root)), original);
    }
  });
}

for (const step of ['intent', 'snapshot']) {
  test(`SIGKILL at ${step} boundary`, { timeout: 15000 }, async (t) => {
    const root = fixture(t);
    const before = readFileSync(fact(root));
    const kill = await paused(t, root, step);
    const view = await inspect(root);
    assert.equal(tool(view.entries, 'memory_correct').length, 0);
    assert.equal(readdirSync(versions(root)).length, step === 'intent' ? 1 : 2);
    await kill();
    json(run(root, 'alpha', resume(tokenFor(root, view.submissions[0]))));
    const correction = tool((await inspect(root)).entries, 'memory_correct');
    assert.equal(correction.length, 1);
    assert.equal(correction[0].isError, step === 'snapshot');
    assert.deepEqual(
      readFileSync(join(versions(root), '000000000002.md')),
      before,
    );
    assert.equal(readFileSync(fact(root)).equals(before), step === 'snapshot');
  });
}

test('stale bytes create no snapshot; fresh inspect, no-op, and exact replay', async (t) => {
  const root = fixture(t);
  const original = readFileSync(fact(root));
  const shown = json(run(root, 'alpha', ['show', id]));
  assert.equal(shown.revision, sha(original));
  const edited = original.toString().replace('keep-me', 'owner change');
  writeFileSync(fact(root), edited);
  const result = json(
    run(
      root,
      'alpha',
      turn({
        call: {
          name: 'memory_correct',
          arguments: {
            id,
            revision: shown.revision,
            body,
            reason: 'The user corrected the fixture record.',
          },
        },
      }),
    ),
  );
  assert.equal(result.status, 'done');
  assert.match(
    tool((await inspect(root)).entries, 'memory_correct')[0].content[0].text,
    /stale revision/,
  );
  assert.equal(readFileSync(fact(root), 'utf8'), edited);
  assert.equal(readdirSync(versions(root)).length, 1);
  const issued = json(run(root, 'alpha', correctTurn(body, 'fresh')));
  assert.equal(issued.status, 'done');
  assert.deepEqual(
    json(run(root, 'alpha', correctTurn('conflicting duplicate', 'fresh'))),
    issued,
  );
  const fresh = json(run(root, 'alpha', ['show', id]));
  assert.equal(fresh.body, body);
  assert.match(fresh.frontmatter, /owner change/);
  assert.equal(
    json(run(root, 'alpha', ['correct', id, fresh.revision, body])).status,
    'unchanged',
  );
  assert.equal(readdirSync(versions(root)).length, 2);
});

test('scoped lookup, closed tool arguments, rename, ambiguous and unsafe files', async (t) => {
  const root = fixture(t);
  const before = manifest(root);
  for (const [key, command] of Object.entries({
    foreign: { id: deskId, body: 'Denied edit.' },
    malformed: {
      call: {
        name: 'memory_correct',
        arguments: {
          id,
          revision: sha(readFileSync(fact(root, 'tea.md', 'beta'))),
          body: 'Denied edit.',
          reason: 'Denied edit attempt.',
          identity: 'alpha',
          path: 'tea.md',
        },
      },
    },
  })) {
    json(run(root, 'beta', turn(command, key)));
  }
  const denied = (await inspect(root, 'beta')).entries;
  assert.equal(tool(denied, 'memory_inspect')[0].isError, true);
  assert.equal(tool(denied, 'memory_correct')[0].isError, true);
  assert.doesNotMatch(JSON.stringify(denied), /ALPHA_PRIVATE|ALPHA_ONLY/);
  assert.deepEqual(manifest(root), before);
  const renamed = fact(root, 'new-name.md');
  renameSync(fact(root), renamed);
  assert.equal(json(run(root, 'alpha', ['show', id])).id, id);
  writeFileSync(
    fact(root),
    readFileSync(renamed, 'utf8').replace('black tea', 'red tea'),
  );
  assert.match(run(root, 'alpha', ['list']).stderr, /ambiguous/);
  assert.notDeepEqual(readFileSync(fact(root)), readFileSync(renamed));
  writeFileSync(fact(root), '---\nid: ""\n---\nmalformed');
  assert.match(run(root, 'alpha', ['list']).stderr, /invalid fact ID/);
  rmSync(fact(root));
  symlinkSync(fact(root, 'tea.md', 'beta'), fact(root));
  assert.match(run(root, 'alpha', ['list']).stderr, /unsafe workspace path/);
});

test('resume refuses a different conversation even within the selected identity', async (t) => {
  const root = fixture(t);
  json(run(root, 'alpha', turn({ id })));
  const storage = await openNodeSqliteStorage(join(root, system, 'pi.sqlite'), {
    prefix: prefixFor('alpha'),
  });
  const h = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry() },
    ctx,
  );
  let pendingId;
  try {
    const other = await h.createConversation(
      { ownership: { kind: 'root' } },
      ctx,
    );
    pendingId = await other.commit(
      (tx) =>
        other.admit(tx, {
          type: 'input',
          content: 'Wrong conversation fixture.',
        }),
      ctx,
    );
  } finally {
    await h.close(ctx);
  }
  const before = await inspect(root);
  const wrong = run(root, 'alpha', resume(tokenFor(root, { id: pendingId })));
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /wrong conversation binding/);
  assert.deepEqual(await inspect(root), before);
});

test('portable snapshot order ignores mtimes and overlapping IDs', (t) => {
  const root = fixture(t);
  const before = readFileSync(fact(root));
  json(run(root, 'alpha', ['correct', id, sha(before), body]));
  const after = readFileSync(fact(root));
  const copy = fixture(t, root);
  utimesSync(
    join(versions(copy), '000000000001.md'),
    new Date(400000),
    new Date(400000),
  );
  utimesSync(join(versions(copy), '000000000002.md'), new Date(0), new Date(0));
  json(
    run(copy, 'alpha', [
      'correct',
      deskId,
      sha(readFileSync(fact(copy, 'desk.md'))),
      'Another desk.\n',
    ]),
  );
  json(run(copy, 'alpha', ['undo', id]));
  assert.deepEqual(readFileSync(fact(copy)), before);
  json(run(copy, 'alpha', ['undo', id]));
  assert.deepEqual(readFileSync(fact(copy)), after);
  assert.deepEqual(readFileSync(fact(root)), after);
});

test('forget suppression covers ID, normalized equivalent content and corrections; restore preserves other rows', async (t) => {
  const root = fixture(t);
  const original = readFileSync(fact(root), 'utf8');
  const desk = readFileSync(fact(root, 'desk.md'), 'utf8');
  json(run(root, 'alpha', ['forget', id]));
  json(run(root, 'alpha', turn({ id, body })));
  const entry = tool((await inspect(root)).entries, 'memory_inspect')[0];
  assert.equal(entry.isError, true);
  assert.doesNotMatch(JSON.stringify(entry), /ALPHA_PRIVATE/);
  const equivalent =
    '  ＡＬＰＨＡ_PRIVATE\tPREFERS BLACK TEA.  SEE [[fixture-note]].\n';
  assert.equal(
    fingerprint(equivalent),
    fingerprint(original.split('---\n')[2]),
  );
  assert.match(
    run(root, 'alpha', ['correct', deskId, sha(desk), equivalent]).stderr,
    /suppressed/,
  );
  writeFileSync(
    fact(root, 'analogue.md'),
    original
      .replace(id, '448cede0-ec61-42b1-83c0-95bd861533d7')
      .replace(original.split('---\n')[2], equivalent),
  );
  assert.deepEqual(
    json(run(root, 'alpha', ['list'])).map((e) => e.id),
    [deskId],
  );
  rmSync(fact(root, 'analogue.md'));
  writeFileSync(fact(root), original.replace('black tea', 'conflict edit'));
  assert.match(run(root, 'alpha', ['restore', id]).stderr, /conflict/);
  assert.equal(run(root, 'alpha', ['show', id]).status, 1);
  rmSync(fact(root));
  json(
    run(root, 'alpha', [
      'correct',
      deskId,
      sha(desk),
      'ALPHA_PRIVATE likes dark tea.\n',
    ]),
  );
  json(run(root, 'alpha', ['forget', deskId]));
  json(run(root, 'alpha', ['restore', id]));
  assert.equal(readFileSync(fact(root), 'utf8'), original);
  assert.deepEqual(
    json(run(root, 'alpha', ['list'])).map((e) => e.id),
    [id],
  );
});

for (const step of ['forget-ledger', 'restore-copy']) {
  test(`SIGKILL at ${step} stays suppressed`, { timeout: 15000 }, async (t) => {
    const root = fixture(t);
    const original = readFileSync(fact(root));
    if (step === 'restore-copy') json(run(root, 'alpha', ['forget', id]));
    const kill = await paused(t, root, step, [
      step === 'restore-copy' ? 'restore' : 'forget',
      id,
    ]);
    assert.deepEqual(readFileSync(fact(root)), original);
    await kill();
    assert.equal(run(root, 'alpha', ['show', id]).status, 1);
    if (step === 'forget-ledger') json(run(root, 'alpha', ['forget', id]));
    json(run(root, 'alpha', ['restore', id]));
    assert.deepEqual(readFileSync(fact(root)), original);
  });
}

for (const change of ['edited', 'renamed', 'missing']) {
  test(
    `forget retry preserves evidence after ledger publication: ${change}`,
    { timeout: 15000 },
    async (t) => {
      const root = fixture(t);
      const original = readFileSync(fact(root));
      const kill = await paused(t, root, 'forget-ledger', ['forget', id]);
      await kill();
      if (change === 'edited')
        writeFileSync(
          fact(root),
          original.toString().replace('black tea', 'owner edit'),
        );
      if (change === 'renamed')
        renameSync(fact(root), fact(root, 'renamed.md'));
      if (change === 'missing') rmSync(fact(root));
      const before = manifest(root);
      const result = run(root, 'alpha', ['forget', id]);
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /unresolved forget: (active file changed|fact missing)/,
      );
      assert.deepEqual(manifest(root), before);
      assert.equal(
        existsSync(
          join(root, system, 'alpha', 'memory', 'forgotten', `${id}.md`),
        ),
        false,
      );
      assert.equal(run(root, 'alpha', ['show', id]).status, 1);
    },
  );
}

for (const field of ['original', 'intended']) {
  for (const encoding of [
    'invalid-character',
    'whitespace',
    'excess-padding',
  ]) {
    test(`correction recovery rejects noncanonical ${field}: ${encoding}`, async (t) => {
      const root = fixture(t);
      const store = new MemoryStore(
        new Workspace(root, 'alpha'),
        async (step) => {
          if (step === 'intent') throw new Error('interrupted');
        },
      );
      const original = readFileSync(fact(root));
      await assert.rejects(
        store.correct(id, sha(original), body, 'task1'),
        /interrupted/,
      );
      const path = join(
        root,
        system,
        'alpha',
        'corrections',
        `${sha('pi:task1')}.json`,
      );
      const intent = JSON.parse(readFileSync(path, 'utf8'));
      const canonical = intent.data[field];
      const tampered = {
        'invalid-character': `!${canonical}`,
        whitespace: `${canonical}\n`,
        'excess-padding': `${canonical}=`,
      };
      intent.data[field] = tampered[encoding];
      assert.deepEqual(
        Buffer.from(intent.data[field], 'base64'),
        Buffer.from(canonical, 'base64'),
      );
      // Recompute the checksum so the payload validation, not the envelope, must reject it.
      intent.checksum = sha(JSON.stringify(intent.data));
      writeFileSync(path, JSON.stringify(intent));
      const before = manifest(root);
      await assert.rejects(
        store.correct(id, sha(original), body, 'task1'),
        /invalid correction intent/,
      );
      await assert.rejects(store.forget(id), /invalid correction intent/);
      assert.deepEqual(manifest(root), before);
      assert.equal(existsSync(`${path}.status`), false);
      assert.equal(readdirSync(versions(root)).length, 1);
    });
  }
}

for (const kind of ['symlink', 'hardlink']) {
  test(`publish does not follow a destination ${kind} swapped after validation`, (t) => {
    const root = fixture(t);
    const target = fact(root);
    const outside = fact(root, 'tea.md', 'beta');
    const original = readFileSync(outside);
    const lstat = fs.lstatSync;
    let swapped = false;
    const mock = t.mock.method(fs, 'lstatSync', (path, options) => {
      const info = lstat(path, options);
      if (path === target && !swapped) {
        swapped = true;
        rmSync(target);
        if (kind === 'symlink') symlinkSync(outside, target);
        else linkSync(outside, target);
      }
      return info;
    });
    syncBuiltinESMExports();
    try {
      publish(target, 'replacement');
    } finally {
      mock.mock.restore();
      syncBuiltinESMExports();
    }
    assert.equal(swapped, true);
    assert.equal(readFileSync(target, 'utf8'), 'replacement');
    assert.deepEqual(readFileSync(outside), original);
    assert.equal(lstat(target).isFile(), true);
    assert.equal(lstat(outside).nlink, 1);
  });
}

test('reused task arguments and divergent verified bytes fail closed', async (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const original = readFileSync(fact(root));
  assert.equal(
    (await store.correct(id, sha(original), body, 'task1')).status,
    'corrected',
  );
  await assert.rejects(
    store.correct(id, sha(original), 'different', 'task1'),
    /binding mismatch/,
  );
  writeFileSync(fact(root), original);
  rmSync(join(versions(root), '000000000002.md'));
  assert.equal(
    (await store.correct(id, sha(original), body, 'task1')).status,
    'unresolved',
  );
  assert.deepEqual(readFileSync(fact(root)), original);
  assert.equal(readdirSync(versions(root)).length, 1);
  await assert.rejects(
    store.correct(id, sha(original), body, 'task2'),
    /owner review/,
  );
});

// The first request carries the everyday loop; everything else is discoverable.
const core = [
  'list_add',
  'list_check',
  'list_items',
  'list_uncheck',
  'memory_correct',
  'memory_inspect',
  'memory_recall',
  'memory_save',
  'remember',
  'reminder_create',
  'reminder_list',
  'session_read',
  'tool_search',
  'web_search',
  'whats_left',
];

const ollamaModel =
  'hf.co/NotCherry/Qwen3.5-0.8B-weight-space-programming-GGUF:Q4_K_M';

test('Ollama inspect/correct uses only loopback with hosted consent disabled; resume does not repeat writes', async (t) => {
  const root = fixture(t);
  const original = readFileSync(fact(root));
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    assert.equal(String(input), 'http://localhost:11434/v1/chat/completions');
    assert.equal(init.redirect, 'error');
    assert.equal(
      new Headers(init.headers).get('authorization'),
      'Bearer ollama',
    );
    const request = JSON.parse(init.body);
    requests.push(request);
    assert.equal(request.model, ollamaModel);
    assert.equal(request.reasoning_effort, 'low');
    assert.equal(request.max_tokens, 2048);
    assert.equal(request.store, undefined);
    assert.equal(
      request.messages.some((message) => message.role === 'developer'),
      false,
    );
    assert.deepEqual(
      request.tools.map((tool) => tool.function.name).sort(),
      core,
    );
    const last = request.messages.at(-1);
    const inspected =
      last.role === 'tool' && requests.length === 2
        ? JSON.parse(last.content)
        : undefined;
    let call;
    if (requests.length === 1)
      call = { name: 'memory_inspect', arguments: { id } };
    else if (requests.length === 2)
      call = {
        name: 'memory_correct',
        arguments: {
          id,
          revision: inspected.revision,
          replace: fixtureBody,
          body,
          reason: 'The user corrected the fixture record.',
        },
      };
    const chunk = {
      id: `chatcmpl-fixture-${requests.length}`,
      object: 'chat.completion.chunk',
      created: 0,
      model: ollamaModel,
      choices: [
        {
          index: 0,
          delta: call
            ? {
                role: 'assistant',
                tool_calls: [
                  {
                    index: 0,
                    id: `call_${requests.length}`,
                    type: 'function',
                    function: {
                      name: call.name,
                      arguments: JSON.stringify(
                        fixtureArgs(call.name, call.arguments),
                      ),
                    },
                  },
                ],
              }
            : { role: 'assistant', content: 'Correction completed.' },
          finish_reason: call ? 'tool_calls' : 'stop',
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  const runtime = await openRuntime(
    new MemoryStore(new Workspace(root, 'alpha')),
    { provider: 'ollama', modelId: ollamaModel },
  );
  let result;
  try {
    result = await runtime.turn({
      request: 'ollama-fixture',
      prompt: `Inspect and explicitly correct the tea fact to: ${body}`,
    });
  } finally {
    await runtime.close();
  }
  assert.equal(result.status, 'done');
  assert.equal(requests.length, 3);
  assert.equal(result.corrections.length, 1);
  assert.equal(result.corrections[0].isError, false);
  assert.equal(
    JSON.parse(result.corrections[0].output[0].text).status,
    'corrected',
  );
  assert.equal(
    new MemoryStore(new Workspace(root, 'alpha')).show(id).body,
    body,
  );
  assert.deepEqual(
    readFileSync(join(versions(root), '000000000002.md')),
    original,
  );
  assert.equal(readdirSync(versions(root)).length, 2);
  const entries = (await inspect(root)).entries;
  assert.equal(tool(entries, 'memory_inspect').length, 1);
  assert.equal(tool(entries, 'memory_correct').length, 1);
  const replay = run(
    root,
    'alpha',
    ['resume', 'ollama', ollamaModel, result.submission],
    {
      testHost: true,
      env: {
        OPENROUTER_API_KEY: 'synthetic-not-a-real-key',
        OLLAMA_HOST: 'https://example.invalid',
      },
    },
  );
  assert.deepEqual(json(replay), JSON.parse(JSON.stringify(result)));
  assert.doesNotMatch(replay.stderr, /NETWORK_ATTEMPT/);
  assert.deepEqual((await inspect(root)).entries, entries);
  assert.equal(readdirSync(versions(root)).length, 2);
});

test('Ollama failure does not fall back to hosted inference; unregistered and cloud models are refused', async (t) => {
  const root = fixture(t);
  const original = readFileSync(fact(root));
  const options = {
    testHost: true,
    env: { OPENROUTER_API_KEY: 'synthetic-not-a-real-key' },
  };
  for (const model of ['missing-model', 'beam:cloud']) {
    const denied = run(
      root,
      'alpha',
      ['turn', 'ollama', model, 'denied', 'Synthetic fixture request.'],
      options,
    );
    assert.equal(denied.status, 1);
    assert.match(denied.stderr, /model not in the .* catalog/);
    assert.doesNotMatch(denied.stderr, /NETWORK_ATTEMPT/);
  }
  const failed = run(
    root,
    'alpha',
    [
      'turn',
      'ollama',
      ollamaModel,
      'ollama-error',
      'Synthetic fixture request.',
    ],
    options,
  );
  assert.match(failed.stderr, /NETWORK_ATTEMPT/);
  assert.equal(json(failed, 1).reason, 'model_error');
  const messages = (await inspect(root)).entries
    .flatMap((entry) => entry.model ?? [])
    .filter((message) => message.role === 'assistant');
  assert.ok(messages.length);
  assert.ok(
    messages.every(
      (message) =>
        message.provider === 'ollama' && message.model === ollamaModel,
    ),
  );
  assert.deepEqual(readFileSync(fact(root)), original);
  assert.equal(readdirSync(versions(root)).length, 1);
  assert.match(
    run(root, 'alpha', turn({ id }), options).stderr,
    /provider or model binding mismatch/,
  );
});

const hostedModel = 'openai/gpt-4.1-mini';
const hostedEnv = { OPENROUTER_API_KEY: 'synthetic-not-a-real-key' };
const hosted = { testHost: true, env: hostedEnv };
const hostedTurn = (model = hostedModel) => [
  'turn',
  'openrouter',
  model,
  'hosted-request',
  'Synthetic fixture request.',
];
// Consent is stored as `provider/modelId`: the OpenRouter route needs its own
// entry and must not inherit a direct-provider grant for the same model id.
const setHosted = (root, enabled, models = [`openrouter/${hostedModel}`]) => {
  const path = join(root, config);
  const value = JSON.parse(readFileSync(path));
  value.identities.alpha.hosted = { enabled, models };
  writeFileSync(path, JSON.stringify(value));
};
const deniedWithoutRequest = (result, reason) => {
  assert.equal(result.status, 1);
  assert.match(result.stderr, reason);
  assert.doesNotMatch(
    result.stderr,
    /NETWORK_ATTEMPT|synthetic-not-a-real-key/,
  );
};

test('hosted policy denies before transport and revocation preserves the original pending submission', async (t) => {
  const root = fixture(t);
  deniedWithoutRequest(
    run(root, 'alpha', hostedTurn(), hosted),
    /consent required/,
  );
  setHosted(root, true);
  deniedWithoutRequest(
    run(root, 'alpha', hostedTurn('qwen/qwen3-32b'), hosted),
    /model denied/,
  );
  deniedWithoutRequest(
    run(root, 'alpha', hostedTurn(), { testHost: true }),
    /credentials missing; run provider login openrouter/,
  );
  setHosted(root, true, ['openrouter/openai/not-a-model']);
  deniedWithoutRequest(
    run(root, 'alpha', hostedTurn('openai/not-a-model'), hosted),
    /model not in the .* catalog/,
  );
  setHosted(root, true);
  const kill = await paused(t, root, 'fetch', hostedTurn(), hostedEnv);
  const pending = await inspect(root);
  assert.equal(pending.submissions.length, 1);
  const token = tokenFor(root, pending.submissions[0]);
  await kill();
  setHosted(root, false);
  deniedWithoutRequest(
    run(root, 'alpha', ['resume', 'openrouter', hostedModel, token], hosted),
    /consent required/,
  );
  deniedWithoutRequest(
    run(root, 'alpha', resume(token), hosted),
    /provider or model binding mismatch/,
  );
  assert.deepEqual(await inspect(root), pending);
  assert.equal(json(run(root, 'alpha', ['show', id], hosted)).id, id);
});

test('OpenRouter transport failure never substitutes a model and does not break owner commands', async (t) => {
  const root = fixture(t);
  const original = readFileSync(fact(root));
  setHosted(root, true);
  const result = run(root, 'alpha', hostedTurn(), hosted);
  assert.match(result.stderr, /NETWORK_ATTEMPT/);
  assert.equal(json(result, 1).reason, 'model_error');
  const entries = (await inspect(root)).entries;
  const models = entries
    .flatMap((entry) => entry.model ?? [])
    .filter((message) => message.role === 'assistant');
  assert.ok(models.length);
  assert.ok(
    models.every(
      (message) =>
        message.provider === 'openrouter' && message.model === hostedModel,
    ),
  );
  assert.deepEqual(readFileSync(fact(root)), original);
  json(run(root, 'alpha', ['correct', id, sha(original), body]));
  assert.equal(json(run(root, 'alpha', ['show', id])).body, body);
});

test('scripted turn does not use hosted transport, even with a credential present', (t) => {
  const root = fixture(t);
  const result = run(root, 'alpha', correctTurn(body), hosted);
  assert.doesNotMatch(result.stderr, /NETWORK_ATTEMPT/);
  assert.equal(json(result).corrections[0].isError, false);
});

test('identity config errors name fields without echoing values or opening system state', (t) => {
  const root = fixture(t);
  const before = readdirSync(join(root, system), { recursive: true });
  const file = join(root, config);
  const value = JSON.parse(readFileSync(file));
  value.identities.beta.active = false;
  writeFileSync(file, JSON.stringify(value));
  assert.match(run(root, 'beta', ['list']).stderr, /disabled/);
  assert.match(run(root, 'unknown', ['list']).stderr, /unknown identity/);
  value.identities.alpha.hosted.enabled = 'DUMMY_SECRET_IGNORE_ME';
  writeFileSync(file, JSON.stringify(value));
  const error = run(root, 'alpha', ['list']);
  assert.match(error.stderr, /identities.hosted.enabled/);
  assert.doesNotMatch(error.stderr + error.stdout, /DUMMY_SECRET/);
  assert.deepEqual(
    readdirSync(join(root, system), { recursive: true }),
    before,
  );
});

test('correction updates a derived title, preserves a curated title, and undo restores the original', async (t) => {
  const oldBody = 'My sister is called Ana.';
  const replacement = 'My sister is called Vanessa: "V" for short.\n';
  for (const [title, expected] of [
    [oldBody, replacement.trim()],
    ['Family contacts', 'Family contacts'],
  ]) {
    const store = new MemoryStore(new Workspace(fixture(t), 'alpha'));
    const saved = await store.create({
      category: 'facts',
      source: 'owner:cli',
      title,
      body: oldBody,
    });
    const before = store.show(saved.id);
    await store.correct(saved.id, before.revision, replacement);
    const after = store.show(saved.id);
    assert.equal(after.body, replacement);
    assert.equal(after.title, expected);
    await store.undo(saved.id);
    assert.deepEqual(store.show(saved.id), before);
  }
});

test('a curated title stays historical while a reopened lookup exposes the current body', async (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const title = 'Orçamento inicial de 8.000 € para a renovação';
  const previous =
    'Tenho um orçamento inicial de 8.000 € para a renovação em casa.';
  const current = 'O orçamento passou a ser 6.500 €.';
  const saved = await store.create({
    category: 'facts',
    title,
    body: previous,
    source: 'owner:cli',
  });
  const before = store.show(saved.id);
  await store.correct(saved.id, before.revision, current);

  const reopened = new MemoryStore(new Workspace(root, 'alpha'));
  const [row] = reopened.recall('orçamento');
  assert.equal(row.id, saved.id);
  assert.equal(row.title, title);
  assert.match(row.excerpt, /6\.500/);
  assert.doesNotMatch(row.excerpt, /8\.000/);
  assert.equal(reopened.show(saved.id).body, current);

  await reopened.undo(saved.id);
  assert.deepEqual(reopened.show(saved.id), before);
});
