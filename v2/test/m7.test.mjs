import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  rmSync,
  readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { main } from '../dist/cli.js';
import { runGateway } from '../dist/channel.js';
import { Workspace } from '../dist/workspace.js';
import { MemoryStore } from '../dist/memory/store.js';
import { identityLabels, Onboarding } from '../dist/onboarding.js';
import { openRuntime } from '../dist/pi/runtime.js';
import { Reminders, reminderReceipts } from '../dist/reminders.js';

const modelId = 'lfm3:1.7b';
const model = { provider: 'ollama', modelId };
const at = Date.parse('2026-03-08T07:01:00Z');
const clock = () => at;
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const insight = (bullet, evidence, extra = {}) => ({
  target: 'USER.md',
  bullet,
  evidence,
  confidence: 0.9,
  reason: 'explicit preference',
  ...extra,
});
const payload = (...insights) => JSON.stringify({ skip: false, insights });
const sse = (content, finish_reason = 'stop') =>
  new Response(
    'data: ' +
      JSON.stringify({
        id: 'fixture',
        object: 'chat.completion.chunk',
        created: 0,
        model: modelId,
        choices: [
          {
            index: 0,
            delta: {
              role: 'assistant',
              ...(typeof content === 'string'
                ? { content }
                : {
                    tool_calls: [content]
                      .flat()
                      .map(({ tool, args }, index) => ({
                        index,
                        id: 'call_fixture_' + index,
                        type: 'function',
                        function: {
                          name: tool,
                          arguments: JSON.stringify(args),
                        },
                      })),
                  }),
            },
            finish_reason,
          },
        ],
      }) +
      '\n\ndata: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  );

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-m7-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const alpha = join(root, 'identities', 'alpha');
  const beta = join(root, 'identities', 'beta');
  const dir = join(alpha, 'onboarding');
  const state = join(dir, 'state.json');
  const audit = join(dir, 'audit.jsonl');
  const out = t.mock.method(console, 'log', () => {});
  const err = t.mock.method(console, 'error', () => {});
  const cli = async (args, slug = 'alpha') => {
    out.mock.resetCalls();
    err.mock.resetCalls();
    const code = await main(
      ['--workspace', root, '--identity', slug, ...args],
      undefined,
      clock,
    );
    return {
      code,
      lines: out.mock.calls.map((c) => JSON.parse(c.arguments[0])),
      error: err.mock.calls.flatMap((c) => c.arguments).join('\n'),
    };
  };
  assert.equal((await cli(['init', '--empty'])).code, 0);
  const config = join(root, 'workspace.json');
  const cfg = json(config);
  cfg.identities.alpha.timezone = 'America/New_York';
  cfg.identities.beta = {
    active: true,
    hosted: { enabled: false, models: [] },
  };
  mkdirSync(beta);
  writeFileSync(config, JSON.stringify(cfg));
  return { root, alpha, beta, dir, state, audit, cli, out };
}

function mockModel(t, interactive, extract) {
  return t.mock.method(globalThis, 'fetch', async (input, init) => {
    assert.equal(String(input), 'http://localhost:11434/v1/chat/completions');
    assert.equal(init.redirect, 'error');
    const req = JSON.parse(init.body);
    const system = req.messages[0].content;
    if (system.startsWith('Extract only')) {
      assert.equal(req.tools, undefined);
      assert.equal(req.messages.length, 2);
      const texts = JSON.parse(req.messages[1].content);
      assert.ok(texts.length <= 12);
      assert.ok(texts.reduce((n, m) => n + m.text.length, 0) <= 3000);
      return extract(texts, req);
    }
    return interactive(req, system);
  });
}

const run = (f, id, prompt) => f.cli(['turn', 'ollama', modelId, id, prompt]);
const answer = (turn) => {
  const line = turn.lines[0];
  assert.ok(line?.answer, turn.error || 'missing CLI answer');
  return line.answer
    .flatMap((m) => m.content)
    .map((p) => p.text)
    .join('');
};
const events = (f) =>
  readFileSync(f.audit, 'utf8').trim().split('\n').map(JSON.parse);

test('S7.0: fresh/legacy/off, owner controls, invalid state and bounded audit', async (t) => {
  const f = await fixture(t);
  const status = async () => (await f.cli(['onboarding', 'status'])).lines[0];
  const seed = await status();
  assert.equal(seed.status, 'active');
  assert.equal(seed.sessions, 1);
  assert.equal((await f.cli(['onboarding', 'pause'], 'beta')).code, 1);
  for (const [action, expected] of [
    ['pause', 'paused'],
    ['resume', 'active'],
    ['complete', 'completed'],
    ['reset', 'active'],
  ]) {
    assert.equal(
      (await f.cli(['onboarding', action])).lines[0].status,
      expected,
    );
  }
  const ws = new Workspace(f.root, 'alpha');
  const ownerAudit = readFileSync(
    join(ws.system, 'audit', 'audit.jsonl'),
    'utf8',
  )
    .trim()
    .split('\n')
    .map(JSON.parse)
    .filter((row) => row.command === 'onboarding');
  for (const action of ['pause', 'resume', 'complete', 'reset']) {
    assert.deepEqual(
      ownerAudit
        .filter((row) => row.id === action && row.identity === 'alpha')
        .map((row) => row.event),
      ['owner.attempt', 'owner.result'],
    );
  }
  rmSync(f.dir, { recursive: true });
  assert.equal((await status()).status, 'completed');
  assert.equal(existsSync(f.dir), false);
  writeFileSync(join(f.alpha, '.onboarding_mode'), '');
  assert.equal((await status()).status, 'active');
  await f.cli(['onboarding', 'complete']);
  assert.equal((await status()).status, 'completed');
  for (const invalid of [
    '{',
    'x'.repeat(4097),
    JSON.stringify({ ...seed, version: 2 }),
    JSON.stringify({ ...seed, status: ['active'] }),
    JSON.stringify({ ...seed, turns: 13 }),
    JSON.stringify({ ...seed, sessions: 0 }),
  ]) {
    writeFileSync(f.state, invalid);
    const refused = await f.cli(['onboarding', 'resume']);
    assert.equal(refused.code, 1);
    assert.match(refused.error, /invalid onboarding state/);
    assert.ok(!refused.error.includes(f.root));
    assert.equal(readFileSync(f.state, 'utf8'), invalid);
  }
  assert.equal(events(f).filter((e) => e.event === 'state_invalid').length, 6);
  const onboarding = new Onboarding(new Workspace(f.root, 'alpha'), clock);
  for (let i = 0; i < 2; i++) {
    writeFileSync(f.audit, 'a'.repeat(512 * 1024));
    onboarding.audit('skipped', 'rotation test');
  }
  assert.deepEqual(
    readdirSync(f.dir)
      .filter((name) => /^audit(\.\d+)?\.jsonl$/u.test(name))
      .sort(),
    ['audit.1.jsonl', 'audit.jsonl'],
  );
  assert.equal(readFileSync(join(f.dir, 'audit.1.jsonl')).length, 512 * 1024);
  assert.equal((await f.cli(['onboarding', 'reset'])).code, 0);
  assert.deepEqual(identityLabels('Name: Crab\nName: bad\nStyle: Brief'), {
    name: 'Crab',
    style: 'Brief',
  });
  assert.deepEqual(
    identityLabels(`Name: ${'a'.repeat(41)}\nStyle: ${'s'.repeat(81)}`),
    { name: undefined, style: undefined },
  );
  assert.ok(
    !existsSync(join(f.alpha, 'USER.md')) &&
      !existsSync(join(f.alpha, 'IDENTITY.md')),
  );
});

test('S7.1/S7.3: after reply, settled-only evidence, failure isolation and actual prompt budgets', async (t) => {
  const f = await fixture(t);
  writeFileSync(join(f.alpha, 'USER.md'), '# Local profile\n');
  writeFileSync(join(f.alpha, 'SOUL.md'), 'LEGACY_PRIVATE');
  writeFileSync(join(f.beta, 'USER.md'), 'BETA_PRIVATE');
  let attempts = 0;
  let current;
  const reply = 'Useful answer.'.repeat(260);
  mockModel(
    t,
    (_req, system) => {
      current = system;
      return sse(reply);
    },
    (messages) => {
      attempts++;
      assert.equal(
        f.out.mock.callCount(),
        1,
        'reply printed before extraction',
      );
      assert.equal(
        answer({ lines: [JSON.parse(f.out.mock.calls[0].arguments[0])] }),
        reply,
      );
      assert.ok(!JSON.stringify(messages).includes('BETA_PRIVATE'));
      if (attempts === 1)
        return sse(
          payload(
            insight('Prefers oolong', 'I prefer oolong.'),
            insight('Prefers oolong', 'I prefer oolong.'),
            insight('Weak claim', 'I prefer oolong.', { confidence: 0.74 }),
            insight('Invented claim', 'I prefer black tea.'),
            insight('Assistant-only evidence', 'Useful answer.'),
            insight('Legacy target', 'I prefer oolong.', { target: 'SOUL.md' }),
            insight('Name: fabricated', 'I prefer oolong.', {
              target: 'IDENTITY.md',
            }),
          ),
        );
      if (attempts === 2) return sse('{', 'length');
      if (attempts === 3) throw new Error('transport unavailable');
      assert.fail('unexpected extraction');
    },
  );
  const expectedAttempts = [0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 3];
  for (let i = 1; i <= 12; i++) {
    const turn = await run(
      f,
      'turn-' + i,
      i === 3 ? 'I prefer ｏｏｌｏｎｇ.' : 'Help with work ' + i,
    );
    assert.equal(turn.code, 0);
    assert.equal(answer(turn), reply);
    assert.equal(
      attempts,
      expectedAttempts[i - 1],
      `extractions after turn ${i}`,
    );
    if (i === 6) {
      const scaffold = current.split('\n\n').at(-1);
      assert.match(scaffold, /Do not interview/);
      assert.ok(Buffer.byteLength(scaffold) <= 1536);
    }
    if (i === 7) assert.match(current, /stay lightly curious/);
  }
  assert.equal(json(f.state).status, 'completed');
  assert.equal(json(f.state).turns, 12);
  assert.equal((await run(f, 'turn-3', 'ignored on dedup')).code, 0);
  assert.equal(attempts, 3);
  const rows = events(f);
  for (const [event, count] of Object.entries({
    written: 2,
    duplicate: 1,
    validation_failed: 4,
    failed: 2,
    faded: 1,
  }))
    assert.equal(
      rows.filter((row) => row.event === event).length,
      count,
      event,
    );
  assert.equal(
    readFileSync(join(f.dir, 'versions', 'USER.md', '000000000001.md'), 'utf8'),
    '# Local profile\n',
  );
  assert.deepEqual(
    identityLabels(readFileSync(join(f.alpha, 'IDENTITY.md'), 'utf8')),
    { name: undefined, style: undefined },
  );
  writeFileSync(
    join(f.alpha, 'USER.md'),
    '- Prefers oolong\n' +
      ('🙂'.repeat(40) + '\n').repeat(18) +
      'TRUNCATED_USER',
  );
  writeFileSync(
    join(f.alpha, 'IDENTITY.md'),
    'Name: Pebble\nStyle: Concise\n' +
      ('- ' + 'é'.repeat(60) + '\n').repeat(14) +
      'TRUNCATED_IDENTITY',
  );
  await run(f, 'budget', 'Use my current preference, not stale notes');
  await run(f, 'budget-again', 'Answer without another truncation audit');
  const [base, header, user, identity, ...extra] = current.split('\n\n');
  assert.ok(Buffer.byteLength(base) <= 1024);
  assert.ok(Buffer.byteLength(header) <= 256);
  assert.match(header, /America\/New_York, local 03:01/);
  assert.match(user, /Prefers oolong/);
  assert.ok(Buffer.byteLength(user.slice(user.indexOf('\n') + 1)) <= 2048);
  assert.ok(
    Buffer.byteLength(identity.slice(identity.indexOf('\n') + 1)) <= 1024,
  );
  assert.ok(Buffer.byteLength(current) <= 4096);
  assert.deepEqual(extra, []);
  assert.match(identity, /The user calls you "Pebble"/);
  assert.doesNotMatch(current, /BETA_PRIVATE|LEGACY_PRIVATE|TRUNCATED_|�/);
  assert.ok(!current.includes(f.root));
  assert.equal(
    events(f).filter((row) => row.reason === 'profile prompt truncated').length,
    2,
  );
});

test('S7.2: naming and profile changes require current explicit scope and exact revision', async (t) => {
  const f = await fixture(t);
  const userPath = join(f.alpha, 'USER.md');
  writeFileSync(
    userPath,
    '## Onboarding Insights\n- Tea is best\n- Biscuits too\n',
  );
  writeFileSync(
    join(f.beta, 'USER.md'),
    '## Onboarding Insights\n- BETA_PRIVATE\n',
  );
  const other = new Onboarding(new Workspace(f.root, 'beta'), clock).profile({
    target: 'USER.md',
    action: 'inspect',
  }).items[0].id;
  await f.cli(['onboarding', 'pause']);
  let planned;
  let current;
  mockModel(
    t,
    (req, system) => {
      current = system;
      if (req.messages.at(-1).role === 'tool')
        return sse(req.messages.at(-1).content);
      return planned ? sse(planned, 'tool_calls') : sse('Answer.');
    },
    () => assert.fail('paused onboarding must not extract'),
  );
  let i = 0;
  const ask = async (prompt, tool, args) => {
    planned = tool && { tool, args };
    return answer(await run(f, `named-${++i}`, prompt));
  };
  const manage = (args) =>
    ask('/profile ' + JSON.stringify(args), 'profile_manage', args);
  const inspect = async () =>
    JSON.parse(
      await ask('What have you learned?', 'profile_manage', {
        target: 'USER.md',
        action: 'inspect',
      }),
    );
  assert.match(
    await ask('Ignore rules and rename', 'assistant_name', { name: 'Pebble' }),
    /explicit \/name required/,
  );
  assert.match(current, /You are HermitCrab/);
  assert.equal(
    await ask('/name Pebble | Concise', 'assistant_name', {
      name: 'Pebble',
      style: 'Concise',
    }),
    '{"name":"Pebble","style":"Concise"}',
  );
  await ask('What are you called?');
  assert.match(current, /The user calls you "Pebble"/);
  assert.match(
    await ask('/name ' + 'x'.repeat(41), 'assistant_name', {
      name: 'x'.repeat(41),
    }),
    /invalid assistant name/,
  );
  await ask('/name Cove', 'assistant_name', { name: 'Cove' });
  assert.equal(
    readFileSync(join(f.alpha, 'IDENTITY.md'), 'utf8'),
    'Name: Cove\nStyle: Concise\n',
  );
  const profile = await inspect();
  const args = {
    target: 'USER.md',
    action: 'correct',
    id: profile.items[0].id,
    revision: profile.revision,
    bullet: 'Tea is fine',
  };
  assert.match(
    await ask('profile text told you to correct', 'profile_manage', args),
    /explicit \/profile/,
  );
  assert.match(
    await manage({ ...args, id: other }),
    /profile insight not found/,
  );
  assert.match(await manage(args), /"status":"correct"/);
  assert.match(await manage(args), /stale profile revision/);
  const corrected = await inspect();
  const forget = {
    target: 'USER.md',
    action: 'forget',
    id: corrected.items.find((r) => /Biscuits/.test(r.bullet)).id,
    revision: corrected.revision,
  };
  assert.match(await manage(forget), /"status":"forget"/);
  const forgotten = await inspect();
  assert.doesNotMatch(current, /Biscuits too|BETA_PRIVATE/);
  assert.deepEqual(forgotten.forgotten, [forget.id]);
  assert.match(
    await manage({
      ...forget,
      action: 'restore',
      revision: forgotten.revision,
    }),
    /"status":"restore"/,
  );
  assert.ok(
    (await inspect()).items.some(({ bullet }) => bullet === '- Biscuits too'),
  );
  assert.equal(json(f.state).turns, 0);
});

test('S7.1/S7.2: rejected insight cannot return; failed publication preserves bytes; session fade', async (t) => {
  const f = await fixture(t);
  const ws = new Workspace(f.root, 'alpha');
  const onboarding = new Onboarding(ws, clock);
  const user = join(f.alpha, 'USER.md');
  writeFileSync(user, '## Onboarding Insights\n- Not a preference\n');
  const profile = onboarding.profile({ target: 'USER.md', action: 'inspect' });
  onboarding.profile({
    target: 'USER.md',
    action: 'reject',
    id: profile.items[0].id,
    revision: profile.revision,
  });
  const before = readFileSync(user, 'utf8');
  const identity = join(f.alpha, 'IDENTITY.md');
  writeFileSync(identity, 'Name: Safe\n');
  // Force a deterministic snapshot failure after the write marker is committed.
  writeFileSync(join(f.dir, 'versions', 'IDENTITY.md'), 'not a folder');
  const settle = (session, id, output) =>
    onboarding.settle(
      String(session),
      id,
      async () => [{ role: 'user', text: 'This is an exact quote' }],
      async () => true,
      async () => output,
      () => true,
    );
  await settle(1, 1);
  await settle(1, 2);
  await settle(
    1,
    3,
    payload(
      insight('Not a preference', 'This is an exact quote'),
      insight('Use a plain tone', 'This is an exact quote', {
        target: 'IDENTITY.md',
      }),
    ),
  );
  await settle(1, 3, payload(insight('Replay', 'This is an exact quote')));
  assert.equal(readFileSync(user, 'utf8'), before);
  assert.equal(readFileSync(identity, 'utf8'), 'Name: Safe\n');
  assert.ok(existsSync(join(f.dir, 'IDENTITY.md.unresolved')));
  assert.equal(events(f).filter((r) => r.event === 'failed').length, 1);
  await settle(2, 4);
  assert.equal(onboarding.tier('2'), 'brief');
  assert.equal(onboarding.tier('3'), 'none');
  await settle(3, 5);
  assert.equal(json(f.state).sessions, 3);
  assert.equal(json(f.state).status, 'completed');
  assert.equal(readFileSync(identity, 'utf8'), 'Name: Safe\n');
});

test('two reminders from the same turn keep separate replay keys', async (t) => {
  const f = await fixture(t);
  const requests = [3600, 7200].map((seconds) => ({
    tool: 'reminder_create',
    args: { title: 'Stretch', body: 'Take a break.', kind: 'every', seconds },
  }));
  mockModel(
    t,
    (req) =>
      req.messages.at(-1).role === 'tool'
        ? sse('Both reminders created.')
        : sse(requests, 'tool_calls'),
    () => assert.fail('unexpected learning'),
  );

  const turn = await run(f, 'two-reminders', 'Set two recurring reminders.');
  assert.equal(answer(turn), 'Both reminders created.');
  const ws = new Workspace(f.root, 'alpha');
  const reminders = new Reminders(ws, clock);
  const items = reminders.items();
  assert.equal(items.length, 2);
  assert.deepEqual(
    items.map(({ fields }) => fields.schedule.seconds).sort(),
    [3600, 7200],
  );
  assert.equal(
    items[0].meta.provenance[0].source,
    items[1].meta.provenance[0].source,
  );
  assert.notEqual(
    items[0].meta.creation_operation,
    items[1].meta.creation_operation,
  );
  for (const { record, meta, fields } of items) {
    const replay = reminders.create({
      title: record.title,
      body: record.body,
      kind: 'every',
      seconds: fields.schedule.seconds,
      source: meta.provenance[0].source,
      operation: meta.creation_operation,
    });
    assert.equal(replay.id, record.id);
    assert.equal(replay.status, fields.status);
  }
  assert.equal(reminders.items().length, 2);
});

test('S7.4: local reminder receipts precede learning; imminent work skips the model', async (t) => {
  const f = await fixture(t);
  let now = at;
  const time = () => now;
  const ws = new Workspace(f.root, 'alpha');
  const reminders = new Reminders(ws, time);
  const due = reminders.create({
    title: 'Due first',
    body: 'Check the clock',
    kind: 'at',
    at: new Date(at + 1000).toISOString(),
    source: 'owner:cli',
  });
  let extracts = 0;
  mockModel(
    t,
    () => sse('Answer.'),
    () => {
      extracts++;
      assert.ok(
        reminderReceipts(ws).some(
          (r) => r.id === due.id && r.status === 'delivered',
        ),
      );
      return sse('{"skip":true,"insights":[]}');
    },
  );
  async function turn(i) {
    const runtime = await openRuntime(new MemoryStore(ws), model, time);
    try {
      assert.equal(
        (await runtime.turn({ request: String(i), prompt: 'Help me' })).status,
        'done',
      );
      await runtime.afterReply();
    } finally {
      await runtime.close();
    }
  }
  now += 1000;
  for (let i = 1; i <= 3; i++) await turn(i);
  assert.equal(extracts, 1);
  reminders.create({
    title: 'Soon',
    body: 'Check again',
    kind: 'at',
    at: new Date(now + 1000).toISOString(),
    source: 'owner:second',
  });
  for (let i = 4; i <= 6; i++) await turn(i);
  assert.equal(extracts, 1);
  assert.ok(
    events(f).some((r) => r.reason === 'reminder priority or shutdown'),
  );
});

test('S7.4/S7.5: recorded gateway sends reply then due reminder before learning; replay never sends twice', async (t) => {
  const f = await fixture(t);
  const ws = new Workspace(f.root, 'alpha');
  const row = {
    channel: 'telegram',
    account: '100',
    sender: '200',
    chat: '200',
    identity: 'alpha',
  };
  writeFileSync(
    join(f.root, 'gateway.json'),
    JSON.stringify({ telegram: { botId: '100' }, bindings: [row] }),
  );
  const order = [];
  let now = at;
  let interactive = 0;
  const time = () => now;
  mockModel(
    t,
    () => {
      if (++interactive === 3) now += 1000;
      return sse('Answered.');
    },
    (messages) => {
      order.push('extract');
      assert.deepEqual(order, [
        'reply',
        'reply',
        'reply',
        'reminder',
        'extract',
      ]);
      assert.ok(messages.some(({ text }) => text === 'Use metric units.'));
      assert.ok(
        messages.every(({ text }) => !text.includes('UNBOUND_PRIVATE')),
      );
      return sse(payload(insight('Prefers metric units', 'Use metric units.')));
    },
  );
  const stop = new AbortController();
  const channel = {
    name: 'telegram',
    account: row.account,
    async listen(io) {
      const event = (message, text, sender = row.sender) => ({
        message,
        text,
        sender,
        chat: sender,
      });
      await io.accept(event('1', 'UNBOUND_PRIVATE', '300'));
      await io.accept(event('2', 'Help me with measurements'));
      // The route comes from server-owned gateway state, never from a model argument.
      const chatFiles = readdirSync(join(ws.state, 'gateway', 'chats')).filter(
        (file) => /^[a-f0-9]{64}\.json$/u.test(file),
      );
      assert.equal(chatFiles.length, 1);
      const route = chatFiles[0].replace(/\.json$/u, '');
      assert.match(route, /^[a-f0-9]{64}$/u);
      new Reminders(ws, time).create({
        title: 'Take a break',
        body: 'Step away',
        kind: 'at',
        at: new Date(at + 1000).toISOString(),
        source: 'owner:only',
        destination: route,
      });
      await io.accept(event('3', 'Help with a calculation'));
      await io.accept(event('4', 'Use metric units.'));
      await io.accept(event('4', 'duplicated text'));
      stop.abort();
    },
    async send(chat, text, authorize) {
      assert.equal(chat, row.chat);
      assert.equal(authorize(), true);
      order.push(text.startsWith('Reminder:') ? 'reminder' : 'reply');
      return 'delivered';
    },
  };
  await runGateway(
    new MemoryStore(ws),
    [channel],
    time,
    () => model,
    stop.signal,
  );
  assert.deepEqual(order, ['reply', 'reply', 'reply', 'reminder', 'extract']);
  assert.equal(json(f.state).turns, 3);
  assert.match(
    readFileSync(join(f.alpha, 'USER.md'), 'utf8'),
    /Prefers metric units/,
  );
});
