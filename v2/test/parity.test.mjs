import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  linkSync,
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
import { localSocket, runGateway } from '../dist/channel.js';
import { connectLocal } from '../dist/local-client.js';
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable';
import { npubEncode } from 'nostr-tools/nip19';
import { MemoryStore } from '../dist/memory/store.js';
import { instructions } from '../dist/pi/guidance.js';
import { initOnboarding, Onboarding } from '../dist/onboarding.js';
import { coreTools, openRuntime, releasePhase } from '../dist/pi/runtime.js';
import { metaOf } from '../dist/records.js';
import { RecordStore } from '../dist/stores.js';
import { Workspace } from '../dist/workspace.js';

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
const run = (root, args, options = {}) =>
  spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      cli,
      '--workspace',
      root,
      '--identity',
      options.identity ?? 'alpha',
      ...args,
    ],
    {
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...env, ...options.env },
    },
  );
const ok = (root, args, options) => {
  const result = run(root, args, options);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
};
const json = (root, args, options) =>
  JSON.parse(
    ok(root, args.includes('--json') ? args : [...args, '--json'], options),
  );
const refused = (root, args, pattern) => {
  const result = run(root, args);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, pattern);
};

test('init enables the flagship memory jobs and creates every memory category', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'hc-init-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const init = run(root, ['init']);
  assert.equal(init.status, 0, init.stderr);
  const config = JSON.parse(readFileSync(join(root, 'workspace.json'), 'utf8'));
  assert.deepEqual(config.identities.alpha.background, {
    extraction: true,
    reflection: true,
    journal: true,
  });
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

test('journal synthesis writes one daily entry and does not duplicate it', (t) => {
  const root = fixture(t);
  const configPath = join(root, 'workspace.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  config.identities.alpha.model = { provider: 'scripted', modelId: 'fixture' };
  config.identities.alpha.background = { journal: true };
  writeFileSync(configPath, JSON.stringify(config));
  const turn = run(root, [
    'turn',
    'scripted',
    'fixture',
    'journal-source',
    JSON.stringify({
      call: {
        name: 'memory_save',
        arguments: {
          category: 'facts',
          title: 'Gateway test',
          body: 'We fixed the gateway today.',
        },
      },
    }),
  ]);
  assert.equal(turn.status, 0, turn.stderr);
  const tick = run(root, ['tick']);
  assert.equal(tick.status, 0, tick.stderr);
  const dates = JSON.parse(run(root, ['journal', 'list', '--json']).stdout);
  assert.equal(dates.length, 1);
  const entry = JSON.parse(
    run(root, ['journal', 'show', dates[0], '--json']).stdout,
  );
  assert.match(entry.body, /A quiet day of settled work/);
  const saved = new MemoryStore(new Workspace(root, 'alpha'))
    .list('facts')
    .find(({ title }) => title === 'Gateway test');
  assert.ok(saved);
  assert.ok(entry.body.includes(`[[memory/facts/gateway-test-${saved.id}]]`));
  const again = run(root, ['tick']);
  assert.equal(again.status, 0, again.stderr);
  const second = JSON.parse(
    run(root, ['journal', 'show', dates[0], '--json']).stdout,
  );
  assert.equal(second.body.split('A quiet day of settled work').length - 1, 1);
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
    'high',
  ]);
  assert.equal(created.due, 'next week');
  assert.equal(created.priority, 'high');

  const listed = json(root, ['list', 'tasks']).find(
    (row) => row.id === created.id,
  );
  assert.equal(listed.due, 'next week');
  assert.equal(listed.priority, 'high');
  const shown = json(root, ['show', created.id]);
  assert.match(shown.frontmatter, /due: next week/);
  assert.match(shown.frontmatter, /priority: high/);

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
    /apply to tasks and goals/,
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
  assert.match(prompt, /never ask the user to name you/i);
  assert.match(prompt, /Help first/);
  assert.match(prompt, /Do not expose tool deliberation/);
  assert.match(
    prompt,
    /Use profile_manage for requested preference corrections/,
  );
  assert.match(
    prompt,
    /Other record forgetting and restoration remain owner CLI controls/,
  );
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
    prompts.push(
      JSON.stringify(
        request.messages.filter((message) => message.role === 'system'),
      ),
    );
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
    'bash',
    'list_add',
    'memory_correct',
    'memory_recall',
    'memory_save',
    'remember',
    'reminder_create',
    'session_search',
    'tool_search',
    'web_search',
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
              function: { name, arguments: JSON.stringify(args) },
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
  assert.deepEqual(
    requests[0].tools.map(({ function: tool }) => tool.name).sort(),
    core,
  );
  assert.ok(
    JSON.stringify(requests[0].messages).includes(
      'When a request needs an action or stored information, use an available tool or search for the tool you need.',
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

test('the core tool set follows the release phase', () => {
  const a = [...coreTools('A')];
  const b = [...coreTools('B')];
  assert.equal(releasePhase, 'A');
  assert.deepEqual(a, [
    'remember',
    'memory_recall',
    'memory_save',
    'memory_correct',
    'reminder_create',
    'list_add',
    'web_search',
    'session_search',
    'bash',
  ]);
  assert.deepEqual(b, a.slice(0, -1));
  assert.deepEqual([...coreTools('C')], b);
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
              arguments: JSON.stringify(pending.args),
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
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    assert.equal(String(input), 'http://localhost:11434/v1/chat/completions');
    assert.equal(init.redirect, 'error');
    const payload = JSON.parse(init.body);
    const offered = payload.tools.map((tool) => tool.function.name);
    const reminderTool = payload.tools.find(
      (tool) => tool.function.name === 'reminder_create',
    );
    if (reminderTool) {
      assert.match(
        reminderTool.function.description,
        /ordinary reminder.*omit exactBody/,
      );
      assert.match(
        reminderTool.function.description,
        /fix the invalid field before retrying/,
      );
    }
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
                loaded ? args : { query: target, limit: 1 },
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
    await ask(alpha, 'person_profile', {
      action: 'update',
      id: person.id,
      revision: 'stale',
      notes: 'Should not publish.',
    }),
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
    /requires one fenced text block/,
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
  const name = (await search(alpha)).match(/mcp__notes__tools_[a-f0-9]+/)[0];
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
  await assert.rejects(
    openRuntime(new MemoryStore(alpha), model, clock),
    /literal loopback address/,
  );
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
        priority: 'normal',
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
  assert.equal(task.priority, 'normal');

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
  assert.match(first, /first thing they have said to you/);
  assert.match(first, /meeting your person/);
  assert.match(first, /Never argue about identity/);
  assert.match(
    first,
    /A statement establishing what they call you is a standing fact/,
  );
  assert.match(first, /never ask the user to name you/i);
  assert.match(first, /Greet them once, warmly and briefly/);
  assert.match(first, /Help first\. Be warm, direct, and curious/);
  await new Onboarding(ws, clock).settle(
    '1',
    1,
    async () => assert.fail('unexpected extraction'),
    async () => true,
    async () => assert.fail('unexpected model call'),
    () => true,
  );
  const later = read(undefined);
  assert.doesNotMatch(later, /first thing they have said to you/);
  assert.match(later, /Never argue about identity/);
});
