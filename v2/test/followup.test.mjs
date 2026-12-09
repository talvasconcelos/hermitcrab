import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { main } from '../dist/cli.js';
import { runGateway } from '../dist/channel.js';
import { sha, Workspace } from '../dist/workspace.js';
import { MemoryStore } from '../dist/memory/store.js';
import { Reminders, reminderReceipts } from '../dist/reminders.js';

const modelId = 'lfm3:1.7b';
const model = { provider: 'ollama', modelId };
const at = Date.parse('2026-03-08T07:01:00Z');
const due = new Date(at + 1000).toISOString();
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
  const root = mkdtempSync(join(tmpdir(), 'hc-followup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const out = t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const code = await main(
    ['--workspace', root, '--identity', 'alpha', 'init', '--empty'],
    undefined,
    () => at,
  );
  assert.equal(code, 0);
  out.mock.resetCalls();
  copyFileSync(
    new URL('./fixture/models.json', import.meta.url),
    join(root, 'models.json'),
  );
  return root;
}

test('a requested follow-up reaches its route once after restart', async (t) => {
  const root = await fixture(t);
  const ws = new Workspace(root, 'alpha');
  const row = (chat) => ({
    channel: 'telegram',
    account: '100',
    sender: chat,
    chat,
    identity: 'alpha',
  });
  const config = join(root, 'gateway.json');
  const telegram = { botId: '100' };
  const configure = (...bindings) =>
    writeFileSync(config, JSON.stringify({ telegram, bindings }));
  configure(row('200'));
  const route = (chat) =>
    sha(`${ws.binding.workspace}:alpha:telegram:100:${chat}:${chat}`);

  const scheduledTools = [];
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    assert.equal(String(input), 'http://localhost:11434/v1/chat/completions');
    const req = JSON.parse(init.body);
    const system = req.messages[0].content;
    if (typeof system === 'string' && system.startsWith('Extract only'))
      return sse(JSON.stringify({ skip: true, insights: [] }));
    const tools = (req.tools ?? []).map(({ function: tool }) => tool.name);
    const last = req.messages.at(-1);
    if (tools.includes('tool_search')) {
      const request =
        req.messages.filter(({ role }) => role === 'user').at(-1)?.content ??
        '';
      const want = /still open/i.test(request)
        ? 'schedule_action'
        : 'reminder_create';
      if (!tools.includes(want))
        return sse(
          { tool: 'tool_search', args: { query: want, limit: 1 } },
          'tool_calls',
        );
      if (last.role === 'tool' && !String(last.content).startsWith('Loaded'))
        return sse(want === 'schedule_action' ? 'Checking then.' : 'Noted.');
      return sse(
        {
          tool: want,
          args:
            want === 'schedule_action'
              ? {
                  title: 'Open tasks',
                  body: 'List my open tasks',
                  kind: 'at',
                  at: due,
                }
              : {
                  title: 'Stretch',
                  body: 'Take a short break.',
                  kind: 'at',
                  at: due,
                },
        },
        'tool_calls',
      );
    }
    if (last.role !== 'tool') scheduledTools.push(tools.sort());
    if (last.role === 'tool') return sse('Open tasks:\n' + last.content);
    return sse({ tool: 'whats_left', args: {} }, 'tool_calls');
  });

  let now = at;
  const time = () => now;
  const sent = [];
  let throwFor;
  const channel = {
    name: 'telegram',
    account: '100',
    async listen(io) {
      const say = (message, text) =>
        io.accept({ message, text, sender: '200', chat: '200' });
      await say('1', 'Remind me at eight to stretch');
      await say('2', 'Check what is still open and tell me tomorrow');
    },
    async send(chat, text, authorize) {
      assert.equal(authorize(), true);
      if (chat === throwFor) throw new Error('socket');
      sent.push([chat, text]);
      return 'delivered';
    },
  };
  // Run the gateway until the caller supplies a stop signal.
  const cycle = async (settle) => {
    const stop = new AbortController();
    const running = runGateway(
      new MemoryStore(ws),
      [{ ...channel, async listen() {} }],
      time,
      () => model,
      stop.signal,
    );
    running.catch(() => {});
    for (let attempt = 0; attempt < 200 && !settle(); attempt++)
      await sleep(25);
    stop.abort();
    await running;
  };

  const chat = new AbortController();
  const chatting = runGateway(
    new MemoryStore(ws),
    [channel],
    time,
    () => model,
    chat.signal,
  );
  for (let attempt = 0; attempt < 200 && sent.length < 2; attempt++)
    await sleep(25);
  chat.abort();
  await chatting;
  assert.deepEqual(sent, [
    ['200', 'Noted.'],
    ['200', 'Checking then.'],
  ]);
  const reminders = new Reminders(ws, time);
  const before = reminders.items().length;
  assert.throws(
    () =>
      reminders.create({
        title: 'Invalid',
        body: 'Fixture follow-up',
        kind: 'at',
        at: due,
        personId: 'not-an-id',
      }),
    /invalid follow-up contact/,
  );
  assert.equal(reminders.items().length, before);
  const requested = reminders.items();
  assert.equal(requested.length, 2);
  const stretch = requested.find(({ record }) => record.title === 'Stretch');
  const action = requested.find(({ record }) => record.title === 'Open tasks');
  assert.equal(stretch?.fields?.schedule.kind, 'at');
  assert.equal(stretch?.meta.delivery_route, route('200'));
  assert.equal(action?.meta.delivery_route, route('200'));
  assert.deepEqual(action?.fields?.scheduled_action, model);

  // Cancel one requested follow-up before it is due.
  const cancelled = reminders.create({
    title: 'Cancelled',
    body: 'Never send this.',
    kind: 'at',
    at: due,
    source: 'owner:cli:cancelled',
    destination: route('200'),
  });
  reminders.change(cancelled.id, 'cancel');
  // Revoke one route before its follow-up is due, and fail another send.
  configure(row('200'), row('203'));
  const revoked = reminders.create({
    title: 'Revoked',
    body: 'Lose this route.',
    kind: 'at',
    at: due,
    source: 'owner:cli:revoked',
    destination: route('203'),
  });
  configure(row('200'), row('202'), row('203'));
  throwFor = '202';
  const failing = reminders.create({
    title: 'Failing',
    body: 'Uncertain.',
    kind: 'at',
    at: due,
    source: 'owner:cli:failing',
    destination: route('202'),
  });
  configure(row('200'), row('202'));
  await new MemoryStore(ws).create({
    category: 'tasks',
    title: 'AFTER_SCHEDULING_CANARY',
    body: 'Added after the request.',
    source: 'owner:cli',
  });

  now = at + 1000;
  const settled = () =>
    reminderReceipts(ws).filter(({ status }) => status !== 'queued').length >=
    3;
  await cycle(settled);
  assert.equal(sent.length, 4, JSON.stringify(sent));
  assert.deepEqual(sent.slice(0, 2), [
    ['200', 'Noted.'],
    ['200', 'Checking then.'],
  ]);
  assert.deepEqual(
    sent.slice(2).map(([chat]) => chat),
    ['200', '200'],
  );
  const texts = sent.slice(2).map(([, text]) => text);
  assert.ok(
    texts.includes('Reminder: Stretch\nTake a short break.'),
    JSON.stringify(texts),
  );
  const report = texts.find((text) => text.startsWith('Scheduled action: '));
  assert.match(report ?? '', /^Scheduled action: Open tasks\n/);
  assert.match(report ?? '', /AFTER_SCHEDULING_CANARY/);
  assert.deepEqual(scheduledTools, [
    [
      'follow_ups',
      'list_items',
      'memory_inspect',
      'memory_recall',
      'store_list',
      'store_read',
      'whats_left',
    ],
  ]);

  const receipts = reminderReceipts(ws);
  const status = (id) => receipts.find((receipt) => receipt.id === id)?.status;
  assert.equal(status(cancelled.id), undefined);
  assert.equal(status(revoked.id), 'failed');
  assert.equal(status(failing.id), 'uncertain');
  assert.equal(status(stretch.record.id), 'delivered');
  assert.equal(status(action.record.id), 'delivered');
  assert.deepEqual(
    Object.fromEntries(reminders.list().map(({ id, status }) => [id, status])),
    {
      [stretch.record.id]: 'completed',
      [action.record.id]: 'completed',
      [cancelled.id]: 'cancelled',
      [revoked.id]: 'completed',
      [failing.id]: 'completed',
    },
  );

  // A restart neither repeats a settled occurrence nor resends an uncertain one.
  now = at + 2000;
  await cycle(() => false);
  assert.equal(sent.length, 4);
  assert.equal(status(failing.id), 'uncertain');
});
