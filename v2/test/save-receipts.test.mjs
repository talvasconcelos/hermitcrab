import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { MemoryStore } from '../dist/memory/store.js';
import { openRuntime } from '../dist/pi/runtime.js';
import { Workspace } from '../dist/workspace.js';
import { fixturePrompt, sse } from './helpers.mjs';

const model = { provider: 'ollama', modelId: 'lfm3:1.7b' };
const clock = () => Date.parse('2026-12-15T12:00:00Z');
let requests = 0;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-receipts-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('./fixture', import.meta.url), root, { recursive: true });
  const ws = new Workspace(root, 'alpha');
  mkdirSync(ws.identityRoot, { recursive: true });
  writeFileSync(join(ws.identityRoot, 'USER.md'), '# Local profile\n');
  writeFileSync(join(ws.identityRoot, 'IDENTITY.md'), 'Name: Helper\n');
  return new MemoryStore(ws);
}

function mockByPrompt(t, handler) {
  let pending;
  return t.mock.method(globalThis, 'fetch', async (_input, init) => {
    const req = JSON.parse(init.body);
    if (pending) {
      const response = pending;
      pending = undefined;
      return response;
    }
    const response = await handler(req);
    if (!response.ok) return response;
    const chunk = JSON.parse(
      (await response.clone().text()).split('\n')[0].slice(6),
    );
    const calls = chunk.choices?.[0]?.delta?.tool_calls ?? [];
    const missing = [
      ...new Set(calls.map((call) => call.function.name)),
    ].filter(
      (name) => !req.tools?.some(({ function: tool }) => tool.name === name),
    );
    if (
      missing.length &&
      req.tools?.some(({ function: tool }) => tool.name === 'tool_search')
    ) {
      pending = response;
      return sse(
        {
          tool: 'tool_search',
          args: { query: missing.join(' '), limit: missing.length },
        },
        'tool_calls',
      );
    }
    return response;
  });
}

async function turn(store, prompt) {
  const runtime = await openRuntime(store, model, clock);
  try {
    return await runtime.turn({
      request: `receipts-${++requests}`,
      prompt,
    });
  } finally {
    await runtime.close();
  }
}

test('accepts unsupported save claims with no notice and receipts refused writes', async (t) => {
  const store = fixture(t);
  const baseline = store.list('facts').length;
  const replies = new Map([
    [
      'Please remember that I prefer tea with breakfast.',
      () => sse('I’ve saved that preference for you.'),
    ],
    [
      '> I prefer tea with breakfast.',
      (request) => {
        const last = request.messages.at(-1);
        if (last.role === 'user')
          return sse(
            { tool: 'remember', args: { sentence: 'Totally unrelated.' } },
            'tool_calls',
          );
        assert.match(last.content, /quoted or fenced material/);
        return sse('I’ve saved that.');
      },
    ],
  ]);
  mockByPrompt(t, (request) => {
    const reply = replies.get(fixturePrompt(request.messages));
    assert.ok(reply);
    return reply(request);
  });
  const unsupported = await turn(
    store,
    'Please remember that I prefer tea with breakfast.',
  );
  assert.equal(unsupported.status, 'done');
  assert.equal(unsupported.warning, undefined);
  assert.equal(unsupported.receipt, undefined);
  const refused = await turn(store, '> I prefer tea with breakfast.');
  assert.equal(refused.status, 'done');
  assert.equal(refused.warning, undefined);
  assert.equal(refused.receipt, 'Not saved.');
  assert.equal(store.list('facts').length, baseline);
});

test('suppresses summary and negated save wording without a write', async (t) => {
  const store = fixture(t);
  const baseline = store.list('facts').length;
  const replies = new Map([
    [
      'summary-en',
      "Here's what I have saved:\n\n- **Favourite studio plant:** a blue star fern\n- **Tide review:** 11 January 2027",
    ],
    [
      'summary-en-2',
      'Everything saved today:\n- Name: Nora\n- Task: Prepare Tide review deck',
    ],
    [
      'summary-preferences',
      'Here are the preferences I saved:\n- Tea: Earl Grey\n- Quiet reading',
    ],
    [
      'summary-reminders',
      'These are the reminders I stored:\n- Call Marta tomorrow',
    ],
    [
      'summary-pt',
      'Aqui está o que já salvei:\n- Nome: Nora\n- Tarefa: Preparar apresentação',
    ],
    ['neg-en', "I haven't saved that preference yet."],
    [
      'neg-not',
      'Not saved — the preference applies only to this conversation.',
    ],
    ['neg-couldnt', "I couldn't save that preference."],
    ['neg-nothing', 'Nothing was saved. I did not store your update.'],
    ['neg-pt', 'Não salvei essa preferência.'],
    ['neg-multi', "I haven't saved the update and I haven't stored it."],
    [
      'summary-and-negation',
      "Here's what I have saved:\n- Name: Nora\n\nI haven't saved the new deadline.",
    ],
  ]);
  mockByPrompt(t, (request) =>
    sse(replies.get(fixturePrompt(request.messages))),
  );
  for (const prompt of replies.keys()) {
    const result = await turn(store, prompt);
    assert.equal(result.status, 'done');
    assert.equal(result.warning, undefined, prompt);
  }
  assert.equal(store.list('facts').length, baseline);
});

test('accepts mixed unsupported save wording without prose warnings', async (t) => {
  const store = fixture(t);
  const baseline = store.list('facts').length;
  const replies = new Map([
    [
      'mixed-summary-claim',
      "Here's what I have saved:\n- Name: Nora\n\nI've saved the new deadline for Friday.",
    ],
    [
      'mixed-summary-same-line',
      "Here's what I have saved: I've saved the new budget.",
    ],
    [
      'mixed-neg-claim',
      "I haven't saved the contact role, but I've saved the review date.",
    ],
    [
      'mixed-claim-neg',
      "I've saved the review date, but I haven't saved the contact role.",
    ],
    ['mixed-and', "I haven't saved the update and I've stored the old note."],
    ['mixed-pt', 'Não salvei o papel, mas salvei a data.'],
  ]);
  mockByPrompt(t, (request) =>
    sse(replies.get(fixturePrompt(request.messages))),
  );
  for (const prompt of replies.keys()) {
    const result = await turn(store, prompt);
    assert.equal(result.status, 'done');
    assert.equal(result.warning, undefined, prompt);
    assert.equal(result.receipt, undefined, prompt);
  }
  assert.equal(store.list('facts').length, baseline);
});

test('verifies successful writes and honest denied writes with receipts', async (t) => {
  const store = fixture(t);
  const baseline = store.list('facts').length;
  const rememberPrompt = 'I prefer tea with breakfast.';
  const savePrompt = 'Remember that I prefer coffee in the afternoon.';
  const deniedPrompt = '> I prefer cocoa at night.';
  let refusal;
  mockByPrompt(t, (request) => {
    const prompt = fixturePrompt(request.messages);
    const last = request.messages.at(-1);
    if (prompt === rememberPrompt)
      return last.role === 'user'
        ? sse(
            { tool: 'remember', args: { sentence: rememberPrompt } },
            'tool_calls',
          )
        : sse('I’ve saved that.');
    if (prompt === savePrompt)
      return last.role === 'user'
        ? sse(
            {
              tool: 'memory_save',
              args: {
                category: 'facts',
                title: 'Coffee preference',
                body: 'I prefer coffee in the afternoon.',
              },
            },
            'tool_calls',
          )
        : sse('I’ve stored that preference.');
    if (prompt === deniedPrompt) {
      if (last.role === 'user')
        return sse(
          { tool: 'remember', args: { sentence: 'Totally unrelated.' } },
          'tool_calls',
        );
      refusal = last.content;
      return sse("I couldn't save that preference.");
    }
    assert.fail(`unexpected prompt ${prompt}`);
  });
  const first = await turn(store, rememberPrompt);
  assert.equal(first.status, 'done');
  assert.equal(first.warning, undefined);
  assert.equal(first.receipt, 'Saved.');
  assert.equal(store.list('facts').length, baseline + 1);
  assert.ok(
    store
      .list('facts')
      .some((row) => store.show(row.id).body.includes(rememberPrompt)),
  );
  const second = await turn(store, savePrompt);
  assert.equal(second.status, 'done');
  assert.equal(second.warning, undefined);
  assert.equal(second.receipt, 'Saved.');
  assert.equal(store.list('facts').length, baseline + 2);
  assert.ok(
    store
      .list('facts')
      .some((row) =>
        store.show(row.id).body.includes('coffee in the afternoon'),
      ),
  );
  const third = await turn(store, deniedPrompt);
  assert.equal(third.status, 'done');
  assert.equal(third.warning, undefined);
  assert.equal(third.receipt, 'Not saved.');
  assert.match(refusal ?? '', /quoted or fenced material/);
  assert.equal(store.list('facts').length, baseline + 2);
  assert.ok(!store.recall('cocoa').length);
});

test('Pi steers after repeated invalid retention calls instead of stopping silently', async (t) => {
  const store = fixture(t);
  const baseline = store.list('facts');
  let requests = 0;
  let steerSeen = '';
  mockByPrompt(t, (request) => {
    if (++requests <= 2)
      return sse(
        {
          tool: 'remember',
          args: {},
        },
        'tool_calls',
      );
    steerSeen = JSON.stringify(request.messages);
    return sse('I could not save that. Tell me what to try instead.');
  });
  const result = await turn(store, 'Prefiro chá.');
  assert.equal(requests, 3);
  assert.match(steerSeen, /The same tool call already failed/);
  assert.equal(result.status, 'done');
  assert.match(result.answer[0].content[0].text, /could not save/);
  assert.equal(result.receipt, 'Not saved.');
  assert.deepEqual(store.list('facts'), baseline);
});

test('Pi stops repeated invalid retention calls after the steer is ignored', async (t) => {
  const store = fixture(t);
  const baseline = store.list('facts');
  let requests = 0;
  mockByPrompt(t, () => {
    requests++;
    return sse(
      {
        tool: 'remember',
        args: {},
      },
      'tool_calls',
    );
  });
  const result = await turn(store, 'Prefiro chá.');
  assert.equal(requests, 3);
  assert.equal(result.status, 'done');
  assert.equal(result.receipt, 'Not saved.');
  assert.deepEqual(store.list('facts'), baseline);
});

test('Pi allows a changed successful write to complete after steering', async (t) => {
  const store = fixture(t);
  const baseline = store.list('facts').length;
  let requests = 0;
  const replies = [
    () => sse({ tool: 'remember', args: {} }, 'tool_calls'),
    () => sse({ tool: 'remember', args: {} }, 'tool_calls'),
    () =>
      sse(
        { tool: 'remember', args: { sentence: 'Prefiro chá.' } },
        'tool_calls',
      ),
    () => sse('Salvei que você prefere chá.'),
  ];
  mockByPrompt(t, () => {
    const reply = replies[requests++];
    assert.ok(reply, `unexpected request ${requests}`);
    return reply();
  });
  const result = await turn(store, 'Prefiro chá.');
  assert.equal(requests, 4);
  assert.equal(result.status, 'done');
  assert.equal(result.receipt, 'Saved.');
  assert.match(result.answer[0].content[0].text, /Salvei que você prefere chá/);
  const reopened = new MemoryStore(new Workspace(store.ws.root, 'alpha'));
  const facts = reopened.list('facts');
  assert.equal(facts.length, baseline + 1);
  assert.ok(
    facts.some(({ id }) => reopened.show(id).body.includes('Prefiro chá.')),
  );
});

test('profile creation returns a status and does not taint the next save', async (t) => {
  const store = fixture(t);
  const prompt = 'I share a flat with Jo and work Tuesday through Saturday.';
  const calls = [
    {
      tool: 'profile_manage',
      args: { action: 'create', field: 'Personal fact', value: prompt },
    },
    {
      tool: 'memory_save',
      args: {
        category: 'facts',
        title: 'Work schedule',
        body: 'I work Tuesday through Saturday.',
      },
    },
  ];
  mockByPrompt(t, () =>
    calls.length ? sse(calls.shift(), 'tool_calls') : sse('Checked.'),
  );
  await turn(store, prompt);
  assert.ok(
    store
      .list('facts')
      .some(
        ({ id }) =>
          store.show(id).body.trim() === 'I work Tuesday through Saturday.',
      ),
  );
});
