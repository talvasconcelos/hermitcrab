import assert from 'node:assert/strict';
import { scripting } from './cli-fixture.mjs';
import { isSleepRequest } from './helpers.mjs';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  cpSync,
  existsSync,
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
import { main } from '../dist/cli.js';
import {
  Reminders,
  reminderReceipts,
  tickReminders,
} from '../dist/reminders.js';
import { Workspace } from '../dist/workspace.js';

const now = Date.parse('2026-03-08T06:59:00Z');
const date = (ms) => new Date(ms).toISOString();
const model = 'lfm3:1.7b';
const planned = 'Release freezes begin on Thursdays.';
const second = 'Build logs stay on the team drive.';
const forgotten = 'FORGOTTEN_CANARY: the old release phrase.';
const sourceFile = fileURLToPath(new URL('./fixture', import.meta.url));
const self = fileURLToPath(import.meta.url);

const run = (
  root,
  args,
  { time = now, identity = 'alpha', kill, mock, advancing } = {},
) => {
  const childEnv = {
    ...process.env,
    OPENROUTER_API_KEY: '',
    NODE_OPTIONS: '',
    REMINDER_TIME: String(time),
    REMINDER_KILL: kill ?? '',
    REMINDER_MOCK: mock ?? '',
    REMINDER_ADVANCING: advancing ? '1' : '',
  };
  // A child that inherits the runner context is re-run as a test file.
  delete childEnv.NODE_TEST_CONTEXT;
  return spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      self,
      '--reminder-child',
      '--workspace',
      root,
      '--identity',
      identity,
      ...scripting(args),
    ],
    {
      encoding: 'utf8',
      timeout: 15_000,
      env: childEnv,
    },
  );
};
function json(root, args, options) {
  const output = run(root, args, options);
  assert.equal(
    output.status,
    0,
    output.stderr || String(output.error ?? output.signal),
  );
  return JSON.parse(output.stdout);
}
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-reminder-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(sourceFile, root, { recursive: true });
  return root;
}
function config(root, change) {
  const path = join(root, 'workspace.json');
  const value = JSON.parse(readFileSync(path, 'utf8'));
  change(value);
  writeFileSync(path, JSON.stringify(value));
}
const state = (root, ...path) => join(root, 'system', 'hermitcrab', ...path);
const receipts = (root, options) =>
  json(root, ['reminder', 'receipts'], options);
const add = (root, kind, when, title = 'Release', options) =>
  json(
    root,
    ['reminder', 'add', kind, String(when), title, 'Check the release board.'],
    options,
  );

function mockProvider(path) {
  globalThis.fetch = async (url, options) => {
    assert.equal(new URL(String(url)).hostname, 'localhost');
    assert.ok(options?.body, `${url} was called without a request body`);
    const request = JSON.parse(options.body);
    appendFileSync(path, JSON.stringify(request) + '\n');
    if (process.env.REMINDER_KILL === 'model')
      process.kill(process.pid, 'SIGKILL');
    const sleeping = isSleepRequest(request);
    let content = 'Done.';
    if (sleeping) {
      const source = request.messages.findLast(({ role }) => role === 'user');
      const evidence = JSON.parse(source.content);
      const facts = [];
      let lesson = null;
      for (const turn of evidence.turns ?? []) {
        for (const cell of turn.sentences ?? []) {
          if (
            (cell.text === planned || cell.text === second) &&
            !facts.some((row) => row.text === cell.text)
          ) {
            facts.push({
              turn: turn.turn,
              sentence: cell.sentence,
              decision: 'store',
              sensitivity: 'ordinary',
              consent: 'explicit',
              ...(cell.text === planned ? { profile: 'USER.md' } : {}),
            });
            if (!lesson)
              lesson = {
                turn: turn.turn,
                sentence: cell.sentence,
                topic: 'Release freeze',
                text: 'Keep the work routine explicit.',
              };
          }
        }
      }
      content = JSON.stringify({
        facts,
        merges: [],
        lesson,
        journal: null,
      });
    }
    const chunk = {
      id: 'chatcmpl-reminder',
      object: 'chat.completion.chunk',
      created: 0,
      model,
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', content },
          finish_reason: 'stop',
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  };
}

if (process.argv[2] === '--reminder-child') {
  if (process.env.REMINDER_MOCK) mockProvider(process.env.REMINDER_MOCK);
  const start = performance.now();
  process.exitCode = await main(
    process.argv.slice(3),
    undefined,
    () =>
      Number(process.env.REMINDER_TIME) +
      (process.env.REMINDER_ADVANCING
        ? Math.floor(performance.now() - start)
        : 0),
    (phase) => {
      if (phase === process.env.REMINDER_KILL)
        process.kill(process.pid, 'SIGKILL');
    },
  );
} else {
  test('chat reminder controls survive restart and prevent paused/cancelled delivery', (t) => {
    const root = fixture(t);
    let request = 0;
    const chat = (name, args = {}, options) => {
      const result = json(
        root,
        [
          'turn',
          'scripted',
          'fixture',
          `controls-${request++}`,
          JSON.stringify({ call: { name, arguments: args } }),
        ],
        options,
      );
      assert.equal(result.status, 'done');
      return result.answer[0].content[0].text;
    };
    const { id } = JSON.parse(
      chat('reminder_create', {
        kind: 'every',
        seconds: 60,
        title: 'Controlled reminder',
        body: 'ALPHA_REMINDER_CANARY',
      }),
    );
    assert.equal(
      JSON.parse(chat('reminder_list', { id })).body,
      'ALPHA_REMINDER_CANARY',
    );
    json(root, ['tick']);
    assert.equal(
      JSON.parse(chat('reminder_change', { id, action: 'pause' })).status,
      'paused',
    );
    json(root, ['tick'], { time: now + 120_000 });
    assert.deepEqual(receipts(root), []);
    assert.equal(
      JSON.parse(chat('reminder_list', { id }, { time: now + 120_000 })).status,
      'paused',
    );
    const resumed = JSON.parse(
      chat(
        'reminder_change',
        { id, action: 'resume' },
        { time: now + 120_000 },
      ),
    );
    assert.equal(resumed.next_due_at, date(now + 180_000));
    json(root, ['tick'], { time: now + 180_000 });
    assert.deepEqual(
      receipts(root).map(({ title }) => title),
      ['Controlled reminder'],
    );
    const foreign = JSON.parse(
      chat(
        'reminder_create',
        {
          kind: 'every',
          seconds: 60,
          title: 'BETA_REMINDER_CANARY',
          body: 'BETA_PRIVATE_REMINDER',
        },
        { identity: 'beta' },
      ),
    );
    const before = json(root, ['reminder', 'show', foreign.id], {
      identity: 'beta',
    });
    for (const [name, args, reason] of [
      ['reminder_list', { id: foreign.id }, /reminder not found/],
      [
        'reminder_change',
        { id: foreign.id, action: 'cancel' },
        /scheduled reminder not found/,
      ],
      [
        'reminder_change',
        { id: '../beta', action: 'cancel' },
        /invalid reminder ID/,
      ],
      ['reminder_change', { id, action: 'delete' }, /action/],
    ]) {
      const denied = chat(name, args);
      assert.match(denied, /Memory action refused:/);
      assert.match(denied, reason);
      assert.ok(!denied.includes('BETA_PRIVATE_REMINDER'));
    }
    assert.deepEqual(
      json(root, ['reminder', 'show', foreign.id], { identity: 'beta' }),
      before,
    );
    assert.deepEqual(
      JSON.parse(chat('reminder_list')).map(({ id }) => id),
      [id],
    );
    json(root, ['tick'], { time: now + 181_000 });
    const cancelled = JSON.parse(
      chat(
        'reminder_change',
        { id, action: 'cancel' },
        { time: now + 181_000 },
      ),
    );
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.next_due_at, null);
    assert.deepEqual(
      JSON.parse(chat('reminder_change', { id, action: 'cancel' })),
      cancelled,
    );
    assert.match(
      chat('reminder_change', { id, action: 'resume' }),
      /reminder has ended/,
    );
    assert.equal(JSON.parse(chat('reminder_list', { id })).status, 'cancelled');
    json(root, ['tick'], { time: now + 600_000 });
    assert.equal(receipts(root).length, 1);
    const once = JSON.parse(
      chat('reminder_create', {
        kind: 'at',
        at: date(now + 10_000),
        title: 'Expired paused reminder',
        body: 'Do not deliver late.',
      }),
    );
    chat('reminder_change', { id: once.id, action: 'pause' });
    assert.match(
      chat(
        'reminder_change',
        { id: once.id, action: 'resume' },
        { time: now + 11_000 },
      ),
      /elapsed while paused/,
    );
    assert.equal(
      JSON.parse(chat('reminder_list', { id: once.id })).status,
      'paused',
    );
  });

  test('scheduled records are scoped, validated, and use fixed intervals across DST', (t) => {
    const root = fixture(t);
    config(root, (value) => {
      value.identities.alpha.timezone = 'America/New_York';
    });
    const { id, next_due_at, tz } = add(root, 'every', 60);
    assert.equal(next_due_at, '2026-03-08T07:00:00.000Z');
    assert.equal(tz, 'America/New_York');
    assert.equal(
      run(root, [
        'reminder',
        'add',
        'at',
        '2026-03-08T02:30:00',
        'Invalid',
        'DST',
      ]).status,
      1,
    );
    assert.equal(
      run(root, [
        'reminder',
        'add',
        'at',
        '2026-11-01T01:30:00',
        'Invalid',
        'DST fold',
      ]).status,
      1,
    );
    const local = add(root, 'at', '2026-03-08T09:00:00', 'Local time');
    assert.equal(local.next_due_at, '2026-03-08T13:00:00.000Z');
    json(root, ['reminder', 'cancel', local.id]);
    assert.equal(
      run(root, [
        'reminder',
        'add',
        'at',
        '2026-02-31T09:00:00Z',
        'Invalid',
        'Date',
      ]).status,
      1,
    );
    assert.deepEqual(
      json(root, ['reminder', 'list'], { identity: 'beta' }),
      [],
    );
    assert.equal(
      run(root, ['reminder', 'pause', id], { identity: 'beta' }).status,
      1,
    );
    json(root, ['tick']);
    assert.deepEqual(receipts(root), []);
    json(root, ['tick'], { time: now + 185_000 });
    const [first] = receipts(root);
    assert.equal(first.skipped, 2);
    assert.equal(first.status, 'delivered');
    assert.equal(
      json(root, ['reminder', 'show', id]).next_due_at,
      '2026-03-08T07:03:00.000Z',
    );
    assert.deepEqual(receipts(root, { identity: 'beta' }), []);
    json(root, ['reminder', 'pause', id]);
    json(root, ['tick'], { time: now + 600_000 });
    assert.deepEqual(receipts(root), [first]);
    const resumed = json(root, ['reminder', 'resume', id], {
      time: now + 600_000,
    });
    assert.equal(resumed.next_due_at, date(now + 660_000));
    json(root, ['reminder', 'cancel', id], { time: now + 600_000 });
    json(root, ['tick'], { time: now + 660_000 });
    assert.deepEqual(receipts(root), [first]);
  });

  test('a 30-minute lead-time reminder delivers once across restart', (t) => {
    const root = fixture(t);
    config(root, (value) => {
      value.identities.alpha.timezone = 'America/New_York';
    });
    const event = '2026-03-08T09:00:00';
    const due = Date.parse('2026-03-08T12:30:00Z');
    const title = 'Meeting';
    const body = 'Get ready for the meeting.';
    const request = (id, fields = {}) => [
      'turn',
      'scripted',
      'fixture',
      id,
      JSON.stringify({
        call: {
          name: 'reminder_create',
          arguments: {
            kind: 'at',
            event_at: date(due + 30 * 60_000),
            remind_before: 30,
            title,
            body,
            ...fields,
          },
        },
      }),
    ];
    const denied = json(root, request('lead-mixed', { at: date(due) }));
    assert.match(denied.answer[0].content[0].text, /without at/);
    assert.deepEqual(json(root, ['reminder', 'list']), []);

    const cliArgs = ['reminder', 'add', 'before', event, '30', title, body];
    assert.match(run(root, cliArgs, { time: due + 1 }).stderr, /in the past/);
    const cli = json(root, cliArgs);
    assert.equal(cli.next_due_at, date(due));
    json(root, ['reminder', 'cancel', cli.id]);

    const result = json(root, request('lead-time'));
    const reminder = JSON.parse(result.answer[0].content[0].text);
    assert.equal(reminder.next_due_at, date(due));
    assert.equal(
      run(root, ['reminder', 'show', reminder.id], { identity: 'beta' }).status,
      1,
    );
    json(root, ['tick'], { time: due - 1 });
    assert.deepEqual(receipts(root), []);
    const interrupted = run(root, ['tick'], { time: due, kill: 'delivered' });
    assert.equal(interrupted.signal, 'SIGKILL', interrupted.stderr);
    json(root, ['tick'], { time: due });
    json(root, ['tick'], { time: due + 30 * 60_000 });
    assert.deepEqual(
      receipts(root).map(({ status, due, title, body }) => ({
        status,
        due,
        title,
        body,
      })),
      [{ status: 'delivered', due: date(due), title, body }],
    );
    assert.equal(
      json(root, ['reminder', 'show', reminder.id]).status,
      'completed',
    );
    assert.deepEqual(receipts(root, { identity: 'beta' }), []);
  });

  test('weekday calendar reminders survive restart and retain 09:00 across DST', (t) => {
    const root = fixture(t);
    config(root, (value) => {
      value.identities.alpha.timezone = 'America/New_York';
    });
    const friday = Date.parse('2026-03-06T14:00:00Z');
    const monday = Date.parse('2026-03-09T13:00:00Z');
    const tuesday = Date.parse('2026-03-10T13:00:00Z');
    const wednesday = Date.parse('2026-03-11T13:00:00Z');
    const args = [
      'reminder',
      'add',
      'calendar',
      '09:00',
      'weekdays',
      'Release',
      'Check the release board.',
    ];
    const { id, next_due_at } = json(root, args, { time: friday - 60_000 });
    assert.equal(next_due_at, date(friday));
    assert.equal(
      run(root, ['reminder', 'pause', id], { identity: 'beta' }).status,
      1,
    );
    json(root, ['tick'], { time: friday - 60_000 });
    const interrupted = run(root, ['tick'], {
      time: friday,
      kill: 'delivered',
    });
    assert.equal(interrupted.signal, 'SIGKILL', interrupted.stderr);
    json(root, ['tick'], { time: friday });
    assert.equal(
      json(root, ['reminder', 'show', id]).next_due_at,
      date(monday),
    );
    json(root, ['tick'], { time: monday });
    json(root, ['tick'], { time: monday });

    json(root, ['reminder', 'pause', id], { time: monday });
    json(root, ['tick'], { time: tuesday });
    const resumed = json(root, ['reminder', 'resume', id], { time: tuesday });
    assert.equal(resumed.next_due_at, date(wednesday));
    json(root, ['reminder', 'cancel', id], { time: tuesday });
    json(root, ['tick'], { time: wednesday });
    const rows = receipts(root);
    assert.deepEqual(rows.map(({ due, status }) => [due, status]).sort(), [
      [date(friday), 'delivered'],
      [date(monday), 'delivered'],
    ]);
    assert.deepEqual(receipts(root, { identity: 'beta' }), []);
  });

  test('calendar gaps fire at the first valid instant and weekly folds deliver once', async (t) => {
    const root = fixture(t);
    config(root, (value) => {
      value.identities.alpha.timezone = 'America/New_York';
    });
    const ws = new Workspace(root, 'alpha');
    let instant = Date.parse('2026-03-08T06:59:00Z');
    const reminders = new Reminders(ws, () => instant);
    const destination = 'a'.repeat(64);
    const delivered = [];
    const tick = async (when) => {
      instant = Date.parse(when);
      await tickReminders(reminders, undefined, async (route, title) => {
        assert.equal(route, destination);
        delivered.push([title, date(instant)]);
        return 'delivered';
      });
    };
    const gap = reminders.create({
      title: 'Gap',
      body: 'Daily tea',
      kind: 'calendar',
      local_time: '02:30',
      source: 'owner:gap',
      destination,
    });
    assert.equal(gap.next_due_at, '2026-03-08T07:00:00.000Z');
    await tick('2026-03-08T06:59:59Z');
    assert.deepEqual(delivered, []);
    await tick('2026-03-08T07:00:00Z');
    assert.equal(
      reminders.list(gap.id).next_due_at,
      '2026-03-09T06:30:00.000Z',
    );
    await reminders.change(gap.id, 'cancel');

    instant = Date.parse('2026-11-01T05:29:00Z');
    const fold = reminders.create({
      title: 'Fold',
      body: 'Weekly tea',
      kind: 'calendar',
      local_time: '01:30',
      days: ['sun'],
      source: 'owner:fold',
      destination,
    });
    assert.equal(fold.next_due_at, '2026-11-01T05:30:00.000Z');
    await tick('2026-11-01T05:30:00Z');
    await tick('2026-11-01T06:30:00Z');
    assert.equal(
      reminders.list(fold.id).next_due_at,
      '2026-11-08T06:30:00.000Z',
    );
    assert.deepEqual(delivered, [
      ['Gap', '2026-03-08T07:00:00.000Z'],
      ['Fold', '2026-11-01T05:30:00.000Z'],
    ]);
    assert.deepEqual(
      reminderReceipts(ws)
        .map(({ id }) => id)
        .sort(),
      [gap.id, fold.id].sort(),
    );
  });

  for (const [kill, status] of [
    ['before-claim', 'delivered'],
    ['queued', 'uncertain'],
    ['delivered', 'delivered'],
    ['advanced', 'delivered'],
  ]) {
    test(`SIGKILL at ${kill} preserves one occurrence and reconciles as ${status}`, (t) => {
      const root = fixture(t);
      const { id } = add(root, 'at', date(now + 10_000));
      json(root, ['tick']);
      const time = now + 10_000;
      const child = run(root, ['tick'], { time, kill });
      assert.equal(
        child.signal,
        'SIGKILL',
        child.stderr || String(child.error ?? child.status),
      );
      json(root, ['tick'], { time });
      const [receipt, duplicate] = receipts(root);
      assert.equal(duplicate, undefined);
      assert.equal(receipt.status, status);
      assert.equal(receipt.id, id);
      assert.equal(receipt.body === undefined, status === 'uncertain');
      json(root, ['tick'], { time });
      assert.deepEqual(receipts(root), [receipt]);
      assert.equal(json(root, ['reminder', 'show', id]).status, 'completed');
      const path = state(root, 'alpha', 'receipts');
      const [file, extra] = readdirSync(path);
      assert.equal(extra, undefined);
      const rows = readFileSync(join(path, file), 'utf8')
        .trim()
        .split('\n')
        .map(JSON.parse);
      assert.deepEqual(
        rows.map(({ status }) => status),
        ['queued', status],
      );
    });
  }

  test('a foreign workspace UUID fences a persisted timer before delivery', (t) => {
    const source = fixture(t);
    const target = fixture(t);
    config(target, (value) => {
      value.id = randomUUID();
    });
    add(source, 'at', date(now + 1000));
    json(source, ['tick']);
    json(target, ['reminder', 'list']);
    cpSync(state(source, 'pi.sqlite'), state(target, 'pi.sqlite'));
    json(target, ['tick'], { time: now + 1000 });
    assert.deepEqual(receipts(target), []);
    assert.match(
      readFileSync(state(target, 'audit', 'audit.jsonl'), 'utf8'),
      /"event":"reminder.refused".*"reason":"binding mismatch"/,
    );
  });

  test('scripted chat creates one scheduled record; manual records stay inert', (t) => {
    const root = fixture(t);
    const tool = {
      call: {
        name: 'reminder_create',
        arguments: {
          title: 'Chat reminder',
          body: 'Check the fixture board.',
          kind: 'every',
          seconds: 60,
        },
      },
    };
    const args = [
      'turn',
      'scripted',
      'fixture',
      'reminder-1',
      JSON.stringify(tool),
    ];
    assert.equal(json(root, args).status, 'done');
    assert.equal(json(root, args).status, 'done');
    json(root, [
      'store',
      'reminders',
      'save',
      'Old note',
      'This old note is inert.',
    ]);
    assert.deepEqual(
      json(root, ['reminder', 'list'])
        .map(({ status }) => status)
        .sort(),
      ['active', 'inert'],
    );
    json(root, ['tick'], { time: now + 60_000 });
    assert.deepEqual(
      receipts(root).map(({ title }) => title),
      ['Chat reminder'],
    );
  });

  test('Sleep is opt-in, scoped and idempotent with one shared response', (t) => {
    const root = fixture(t);
    const mock = join(root, 'model-requests.jsonl');
    const requests = () =>
      readFileSync(mock, 'utf8').trim().split('\n').map(JSON.parse);
    const saved = json(root, [
      'save',
      'facts',
      'Legacy release phrase',
      forgotten,
    ]);
    json(root, [
      'turn',
      'scripted',
      'fixture',
      'suppressed',
      `Earlier I wrote: ${forgotten}`,
    ]);
    json(root, ['forget', saved.id]);
    json(root, [
      'turn',
      'scripted',
      'fixture',
      'durable',
      `${planned} ${second}`,
    ]);
    json(root, [
      'turn',
      'scripted',
      'fixture',
      'transient',
      'Okay, thanks for today.',
    ]);
    for (const [request, prompt] of [
      ['question', 'What did I say about the car?'],
      ['retraction', "In fact, I'm sorry, cancel that."],
      ['request-for-help', 'Explain how I should structure a web search!'],
    ])
      json(root, ['turn', 'scripted', 'fixture', request, prompt]);
    json(
      root,
      [
        'turn',
        'scripted',
        'fixture',
        'private',
        'BETA_PRIVATE_BACKGROUND_CANARY',
      ],
      { identity: 'beta' },
    );
    const idle = now + 31 * 60_000;
    assert.deepEqual(json(root, ['tick'], { mock, time: idle }).background, {});
    assert.equal(existsSync(mock), false);
    assert.equal(existsSync(state(root, 'alpha', 'sleep')), false);
    const existing = new Set(json(root, ['list']).map(({ id }) => id));
    config(root, (value) => {
      value.models = {
        fast: { provider: 'ollama', modelId: 'fixture-fast' },
        deep: { provider: 'ollama', modelId: 'fixture-reflection' },
      };
      Object.assign(value.identities.alpha, {
        model: { provider: 'ollama', modelId: model },
        background: { sleep: 'fast', extraction: 'deep' },
      });
    });
    const result = json(root, ['tick'], { mock, time: idle });
    assert.deepEqual(result.background, { sleep: 'complete' });
    const traffic = requests();
    assert.equal(traffic.length, 1);
    assert.equal(traffic[0].model, 'fixture-fast');
    assert.equal(traffic[0].tools, undefined);
    assert.doesNotMatch(
      JSON.stringify(traffic[0].messages),
      /FORGOTTEN_CANARY|BETA_PRIVATE/,
    );
    assert.match(JSON.stringify(traffic[0]), /Okay, thanks for today/);
    // Raw recall is lexical without model-supplied variants; use exact wording.
    const first = json(root, ['recall', 'release freezes'])[0];
    const other = json(root, ['recall', 'build log location'])[0];
    assert.notEqual(first.id, other.id);
    const history = json(root, ['session', 'list']);
    assert.equal(history.length, 1);
    const before = json(root, ['list']);
    const versions = readdirSync(
      join(root, 'system/hermitcrab/alpha/memory/versions'),
    );
    for (const record of [first, other]) {
      assert.match(
        json(root, ['show', record.id]).frontmatter,
        /source: pi:[a-f0-9-]+:alpha:\d+:\d+/,
      );
    }
    assert.equal(
      before.filter(({ category }) => category === 'reflections').length,
      1,
    );
    assert.deepEqual(
      before
        .filter(
          ({ category, id }) => category !== 'reflections' && !existing.has(id),
        )
        .map(({ id }) => id)
        .sort(),
      [first.id, other.id].sort(),
    );
    // Same local day: the single admitted attempt stays within budget.
    const hour = 3_600_000;
    assert.deepEqual(
      json(root, ['tick'], { mock, time: now + hour }).background,
      { sleep: 'budget' },
    );
    assert.deepEqual(requests(), traffic);
    assert.deepEqual(json(root, ['list']), before);
    assert.deepEqual(
      readdirSync(join(root, 'system/hermitcrab/alpha/memory/versions')),
      versions,
    );
  });

  test('an interrupted Sleep is not resent, and a denied route consumes no work', (t) => {
    const root = fixture(t);
    const mock = join(root, 'model-requests.jsonl');
    const traffic = () =>
      readFileSync(mock, 'utf8').trim().split('\n').map(JSON.parse);
    const turn = (request, input) =>
      json(root, ['turn', 'scripted', 'fixture', request, input]);
    turn('source', `${planned} ${second}`);
    config(root, (value) => {
      value.models = {
        denied: { provider: 'openrouter', modelId: 'openrouter/free' },
        first: { provider: 'ollama', modelId: 'fixture-first' },
        next: { provider: 'ollama', modelId: 'fixture-next' },
      };
      value.identities.alpha.background = { sleep: 'denied' };
    });
    const idle = now + 31 * 60_000;
    const denied = run(root, ['tick'], { mock, time: idle });
    assert.equal(denied.status, 1);
    assert.match(denied.stderr, /consent|authorized/);
    assert.equal(existsSync(mock), false);
    const selected = run(root, ['model', 'remove', 'denied']);
    assert.equal(selected.status, 1);
    assert.match(selected.stderr, /model is selected by identity alpha/);

    config(root, (value) => {
      value.identities.alpha.background.sleep = 'first';
    });
    assert.equal(
      run(root, ['tick'], { mock, time: idle, kill: 'model' }).signal,
      'SIGKILL',
    );
    assert.deepEqual(
      traffic().map((request) => request.model),
      ['fixture-first'],
    );
    config(root, (value) => {
      value.identities.alpha.background.sleep = 'next';
    });
    const changed = run(root, ['tick'], { mock, time: idle });
    assert.equal(changed.status, 1);
    assert.match(changed.stderr, /route changed/);
    assert.equal(traffic().length, 1);
    config(root, (value) => {
      value.identities.alpha.background.sleep = 'first';
    });
    assert.equal(
      json(root, ['tick'], { mock, time: idle }).background.sleep,
      'unresolved',
    );
    assert.equal(traffic().length, 1);
    assert.equal(
      json(root, ['tick'], { mock, time: idle }).background.sleep,
      'budget',
    );
    assert.equal(traffic().length, 1);

    const nextDay = now + 86_400_000 + 31 * 60_000;
    config(root, (value) => {
      value.identities.alpha.background.sleep = 'next';
    });
    assert.equal(
      json(root, ['tick'], { mock, time: nextDay }).background.sleep,
      'complete',
    );
    assert.deepEqual(
      traffic().map((request) => request.model),
      ['fixture-first', 'fixture-next'],
    );
  });

  test('forget after an interrupted Sleep prevents resending its stored prompt', (t) => {
    const root = fixture(t);
    const mock = join(root, 'model-requests.jsonl');
    const saved = json(root, [
      'save',
      'facts',
      'Legacy release phrase',
      forgotten,
    ]);
    json(root, [
      'turn',
      'scripted',
      'fixture',
      'source',
      `Earlier I wrote: ${forgotten}`,
    ]);
    config(root, (value) =>
      Object.assign(value.identities.alpha, {
        model: { provider: 'ollama', modelId: model },
        background: { sleep: true },
      }),
    );
    const idle = now + 31 * 60_000;
    assert.equal(
      run(root, ['tick'], { mock, time: idle, kill: 'model' }).signal,
      'SIGKILL',
    );
    const traffic = readFileSync(mock, 'utf8');
    assert.match(traffic, /FORGOTTEN_CANARY/);
    json(root, ['forget', saved.id]);
    const stale = run(root, ['tick'], { mock, time: idle });
    assert.equal(stale.status, 1);
    assert.match(stale.stderr, /suppression|suppressed/);
    assert.equal(readFileSync(mock, 'utf8'), traffic);
  });
}
