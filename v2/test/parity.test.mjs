import { fixtureArgs } from '../dist-test/fixture-args.js';
import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { main } from '../dist/cli.js';
import { localSocket, runGateway } from '../dist/channel.js';
import { connectLocal } from '../dist/local-client.js';
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable';
import { npubEncode } from 'nostr-tools/nip19';
import { MemoryStore } from '../dist/memory/store.js';
import { Reminders } from '../dist/reminders.js';
import { instructions } from '../dist/pi/guidance.js';
import { initOnboarding, Onboarding } from '../dist/onboarding.js';
import { coreTools, openRuntime } from '../dist/pi/runtime.js';
import { metaOf } from '../dist/records.js';
import { Journal, RecordStore } from '../dist/stores.js';
import { Workspace } from '../dist/workspace.js';
import { activeGuidance, cliRun, sse } from './helpers.mjs';

const source = fileURLToPath(new URL('./fixture', import.meta.url));
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const env = { ...process.env, NODE_OPTIONS: '', OPENROUTER_API_KEY: '' };
delete env.NODE_TEST_CONTEXT;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-parity-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(source, root, { recursive: true });
  return root;
}
const run = cliRun({ cli, env });
const ok = (root, args, options) => {
  const result = run(root, args, options);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
};
const json = (root, args, options) =>
  JSON.parse(
    ok(
      root,
      args.includes('--json') ? args : [...args, '--json'],
      options,
    ).trim(),
  );
const refused = (root, args, pattern) => {
  const result = run(root, args);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, pattern);
};

test('init starts Sleep off and creates every memory category', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'hc-init-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const init = run(root, ['init']);
  assert.equal(init.status, 0, init.stderr);
  const config = JSON.parse(readFileSync(join(root, 'workspace.json'), 'utf8'));
  assert.equal(config.identities.alpha.background, undefined);
  for (const category of [
    'facts',
    'decisions',
    'goals',
    'tasks',
    'reflections',
  ])
    assert.equal(
      statSync(
        join(root, 'identities', 'alpha', 'memory', category),
      ).isDirectory(),
      true,
    );
});

test('Sleep journal writes one daily entry and does not duplicate it', async (t) => {
  const root = fixture(t);
  const configPath = join(root, 'workspace.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  config.identities.alpha.model = { provider: 'scripted', modelId: 'fixture' };
  config.identities.alpha.background = { sleep: true };
  writeFileSync(configPath, JSON.stringify(config));
  const turnAt = Date.parse('2026-12-01T10:00:00Z');
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const runtime = await openRuntime(
    store,
    { provider: 'scripted', modelId: 'fixture' },
    () => turnAt,
  );
  try {
    await runtime.turn({
      request: 'journal-source',
      prompt: JSON.stringify({
        call: {
          name: 'memory_save',
          arguments: {
            category: 'facts',
            title: 'Gateway test',
            body: 'We fixed the gateway today.',
          },
        },
      }),
    });
  } finally {
    await runtime.close();
  }
  const tickClock = () => Date.parse('2026-12-01T10:31:00Z');
  const logged = t.mock.method(console, 'log', () => {});
  assert.equal(
    await main(
      ['--workspace', root, '--identity', 'alpha', 'tick', '--json'],
      undefined,
      tickClock,
    ),
    0,
  );
  const result = JSON.parse(logged.mock.calls[0].arguments[0]);
  assert.deepEqual(result.background, { sleep: 'complete' });
  const entry = new Journal(store.ws, tickClock).show('2026-12-01');
  assert.match(entry.body, /A quiet day of settled work/);
  const saved = new MemoryStore(new Workspace(root, 'alpha'))
    .list('facts')
    .find(({ title }) => title === 'Gateway test');
  assert.ok(saved);
  assert.ok(entry.body.includes(`[[memory/facts/gateway-test-${saved.id}]]`));
  logged.mock.resetCalls();
  assert.equal(
    await main(
      ['--workspace', root, '--identity', 'alpha', 'tick', '--json'],
      undefined,
      tickClock,
    ),
    0,
  );
  assert.deepEqual(JSON.parse(logged.mock.calls[0].arguments[0]).background, {
    sleep: 'budget',
  });
  const second = new Journal(store.ws, tickClock).show('2026-12-01');
  assert.equal(second.body, entry.body);
});

test('vault links resolve within the identity and the generated index can be rebuilt after forget and restore', (t) => {
  const root = fixture(t);
  const vault = join(root, 'identities', 'alpha');
  const beta = { identity: 'beta' };
  const foreign = json(
    root,
    ['save', 'facts', 'Beta canary', 'Private scope'],
    beta,
  );
  refused(
    root,
    ['save', 'facts', 'Denied', 'Unwritten body', '--related', foreign.id],
    /fact not found/u,
  );
  assert.equal(
    json(root, ['list', 'facts']).some(({ title }) => title === 'Denied'),
    false,
  );

  const goal = json(root, ['save', 'goals', 'Garden', 'Grow herbs']);
  const task = json(root, [
    'save',
    'tasks',
    'Get seeds',
    'Buy thyme',
    '--related-goal',
    goal.id,
  ]);
  const fact = json(root, [
    'save',
    'facts',
    'Thyme',
    'Thyme tolerates dry soil',
    '--related',
    task.id,
  ]);
  const metadata = (category, name) =>
    metaOf(
      readFileSync(join(vault, 'memory', category, name), 'utf8').split(
        '---\n',
      )[1],
    );
  const resolve = (link) => join(vault, `${link.slice(2, -2)}.md`);
  const { journal, related } = metadata('facts', fact.name);
  assert.match(
    readFileSync(resolve(journal), 'utf8'),
    /# Journal \d{4}-\d{2}-\d{2}/u,
  );
  assert.equal(resolve(related[0]), join(vault, 'memory', 'tasks', task.name));
  assert.equal(
    resolve(metadata('tasks', task.name).related_goal),
    join(vault, 'memory', 'goals', goal.name),
  );

  const index = join(vault, 'Index.md');
  writeFileSync(index, '# My notes\n');
  refused(root, ['index', 'rebuild'], /owner-authored/u);
  assert.equal(readFileSync(index, 'utf8'), '# My notes\n');
  rmSync(index);
  json(root, ['index', 'rebuild']);
  const first = readFileSync(index);
  assert.ok(first.includes(related[0]));
  assert.equal(first.includes('beta-canary'), false);
  rmSync(index);
  json(root, ['index', 'rebuild']);
  assert.deepEqual(readFileSync(index), first);

  json(root, ['forget', task.id]);
  assert.equal(existsSync(index), false);
  json(root, ['index', 'rebuild']);
  assert.equal(readFileSync(index).includes(related[0]), false);
  assert.equal(existsSync(resolve(related[0])), false);
  json(root, ['restore', task.id]);
  assert.equal(metadata('tasks', task.name).id, task.id);
  json(root, ['index', 'rebuild']);
  assert.deepEqual(readFileSync(index), first);
});

test('task deadlines and priority survive save, list, show and overview', (t) => {
  const root = fixture(t);
  const created = json(root, [
    'save',
    'tasks',
    'Send the bank extract',
    'Ask the bank for the last three months.',
    '--due',
    'next week',
    '--priority',
    'p1',
  ]);
  assert.equal(created.due, 'next week');
  assert.equal(created.priority, 'p1');

  const listed = json(root, ['list', 'tasks']).find(
    (row) => row.id === created.id,
  );
  assert.equal(listed.due, 'next week');
  assert.equal(listed.priority, 'p1');
  const shown = json(root, ['show', created.id]);
  assert.match(shown.frontmatter, /due: next week/);
  assert.match(shown.frontmatter, /priority: p1/);
  refused(
    root,
    [
      'save',
      'tasks',
      'Free text priority',
      'Should not save.',
      '--priority',
      'high',
    ],
    /invalid priority/,
  );
  assert.equal(
    json(root, ['list', 'tasks']).some(
      ({ title }) => title === 'Free text priority',
    ),
    false,
  );

  const left = json(root, ['whats-left']);
  assert.ok(left.tasks.some((row) => row.title === 'Send the bank extract'));
  assert.ok(left.scope.excludes.includes('done'));

  ok(root, ['status', created.id, 'done']);
  const after = json(root, ['whats-left']);
  assert.equal(
    after.tasks.some((row) => row.id === created.id),
    false,
  );
  refused(
    root,
    ['save', 'facts', 'Tea', 'Earl grey', '--due', 'tomorrow'],
    /due applies only to tasks and goals/,
  );
  refused(
    root,
    ['save', 'facts', 'Tea priority', 'Earl grey', '--priority', 'p2'],
    /priority applies only to tasks and goals/,
  );
});

test('structured priorities order p1, normal and p3 without rewriting legacy values', (t) => {
  const root = fixture(t);
  const vault = join(root, 'identities', 'alpha');
  const tasksDir = join(vault, 'memory', 'tasks');
  mkdirSync(tasksDir, { recursive: true });
  const legacy = (name, id, title, priority, due) => {
    const raw = `---\nid: ${id}\ntitle: ${JSON.stringify(title)}\ntype: tasks\ndue: ${due}\npriority: ${priority}\n---\nLegacy task body.\n`;
    const path = join(tasksDir, name);
    writeFileSync(path, raw);
    return { path, raw };
  };
  const critical = legacy(
    'critical.md',
    '00000000-0000-4000-8000-000000000001',
    'Critical legacy',
    'critical',
    '2027-01-01',
  );
  const urgent = legacy(
    'urgent.md',
    '11111111-1111-4111-8111-111111111111',
    'Urgent legacy',
    'urgent',
    '2027-01-01',
  );
  const high = legacy(
    'high.md',
    '22222222-2222-4222-8222-222222222222',
    'High legacy',
    'high',
    '2027-01-01',
  );
  for (const [title, due, priority] of [
    ['Earlier p1', '2027-02-01', 'p1'],
    ['Due later p1', '2027-03-01', 'p1'],
    ['Title p1 urgent code', '2027-01-02', undefined],
    ['Unset normal', '2027-01-10', undefined],
    ['Normal p2', '2027-01-20', 'p2'],
    ['Low p3', '2026-12-01', 'p3'],
  ]) {
    json(root, [
      'save',
      'tasks',
      title,
      'Task body.',
      '--due',
      due,
      ...(priority ? ['--priority', priority] : []),
    ]);
  }
  const view = json(root, ['whats-left']);
  assert.deepEqual(
    view.tasks.map(({ title }) => title),
    [
      'Earlier p1',
      'Due later p1',
      'Critical legacy',
      'Urgent legacy',
      'High legacy',
      'Title p1 urgent code',
      'Unset normal',
      'Normal p2',
      'Low p3',
    ],
  );
  const byTitle = Object.fromEntries(view.tasks.map((row) => [row.title, row]));
  assert.equal(byTitle['Critical legacy'].priority, 'critical');
  assert.equal(byTitle['Urgent legacy'].priority, 'urgent');
  assert.equal(byTitle['High legacy'].priority, 'high');
  assert.equal('priority' in byTitle['Unset normal'], false);
  assert.equal(readFileSync(critical.path, 'utf8'), critical.raw);
  assert.equal(readFileSync(urgent.path, 'utf8'), urgent.raw);
  assert.equal(readFileSync(high.path, 'utf8'), high.raw);
  assert.match(
    ok(root, ['show', '11111111-1111-4111-8111-111111111111']),
    /priority urgent/u,
  );
});

test('overview accounts for checklists, project follow-ups and reminders', (t) => {
  const root = fixture(t);
  ok(root, ['store', 'lists', 'save', 'Errands', '- [ ] bank\n- [ ] post']);
  ok(root, ['store', 'projects', 'save', 'Move', '- [ ] boxes\n- [x] movers']);
  ok(root, [
    'reminder',
    'add',
    'at',
    new Date(Date.now() + 86_400_000).toISOString(),
    'Call the bank',
    'Ask about the extract',
  ]);
  ok(root, ['save', 'tasks', 'Book a van', 'For the move.', '--due', 'Friday']);

  const view = json(root, ['whats-left']);
  assert.equal(view.tasks[0].title, 'Book a van');
  assert.equal(view.tasks[0].due, 'Friday');
  assert.equal(view.lists[0].title, 'Errands');
  assert.deepEqual(
    view.lists[0].items.map((item) => item.text),
    ['bank', 'post'],
  );
  assert.equal(view.projects[0].title, 'Move');
  assert.deepEqual(
    view.projects[0].items.map((item) => item.text),
    ['boxes'],
  );
  assert.equal(view.reminders[0].title, 'Call the bank');
  assert.ok(view.scope.excludes.includes('cancelled'));
});

test('the prompt carries bounded relevant memory and the behavioral baseline', (t) => {
  const root = fixture(t);
  ok(root, [
    'save',
    'tasks',
    'Pay the plumber',
    'Due after the visit.',
    '--due',
    'Monday',
  ]);
  ok(root, ['store', 'lists', 'save', 'Shopping', '- [ ] tea']);
  const ws = new Workspace(root, 'alpha');
  const store = new MemoryStore(ws);
  const prompt = Object.values(
    instructions(ws, Date.now, undefined, store),
  ).join('\n\n');
  assert.match(prompt, /Persistent context/);
  assert.match(prompt, /Pay the plumber/);
  assert.match(prompt, /Monday/);
  assert.match(prompt, /Shopping/);
  assert.doesNotMatch(prompt, /just hatched/i);
  assert.match(prompt, /Help first/);
  assert.match(prompt, /Do not expose tool deliberation/);
  assert.match(prompt, /Use the tools for exact reads and requested changes/);
  assert.match(prompt, /use memory_forget.*host asks the user to confirm/i);
  ok(root, [
    'save',
    'facts',
    'Project Cape',
    'The grant project is called Cape.',
  ]);
  ok(root, [
    'store',
    'knowledge',
    'save',
    'Cape notes',
    'Cape funder prefers a short application.',
  ]);
  const { turn: queried } = instructions(
    ws,
    Date.now,
    undefined,
    store,
    'Tell me about Cape',
  );
  assert.match(queried, /Relevant memory records/);
  assert.match(queried, /Project Cape/);
  assert.match(queried, /Relevant knowledge/);
  assert.match(queried, /Cape funder/);
});

test('a broad weekly question carries a saved weekday routine and keeps reminders distinct', async (t) => {
  const root = fixture(t);
  const ws = new Workspace(root, 'alpha');
  const store = new MemoryStore(ws);
  await store.create({
    category: 'facts',
    title: 'Sophie has swimming lessons on Wednesdays every week',
    body: 'My daughter Sophie has swimming lessons on Wednesdays every week.',
    source: 'owner:cli',
  });
  await store.create({
    category: 'facts',
    title: 'Archive locator',
    body: 'The unrelated archive locator is STALE-EMBER.',
    source: 'owner:cli',
  });
  await new MemoryStore(new Workspace(root, 'beta')).create({
    category: 'facts',
    title: 'Sophie has swimming lessons on Wednesdays every week',
    body: 'My daughter Sophie has swimming lessons on Wednesdays every week. FOREIGN-CANARY.',
    source: 'owner:cli',
  });
  ok(root, [
    'reminder',
    'add',
    'at',
    new Date(Date.now() + 86_400_000).toISOString(),
    'Pick up groceries',
    'After work.',
  ]);
  const prompt = Object.values(
    instructions(
      ws,
      Date.now,
      undefined,
      store,
      'After the restart, what do you remember about me, my week, and my project?',
    ),
  ).join('\n\n');
  assert.match(
    prompt,
    /Relevant memory records[\s\S]*swimming lessons on Wednesdays/i,
  );
  assert.match(
    prompt,
    /Scheduled reminders \(not tasks\):[\s\S]*Pick up groceries/,
  );
  assert.doesNotMatch(prompt, /STALE-EMBER|FOREIGN-CANARY/);
  assert.equal(store.recall('swimming').length, 1);
});

test('owner chat receives the configured gateway npub without exposing it to another identity', async (t) => {
  const root = fixture(t);
  const ws = new Workspace(root, 'alpha');
  const before = instructions(ws);
  assert.ok(!before.fixed.includes('Nostr DM address'));
  const account = 'a'.repeat(64);
  const sender = 'b'.repeat(64);
  const npub = npubEncode(account);
  const configPath = join(root, 'gateway.json');
  writeFileSync(
    configPath,
    JSON.stringify({
      nostr: { pubkey: account, relays: ['wss://127.0.0.1:1/'] },
      bindings: [
        { channel: 'nostr', account, sender, chat: sender, identity: 'alpha' },
      ],
    }),
  );
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    requests.push(JSON.parse(init.body));
    return new Response(
      `data: ${JSON.stringify({
        id: 'npub-context',
        object: 'chat.completion.chunk',
        model: 'lfm3:1.7b',
        choices: [
          {
            index: 0,
            delta: { role: 'assistant', content: 'Recorded reply.' },
            finish_reason: 'stop',
          },
        ],
      })}\n\ndata: [DONE]\n\n`,
      { headers: { 'content-type': 'text/event-stream' } },
    );
  });
  for (const identity of ['alpha', 'beta']) {
    const runtime = await openRuntime(
      new MemoryStore(new Workspace(root, identity)),
      { provider: 'ollama', modelId: 'lfm3:1.7b' },
    );
    try {
      const result = await runtime.turn({
        request: 'npub-context',
        prompt: 'What is your Nostr address?',
      });
      assert.equal(result.status, 'done');
    } finally {
      await runtime.close();
    }
  }
  assert.equal(requests.length, 2);
  assert.ok(JSON.stringify(requests[0].messages).includes(npub));
  assert.ok(!JSON.stringify(requests[1].messages).includes(npub));
  const guide = instructions(ws).fixed;
  assert.ok(guide.includes(`Nostr DM address (gateway account): ${npub}`));
  assert.ok(!guide.includes(sender));
  assert.ok(!guide.includes('wss://127.0.0.1:1/'));
  rmSync(configPath);
  assert.ok(!instructions(ws).fixed.includes('Nostr DM address'));
});

test('automatic recall follows the latest user turn within the active session and respects suppression', async (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const facts = (target, title, body) =>
    target.create({ category: 'facts', title, body, source: 'owner:cli' });
  const { id } = await facts(
    store,
    'Project Linden update preferences',
    'Project Linden updates should sound warm and concrete. Reference code TEA-LANTERN.',
  );
  await facts(
    store,
    'Payroll archive',
    'The unrelated archive locator is STALE-EMBER.',
  );
  await facts(
    new MemoryStore(new Workspace(root, 'beta')),
    'Project Linden update preferences',
    'Project Linden update code FOREIGN-CANARY.',
  );
  assert.ok(store.recall('Lind').some((row) => row.id === id));

  const clock = () => Date.UTC(2026, 10, 20);
  const model = { provider: 'ollama', modelId: 'lfm3:1.7b' };
  const prompts = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), 'http://localhost:11434/v1/chat/completions');
    assert.equal(init.redirect, 'error');
    const request = JSON.parse(init.body);
    prompts.push(activeGuidance(request.messages));
    const chunk = {
      id: 'scoped-recall-fixture',
      object: 'chat.completion.chunk',
      created: 0,
      model: model.modelId,
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', content: 'Synthetic reply' },
          finish_reason: 'stop',
        },
      ],
    };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  });

  async function ask(request, prompt) {
    const runtime = await openRuntime(store, model, clock);
    try {
      assert.equal((await runtime.turn({ request, prompt })).status, 'done');
      return prompts.at(-1);
    } finally {
      await runtime.close();
    }
  }

  const short = await facts(store, 'Nickname', 'Art');
  await store.forget(short.id);
  const filter = store.backgroundFilter();
  assert.equal(filter.allows('Can we start tomorrow?'), true);
  assert.equal(filter.allows('“Art”'), false);
  assert.equal(
    new MemoryStore(new Workspace(root, 'beta'))
      .backgroundFilter()
      .allows('Art'),
    true,
  );
  const accent = await facts(store, 'Second nickname', 'Árt');
  await store.forget(accent.id);
  assert.equal(store.backgroundFilter().allows('«A\u0301rt»'), false);
  await store.restore(accent.id);
  await store.restore(short.id);
  const han = await facts(store, 'Meeting note', '会議');
  await store.forget(han.id);
  assert.equal(store.backgroundFilter().allows('会議は水曜日です。'), false);
  assert.equal(store.backgroundFilter().allows('別の予定です。'), true);
  await store.restore(han.id);
  const direct = 'For Project Linden, how should I write the update?';
  const followUp = 'Could we do that again?';
  for (const prompt of [
    await ask('direct', direct),
    await ask('follow-up', followUp),
  ]) {
    assert.match(prompt, /TEA-LANTERN/);
    assert.doesNotMatch(prompt, /STALE-EMBER|FOREIGN-CANARY/);
  }
  const changedTopic = await ask(
    'topic-change',
    'What is the payroll archive locator?',
  );
  assert.match(changedTopic, /STALE-EMBER/);
  assert.doesNotMatch(changedTopic, /TEA-LANTERN|FOREIGN-CANARY/);

  const runtime = await openRuntime(store, model, clock);
  try {
    await runtime.reset(ROOT_CONVERSATION_ID);
  } finally {
    await runtime.close();
  }
  assert.doesNotMatch(
    await ask('after-reset', followUp),
    /TEA-LANTERN|STALE-EMBER|FOREIGN-CANARY/,
  );
  await store.forget(id);
  assert.doesNotMatch(
    await ask('after-forget', direct),
    /TEA-LANTERN|FOREIGN-CANARY/,
  );
  await store.restore(id);
  assert.match(await ask('after-restore', direct), /TEA-LANTERN/);
});

test('fresh gateway chat saves a task with a core tool and keeps the same tools on restart', async (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const model = { provider: 'ollama', modelId: 'lfm3:1.7b' };
  const requests = [];
  let mode = 'greeting';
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
    'profile_manage',
    'record_status',
    'remember',
    'reminder_create',
    'reminder_list',
    'session_read',
    'tool_search',
    'web_search',
    'whats_left',
  ];
  const draft = {
    category: 'tasks',
    title: 'Call Rita',
    body: 'Call Rita tomorrow.',
  };
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const payload = JSON.parse(init.body);
    requests.push(payload);
    const last = payload.messages.at(-1);
    let name;
    let args;
    if (mode === 'task' && last.role !== 'tool') {
      name = 'memory_save';
      args = draft;
    }
    const delta = name
      ? {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: `call-${requests.length}`,
              type: 'function',
              function: {
                name,
                arguments: JSON.stringify(fixtureArgs(name, args)),
              },
            },
          ],
        }
      : { role: 'assistant', content: 'Hello.' };
    const chunk = {
      id: 'discovery-task',
      object: 'chat.completion.chunk',
      created: 0,
      model: model.modelId,
      choices: [
        { index: 0, delta, finish_reason: name ? 'tool_calls' : 'stop' },
      ],
    };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  async function chat(id, prompt) {
    const controller = new AbortController();
    const running = runGateway(
      store,
      [],
      () => Date.UTC(2026, 10, 20),
      () => model,
      controller.signal,
    );
    let client;
    try {
      for (let i = 0; i < 100 && !existsSync(localSocket(store.ws)); i++)
        await sleep(20);
      client = await connectLocal(store.ws);
      return await client.turn(id, prompt);
    } finally {
      client?.close();
      controller.abort();
      await running;
    }
  }
  await chat('00000000-0000-4000-8000-000000000001', 'Good morning');
  t.diagnostic(
    `first request: ${requests[0].tools.length} tools, ${Buffer.byteLength(JSON.stringify(requests[0].tools))} bytes`,
  );
  assert.equal(requests.length, 1);
  const offered = requests[0].tools.map((tool) => tool.function);
  const save = offered.find((tool) => tool.name === 'memory_save');
  const recall = offered.find((tool) => tool.name === 'memory_recall');
  assert.match(save.parameters.properties.body.description, /own words/);
  const correct = offered.find((tool) => tool.name === 'memory_correct');
  assert.ok(correct.parameters.properties.reason);
  assert.equal(correct.parameters.properties.evidence, undefined);
  assert.match(
    recall.description,
    /overlap proves neither availability nor unavailability/,
  );
  assert.deepEqual(
    requests[0].tools.map(({ function: tool }) => tool.name).sort(),
    core,
  );
  assert.ok(
    JSON.stringify(requests[0].messages).includes(
      'When a request needs an action or stored information, use an available tool, or use tool_search by name for a missing tool',
    ),
  );
  mode = 'task';
  const start = performance.now();
  await chat(
    '00000000-0000-4000-8000-000000000002',
    'Please add a task to call Rita tomorrow.',
  );
  t.diagnostic(
    `task: ${requests.length - 1} model calls, ${Math.round(performance.now() - start)} ms (offline fixture)`,
  );
  assert.equal(requests.length, 3);
  assert.deepEqual(
    requests[2].tools.map(({ function: tool }) => tool.name).sort(),
    core,
  );
  assert.equal(store.list('tasks').length, 1);
  mode = 'resume';
  await chat('00000000-0000-4000-8000-000000000003', 'Thanks');
  assert.deepEqual(
    requests
      .at(-1)
      .tools.map(({ function: tool }) => tool.name)
      .sort(),
    core,
  );
  assert.equal(store.list('tasks').length, 1);
});

test('all chat surfaces and unmarked turns cannot discover or call Bash', async (t) => {
  const root = fixture(t);
  const model = { provider: 'ollama', modelId: 'lfm3:1.7b' };
  const observations = [];
  let active;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { messages, tools } = JSON.parse(init.body);
    const latest = messages.at(-1);
    let delta;
    let finish_reason;
    if (latest.role === 'user') {
      active.offered = tools.map(({ function: tool }) => tool.name);
      delta = {
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: 'shell-boundary-call',
            type: 'function',
            function: {
              name: active.name,
              arguments: JSON.stringify(fixtureArgs(active.name, active.args)),
            },
          },
        ],
      };
      finish_reason = 'tool_calls';
    } else {
      active.output = latest.content;
      delta = { role: 'assistant', content: 'Checked.' };
      finish_reason = 'stop';
    }
    const chunk = {
      id: 'shell-boundary-fixture',
      object: 'chat.completion.chunk',
      model: model.modelId,
      choices: [{ index: 0, delta, finish_reason }],
    };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  const targets = [
    ['alpha', 'cli'],
    ['alpha', 'telegram'],
    ['beta', 'nostr'],
    ['alpha', undefined],
  ];
  for (const [identity, surface] of targets) {
    const store = new MemoryStore(new Workspace(root, identity));
    for (const [name, args] of [
      ['tool_search', { query: 'bash', limit: 1 }],
      ['bash', { command: ':' }],
      [
        'tool_search',
        { query: 'visible files and subdirectories directory', limit: 8 },
      ],
    ]) {
      active = { identity, surface, name, args };
      observations.push(active);
      const runtime = await openRuntime(
        store,
        model,
        () => Date.UTC(2026, 11, 12),
        undefined,
        surface && {
          surface,
          destination: `fixture-${surface}`,
          authorize() {},
        },
      );
      try {
        const result = await runtime.turn({
          request: `shell-boundary-${observations.length}`,
          prompt: 'Check the tools.',
        });
        assert.equal(result.status, 'done');
      } finally {
        await runtime.close();
      }
    }
  }
  for (const {
    identity,
    surface,
    name,
    args,
    offered,
    output,
  } of observations) {
    const scope = `${identity}/${surface ?? 'unmarked'}/${name}`;
    assert.ok(!offered.includes('bash'), scope);
    if (name === 'bash')
      assert.match(output, /unknown|unavailable|not available|not found/i);
    else if (args.query === 'bash') assert.match(output, /no matching tools/i);
    else if (!offered.includes('list_dir'))
      assert.match(output, /list_dir/, scope);
  }
});

test('restart drops legacy Bash offers from a replayed system entry', async (t) => {
  const { Harness } = await import('@earendil-works/pi-durable');
  const { BACKGROUND_CONTEXT: ctx } =
    await import('@earendil-works/chord/context');
  const open = Harness.open;
  let writer;
  t.mock.method(Harness, 'open', async function (storage, options, context) {
    const harness = await open.call(this, storage, options, context);
    if (!options.readOnly) writer = harness;
    return harness;
  });
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const model = { provider: 'ollama', modelId: 'lfm3:1.7b' };
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    requests.push(JSON.parse(init.body));
    return sse('Checked.');
  });
  const clock = () => Date.UTC(2026, 11, 12);
  const first = await openRuntime(store, model, clock);
  try {
    const turn = await first.turn({
      request: 'legacy-offer-before',
      prompt: 'Hello.',
    });
    assert.equal(turn.status, 'done');
    const conversation = await writer.conversation(ROOT_CONVERSATION_ID, ctx);
    assert.ok(conversation);
    await conversation.commit(async (tx) => {
      await tx.appendEntry(conversation.id, {
        kind: 'pi.system',
        model: [
          {
            role: 'system',
            content: '',
            toolsAdded: [
              {
                name: 'bash',
                description: 'Legacy shell offer',
                parameters: {
                  type: 'object',
                  properties: { command: { type: 'string' } },
                },
              },
            ],
            timestamp: clock(),
          },
        ],
      });
    }, ctx);
  } finally {
    await first.close();
  }
  const second = await openRuntime(store, model, () => Date.UTC(2026, 11, 13));
  try {
    const turn = await second.turn({
      request: 'legacy-offer-after',
      prompt: 'Check the available tools.',
    });
    assert.equal(turn.status, 'done');
  } finally {
    await second.close();
  }
  assert.equal(requests.length, 2);
  for (const request of requests)
    assert.ok(
      request.tools.every(({ function: tool }) => tool.name !== 'bash'),
      'Bash stays absent from provider tools after restart',
    );
});

test('tool schemas are tightened, examples lead core descriptions, and routing stays in descriptions', async (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const model = { provider: 'ollama', modelId: 'lfm3:1.7b' };
  const schemas = new Map();
  const first = [];
  const queue = [
    'session_search',
    'reminder_reschedule',
    'person_profile',
    'knowledge_keep',
    'store_save',
    'store_correct',
    'journal_append',
    'scratchpad',
    'assistant_name',
    'memory_forget',
    'file_send',
  ];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const request = JSON.parse(init.body);
    if (!first.length)
      first.push(...request.tools.map(({ function: tool }) => tool.name));
    for (const tool of request.tools)
      schemas.set(tool.function.name, tool.function);
    const last = request.messages.at(-1);
    if (last.role === 'user')
      return sse(
        { tool: 'tool_search', args: { query: queue[0], limit: 1 } },
        'tool_calls',
      );
    if (last.role === 'tool') {
      const next = queue[1];
      queue.shift();
      if (next)
        return sse(
          { tool: 'tool_search', args: { query: next, limit: 1 } },
          'tool_calls',
        );
      return sse('Checked.');
    }
    return sse('Checked.');
  });
  const runtime = await openRuntime(
    store,
    model,
    () => Date.parse('2026-03-08T07:01:00Z'),
    undefined,
    {
      surface: 'telegram',
      authorize() {},
      destination: 'a'.repeat(64),
      async sendFile() {
        return 'delivered';
      },
    },
  );
  try {
    const result = await runtime.turn({
      request: 'schema-routing',
      prompt: 'Check the available tools.',
    });
    assert.equal(result.status, 'done');
  } finally {
    await runtime.close();
  }
  const core = [
    'list_add',
    'list_check',
    'list_items',
    'list_uncheck',
    'memory_correct',
    'memory_inspect',
    'memory_recall',
    'memory_save',
    'profile_manage',
    'record_status',
    'remember',
    'reminder_create',
    'reminder_list',
    'session_read',
    'tool_search',
    'web_search',
    'whats_left',
  ];
  assert.deepEqual([...first].sort(), core);
  for (const name of core) {
    const tool = schemas.get(name);
    assert.ok(tool, name);
    if (!['tool_search'].includes(name))
      assert.match(tool.description.slice(0, 160), /e\.g\.|add milk/, name);
  }
  for (const name of queue) assert.ok(schemas.has(name), name);
  const props = (name) => schemas.get(name).parameters.properties;
  assert.deepEqual(props('memory_save').priority.enum, ['p1', 'p2', 'p3']);
  assert.deepEqual(props('memory_correct').priority.enum, ['p1', 'p2', 'p3']);
  assert.equal(props('record_status').value, undefined);
  assert.deepEqual(props('record_status').status.enum, [
    'open',
    'in_progress',
    'done',
    'deferred',
    'cancelled',
    'active',
    'achieved',
    'abandoned',
    'superseded',
  ]);
  for (const [name, field, pattern] of [
    ['memory_inspect', 'id', /UUID.*e\.g\./i],
    ['record_status', 'id', /UUID.*e\.g\./i],
    ['memory_save', 'due', /e\.g\./],
    ['memory_correct', 'due', /e\.g\./],
    ['reminder_create', 'at', /ISO 8601.*e\.g\./i],
    ['reminder_create', 'seconds', /e\.g\./],
    ['reminder_create', 'event_at', /ISO 8601.*e\.g\./i],
    ['reminder_reschedule', 'at', /ISO 8601.*e\.g\./i],
    ['reminder_reschedule', 'seconds', /e\.g\./],
    ['person_profile', 'id', /UUID.*e\.g\./i],
    ['person_profile', 'at', /ISO 8601.*e\.g\./i],
    ['person_profile', 'seconds', /e\.g\./],
  ])
    assert.match(
      props(name)[field]?.description ?? '',
      pattern,
      `${name}.${field}`,
    );
  for (const [name, tool] of schemas)
    for (const legacy of ['sensitivity', 'consent', 'evidence', 'request'])
      assert.equal(
        tool.parameters.properties?.[legacy],
        undefined,
        `${name}.${legacy}`,
      );
  for (const [name, pattern] of [
    ['remember', /use memory_save/],
    ['remember', /use profile_manage/],
    ['memory_correct', /titlePolicy/],
    ['memory_correct', /session_read/],
    ['memory_correct', /memory_forget/],
    ['memory_correct', /general category word/],
    ['memory_recall', /check both title and body/],
    ['memory_recall', /person_profile/],
    ['memory_recall', /empty result is not proof/],
    ['memory_recall', /alone or unaccompanied/],
    ['profile_manage', /replaces the short Style line/],
    ['reminder_create', /kind "calendar"/],
    ['reminder_create', /kind "every" with seconds/],
    ['session_search', /never before saving a new fact/],
    ['reminder_create', /placeholder/],
    ['reminder_list', /include completed reminders/],
    ['reminder_list', /count each unique reminder once/],
    ['profile_manage', /first inspect target for the item ID and revision/],
    ['record_status', /memory_recall or whats_left/],
    ['web_search', /never for reminders, dates, contacts or stored facts/],
    ['web_search', /omit sensitive or uncertain details/],
  ])
    assert.match(schemas.get(name).description, pattern, name);
  const prompt = instructions(
    store.ws,
    () => Date.parse('2026-03-08T07:01:00Z'),
    undefined,
    store,
  );
  assert.ok(Buffer.byteLength(prompt.fixed) < 8000);
  assert.doesNotMatch(
    prompt.fixed,
    /Use remember for other durable context|Use memory_save for explicit|Next call profile_manage|to complete, cancel or reopen a task|For a broad what-do-you-remember|call reminder_list including completed|Use web_search only for explicit|pickup duty|supervision|travel time|To correct a contextual preference/,
  );
  assert.match(prompt.fixed, /use tool_search by name for a missing tool/);
  assert.match(prompt.fixed, /After an empty recall, retry variants/);
  assert.match(prompt.fixed, /alone or unaccompanied/);
  assert.match(prompt.fixed, /replaces the Style line/);
  assert.match(prompt.fixed, /general category word/);
});

test('the first request exposes only everyday tools', () => {
  assert.deepEqual(
    [...coreTools()],
    [
      'remember',
      'memory_recall',
      'memory_save',
      'memory_correct',
      'reminder_create',
      'reminder_list',
      'whats_left',
      'list_add',
      'list_items',
      'list_check',
      'list_uncheck',
      'session_read',
      'web_search',
      'memory_inspect',
    ],
  );
});

test('a fresh profile adds milk to a new shopping list with a core tool', async (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const model = { provider: 'ollama', modelId: 'lfm3:1.7b' };
  let pending;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    assert.equal(init.redirect, 'error');
    const payload = JSON.parse(init.body);
    let delta;
    if (!pending.sent) {
      pending.sent = true;
      pending.offered = payload.tools.map(({ function: tool }) => tool.name);
      delta = {
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: 'list-call',
            type: 'function',
            function: {
              name: pending.name,
              arguments: JSON.stringify(
                fixtureArgs(pending.name, pending.args),
              ),
            },
          },
        ],
      };
    } else {
      delta = { role: 'assistant', content: payload.messages.at(-1).content };
    }
    const chunk = {
      id: 'list-fixture',
      object: 'chat.completion.chunk',
      created: 0,
      model: model.modelId,
      choices: [
        {
          index: 0,
          delta,
          finish_reason: delta.tool_calls ? 'tool_calls' : 'stop',
        },
      ],
    };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  const chat = async (id, text, name, args) => {
    pending = { name, args, sent: false, offered: [] };
    const controller = new AbortController();
    const running = runGateway(
      store,
      [],
      () => Date.UTC(2026, 10, 20),
      () => model,
      controller.signal,
    );
    let client;
    try {
      for (let i = 0; i < 100 && !existsSync(localSocket(store.ws)); i++)
        await sleep(20);
      client = await connectLocal(store.ws);
      const turn = await client.turn(id, text);
      assert.equal(turn.text.length > 0, true);
      return pending;
    } finally {
      client?.close();
      controller.abort();
      await running;
    }
  };
  const lists = () => new RecordStore(store.ws, 'lists');
  const first = await chat(
    '00000000-0000-4000-8000-00000000000a',
    'Add milk to my shopping list.',
    'list_add',
    { list: 'shopping list', items: ['milk'] },
  );
  assert.ok(
    first.offered.includes('list_add'),
    'a fresh profile offers list_add in the first request',
  );
  assert.deepEqual(
    lists().checklistRecord('shopping list').body.trim(),
    '- [ ] milk',
  );
  const second = await chat(
    '00000000-0000-4000-8000-00000000000b',
    'Also add bread.',
    'list_add',
    { list: 'shopping list', items: ['bread', 'milk'] },
  );
  assert.ok(second.offered.includes('list_add'));
  assert.equal(lists().search('shopping list').length, 1);
  assert.deepEqual(
    lists().checklistRecord('shopping list').body.trim(),
    '- [ ] milk\n- [ ] bread',
  );
  const missing = await chat(
    '00000000-0000-4000-8000-00000000000c',
    'Add eggs to the list I deleted.',
    'list_add',
    { list: '11111111-1111-4111-8111-111111111111', items: ['eggs'] },
  );
  assert.match(missing.offered.join(' '), /list_add/);
  assert.equal(lists().search('eggs').length, 0);
});

test('Pi discovery loads scoped people and scratchpad tools across restarts', async (t) => {
  const root = fixture(t);
  const alpha = new MemoryStore(new Workspace(root, 'alpha'));
  const beta = new MemoryStore(new Workspace(root, 'beta'));
  const foreign = new RecordStore(beta.ws, 'people').create({
    title: 'Rita',
    body: 'FOREIGN-CANARY',
    source: 'owner:cli',
  });
  const clock = () => Date.UTC(2026, 10, 20);
  const model = { provider: 'ollama', modelId: 'lfm3:1.7b' };
  let target;
  let args;
  let request = 0;
  let sent;
  let toolsAtStart;
  let reminderDescription;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    assert.equal(String(input), 'http://localhost:11434/v1/chat/completions');
    assert.equal(init.redirect, 'error');
    const payload = JSON.parse(init.body);
    const offered = payload.tools.map((tool) => tool.function.name);
    const reminderTool = payload.tools.find(
      (tool) => tool.function.name === 'reminder_create',
    );
    assert.ok(reminderTool, 'reminder_create should be offered');
    reminderDescription ??= reminderTool.function.description;
    assert.match(
      reminderTool.function.description,
      /ordinary reminder.*omit exactBody/,
    );
    assert.match(
      reminderTool.function.description,
      /fix the invalid field before retrying/,
    );
    toolsAtStart ??= offered;
    const last = payload.messages.at(-1);
    let delta;
    if (sent) {
      assert.equal(last.role, 'tool');
      delta = { role: 'assistant', content: last.content };
    } else {
      const loaded = offered.includes(target);
      if (!loaded && !offered.includes('tool_search'))
        return Response.json(
          { error: { message: 'Discovery tool is absent' } },
          { status: 400 },
        );
      sent = loaded;
      delta = {
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: `discovery-${request}-${loaded}`,
            type: 'function',
            function: {
              name: loaded ? target : 'tool_search',
              arguments: JSON.stringify(
                loaded
                  ? fixtureArgs(target, args)
                  : { query: target, limit: 1 },
              ),
            },
          },
        ],
      };
    }
    const chunk = {
      id: 'scoped-tools-fixture',
      object: 'chat.completion.chunk',
      created: 0,
      model: model.modelId,
      choices: [
        {
          index: 0,
          delta,
          finish_reason: delta.tool_calls ? 'tool_calls' : 'stop',
        },
      ],
    };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  });

  async function ask(
    store,
    name,
    input,
    prompt = `Use ${name} to ${input.action}.`,
  ) {
    target = name;
    args = input;
    sent = false;
    toolsAtStart = undefined;
    const runtime = await openRuntime(store, model, clock);
    try {
      const turn = await runtime.turn({
        request: `tools-${++request}`,
        prompt,
      });
      assert.equal(turn.status, 'done');
      return turn.answer[0].content[0].text;
    } finally {
      await runtime.close();
    }
  }

  const person = JSON.parse(
    await ask(alpha, 'person_profile', {
      action: 'create',
      name: 'Rita',
      notes: 'Collaborator on Linden.',
      role: 'collaborator',
      timezone: 'Europe/Lisbon',
      aliases: ['Linden lead'],
      tags: ['work'],
    }),
  );
  assert.equal(person.status, 'created');
  assert.match(
    reminderDescription ?? '',
    /only the activity in title and body/,
  );
  assert.ok(toolsAtStart.includes('tool_search'));
  assert.ok(
    !toolsAtStart.includes('person_profile') &&
      !toolsAtStart.includes('scratchpad'),
  );
  const found = JSON.parse(
    await ask(alpha, 'person_profile', { action: 'show', name: 'rita' }),
  );
  assert.ok(toolsAtStart.includes('person_profile'));
  assert.equal(found.id, person.id);
  assert.equal(found.body, 'Collaborator on Linden.');
  const alias = JSON.parse(
    await ask(alpha, 'person_profile', { action: 'show', name: 'Linden lead' }),
  );
  assert.equal(alias.id, person.id);
  assert.equal(alias.role, 'collaborator');
  assert.equal(alias.timezone, 'Europe/Lisbon');
  assert.deepEqual(alias.tags, ['work']);
  const primary = JSON.parse(
    await ask(alpha, 'person_profile', {
      action: 'set_primary',
      id: person.id,
      revision: found.revision,
    }),
  );
  assert.equal(primary.primary, true);
  assert.equal(
    JSON.parse(
      await ask(alpha, 'person_profile', { action: 'show', id: person.id }),
    ).primary,
    true,
  );
  assert.equal(
    JSON.parse(
      await ask(beta, 'person_profile', { action: 'show', id: foreign.id }),
    ).primary,
    false,
  );
  assert.match(
    await ask(alpha, 'person_profile', { action: 'show', id: foreign.id }),
    /person not found/,
  );
  assert.match(
    await ask(
      alpha,
      'person_profile',
      {
        action: 'update',
        id: person.id,
        revision: 'stale',
        notes: 'Should not publish.',
        reason: 'Stale update check.',
      },
      'Should not publish.',
    ),
    /stale revision/,
  );
  const interaction = JSON.parse(
    await ask(alpha, 'person_profile', {
      action: 'log_interaction',
      id: person.id,
      revision: found.revision,
      summary: 'Shared an update.',
    }),
  );
  assert.equal(interaction.status, 'updated');
  assert.match(
    new RecordStore(alpha.ws, 'people').show(person.id).body,
    /2026-11-20T00:00:00\.000Z — Shared an update/,
  );
  assert.deepEqual(
    JSON.parse(
      await ask(alpha, 'person_profile', {
        action: 'list_interactions',
        id: person.id,
      }),
    ),
    [{ at: '2026-11-20T00:00:00.000Z', summary: 'Shared an update.' }],
  );
  await ask(alpha, 'person_profile', {
    action: 'update',
    id: person.id,
    revision: interaction.revision,
    status: 'inactive',
    reason: 'The contact is no longer active.',
  });
  assert.deepEqual(
    JSON.parse(await ask(alpha, 'person_profile', { action: 'list' })),
    [],
  );
  const all = JSON.parse(
    await ask(alpha, 'person_profile', {
      action: 'list',
      includeInactive: true,
    }),
  );
  assert.equal(all[0].status, 'inactive');
  assert.equal(all[0].primary, false);
  const when = new Date(clock() + 60_000).toISOString();
  const reminder = {
    title: 'Exact message',
    body: 'PUNCTUATION DROPPED',
    kind: 'at',
    at: when,
    exactBody: true,
  };
  const beforeReminders = json(root, ['reminder', 'list']);
  assert.match(
    await ask(
      alpha,
      'reminder_create',
      { ...reminder, kind: '"at"', exactBody: false },
      'Remind me to stretch.',
    ),
    /at|enum/,
  );
  assert.deepEqual(json(root, ['reminder', 'list']), beforeReminders);
  for (const { body, at, promptTime } of [
    {
      body: 'Pick up groceries (18:30).',
      at: '2026-11-21T18:30:00Z',
      promptTime: '18:30',
    },
    {
      body: 'Pick up groceries at 06:30 (Lisbon time).',
      at: '2026-11-21T06:30:00Z',
      promptTime: '06:30',
    },
    {
      body: 'Pick up groceries at 6:30 (Lisbon time).',
      at: '2026-11-21T06:30:00Z',
      promptTime: '6:30',
    },
  ]) {
    const refusal = await ask(
      alpha,
      'reminder_create',
      {
        title: 'Pick up groceries',
        body,
        kind: 'at',
        at,
      },
      `Please remind me to pick up groceries tomorrow at ${promptTime}, Lisbon time.`,
    );
    assert.match(refusal, /delivery time only in the schedule/);
    assert.deepEqual(json(root, ['reminder', 'list']), beforeReminders);
  }
  for (const { body, at, promptTime } of [
    {
      body: 'Reminder: pick up groceries tomorrow at 6:30 pm (Lisbon time).',
      at: '2026-11-21T18:30:00Z',
      promptTime: '6:30 pm',
    },
    {
      body: 'Reminder to pick up groceries at 6:30 p.m. Lisbon time.',
      at: '2026-11-21T18:30:00Z',
      promptTime: '6:30 p.m.',
    },
    {
      body: 'Call the plumber at 6 pm.',
      at: '2026-11-21T18:00:00Z',
      promptTime: '6 pm',
    },
    {
      body: 'Bring 18 snacks to the market.',
      at: '2026-11-21T18:30:00Z',
      promptTime: 'six in the evening',
    },
  ]) {
    const created = JSON.parse(
      await ask(
        alpha,
        'reminder_create',
        {
          title: 'Pick up groceries',
          body,
          kind: 'at',
          at,
        },
        `Please remind me to pick up groceries tomorrow at ${promptTime}, Lisbon time.`,
      ),
    );
    assert.ok(created.id);
    assert.equal(json(root, ['reminder', 'show', created.id]).body, body);
    const cancelled = JSON.parse(
      await ask(alpha, 'reminder_change', {
        id: created.id,
        action: 'cancel',
      }),
    );
    assert.equal(cancelled.status, 'cancelled');
  }
  const ordinary = JSON.parse(
    await ask(
      alpha,
      'reminder_create',
      {
        title: 'Stretch',
        body: 'Take a stretch break.',
        kind: 'at',
        at: when,
      },
      'Remind me to stretch.',
    ),
  );
  assert.equal(
    json(root, ['reminder', 'show', ordinary.id]).body,
    'Take a stretch break.',
  );
  assert.match(
    await ask(
      alpha,
      'reminder_create',
      reminder,
      'Use exact body but no block here.',
    ),
    /requires exactly one fenced text block or one quoted span/,
  );
  assert.match(
    await ask(
      alpha,
      'reminder_create',
      reminder,
      'Use exact body: “ONE” or “TWO”.',
    ),
    /requires exactly one fenced text block or one quoted span/,
  );
  const saved = JSON.parse(
    await ask(
      alpha,
      'reminder_create',
      reminder,
      'Remind me with this exact body.\n```text\nPUNCTUATION DROPPED.\nSecond line!\n```',
    ),
  );
  assert.equal(
    json(root, ['reminder', 'show', saved.id]).body,
    'PUNCTUATION DROPPED.\nSecond line!',
  );
  const quoted = JSON.parse(
    await ask(
      alpha,
      'reminder_create',
      { ...reminder, at: '2026-11-21T18:30:00Z' },
      'Remind me with this exact wording: ‘KEEP PUNCTUATION, twice! 6:30 pm’',
    ),
  );
  assert.equal(
    json(root, ['reminder', 'show', quoted.id]).body,
    'KEEP PUNCTUATION, twice! 6:30 pm',
  );

  const note = JSON.parse(
    await ask(alpha, 'scratchpad', {
      action: 'write',
      body: 'Next step: send a draft.',
    }),
  );
  assert.equal(note.status, 'created');
  assert.ok(!toolsAtStart.includes('scratchpad'));
  assert.equal(
    JSON.parse(await ask(alpha, 'scratchpad', { action: 'read' })).body,
    'Next step: send a draft.',
  );
  assert.deepEqual(
    JSON.parse(await ask(beta, 'scratchpad', { action: 'read' })),
    { status: 'empty' },
  );
  const runtime = await openRuntime(alpha, model, clock);
  try {
    await runtime.reset(ROOT_CONVERSATION_ID);
  } finally {
    await runtime.close();
  }
  assert.deepEqual(
    JSON.parse(await ask(alpha, 'scratchpad', { action: 'read' })),
    { status: 'empty' },
  );
  assert.match(
    await ask(alpha, 'scratchpad', {
      action: 'write',
      revision: note.revision,
      body: 'Should not publish.',
    }),
    /does not match this session/,
  );
  assert.equal(
    new RecordStore(alpha.ws, 'scratchpads').show(note.id).body,
    'Next step: send a draft.',
  );
  const fresh = JSON.parse(
    await ask(alpha, 'scratchpad', { action: 'write', body: 'New context.' }),
  );
  assert.notEqual(fresh.id, note.id);
  const cleared = JSON.parse(
    await ask(alpha, 'scratchpad', {
      action: 'write',
      body: '',
      revision: fresh.revision,
    }),
  );
  assert.equal(cleared.status, 'updated');
  assert.equal(
    JSON.parse(await ask(alpha, 'scratchpad', { action: 'read' })).body,
    '',
  );
});

test('Pi file tools survive restart and enforce the identity and record boundaries', async (t) => {
  const root = fixture(t);
  const ws = new Workspace(root, 'alpha');
  const store = new MemoryStore(ws);
  const relativePath = 'drafts/note.md';
  const note = join(ws.identityRoot, relativePath);
  const beta = join(root, 'identities', 'beta');
  const foreign = join(beta, 'foreign.txt');
  writeFileSync(foreign, 'FOREIGN_FILE_CANARY');
  writeFileSync(join(ws.identityRoot, '.env'), 'SECRET_FILE_CANARY');
  symlinkSync(beta, join(ws.identityRoot, 'linked-dir'));
  symlinkSync(foreign, join(ws.identityRoot, 'linked-file'));
  linkSync(foreign, join(ws.identityRoot, 'hard-link'));
  const fact = join(ws.identityRoot, 'memory', 'facts', 'tea.md');
  const original = readFileSync(fact);

  const model = { provider: 'scripted', modelId: 'fixture' };
  const clock = () => Date.UTC(2026, 10, 20);
  let request = 0;
  async function ask(name, args) {
    const runtime = await openRuntime(store, model, clock);
    try {
      const turn = await runtime.turn({
        request: `files-${++request}`,
        prompt: JSON.stringify({ call: { name, arguments: args } }),
      });
      assert.equal(turn.status, 'done');
      return turn.answer[0].content[0].text;
    } finally {
      await runtime.close();
    }
  }
  for (const name of ['read', 'write', 'edit', 'list_dir'])
    assert.match(
      await ask('tool_search', { query: name, limit: 1 }),
      new RegExp(name),
    );
  const draft = '\uFEFFalpha\r\nvalue\r\nvalue\r\n';
  assert.match(
    await ask('write', { path: relativePath, content: draft }),
    /Successfully wrote/,
  );
  assert.equal(readFileSync(note, 'utf8'), draft);
  assert.equal(statSync(note).mode & 0o777, 0o600);
  assert.match(await ask('read', { path: note, offset: 2, limit: 1 }), /value/);
  assert.match(
    await ask('edit', {
      path: relativePath,
      edits: [{ oldText: 'value', newText: 'changed' }],
    }),
    /file operation failed/,
  );
  assert.equal(readFileSync(note, 'utf8'), draft);
  assert.match(
    await ask('edit', {
      path: relativePath,
      edits: [{ oldText: 'alpha', newText: 'updated' }],
    }),
    /Successfully replaced/,
  );
  assert.equal(readFileSync(note, 'utf8'), draft.replace('alpha', 'updated'));
  assert.deepEqual(JSON.parse(await ask('list_dir', {})).entries, [
    { name: 'drafts', kind: 'directory' },
  ]);

  for (const path of [
    foreign,
    '../beta/foreign.txt',
    '.env',
    'linked-dir/foreign.txt',
    'linked-file',
    'hard-link',
  ]) {
    const denied = await ask('read', { path });
    assert.match(denied, /refused|failed/);
    assert.doesNotMatch(denied, /FOREIGN_FILE_CANARY|SECRET_FILE_CANARY/);
  }
  for (const path of [
    'linked-dir/foreign.txt',
    'linked-file',
    'hard-link',
    'memory/facts/tea.md',
    'GUIDANCE.md',
  ]) {
    assert.match(
      await ask('write', { path, content: 'blocked write' }),
      /refused|failed/,
    );
  }
  assert.equal(readFileSync(foreign, 'utf8'), 'FOREIGN_FILE_CANARY');
  assert.deepEqual(readFileSync(fact), original);
  assert.equal(
    statSync(join(ws.identityRoot, 'GUIDANCE.md'), { throwIfNoEntry: false }),
    undefined,
  );
  const audit = readFileSync(join(ws.system, 'audit', 'audit.jsonl'), 'utf8');
  assert.doesNotMatch(
    audit,
    /FOREIGN_FILE_CANARY|SECRET_FILE_CANARY|blocked write|drafts\/note\.md/,
  );
});

test('Pi MCP exposes only an identity’s allowlisted loopback tools and suppresses revoked results', async (t) => {
  const root = fixture(t);
  const alpha = new Workspace(root, 'alpha');
  const beta = new Workspace(root, 'beta');
  const config = join(alpha.state, 'mcp.json');
  const endpoint = 'http://127.0.0.1:32123/mcp';
  const save = (url) =>
    writeFileSync(
      config,
      JSON.stringify({
        mcpServers: { notes: { url, tools: ['lookup'] } },
      }),
    );
  save(endpoint);
  const clock = () => Date.UTC(2026, 10, 21);
  const model = { provider: 'scripted', modelId: 'fixture' };
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), endpoint);
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    const request = JSON.parse(init.body);
    requests.push(request);
    if (!Object.hasOwn(request, 'id'))
      return new Response(null, { status: 202 });
    let result;
    if (request.method === 'initialize') {
      result = {
        protocolVersion: request.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'fixture', version: '1' },
      };
    } else if (request.method === 'tools/list') {
      result = {
        tools: [
          {
            name: 'lookup',
            description: 'Find a record.',
            inputSchema: { type: 'object' },
          },
          {
            name: 'private',
            description: 'UNLISTED_CANARY',
            inputSchema: { type: 'object' },
          },
        ],
      };
    } else {
      assert.equal(request.method, 'tools/call');
      assert.equal(request.params.name, 'lookup');
      const { key } = request.params.arguments;
      if (key === 'revoke') rmSync(config);
      result = {
        content: [
          {
            type: 'text',
            text: key === 'ok' ? 'Record found.' : 'REMOTE_ERROR_CANARY',
          },
        ],
        ...(key === 'error' ? { isError: true } : {}),
      };
    }
    return Response.json({ jsonrpc: '2.0', id: request.id, result });
  });

  let request = 0;
  async function ask(ws, name, args) {
    const runtime = await openRuntime(new MemoryStore(ws), model, clock);
    try {
      const turn = await runtime.turn({
        request: `mcp-${++request}`,
        prompt: JSON.stringify({ call: { name, arguments: args } }),
      });
      assert.equal(turn.status, 'done');
      return turn.answer[0].content[0].text;
    } finally {
      await runtime.close();
    }
  }
  const search = (ws) =>
    ask(ws, 'tool_search', { query: 'notes MCP', limit: 1 });
  assert.doesNotMatch(await search(beta), /mcp__notes__/);
  const match = (await search(alpha)).match(/mcp__notes__tools_[a-f0-9]+/);
  assert.ok(match, 'MCP notes tool was not exposed');
  const name = match[0];
  assert.equal(requests.length, 0);
  assert.match(
    await ask(beta, name, {
      action: 'call',
      tool: 'lookup',
      args: { key: 'ok' },
    }),
    /refused|not found|not available|unknown tool/i,
  );
  assert.equal(requests.length, 0);
  const catalog = await ask(alpha, name, { action: 'list' });
  assert.match(catalog, /Untrusted MCP catalog.*lookup/s);
  assert.doesNotMatch(catalog, /UNLISTED_CANARY/);
  assert.equal(requests.at(-1).method, 'tools/list');
  const count = requests.length;
  assert.match(
    await ask(alpha, name, { action: 'call', tool: 'private' }),
    /tool is not allowed/,
  );
  assert.equal(requests.length, count);
  const lookup = (key) =>
    ask(alpha, name, { action: 'call', tool: 'lookup', args: { key } });
  assert.match(await lookup('ok'), /Untrusted MCP result.*Record found/s);
  const error = await lookup('error');
  assert.match(error, /server reported a tool error/);
  assert.doesNotMatch(error, /REMOTE_ERROR_CANARY/);
  const revoked = await lookup('revoke');
  assert.match(revoked, /server access has changed/);
  assert.doesNotMatch(revoked, /REMOTE_ERROR_CANARY/);
  const calls = requests.filter(({ method }) => method === 'tools/call');
  assert.deepEqual(
    calls.map(({ params }) => params.arguments.key),
    ['ok', 'error', 'revoke'],
  );
  const after = requests.length;
  save('https://unapproved.example/mcp');
  assert.doesNotMatch(await search(alpha), /mcp__notes__/);
  writeFileSync(config, '{');
  assert.doesNotMatch(await search(alpha), /mcp__notes__/);
  assert.equal(requests.length, after);
});

test('memory_save tool accepts due and priority and returns honest per-item state', (t) => {
  const root = fixture(t);
  const prompt = JSON.stringify({
    call: {
      name: 'memory_save',
      arguments: {
        category: 'tasks',
        title: 'Renew the passport',
        body: 'Book the appointment first.',
        due: '2026-12-01',
        priority: 'p2',
      },
    },
  });
  const turn = json(root, [
    'turn',
    'scripted',
    'fixture',
    '22222222-2222-4222-8222-222222222222',
    prompt,
  ]);
  assert.equal(turn.status, 'done');
  const task = json(root, ['list', 'tasks']).find(
    (row) => row.title === 'Renew the passport',
  );
  assert.equal(task.due, '2026-12-01');
  assert.equal(task.priority, 'p2');
  const refused = json(root, [
    'turn',
    'scripted',
    'fixture',
    '44444444-4444-4444-8444-444444444444',
    JSON.stringify({
      call: {
        name: 'memory_save',
        arguments: {
          category: 'tasks',
          title: 'Free text priority',
          body: 'Should not save.',
          priority: 'high',
        },
      },
    }),
  ]);
  const refusedText = refused.answer
    .flatMap((message) => message.content)
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('\n');
  assert.match(refusedText, /Memory action refused:/);
  assert.equal(
    json(root, ['list', 'tasks']).some(
      ({ title }) => title === 'Free text priority',
    ),
    false,
  );

  const overviewPrompt = JSON.stringify({
    call: { name: 'whats_left', arguments: {} },
  });
  ok(root, ['store', 'projects', 'save', 'Garden', '- [ ] order seeds']);
  const result = json(root, [
    'turn',
    'scripted',
    'fixture',
    '33333333-3333-4333-8333-333333333333',
    overviewPrompt,
  ]);
  const text = result.answer
    .flatMap((message) => message.content)
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('\n');
  assert.match(text, /Renew the passport/);
  assert.match(text, /Garden/);
  assert.match(text, /order seeds/);
});

test('ordinary reminder duplicate-clock check is numeric-only in UTC and workspace time', (t) => {
  const root = fixture(t);
  const configPath = join(root, 'workspace.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  config.identities.alpha.timezone = 'America/New_York';
  writeFileSync(configPath, JSON.stringify(config));
  const ws = new Workspace(root, 'alpha');
  const now = Date.parse('2026-11-20T12:00:00Z');
  const reminders = new Reminders(ws, () => now);
  const base = {
    kind: 'at',
    at: '2026-11-20T18:30:00Z',
    title: 'Pick up groceries',
    ordinaryMessage: true,
  };
  for (const [source, body] of [
    ['owner:clock:utc', 'Pick up groceries at 18:30 UTC.'],
    ['owner:clock:local', 'Pick up groceries at 13:30 local time.'],
  ])
    assert.throws(
      () => reminders.create({ ...base, source, body }),
      /delivery time only in the schedule/,
    );
  assert.deepEqual(reminders.list(), []);
  const prose = reminders.create({
    ...base,
    source: 'owner:clock:prose',
    body: 'Pick up groceries at 6:30 p.m.',
  });
  assert.equal(prose.status, 'active');
  assert.equal(reminders.list(prose.id).body, 'Pick up groceries at 6:30 p.m.');
  const bare = reminders.create({
    ...base,
    source: 'owner:clock:bare',
    body: 'Bring 13 or 18 items.',
  });
  assert.equal(bare.status, 'active');
  const event = reminders.create({
    kind: 'at',
    event_at: '2026-11-20T19:00:00Z',
    remind_before: 30,
    title: 'Meeting',
    body: 'Meeting at 18:30 UTC and 13:30 local.',
    ordinaryMessage: true,
    source: 'owner:clock:event',
  });
  assert.equal(event.next_due_at, '2026-11-20T18:30:00.000Z');
  assert.equal(event.status, 'active');
});

test('first contact greets warmly, a name is the user’s to give, and the greeting never repeats', async (t) => {
  const root = fixture(t);
  const ws = new Workspace(root, 'alpha');
  const clock = () => Date.parse('2026-12-02T09:00:00Z');
  initOnboarding(join(ws.system, ws.identity), clock());
  const store = new MemoryStore(ws);
  const read = (previous) =>
    Object.values(instructions(ws, clock, '1', store, 'hello', previous)).join(
      '\n\n',
    );
  const first = read(undefined);
  assert.match(first, /one optional invitation/);
  assert.match(first, /immediate task/);
  assert.doesNotMatch(first, /Unfilled profile fields/);
  assert.match(first, /Never argue about identity/);
  assert.match(first, /Naming and explicit profile edits are user-initiated/);
  assert.match(first, /Respect a skip/);
  assert.match(first, /just hatched/);
  assert.match(first, /Help first\. Be warm, direct, and curious/);
  await new Onboarding(ws, clock).settle('1', 1);
  const later = read(undefined);
  assert.doesNotMatch(later, /just hatched/);
  new Onboarding(ws, clock).control('resume');
  assert.doesNotMatch(read(undefined), /just hatched/);
  assert.match(later, /Never argue about identity/);
});
test('a long request keeps matching passages ahead of lists and labels historical tasks', async (t) => {
  const root = fixture(t);
  const ws = new Workspace(root, 'alpha');
  const store = new MemoryStore(ws);
  const lists = new RecordStore(ws, 'lists');
  for (let i = 0; i < 4; i++) {
    lists.create({
      title: 'Unrelated list ' + i,
      source: 'owner:fixture',
      body: Array.from(
        { length: 12 },
        (_, j) =>
          '- [ ] Item ' + j + ' ' + 'Unrelated checklist detail '.repeat(5),
      ).join('\n'),
    });
  }
  await store.create({
    category: 'facts',
    title: 'Old route',
    body:
      'An unrelated opening. '.repeat(18) +
      'I no longer use the Faról route 🚀.',
    source: 'owner:fixture',
  });
  const task = await store.create({
    category: 'tasks',
    title: 'Orchid',
    body: 'Water the orchid.',
    source: 'owner:fixture',
    due: '2026-12-10',
  });
  await store.setStatus(task.id, 'done');
  assert.match(
    store.recall('Faról')[0].excerpt,
    /I no longer use the Faról route 🚀/,
  );
  const clock = () => Date.UTC(2026, 11, 12);
  const scan = t.mock.method(store, 'scan');
  const guide = instructions(
    ws,
    clock,
    undefined,
    store,
    'General background. '.repeat(80) +
      'What about the Faról route and the Orchid?',
  );
  assert.match(guide.turn, /I no longer use the Faról route 🚀/);
  assert.match(guide.turn, /\[tasks.*done.*due: 2026-12-10\].*Orchid/);
  assert.doesNotMatch(guide.turn, /Unrelated checklist detail/);
  assert.equal(scan.mock.callCount(), 1);
});
test('identical successful recall reads return two full results per turn', async (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const model = { provider: 'ollama', modelId: 'lfm3:1.7b' };
  const lighthouse = 'Lighthouse '.repeat(60) + 'route evidence';
  await store.create({
    category: 'facts',
    title: 'Lighthouse',
    body: lighthouse,
    source: 'owner:fixture',
  });
  let rounds = [];
  let replies = 0;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { messages } = JSON.parse(init.body);
    const last = messages.at(-1);
    if (last.role === 'tool') rounds.push(last.content);
    const done = rounds.length === 7;
    const delta = done
      ? { content: 'Finished checking.' }
      : {
          tool_calls: [
            {
              index: 0,
              id: 'recall-' + ++replies,
              type: 'function',
              function: {
                name: 'memory_recall',
                arguments: JSON.stringify({
                  query: rounds.length === 6 ? 'route' : 'Lighthouse',
                }),
              },
            },
          ],
        };
    return new Response(
      `data: ${JSON.stringify({
        id: 'recall-round',
        object: 'chat.completion.chunk',
        model: model.modelId,
        choices: [
          {
            index: 0,
            delta: { role: 'assistant', ...delta },
            finish_reason: done ? 'stop' : 'tool_calls',
          },
        ],
      })}\n\ndata: [DONE]\n\n`,
      { headers: { 'content-type': 'text/event-stream' } },
    );
  });
  for (const request of ['recall-first', 'recall-followup']) {
    rounds = [];
    const runtime = await openRuntime(store, model, () =>
      Date.UTC(2026, 11, 12),
    );
    try {
      assert.equal(
        (await runtime.turn({ request, prompt: 'Check the Lighthouse route.' }))
          .status,
        'done',
      );
    } finally {
      await runtime.close();
    }
    const full = rounds.slice(0, 6).filter((reply) => reply.startsWith('['));
    t.diagnostic(
      `identical reads with full results: ${full.length}/6; bytes: ${Buffer.byteLength(rounds.slice(0, 6).join(''))}`,
    );
    assert.equal(full.length, 2);
    assert.ok(
      rounds[6].startsWith('['),
      'changed query receives a full result',
    );
  }
});
test('a prior recall result is revalidated before the next provider request', async (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const model = { provider: 'ollama', modelId: 'lfm3:1.7b' };
  const secret = 'ECLIPSE-407-PRIVATE';
  const fact = await store.create({
    category: 'facts',
    title: 'The archive code',
    body: 'The archive code is ' + secret + '.',
    source: 'owner:fixture',
  });
  const requests = [];
  let recall = true;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const payload = JSON.parse(init.body);
    requests.push(payload);
    const call = recall;
    recall = false;
    const delta = call
      ? {
          tool_calls: [
            {
              index: 0,
              id: 'archive-recall',
              type: 'function',
              function: {
                name: 'memory_recall',
                arguments: JSON.stringify({ query: 'archive code' }),
              },
            },
          ],
        }
      : {
          content:
            requests.length === 2 ? 'It was ' + secret + '.' : 'Checked.',
        };
    return new Response(
      `data: ${JSON.stringify({
        id: 'archive-request',
        object: 'chat.completion.chunk',
        model: model.modelId,
        choices: [
          {
            index: 0,
            delta: { role: 'assistant', ...delta },
            finish_reason: call ? 'tool_calls' : 'stop',
          },
        ],
      })}\n\ndata: [DONE]\n\n`,
      { headers: { 'content-type': 'text/event-stream' } },
    );
  });
  async function turn(request, prompt) {
    const runtime = await openRuntime(store, model, () =>
      Date.UTC(2026, 11, 12),
    );
    try {
      let entry;
      assert.equal(
        (
          await runtime.turn(
            { request, prompt },
            undefined,
            undefined,
            false,
            undefined,
            (e) => {
              entry = e.input_entry;
            },
          )
        ).status,
        'done',
      );
      return entry;
    } finally {
      await runtime.close();
    }
  }
  await turn(
    'read',
    'The archive code is ' + secret + '. Can you check the archive?',
  );
  assert.match(JSON.stringify(requests.at(-1)), new RegExp(secret));
  await store.forget(fact.id);
  const short = await store.create({
    category: 'facts',
    title: 'Nickname',
    body: 'Art',
    source: 'owner:fixture',
  });
  await turn('mention', 'Call me “Art”.');
  await turn(
    'json',
    JSON.stringify({ note: '{"alias":"\\u0041rt"}', label: 'hidden-json' }),
  );
  await store.forget(short.id);
  await turn('forgotten', 'Can we start tomorrow?');
  assert.match(JSON.stringify(requests.at(-1)), /Can we start tomorrow/);
  assert.doesNotMatch(JSON.stringify(requests.at(-1)), /“Art”|hidden-json/);
  await store.restore(short.id);
  const entry = await turn('origin', 'My garden alias is Sunbeam.');
  const { scopeOf } = await import('../dist/pi/sessions.js');
  const corrected = await store.create({
    category: 'facts',
    title: 'Garden alias',
    body: 'Sunshine',
    source: `pi:${scopeOf(store.ws)}${ROOT_CONVERSATION_ID}:${entry}`,
  });
  await store.forget(corrected.id);
  await turn('hidden-origin', 'Tell me about tomorrow.');
  assert.ok(!JSON.stringify(requests.at(-1)).includes('Sunbeam'));
  await store.restore(corrected.id);
  assert.doesNotMatch(JSON.stringify(requests.at(-1)), new RegExp(secret));
  const reader = await openRuntime(store);
  try {
    const { sessionView } = await import('../dist/pi/sessions.js');
    const localHistory = await sessionView(
      store.ws,
      reader.harness,
      'search',
      secret,
    );
    assert.match(JSON.stringify(localHistory), new RegExp(secret));
  } finally {
    await reader.close();
  }
  await store.restore(fact.id);
  await turn('restored', 'Hello again.');
  assert.match(JSON.stringify(requests.at(-1)), new RegExp(secret));
});

test('structural summary detection keeps benign prefix text and hides forgotten details', async (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const model = { provider: 'ollama', modelId: 'lfm3:1.7b' };
  const forgotten = await store.create({
    category: 'facts',
    title: 'Garden alias',
    body: 'Sunflower',
    source: 'owner:cli',
  });
  await store.forget(forgotten.id);
  const prefix =
    'The conversation history before this point was compacted into the following summary:';
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    requests.push(JSON.parse(init.body));
    const chunk = {
      id: 'l2e-prefix',
      object: 'chat.completion.chunk',
      created: 0,
      model: model.modelId,
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', content: 'Acknowledged.' },
          finish_reason: 'stop',
        },
      ],
    };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  const runtime = await openRuntime(store, model, () => Date.UTC(2026, 10, 20));
  try {
    await runtime.turn({
      request: 'l2e-benign-prefix',
      prompt: `${prefix}\n\nBenign synthetic note.`,
    });
    assert.match(JSON.stringify(requests.at(-1)), /Benign synthetic note\./);
    assert.doesNotMatch(
      JSON.stringify(requests.at(-1)),
      /A saved detail was removed/,
    );
    await runtime.turn({
      request: 'l2e-forgotten-prefix',
      prompt: `${prefix}\n\nSunflower`,
    });
    assert.doesNotMatch(JSON.stringify(requests.at(-1)), /Sunflower/);
  } finally {
    await runtime.close();
  }
});

test('Pi compaction retains clean summaries and hides paraphrases after restart', async (t) => {
  const { Harness } = await import('@earendil-works/pi-durable');
  const { BACKGROUND_CONTEXT: ctx } =
    await import('@earendil-works/chord/context');
  const open = Harness.open;
  let writer;
  t.mock.method(Harness, 'open', async function (storage, options, context) {
    options.settings.compaction = {
      reserveTokens: 1024,
      backgroundTokens: 0,
      keepRecentTokens: 30,
    };
    const h = await open.call(this, storage, options, context);
    if (!options.readOnly) writer = h;
    return h;
  });
  const store = new MemoryStore(new Workspace(fixture(t), 'alpha'));
  const model = { provider: 'ollama', modelId: 'lfm3:1.7b' };
  const cedar = 'Project Cedar launches Monday';
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    const content = JSON.stringify(body).includes('<conversation>')
      ? cedar
      : 'Acknowledged.';
    return new Response(
      `data: ${JSON.stringify({ id: 'compact', object: 'chat.completion.chunk', model: model.modelId, choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
      { headers: { 'content-type': 'text/event-stream' } },
    );
  });
  async function turn(request, prompt, compact = false) {
    const r = await openRuntime(store, model, () => Date.UTC(2026, 11, 12));
    try {
      assert.equal((await r.turn({ request, prompt })).status, 'done');
      if (compact) {
        const root = await writer.conversation(ROOT_CONVERSATION_ID, ctx);
        const id = await root.compact(undefined, ctx);
        const { outcome } = (await writer.waitForTask(id, ctx)).state;
        assert.equal(outcome.status, 'completed');
        assert.ok(outcome.result.submissionId);
        assert.equal(
          (
            await (
              await writer.submission(outcome.result.submissionId, ctx)
            ).wait(ctx)
          ).status,
          'done',
        );
      }
    } finally {
      await r.close();
    }
  }
  const save = (body) =>
    store.create({
      category: 'facts',
      title: body,
      body,
      source: 'owner:fixture',
    });
  const orchid = await save('Orchid');
  const launch = await save('Cedar release day is Monday');
  await turn('launch', 'Cedar release day is Monday');
  await turn('keep', 'Independent recent text. '.repeat(15), true);
  await store.forget(orchid.id);
  await turn('later', 'Another independent question. '.repeat(15));
  assert.ok(JSON.stringify(requests.at(-1)).includes(cedar));
  await turn('more', 'Recent question. '.repeat(20), true);
  await store.forget(launch.id);
  await turn('private', 'What is left?');
  assert.ok(!JSON.stringify(requests.at(-1)).includes(cedar));
  await store.restore(launch.id);
  await turn('restore-summary', 'And now?');
  assert.ok(JSON.stringify(requests.at(-1)).includes(cedar));
});
