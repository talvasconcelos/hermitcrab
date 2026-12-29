import assert from 'node:assert/strict';
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { runGateway } from '../dist/channel.js';
import { MemoryStore } from '../dist/memory/store.js';
import { openRuntime } from '../dist/pi/runtime.js';
import { scriptedRef } from '../dist-test/scripted.js';
import { Reminders, reminderReceipts } from '../dist/reminders.js';
import { lockWorkspace, Workspace } from '../dist/workspace.js';

function workspace(
  t,
  { owner = 'alpha', identity = owner, timezone = 'UTC' } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'hc-ambiguous-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('./fixture', import.meta.url), root, { recursive: true });
  const configPath = join(root, 'workspace.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  config.owner = owner;
  if (!config.identities[identity])
    config.identities[identity] = {
      active: true,
      hosted: { enabled: false, models: [] },
    };
  config.identities[identity].timezone = timezone;
  writeFileSync(configPath, JSON.stringify(config, null, 2));
  writeFileSync(
    join(root, 'gateway.json'),
    JSON.stringify({
      telegram: { botId: '900' },
      bindings: [
        {
          channel: 'telegram',
          account: '900',
          sender: '123',
          chat: '123',
          identity,
        },
      ],
    }),
  );
  return { root, ws: new Workspace(root, identity) };
}

const event = (message, text) => ({
  sender: '123',
  chat: '123',
  message: String(message),
  text,
});

const scriptedReminder = (source, args) =>
  `${source}\n${JSON.stringify({
    call: { name: 'reminder_create', arguments: args },
  })}`;

async function withGateway(ws, listen, { clock = Date.now } = {}) {
  const lock = lockWorkspace(ws.root);
  const controller = new AbortController();
  const sent = [];
  try {
    await runGateway(
      new MemoryStore(ws),
      [
        {
          name: 'telegram',
          account: '900',
          async listen(io) {
            try {
              await listen(io, sent);
            } finally {
              controller.abort();
            }
          },
          async send(chat, text, authorize) {
            assert.equal(authorize(), true);
            sent.push({ chat, text });
            return 'delivered';
          },
        },
      ],
      clock,
      () => scriptedRef,
      controller.signal,
    );
    return sent;
  } finally {
    lock.close();
  }
}

async function pendingWork(ws, now) {
  const runtime = await openRuntime(new MemoryStore(ws), undefined, () => now);
  try {
    const view = await runtime.harness.inspect(ctx);
    return { tasks: view.tasks.length, submissions: view.submissions.length };
  } finally {
    await runtime.close();
  }
}

function activeReminders(ws, now) {
  return new Reminders(ws, () => now).list().filter((row) => row.enabled);
}

function tasks(ws) {
  return new MemoryStore(ws).list('tasks');
}

function confirmToken(text) {
  const token = text.match(/\/confirm [a-f0-9]+/u)?.[0];
  assert.ok(token, `expected a confirmation token in: ${text}`);
  return token;
}

test('an ambiguous numeric date never schedules a reminder or receipt before clarification', async (t) => {
  const now = Date.parse('2026-10-20T12:00:00Z');
  const { ws } = workspace(t);
  const prompt = scriptedReminder(
    'Remind me on 12/11 at 3pm to renew the domain.',
    {
      title: 'Renew the domain',
      body: 'Renew the domain.',
      kind: 'at',
      at: '2026-12-11T15:00:00Z',
    },
  );
  const sent = await withGateway(
    ws,
    async (io) => {
      await io.accept(event(1, prompt));
    },
    { clock: () => now },
  );
  assert.equal(activeReminders(ws, now).length, 0);
  assert.equal(tasks(ws).length, 0);
  assert.equal(reminderReceipts(ws).length, 0);
  assert.deepEqual(await pendingWork(ws, now), { tasks: 0, submissions: 0 });
  assert.doesNotMatch(sent[0].text, /"status":\s*"active"/u);
});

test('both numeric readings schedule exactly one reminder in the configured timezone after explicit follow-up', async (t) => {
  for (const [source, at, expected] of [
    [
      'December 11, 2026 at 3pm',
      '2026-12-11T15:00:00',
      '2026-12-11T20:00:00.000Z',
    ],
    [
      'November 12, 2026 at 3pm',
      '2026-11-12T15:00:00',
      '2026-11-12T20:00:00.000Z',
    ],
  ]) {
    const now = Date.parse('2026-10-20T12:00:00Z');
    const { ws } = workspace(t, { timezone: 'America/New_York' });
    const first = scriptedReminder(
      'Remind me on 12/11 at 3pm to renew the domain.',
      {
        title: 'Renew the domain',
        body: 'Renew the domain.',
        kind: 'at',
        at: '2026-12-11T15:00:00',
      },
    );
    const second = scriptedReminder(`I meant ${source}.`, {
      title: 'Renew the domain',
      body: 'Renew the domain.',
      kind: 'at',
      at,
    });
    const sent = await withGateway(
      ws,
      async (io) => {
        await io.accept(event(1, first));
        assert.equal(activeReminders(ws, now).length, 0);
        await io.accept(event(2, second));
        await io.accept(event(2, second));
      },
      { clock: () => now },
    );
    assert.equal(sent.length, 2);
    const rows = activeReminders(ws, now);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].next_due_at, expected);
    assert.equal(rows[0].tz, 'America/New_York');
    assert.equal(reminderReceipts(ws).length, 0);
  }
});

test('a displayed date confirmation creates one reminder and replaying confirm cannot duplicate it', async (t) => {
  const now = Date.parse('2026-10-20T12:00:00Z');
  const { ws } = workspace(t);
  const prompt = scriptedReminder(
    'Remind me on 12/11 at 3pm to renew the domain.',
    {
      title: 'Renew the domain',
      body: 'Renew the domain.',
      kind: 'at',
      at: '2026-12-11T15:00:00Z',
    },
  );
  let confirm;
  const sent = await withGateway(
    ws,
    async (io, output) => {
      await io.accept(event(1, prompt));
      confirm = confirmToken(output.at(-1).text);
      await io.accept(event(2, confirm));
      await io.accept(event(2, confirm));
      await io.accept(event(3, confirm));
    },
    { clock: () => now },
  );
  assert.equal(sent.length, 3);
  assert.match(sent[1].text, /Created reminder/u);
  assert.match(sent[2].text, /No matching confirmation/u);
  assert.equal(activeReminders(ws, now).length, 1);
  assert.equal(reminderReceipts(ws).length, 0);
});

test('cancellation discards a pending date confirmation and cannot be replayed', async (t) => {
  const now = Date.parse('2026-10-20T12:00:00Z');
  const { ws } = workspace(t);
  const prompt = scriptedReminder(
    'Remind me on 12/11 at 3pm to renew the domain.',
    {
      title: 'Renew the domain',
      body: 'Renew the domain.',
      kind: 'at',
      at: '2026-12-11T15:00:00Z',
    },
  );
  let confirm;
  const sent = await withGateway(
    ws,
    async (io, output) => {
      await io.accept(event(1, prompt));
      confirm = confirmToken(output.at(-1).text);
      await io.accept(event(2, '/cancel'));
      await io.accept(event(3, confirm));
    },
    { clock: () => now },
  );
  assert.match(sent[1].text, /cancelled/i);
  assert.match(sent[2].text, /No matching confirmation/u);
  assert.equal(activeReminders(ws, now).length, 0);
  assert.equal(tasks(ws).length, 0);
  assert.equal(reminderReceipts(ws).length, 0);
});

test('a stale confirmation, restart and another identity cannot trigger the pending reminder', async (t) => {
  const now = Date.parse('2026-10-20T12:00:00Z');
  const { ws } = workspace(t);
  const prompt = scriptedReminder(
    'Remind me on 12/11 at 3pm to renew the domain.',
    {
      title: 'Renew the domain',
      body: 'Renew the domain.',
      kind: 'at',
      at: '2026-12-11T15:00:00Z',
    },
  );
  let confirm;
  let clockNow = now;
  const stale = await withGateway(
    ws,
    async (io, output) => {
      await io.accept(event(1, prompt));
      confirm = confirmToken(output.at(-1).text);
      clockNow = now + 300_001;
      await io.accept(event(2, confirm));
    },
    { clock: () => clockNow },
  );
  assert.match(stale[1].text, /No matching confirmation/u);
  assert.equal(activeReminders(ws, now).length, 0);

  let restartedConfirm;
  const fresh = await withGateway(
    ws,
    async (io, output) => {
      await io.accept(event(3, prompt));
      restartedConfirm = confirmToken(output.at(-1).text);
    },
    { clock: () => now },
  );
  void fresh;
  const restarted = await withGateway(
    ws,
    async (io) => {
      await io.accept(event(4, restartedConfirm));
    },
    { clock: () => now },
  );
  assert.match(restarted[0].text, /No matching confirmation/u);
  assert.equal(activeReminders(ws, now).length, 0);

  const beta = workspace(t, { owner: 'beta' });
  const other = await withGateway(
    beta.ws,
    async (io, output) => {
      await io.accept(event(5, prompt));
      const betaConfirm = confirmToken(output.at(-1).text);
      await io.accept(event(6, betaConfirm));
      await io.accept(event(7, restartedConfirm));
    },
    { clock: () => now },
  );
  assert.match(other[2].text, /No matching confirmation/u);
  assert.equal(activeReminders(beta.ws, now).length, 1);
  assert.equal(activeReminders(ws, now).length, 0);
});

test('an explicit follow-up invalidates the earlier confirmation token', async (t) => {
  const now = Date.parse('2026-10-20T12:00:00Z');
  const { ws } = workspace(t);
  const first = scriptedReminder(
    'Remind me on 12/11 at 3pm to renew the domain.',
    {
      title: 'Renew the domain',
      body: 'Renew the domain.',
      kind: 'at',
      at: '2026-12-11T15:00:00Z',
    },
  );
  const follow = scriptedReminder(
    'I meant December 11 at 3pm, not November 12.',
    {
      title: 'Renew the domain',
      body: 'Renew the domain.',
      kind: 'at',
      at: '2026-12-11T15:00:00Z',
    },
  );
  let confirm;
  const sent = await withGateway(
    ws,
    async (io, output) => {
      await io.accept(event(1, first));
      confirm = confirmToken(output.at(-1).text);
      await io.accept(event(2, follow));
      await io.accept(event(3, confirm));
      await io.accept(event(2, follow));
    },
    { clock: () => now },
  );
  assert.match(sent[1].text, /"status":"active"/u);
  assert.match(sent[2].text, /No matching confirmation/u);
  assert.equal(sent.length, 3);
  assert.equal(activeReminders(ws, now).length, 1);
});

test('unambiguous numeric dates, ISO dates and relative delays still schedule without clarification', async (t) => {
  const now = Date.parse('2026-10-20T12:00:00Z');
  const cases = [
    [
      'Remind me on 2026-12-11 at 3pm to renew the domain.',
      '2026-12-11T15:00:00Z',
      '2026-12-11T15:00:00.000Z',
    ],
    [
      'Remind me on 25/12 at 3pm to renew the domain.',
      '2026-12-25T15:00:00Z',
      '2026-12-25T15:00:00.000Z',
    ],
    [
      'Remind me on 12/12 at 9am to call the bank.',
      '2026-12-12T09:00:00Z',
      '2026-12-12T09:00:00.000Z',
    ],
    [
      'Remind me tomorrow at 9am to call the bank.',
      '2026-10-21T09:00:00Z',
      '2026-10-21T09:00:00.000Z',
    ],
  ];
  for (const [source, at, expected] of cases) {
    const { ws } = workspace(t);
    const prompt = scriptedReminder(source, {
      title: 'Call',
      body: 'Call.',
      kind: 'at',
      at,
    });
    const sent = await withGateway(
      ws,
      async (io) => {
        await io.accept(event(1, prompt));
      },
      { clock: () => now },
    );
    const rows = activeReminders(ws, now);
    assert.equal(rows.length, 1, source);
    assert.equal(rows[0].next_due_at, expected);
    assert.match(sent[0].text, /"status":"active"/u);
  }
});

test('numeric arrangements and non-English requests use the same structural guard', async (t) => {
  const now = Date.parse('2026-01-20T12:00:00Z');
  const cases = [
    [
      'Rappelle-moi le 12/11 à 15h de renouveler le domaine.',
      '2026-12-11T15:00:00Z',
      '2026-12-11T15:00:00.000Z',
      'Le 11 décembre 2026 à 15h.',
    ],
    [
      'Erinnere mich am 05.06 um 9 Uhr an die Bank.',
      '2026-06-05T09:00:00Z',
      '2026-06-05T09:00:00.000Z',
      'Am 5 Juni 2026 um 9 Uhr.',
    ],
    [
      'Recuérdame el 03-04 a las 10 para el dentista.',
      '2026-04-03T10:00:00Z',
      '2026-04-03T10:00:00.000Z',
      'El 3 abril 2026 a las 10.',
    ],
  ];
  for (const [source, at, expected, followUp] of cases) {
    const { ws } = workspace(t);
    const blocked = scriptedReminder(source, {
      title: 'Renew',
      body: 'Renew.',
      kind: 'at',
      at,
    });
    const follow = scriptedReminder(followUp, {
      title: 'Renew',
      body: 'Renew.',
      kind: 'at',
      at,
    });
    await withGateway(
      ws,
      async (io) => {
        await io.accept(event(1, blocked));
        assert.equal(activeReminders(ws, now).length, 0, source);
        assert.equal(reminderReceipts(ws).length, 0, source);
        await io.accept(event(2, follow));
      },
      { clock: () => now },
    );
    const rows = activeReminders(ws, now);
    assert.equal(rows.length, 1, followUp);
    assert.equal(rows[0].next_due_at, expected);
  }
});

test('a past date is refused and a rolled-forward year stays pending instead of silently saving', async (t) => {
  const now = Date.parse('2026-12-20T12:00:00Z');
  const { ws } = workspace(t);
  const past = scriptedReminder('Remind me on 25/12 at 3pm to renew.', {
    title: 'Renew',
    body: 'Renew.',
    kind: 'at',
    at: '2025-12-25T15:00:00Z',
  });
  const rolled = scriptedReminder('Remind me on 12/11 at 3pm to renew.', {
    title: 'Renew',
    body: 'Renew.',
    kind: 'at',
    at: '2027-12-11T15:00:00Z',
  });
  let confirm;
  const sent = await withGateway(
    ws,
    async (io, output) => {
      await io.accept(event(1, past));
      assert.equal(activeReminders(ws, now).length, 0);
      assert.match(output.at(-1).text, /reminder time is in the past/u);
      await io.accept(event(2, rolled));
      assert.equal(activeReminders(ws, now).length, 0);
      assert.match(output.at(-1).text, /pending_confirmation|ambiguous/u);
      assert.match(output.at(-1).text, /2027-12-11T15:00:00\.000Z/u);
      confirm = confirmToken(output.at(-1).text);
      await io.accept(event(3, confirm));
    },
    { clock: () => now },
  );
  assert.equal(sent.length, 3);
  const rows = activeReminders(ws, now);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].next_due_at, '2027-12-11T15:00:00.000Z');
});
