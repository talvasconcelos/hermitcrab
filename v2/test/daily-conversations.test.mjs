import assert from 'node:assert/strict';
import { scripting } from './cli-fixture.mjs';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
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

const self = fileURLToPath(import.meta.url);
const now = Date.parse('2026-11-20T12:00:00Z');
const date = (ms) => new Date(ms).toISOString();

const run = (root, args, { time = now, identity = 'alpha', kill } = {}) =>
  spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      self,
      '--chat-child',
      '--workspace',
      root,
      '--identity',
      identity,
      ...scripting(args),
    ],
    {
      encoding: 'utf8',
      timeout: 20_000,
      env: {
        ...process.env,
        OPENROUTER_API_KEY: '',
        HERMITCRAB_TELEGRAM_TOKEN: '',
        HERMITCRAB_NOSTR_KEY_FILE: '',
        NODE_OPTIONS: '',
        CHAT_TIME: String(time),
        CHAT_KILL: kill ?? '',
      },
    },
  );
const json = (root, args, options) => {
  const result = run(root, args, options);
  assert.equal(result.status, 0, result.stderr || String(result.error));
  return JSON.parse(result.stdout);
};
const fixture = (t) => {
  const root = mkdtempSync(join(tmpdir(), 'hc-chat-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(fileURLToPath(new URL('./fixture', import.meta.url)), root, {
    recursive: true,
  });
  return root;
};
const receipts = (root, options) =>
  json(root, ['reminder', 'receipts'], options);

if (process.argv[2] === '--chat-child') {
  process.exitCode = await main(
    process.argv.slice(3),
    undefined,
    () => Number(process.env.CHAT_TIME),
    (phase) => {
      if (phase === process.env.CHAT_KILL) process.kill(process.pid, 'SIGKILL');
    },
  );
} else {
  test('daily chat contract survives restarts across capture, correction, cancellation and follow-ups', (t) => {
    const root = fixture(t);
    let request = 0;
    const chat = (name, args = {}, options) => {
      const source =
        name === 'memory_correct' || name === 'store_correct'
          ? args.body
          : name === 'person_profile'
            ? args.notes
            : undefined;
      const prepared = { ...args };
      if (typeof source === 'string') {
        if (typeof prepared.body === 'string') prepared.body = 0;
        if (typeof prepared.append === 'string') prepared.append = 0;
        if (typeof prepared.notes === 'string') prepared.notes = 0;
      }
      const command = JSON.stringify({
        call: { name, arguments: prepared },
      });
      const prompt =
        typeof source === 'string' ? source + '\n' + command : command;
      const result = json(
        root,
        ['turn', 'scripted', 'fixture', `daily-${request++}`, prompt],
        options,
      );
      assert.equal(result.status, 'done');
      return result.answer[0].content[0].text;
    };
    const tool = (name, args = {}, options) =>
      JSON.parse(chat(name, args, options));

    const fact = tool('memory_save', {
      category: 'facts',
      title: 'Desk color',
      body: 'The desk is green.',
    });
    const task = tool('memory_save', {
      category: 'tasks',
      title: 'Ship the port',
      body: 'Finish the port.',
    });
    const originalTask = tool('memory_inspect', { id: task.id });
    const unchangedTask = tool('memory_correct', {
      id: task.id,
      revision: originalTask.revision,
      body: originalTask.body,
      reason: 'The user restated the task without changes.',
    });
    assert.equal(unchangedTask.status, 'unchanged');
    assert.equal(
      tool('memory_inspect', { id: task.id }).revision,
      originalTask.revision,
    );
    const dropped = tool('memory_save', {
      category: 'tasks',
      title: 'Drop the old plan',
      body: 'This plan was cancelled.',
    });
    const cancelled = tool('record_status', {
      id: dropped.id,
      status: 'cancelled',
    });
    assert.equal(cancelled.status, 'corrected');
    assert.equal(cancelled.value, 'cancelled');
    // Cancellation is a status, not removal: the record stays readable.
    assert.equal(
      tool('memory_inspect', { id: dropped.id }).body,
      'This plan was cancelled.',
    );
    assert.equal(
      json(root, ['list', 'tasks']).find(({ id }) => id === dropped.id)?.status,
      'cancelled',
    );
    let view = tool('whats_left');
    assert.deepEqual(
      view.tasks.map(({ id }) => id),
      [task.id],
    );
    assert.deepEqual(view.tasks, json(root, ['whats-left']).tasks);
    assert.equal(
      tool('record_status', { id: dropped.id, status: 'open' }).status,
      'corrected',
    );
    view = tool('whats_left');
    assert.deepEqual(
      view.tasks.map(({ id }) => id).sort(),
      [task.id, dropped.id].sort(),
    );
    assert.equal(
      tool('record_status', { id: task.id, status: 'done' }).status,
      'corrected',
    );
    assert.deepEqual(
      tool('whats_left').tasks.map(({ id }) => id),
      [dropped.id],
    );
    assert.equal(
      tool('record_status', { id: dropped.id, status: 'done' }).status,
      'corrected',
    );
    assert.deepEqual(tool('whats_left').tasks, []);
    assert.equal(
      tool('memory_inspect', { id: task.id }).body,
      originalTask.body,
    );
    json(root, ['undo', task.id]);
    assert.equal(
      tool('memory_inspect', { id: task.id }).revision,
      originalTask.revision,
    );

    const project = tool('store_save', {
      store: 'projects',
      title: 'Garden',
      body: '- [ ] Buy seeds\n- [ ] Plant mint\n- [x] Read the guide\n',
    });
    const list = tool('store_save', {
      store: 'lists',
      title: 'Groceries',
      body: '- [ ] milk\n- [ ] bread\n',
    });
    const note = tool('store_save', {
      store: 'reminders',
      title: 'Old note',
      body: 'Inert note, not a schedule.',
    });
    const reminder = tool('reminder_create', {
      kind: 'at',
      at: '2026-11-22T12:00:00Z',
      title: 'Water the mint',
      body: 'Check the soil first.',
    });
    const follow = tool('follow_ups');
    const garden = follow.find(({ id }) => id === project.id);
    assert.ok(garden, 'project missing from follow_ups');
    assert.deepEqual(garden.remaining, ['Buy seeds', 'Plant mint']);
    assert.equal(garden.completedCount, 1);
    assert.equal(garden.revision, project.revision);

    const projectRead = tool('store_read', {
      store: 'projects',
      id: project.id,
    });
    const corrected = tool('store_correct', {
      store: 'projects',
      id: project.id,
      revision: projectRead.revision,
      body: '- [ ] Buy seeds\n- [x] Plant mint\n- [x] Read the guide\n',
      reason: 'The user planted the mint.',
    });
    assert.equal(corrected.status, 'updated');
    assert.deepEqual(
      tool('follow_ups').find(({ id }) => id === project.id).remaining,
      ['Buy seeds'],
    );
    assert.match(
      json(root, ['store', 'projects', 'show', project.id]).frontmatter,
      /source: pi:/,
    );
    assert.match(
      chat('store_correct', {
        store: 'projects',
        id: project.id,
        revision: projectRead.revision,
        body: '- [ ] stale write\n',
        reason: 'The user tried a stale project edit.',
      }),
      /stale revision/,
    );
    assert.equal(
      json(root, ['store', 'projects', 'show', project.id]).body,
      '- [ ] Buy seeds\n- [x] Plant mint\n- [x] Read the guide\n',
    );

    const listRead = tool('store_read', { store: 'lists', id: list.id });
    assert.equal(
      tool('store_correct', {
        store: 'lists',
        id: list.id,
        revision: listRead.revision,
        body: '- [x] milk\n- [ ] bread\n',
        reason: 'The user bought the milk.',
      }).status,
      'updated',
    );
    const items = tool('list_items', { list: list.id });
    assert.deepEqual(items.remaining, ['bread']);
    assert.equal(items.completedCount, 1);
    assert.match(
      chat('store_correct', {
        store: 'projects',
        id: list.id,
        revision: items.revision,
        body: '- [ ] not allowed\n',
        reason: 'The user tried editing the wrong store.',
      }),
      /record not found/,
    );

    const listed = tool('reminder_list');
    assert.equal(listed.find(({ id }) => id === note.id).status, 'inert');
    const scheduled = listed.find(({ id }) => id === reminder.id);
    assert.equal(scheduled.status, 'active');
    assert.equal(scheduled.next_due_at, '2026-11-22T12:00:00.000Z');
    assert.equal(scheduled.body, 'Check the soil first.');

    const source = tool('source_inspect', { id: fact.id });
    assert.equal(source.status, 'resolved');
    assert.equal(source.live, true);
    assert.match(source.entry, /The desk is green\./);

    const recall = tool('memory_recall', { query: 'green' });
    assert.deepEqual(
      recall.map(({ id }) => id),
      [fact.id],
    );
  });

  test('reminder reschedule never delivers a stale occurrence and refuses uncertain ones', (t) => {
    const root = fixture(t);
    let request = 0;
    const chat = (name, args = {}, options) => {
      const result = json(
        root,
        [
          'turn',
          'scripted',
          'fixture',
          `resched-${request++}`,
          JSON.stringify({ call: { name, arguments: args } }),
        ],
        options,
      );
      assert.equal(result.status, 'done');
      return result.answer[0].content[0].text;
    };
    const tool = (name, args = {}, options) =>
      JSON.parse(chat(name, args, options));

    const moved = tool('reminder_create', {
      kind: 'every',
      seconds: 60,
      title: 'Check the board',
      body: 'Board first.',
    });
    assert.equal(moved.next_due_at, date(now + 60_000));
    // Start the timer on the original schedule, then move it before it fires.
    json(root, ['tick'], { time: now });
    const rescheduled = tool(
      'reminder_reschedule',
      { id: moved.id, kind: 'at', at: date(now + 120_000) },
      { time: now },
    );
    assert.equal(rescheduled.next_due_at, date(now + 120_000));
    assert.equal(rescheduled.status, 'active');
    json(root, ['tick'], { time: now + 60_000 });
    assert.deepEqual(receipts(root), []);
    json(root, ['tick'], { time: now + 61_000 });
    assert.deepEqual(receipts(root), []);
    json(root, ['tick'], { time: now + 120_000 });
    assert.deepEqual(
      receipts(root).map(({ id }) => id),
      [moved.id],
    );
    assert.equal(
      json(root, ['reminder', 'show', moved.id]).status,
      'completed',
    );
    assert.match(
      chat('reminder_reschedule', {
        id: moved.id,
        kind: 'at',
        at: date(now + 900_000),
      }),
      /reminder has ended/,
    );

    const later = tool('reminder_create', {
      kind: 'at',
      at: date(now + 300_000),
      title: 'Water the mint',
      body: 'Soil first.',
    });
    assert.match(
      chat('reminder_reschedule', {
        id: later.id,
        kind: 'at',
        at: date(now + 800_000),
        seconds: 60,
      }),
      /invalid reminder schedule/,
    );
    assert.match(
      chat('reminder_reschedule', {
        id: later.id,
        kind: 'at',
        at: date(now - 1000),
      }),
      /reminder time is in the past/,
    );
    assert.equal(
      tool('reminder_change', { id: later.id, action: 'pause' }).status,
      'paused',
    );
    const paused = tool(
      'reminder_reschedule',
      { id: later.id, kind: 'at', at: date(now + 600_000) },
      { time: now + 300_000 },
    );
    assert.equal(paused.status, 'paused');
    assert.equal(paused.enabled, false);
    assert.equal(paused.next_due_at, date(now + 600_000));
    json(root, ['tick'], { time: now + 600_000 });
    assert.deepEqual(
      receipts(root).map(({ id }) => id),
      [moved.id],
    );
    assert.equal(
      tool(
        'reminder_change',
        { id: later.id, action: 'resume' },
        { time: now + 590_000 },
      ).status,
      'active',
    );
    json(root, ['tick'], { time: now + 600_000 });
    assert.deepEqual(
      receipts(root).map(({ id }) => id),
      [moved.id, later.id],
    );

    const interrupted = tool('reminder_create', {
      kind: 'at',
      at: date(now + 700_000),
      title: 'Interrupted',
      body: 'Never resend this one.',
    });
    const killed = run(root, ['tick'], { time: now + 700_000, kill: 'queued' });
    assert.equal(killed.signal, 'SIGKILL', killed.stderr);
    const dir = join(root, 'system', 'hermitcrab', 'alpha', 'receipts');
    const file = readdirSync(dir)
      .map((name) => join(dir, name))
      .find((path) =>
        readFileSync(path, 'utf8').includes(`"id":"${interrupted.id}"`),
      );
    assert.ok(file);
    const rows = readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(
      rows.map(({ status }) => status),
      ['queued'],
    );
    const [queued] = rows;
    // A crash after the uncertain marker but before the record advanced.
    writeFileSync(
      file,
      readFileSync(file, 'utf8') +
        JSON.stringify({ ...queued, status: 'uncertain' }) +
        '\n',
    );
    assert.match(
      chat('reminder_reschedule', {
        id: interrupted.id,
        kind: 'at',
        at: date(now + 900_000),
      }),
      /delivery uncertain; inspect receipts/,
    );
    assert.equal(
      json(root, ['reminder', 'show', interrupted.id]).status,
      'active',
    );
    json(root, ['tick'], { time: now + 700_000 });
    assert.deepEqual(
      receipts(root).map(({ id }) => id),
      [moved.id, later.id, interrupted.id],
    );
    assert.equal(
      receipts(root).find(({ id }) => id === interrupted.id).status,
      'uncertain',
    );
    assert.equal(
      json(root, ['reminder', 'show', interrupted.id]).status,
      'completed',
    );
    json(root, ['tick'], { time: now + 950_000 });
    assert.equal(receipts(root).length, 3);
  });

  test('a crash after a scheduled action reaches delivery never replays the occurrence', async (t) => {
    const root = fixture(t);
    const ws = new Workspace(root, 'alpha');
    const reminders = new Reminders(ws, () => now);
    const { id } = reminders.create({
      title: 'Read open tasks',
      body: 'Tell me what is still open.',
      kind: 'at',
      at: date(now),
      source: 'owner:cli',
      destination: 'a'.repeat(64),
      actionModel: { provider: 'scripted', modelId: 'fixture' },
    });
    const killed = spawnSync(
      process.execPath,
      [
        '--disable-warning=ExperimentalWarning',
        '--input-type=module',
        '-e',
        `import { writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      import { Reminders, tickReminders } from ${JSON.stringify(new URL('../dist/reminders.js', import.meta.url).href)};
      import { Workspace } from ${JSON.stringify(new URL('../dist/workspace.js', import.meta.url).href)};
      const [root, time] = process.argv.slice(1);
      await tickReminders(new Reminders(new Workspace(root, 'alpha'), () => Number(time)), undefined,
        async (_route, title, _body, action) => {
          action.authorize();
          writeFileSync(join(root, 'recorded-delivery'), title);
          process.kill(process.pid, 'SIGKILL');
        });`,
        root,
        String(now),
      ],
      { encoding: 'utf8', timeout: 20_000 },
    );
    assert.equal(killed.signal, 'SIGKILL', killed.stderr);
    assert.equal(
      readFileSync(join(root, 'recorded-delivery'), 'utf8'),
      'Read open tasks',
    );
    assert.equal(
      reminderReceipts(ws).find((receipt) => receipt.id === id)?.status,
      'queued',
    );
    let replayed = false;
    await tickReminders(reminders, undefined, async () => {
      replayed = true;
      return 'delivered';
    });
    assert.equal(replayed, false);
    assert.deepEqual(
      reminderReceipts(ws).map(({ id, status }) => ({ id, status })),
      [{ id, status: 'uncertain' }],
    );
    assert.equal(
      reminders.items().find(({ record }) => record.id === id)?.fields.status,
      'completed',
    );
  });
}
