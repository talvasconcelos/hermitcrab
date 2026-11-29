import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import {
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import {
  Harness,
  createRegistry,
  defineDocFamily,
} from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import {
  finalizeEvent,
  generateSecretKey,
  getEventHash,
  getPublicKey,
  verifyEvent,
} from 'nostr-tools';
import { SimplePool, useWebSocketImplementation } from 'nostr-tools/pool';
import { unwrapEvent, wrapEvent } from 'nostr-tools/nip17';
import { createRumor, createSeal, createWrap } from 'nostr-tools/nip59';
import { decrypt, encrypt, getConversationKey } from 'nostr-tools/nip44';
import { channelReceipts, gatewayConfig, runGateway } from '../dist/channel.js';
import { nostr, nostrKey, telegram } from '../dist/channel-transport.js';
import { lockWorkspace, Refusal, sha, Workspace } from '../dist/workspace.js';
import { MemoryStore } from '../dist/memory/store.js';
import { scriptedRef } from '../dist/pi/scripted.js';
import { openRuntime, prefixFor } from '../dist/pi/runtime.js';
import { scopeOf } from '../dist/pi/sessions.js';
import {
  Reminders,
  reminderReceipts,
  tickReminders,
} from '../dist/reminders.js';

const binding = {
  channel: 'telegram',
  account: '900',
  sender: '123',
  chat: '123',
  identity: 'alpha',
};
const event = {
  sender: '123',
  chat: '123',
  message: '7',
  text: 'some text',
  identity: 'beta',
};
function workspace(t, bindings = [binding]) {
  const root = mkdtempSync(join(tmpdir(), 'hc-gateway-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('./fixture', import.meta.url), root, { recursive: true });
  const config = (bindings) =>
    writeFileSync(
      join(root, 'gateway.json'),
      JSON.stringify({ telegram: { botId: '900' }, bindings }),
    );
  config(bindings);
  return { ws: new Workspace(root, 'alpha'), config, root };
}
async function host(
  ws,
  events,
  { write, boundary, ready, clock = Date.now } = {},
) {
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
            assert.throws(() => lockWorkspace(ws.root), /already has a writer/);
            for (const event of events) await io.accept(event);
            await ready?.();
            controller.abort();
          },
          async send(chat, text, authorize) {
            assert.equal(authorize(), true);
            sent.push([chat, text]);
            return write ? write() : 'delivered';
          },
        },
      ],
      clock,
      () => scriptedRef,
      controller.signal,
      boundary,
    );
    return sent;
  } finally {
    lock.close();
  }
}

test('deny unbound, duplicate and non-owner routes; authorized chat is durable and /new starts a different conversation', async (t) => {
  const { ws, config } = workspace(t);
  config([binding, binding]);
  assert.throws(() => gatewayConfig(ws), /ambiguous/);
  config([{ ...binding, identity: 'beta' }]);
  assert.throws(() => gatewayConfig(ws), /non-owner/);
  config([binding]);
  assert.deepEqual(
    await host(ws, [
      { ...event, sender: '321' },
      { ...event, chat: '321' },
    ]),
    [],
  );
  assert.equal(ws.checkDatabase(), undefined);
  assert.ok(!readdirSync(ws.system).includes('pi.sqlite'));
  assert.match(
    readFileSync(join(ws.system, 'audit', 'audit.jsonl'), 'utf8'),
    /channel\.refused/,
  );
  assert.deepEqual(await host(ws, [event, event]), [
    ['123', 'No fixture action requested.'],
  ]);
  const dir = join(ws.state, 'gateway', 'chats');
  const [mapping] = readdirSync(dir);
  const first = readFileSync(join(dir, mapping), 'utf8');
  assert.deepEqual(
    await host(ws, [event, { ...event, message: '8', text: '/new' }]),
    [['123', 'Started a new conversation.']],
  );
  assert.notEqual(readFileSync(join(dir, mapping), 'utf8'), first);
  assert.equal(channelReceipts(ws).length, 2);
  const secretId = '88168678-4824-4f7d-a228-91a8ed103c45';
  writeFileSync(
    join(ws.root, 'identities', 'beta', 'memory', 'facts', 'private.md'),
    `---\nid: ${secretId}\ntitle: Beta private\n---\nBETA_GATEWAY_CANARY\n`,
  );
  const [[destination, response]] = await host(ws, [
    { ...event, message: '9', text: JSON.stringify({ id: secretId }) },
  ]);
  assert.equal(destination, '123');
  assert.match(response, /refused/i);
  assert.doesNotMatch(response, /BETA_GATEWAY_CANARY/);
  assert.doesNotMatch(
    readFileSync(join(ws.system, 'audit', 'audit.jsonl'), 'utf8'),
    /BETA_GATEWAY_CANARY/,
  );
  assert.ok(!readdirSync(ws.system).includes('beta'));
});

test('a cut-off DM answer is delivered as an incomplete reply exactly once', async (t) => {
  const { ws } = workspace(t);
  const partial = 'A fixture answer that ran out of room';
  const cut = {
    ...event,
    message: '11',
    text: JSON.stringify({ cutoff: 'text' }),
  };
  assert.deepEqual(await host(ws, [cut]), [
    [
      '123',
      `${partial}\n\nThis answer is incomplete: the model reached its output limit before finishing.`,
    ],
  ]);
  assert.deepEqual(
    channelReceipts(ws).map(({ status }) => status),
    ['delivered'],
  );
  // The admitted event is answered once; a repeat is not answered again.
  assert.deepEqual(await host(ws, [cut]), []);
  assert.deepEqual(
    channelReceipts(ws).map(({ status }) => status),
    ['delivered'],
  );
  assert.deepEqual(
    await host(ws, [
      {
        ...event,
        message: '12',
        text: JSON.stringify({ cutoff: 'thinking' }),
      },
    ]),
    [
      [
        '123',
        'The model reached its output limit while reasoning and wrote no answer. Ask again with a narrower request.',
      ],
    ],
  );
  // A receipt reports the send, not the quality of the answer it carried.
  const [[, undelivered]] = await host(
    ws,
    [
      {
        ...event,
        message: '13',
        text: JSON.stringify({ cutoff: 'text' }),
      },
    ],
    { write: () => 'failed' },
  );
  assert.equal(
    undelivered,
    `${partial}\n\nThis answer is incomplete: the model reached its output limit before finishing.`,
  );
  assert.deepEqual(
    channelReceipts(ws)
      .map(({ status }) => status)
      .sort(),
    ['delivered', 'delivered', 'failed'],
  );
});

test('missing Pi conversations repair both persisted gateway mappings', async (t) => {
  const { ws } = workspace(t);
  const route = sha(`${scopeOf(ws)}telegram:900:123:123`);
  const family = defineDocFamily({
    scope: 'session',
    family: true,
    kind: 'hermitcrab.channel-conversation',
    version: 1,
    initial: () => ({ conversation: 0 }),
    checkpointWhen: () => true,
  });
  const lock = lockWorkspace(ws.root);
  try {
    const storage = await openNodeSqliteStorage(ws.database, {
      prefix: prefixFor(ws.identity),
    });
    const harness = await Harness.open(
      storage,
      { models: createModels(), registry: createRegistry() },
      ctx,
    );
    try {
      assert.equal(await harness.conversation(123456, ctx), undefined);
      await harness.commit(async (tx) => {
        (await tx.doc(family, route, null)).conversation = 123456;
      }, ctx);
    } finally {
      await harness.close(ctx);
    }
  } finally {
    lock.close();
  }
  assert.deepEqual(await host(ws, [event]), [
    ['123', 'No fixture action requested.'],
  ]);
  const mapping = join(ws.state, 'gateway', 'chats', route + '.json');
  const original = JSON.parse(readFileSync(mapping));
  assert.notEqual(original, scopeOf(ws) + '123456');

  const reset = { ...event, message: '8', text: '/new' };
  assert.deepEqual(await host(ws, [reset]), [
    ['123', 'Started a new conversation.'],
  ]);
  writeFileSync(mapping, JSON.stringify(scopeOf(ws) + '123456'));
  assert.deepEqual(await host(ws, [{ ...event, message: '9' }]), [
    ['123', 'No fixture action requested.'],
  ]);
  const repaired = JSON.parse(readFileSync(mapping));
  assert.notEqual(repaired, original);
  assert.notEqual(repaired, scopeOf(ws) + '123456');
  assert.deepEqual(await host(ws, [{ ...event, message: '10' }]), [
    ['123', 'No fixture action requested.'],
  ]);
  assert.equal(JSON.parse(readFileSync(mapping)), repaired);
});

test('gateway replaces an uncheckpointed chat mapping for an obsolete model', async (t) => {
  const { ws } = workspace(t);
  const route = sha(`${scopeOf(ws)}telegram:900:123:123`);
  const lock = lockWorkspace(ws.root);
  let obsolete;
  try {
    const runtime = await openRuntime(
      new MemoryStore(ws),
      { provider: 'ollama', modelId: 'lfm3:1.7b' },
      Date.now,
      undefined,
      { authorize() {}, destination: route },
    );
    try {
      obsolete = await runtime.newSession(route);
    } finally {
      await runtime.close();
    }
  } finally {
    lock.close();
  }
  assert.deepEqual(await host(ws, [event]), [
    ['123', 'No fixture action requested.'],
  ]);
  const path = join(ws.state, 'gateway', 'chats', route + '.json');
  assert.notEqual(JSON.parse(readFileSync(path)), obsolete.ref);
});

test('gateway model requests give relevant help without inference or a session mutation', async (t) => {
  const { ws } = workspace(t);
  for (const [index, text] of ['/model', '/model local-small'].entries()) {
    const sent = await host(ws, [
      { ...event, message: String(80 + index), text },
    ]);
    assert.equal(sent.length, 1);
    assert.match(sent[0][1], /local terminal.*\/model MODEL_NAME/);
    assert.match(sent[0][1], /hc model list/);
    assert.match(sent[0][1], /not changed/);
  }
  assert.deepEqual(
    await host(ws, [{ ...event, sender: '321', text: '/model' }]),
    [],
  );
  assert.deepEqual(readdirSync(join(ws.state, 'gateway', 'chats')), []);
});

test('Nostr counts unique normalized relay URLs and keeps strict binding validation', (t) => {
  const { ws } = workspace(t);
  const account = 'a'.repeat(64);
  const sender = 'b'.repeat(64);
  const dm = {
    channel: 'nostr',
    account,
    sender,
    chat: sender,
    identity: ws.identity,
  };
  const relays = Array.from(
    { length: 8 },
    (_, i) => `wss://relay-${i}.invalid`,
  );
  const setConfig = (urls, row = dm) =>
    writeFileSync(
      join(ws.root, 'gateway.json'),
      JSON.stringify({
        nostr: { pubkey: account, relays: urls },
        bindings: [row],
      }),
    );
  setConfig([...relays, ...relays.map((relay) => relay + '/')]);
  assert.deepEqual(
    gatewayConfig(ws).nostr.relays,
    relays.map((relay) => relay + '/'),
  );
  setConfig([...relays, 'wss://ninth.invalid']);
  assert.throws(() => gatewayConfig(ws), /invalid Nostr gateway config/);
  setConfig([], dm);
  assert.throws(() => gatewayConfig(ws), /invalid Nostr gateway config/);
  setConfig(relays, { ...dm, account: sender });
  assert.throws(
    () => gatewayConfig(ws),
    /invalid or non-owner gateway binding/,
  );
});

test('restart resumes an admitted Pi request, but never retries a queued or ambiguous send', async (t) => {
  const { ws } = workspace(t);
  const interrupt = (stopAt) => (phase) => {
    if (phase === stopAt) throw Error('interrupted');
  };
  await assert.rejects(
    host(ws, [event], { boundary: interrupt('admitted') }),
    /interrupted/,
  );
  assert.equal(channelReceipts(ws).length, 0);
  assert.deepEqual(await host(ws, [event]), [
    ['123', 'No fixture action requested.'],
  ]);
  const next = { ...event, message: '8' };
  await assert.rejects(
    host(ws, [next], { boundary: interrupt('queued') }),
    /interrupted/,
  );
  assert.deepEqual(await host(ws, [next]), []);
  const third = { ...event, message: '9' };
  assert.equal(
    (
      await host(ws, [third], {
        write() {
          throw Error('network result unknown');
        },
      })
    ).length,
    1,
  );
  assert.deepEqual(await host(ws, [event, next, third]), []);
  assert.deepEqual(
    channelReceipts(ws)
      .map((r) => r.status)
      .sort(),
    ['delivered', 'uncertain', 'uncertain'],
  );
});

test('serialized inbox recovery and a refused admitted turn do not strand later input', async (t) => {
  const { ws } = workspace(t);
  await assert.rejects(
    host(ws, [{ ...event, text: '\0'.repeat(16000) }], {
      boundary(phase) {
        if (phase === 'pinned') throw Error('interrupted before admission');
      },
    }),
    /interrupted before admission/,
  );
  let refused = false;
  assert.deepEqual(
    await host(ws, [{ ...event, message: '8' }], {
      boundary(phase) {
        if (phase === 'admitted' && !refused) {
          refused = true;
          throw new Refusal('fixture input refused');
        }
      },
    }),
    [['123', 'No fixture action requested.']],
  );
  const receipts = channelReceipts(ws);
  assert.equal(receipts.find((r) => r.event.endsWith(':7')).status, 'failed');
  assert.equal(
    receipts.find((r) => r.event.endsWith(':8')).status,
    'delivered',
  );
  assert.deepEqual(await host(ws, [event]), []);
});

test('a revoked interrupted route is cancelled without blocking another authorized chat', async (t) => {
  const { ws, config } = workspace(t);
  await assert.rejects(
    host(ws, [event], {
      boundary(phase) {
        if (phase === 'admitted') throw Error('interrupted');
      },
    }),
    /interrupted/,
  );
  const other = { ...binding, sender: '789', chat: '789' };
  config([other]);
  assert.deepEqual(await host(ws, [{ ...event, sender: '789', chat: '789' }]), [
    ['789', 'No fixture action requested.'],
  ]);
  assert.deepEqual(
    channelReceipts(ws)
      .map((r) => r.status)
      .sort(),
    ['delivered', 'failed'],
  );
});

test('destination removal after claim prevents outbound delivery; due reminder uses its pinned chat after downtime', async (t) => {
  const { ws, config } = workspace(t);
  const revoked = { ...binding, sender: '789', chat: '789' };
  assert.deepEqual(
    await host(ws, [event], {
      boundary(phase) {
        if (phase === 'queued') config([revoked]);
      },
    }),
    [],
  );
  const receipt = channelReceipts(ws)[0];
  assert.equal(receipt.status, 'failed');
  config([binding]);
  const now = Date.now();
  const [[replyTo, reply]] = await host(
    ws,
    [
      {
        ...event,
        message: '12',
        text: JSON.stringify({
          call: {
            name: 'reminder_create',
            arguments: {
              kind: 'at',
              at: new Date(now + 5000).toISOString(),
              title: 'Buy salt',
              body: 'Sea salt',
            },
          },
        }),
      },
    ],
    { clock: () => now },
  );
  assert.equal(replyTo, '123');
  assert.equal(JSON.parse(reply).status, 'active');
  const sent = await host(ws, [], {
    clock: () => now + 6000,
    ready: async () => {
      const until = Date.now() + 2000;
      while (
        !reminderReceipts(ws).some((r) => r.status === 'delivered') &&
        Date.now() < until
      )
        await new Promise((resolve) => setTimeout(resolve, 10));
    },
  });
  assert.deepEqual(sent, [['123', 'Reminder: Buy salt\nSea salt']]);
  assert.equal(reminderReceipts(ws)[0].status, 'delivered');
  assert.equal(reminderReceipts(ws)[0].body, undefined);
});

test('local ticks skip channel reminders, and remote delivery failures are settled and audited', async (t) => {
  const { ws } = workspace(t);
  const lock = lockWorkspace(ws.root);
  let now = Date.now();
  const reminders = new Reminders(ws, () => now);
  try {
    const base = {
      kind: 'at',
      at: new Date(now + 5000).toISOString(),
      title: 'Fixture',
      body: 'Reminder',
    };
    const route = sha('fixture route');
    const refused = reminders.create({
      ...base,
      source: 'one',
      destination: route,
    });
    const unknown = reminders.create({
      ...base,
      source: 'two',
      destination: route,
    });
    const local = reminders.create({ ...base, source: 'local' });
    assert.throws(
      () => reminders.create({ ...base, source: 'bad', destination: '' }),
      /invalid reminder destination/,
    );
    // Arm the Pi timers as serve would before handing the workspace back to tick.
    await tickReminders(reminders, undefined, async () =>
      assert.fail('not due yet'),
    );
    now += 6000;
    const tick = await tickReminders(reminders);
    assert.deepEqual(
      tick.channel_reminders.sort(),
      [refused.id, unknown.id].sort(),
    );
    assert.match(tick.channel_hint, /serve/);
    assert.deepEqual(
      reminderReceipts(ws).map((row) => row.id),
      [local.id],
    );
    const phases = [];
    let sends = 0;
    await tickReminders(
      reminders,
      (phase) => phases.push(phase),
      async () => {
        if (++sends === 1) return 'failed';
        throw Error('network interrupted');
      },
    );
    assert.equal(sends, 2);
    assert.ok(!phases.includes('delivered'));
    assert.deepEqual(
      reminderReceipts(ws)
        .map((r) => r.status)
        .sort(),
      ['delivered', 'failed', 'uncertain'],
    );
    const audit = readFileSync(join(ws.system, 'audit', 'audit.jsonl'), 'utf8');
    assert.match(audit, /reminder\.failed/);
    assert.match(audit, /reminder\.uncertain/);
  } finally {
    lock.close();
  }
});

test(
  'serve cancels startup and sends, can force exit, and never resends after SIGKILL',
  { timeout: 15000 },
  async (t) => {
    const { root, ws } = workspace(t);
    const workspaceConfig = join(root, 'workspace.json');
    const config = JSON.parse(readFileSync(workspaceConfig));
    config.identities.alpha.model = scriptedRef;
    writeFileSync(workspaceConfig, JSON.stringify(config));
    // Both processes execute the actual CLI. Only the HTTPS transport is recorded.
    const fakeTransport = `
    const waitForAbort = (signal) => new Promise((_, reject) => {
      const keepAlive = setInterval(() => {}, 500);
      signal.addEventListener('abort', () => {
        clearInterval(keepAlive);
        reject(signal.reason);
      }, {once:true});
    });
    globalThis.fetch = async (url, init) => {
      if (url.endsWith('/getMe')) {
        if (process.env.FIXTURE_MODE === 'startup') {
          console.log('startup-started');
          await waitForAbort(init.signal);
        }
        return Response.json({ok:true,result:{id:900,is_bot:true}});
      }
      if (url.endsWith('/getUpdates')) {
        const {offset} = JSON.parse(init.body);
        if (offset === 2) {
          console.log('offset-committed');
          await new Promise((resolve) => setTimeout(resolve, 30));
          return Response.json({ok:true,result:[]});
        }
        const message_id = {hang:8, abort:9}[process.env.FIXTURE_MODE] ?? 7;
        return Response.json({ok:true,result:[{update_id:1,message:{message_id,text:'chat',from:{id:123,is_bot:false},chat:{id:123,type:'private'}}}]});
      }
      if (url.endsWith('/sendMessage')) {
        console.log('send-started');
        if (process.env.FIXTURE_MODE === 'hang') await new Promise(() => setInterval(() => {}, 500));
        await waitForAbort(init.signal);
      }
      throw Error('unexpected request');
    };`;
    async function start(mode = '') {
      const child = spawn(
        process.execPath,
        [
          '--disable-warning=ExperimentalWarning',
          '--import',
          'data:text/javascript,' + encodeURIComponent(fakeTransport),
          fileURLToPath(new URL('../dist/cli.js', import.meta.url)),
          '--workspace',
          root,
          '--identity',
          'alpha',
          'serve',
        ],
        {
          env: {
            PATH: process.env.PATH,
            HERMITCRAB_TELEGRAM_TOKEN: '900:' + 'x'.repeat(32),
            FIXTURE_MODE: mode,
          },
        },
      );
      t.after(() => child.kill('SIGKILL'));
      const exited = once(child, 'exit');
      let output = '';
      let errors = '';
      child.stdout.on('data', (data) => (output += data.toString()));
      child.stderr.on('data', (data) => (errors += data.toString()));
      const wait = async (marker) => {
        const until = Date.now() + 7000;
        while (
          !(output + errors).includes(marker) &&
          child.exitCode === null &&
          Date.now() < until
        )
          await new Promise((resolve) => setTimeout(resolve, 20));
        assert.ok((output + errors).includes(marker), errors || output);
      };
      return { child, exited, wait, output: () => output };
    }
    const starting = await start('startup');
    await starting.wait('startup-started');
    starting.child.kill('SIGTERM');
    assert.deepEqual(await starting.exited, [0, null]);
    assert.ok(!readdirSync(ws.system).includes('audit'));
    const forced = await start('hang');
    await forced.wait('send-started');
    forced.child.kill('SIGTERM');
    await forced.wait('gateway stopping');
    forced.child.kill('SIGINT');
    assert.deepEqual(await forced.exited, [1, null]);
    const cancelled = await start('abort');
    await cancelled.wait('send-started');
    cancelled.child.kill('SIGTERM');
    assert.deepEqual(await cancelled.exited, [0, null]);
    const a = await start();
    await a.wait('send-started');
    assert.throws(() => lockWorkspace(root), /already has a writer/);
    a.child.kill('SIGKILL');
    assert.deepEqual(await a.exited, [null, 'SIGKILL']);
    const b = await start();
    await b.wait('offset-committed');
    assert.ok(!b.output().includes('send-started'));
    b.child.kill('SIGTERM');
    assert.deepEqual(await b.exited, [0, null]);
    assert.deepEqual(
      channelReceipts(ws).map((row) => row.status),
      ['uncertain', 'uncertain', 'uncertain'],
    );
  },
);

test('Telegram validates its bot, sorts and deduplicates update IDs, and splits plain-text replies', async () => {
  const controller = new AbortController();
  const update = (id, message_id, type = 'private') => ({
    update_id: id,
    message: {
      message_id,
      from: { id: 123, is_bot: false },
      chat: { id: 123, type },
      text: 'hello',
    },
  });
  const sent = [];
  const pending = new AbortController();
  const offsets = [];
  const accepted = [];
  const telegramAPI = await telegram(
    { botId: '900', replyToMessage: true },
    '900:' + 'x'.repeat(32),
    new AbortController().signal,
    async (url, opts) => {
      assert.equal(new URL(url).hostname, 'api.telegram.org');
      assert.equal(opts.redirect, 'error');
      const body = JSON.parse(opts.body);
      let result;
      if (url.endsWith('/getMe')) result = { id: 900, is_bot: true };
      else if (url.endsWith('/getUpdates')) {
        assert.ok(body.offset === 5 || body.offset === 10);
        result =
          body.offset === 5
            ? [
                update(7, 2),
                update(4, 10),
                update(6, 1),
                update(6, 1),
                update(9, 9, 'group'),
              ]
            : [];
        if (!result.length) controller.abort();
      } else {
        sent.push(body);
        if (body.text === 'stop') {
          await new Promise((_, reject) => {
            opts.signal.addEventListener('abort', reject, { once: true });
            pending.abort();
          });
        }
        result = { message_id: sent.length, chat: { id: 123 } };
      }
      return Response.json({ ok: true, result });
    },
  );
  await telegramAPI.listen(
    {
      cursor: () => 5,
      advance: (id) => offsets.push(id),
      accept: async (event) => accepted.push(event.message),
      warn: assert.fail,
    },
    controller.signal,
  );
  assert.deepEqual(accepted, ['1', '2']);
  assert.deepEqual(offsets, [7, 8, 10]);
  const text = 'a'.repeat(3999) + '🚀' + 'a'.repeat(200);
  assert.equal(
    await telegramAPI.send('123', text, () => true, '2'),
    'delivered',
  );
  assert.ok(
    sent.every(
      (m) =>
        m.text.length <= 4000 &&
        !m.parse_mode &&
        m.reply_parameters.message_id === 2,
    ),
  );
  assert.equal(sent.map((m) => m.text).join(''), text);
  assert.equal(await telegramAPI.send('123', 'blocked', () => false), 'failed');
  assert.equal(sent.length, 2);
  assert.equal(
    await telegramAPI.send(
      '123',
      'stop',
      () => true,
      undefined,
      pending.signal,
    ),
    'uncertain',
  );
  assert.equal(
    await telegramAPI.send(
      '123',
      'blocked on shutdown',
      () => true,
      undefined,
      pending.signal,
    ),
    'failed',
  );
  assert.equal(sent.length, 3);
});

test('Telegram typing refreshes only while authorized and stops on abort without affecting delivery', async () => {
  const controller = new AbortController();
  let allowed = true;
  const actions = [];
  const adapter = await telegram(
    { botId: '900' },
    '900:' + 'x'.repeat(32),
    controller.signal,
    async (url, init) => {
      const body = JSON.parse(init.body);
      if (url.endsWith('/getMe'))
        return Response.json({ ok: true, result: { id: 900, is_bot: true } });
      assert.ok(url.endsWith('/sendChatAction'));
      actions.push(body);
      if (actions.length === 2) allowed = false;
      return Response.json({ ok: true, result: true });
    },
  );
  // An unbound route must never produce visible activity.
  await adapter.typing('321', () => false, controller.signal);
  assert.equal(actions.length, 0);
  const working = adapter.typing('123', () => allowed, controller.signal);
  while (actions.length < 2)
    await new Promise((resolve) => setTimeout(resolve, 20));
  controller.abort();
  await working;
  assert.deepEqual(actions, [
    { chat_id: '123', action: 'typing' },
    { chat_id: '123', action: 'typing' },
  ]);
  await adapter.typing('123', () => true, controller.signal);
  assert.equal(actions.length, 2);
  const revoked = new AbortController();
  await adapter.typing('123', () => allowed, revoked.signal);
  assert.equal(actions.length, 2);
  const failed = new AbortController();
  const unavailable = await telegram(
    { botId: '900' },
    '900:' + 'x'.repeat(32),
    new AbortController().signal,
    async (url) => {
      if (url.endsWith('/getMe'))
        return Response.json({ ok: true, result: { id: 900, is_bot: true } });
      failed.abort();
      throw new Error('synthetic network failure');
    },
  );
  await unavailable.typing('123', () => true, failed.signal);
});

test('Nostr working status is encrypted ephemeral kind 21059, authorized and never a durable DM', async () => {
  const key = generateSecretKey();
  const userKey = generateSecretKey();
  const sender = getPublicKey(userKey);
  const account = getPublicKey(key);
  const relay = 'wss://fixture.invalid/';
  const stop = new AbortController();
  const published = [];
  const adapter = nostr({ pubkey: account, relays: [relay] }, key, {
    async querySync(urls, filter) {
      assert.deepEqual(urls, [relay]);
      assert.deepEqual(filter, { kinds: [10050], authors: [sender], limit: 1 });
      return [];
    },
    publish(urls, event) {
      assert.deepEqual(urls, [relay]);
      published.push(event);
      stop.abort();
      return [Promise.resolve()];
    },
    destroy() {},
  });
  try {
    await adapter.typing(sender, () => false, stop.signal);
    assert.equal(published.length, 0);
    await adapter.typing(sender, () => true, stop.signal);
    assert.equal(published.length, 1);
    const [wrap] = published;
    assert.equal(wrap.kind, 21059);
    assert.ok(verifyEvent(wrap));
    assert.notEqual(wrap.pubkey, account);
    assert.deepEqual(wrap.tags, [['p', sender]]);
    assert.ok(!wrap.content.includes('Working'));
    const seal = JSON.parse(
      decrypt(wrap.content, getConversationKey(userKey, wrap.pubkey)),
    );
    assert.equal(seal.kind, 13);
    assert.equal(seal.pubkey, account);
    assert.ok(verifyEvent(seal));
    const rumor = JSON.parse(
      decrypt(seal.content, getConversationKey(userKey, account)),
    );
    assert.equal(rumor.id, getEventHash(rumor));
    assert.equal(rumor.content, 'Working...');
    assert.equal(rumor.pubkey, account);
    assert.equal(rumor.kind, 14);
    assert.deepEqual(rumor.tags, [
      ['p', sender],
      ['expiration', String(rumor.created_at + 10)],
    ]);
    await adapter.typing(sender, () => true, stop.signal);
    assert.equal(published.length, 1);
  } finally {
    adapter.close();
    userKey.fill(0);
  }
});

test('NIP-17 admits randomized wraps using the verified rumor ID and never connects to unlisted relays', async (t) => {
  const { ws } = workspace(t);
  const key = generateSecretKey();
  const alice = generateSecretKey();
  const account = getPublicKey(key);
  const sender = getPublicKey(alice);
  const relay = 'wss://allowlisted.invalid/';
  const recipients = [['p', account]];
  const now = Math.floor(Date.now() / 1000);
  const rumor = (created_at, content) =>
    createRumor({ kind: 14, tags: recipients, content, created_at }, alice);
  const wrap = (r, created_at = now - 170000) => {
    const ephemeral = generateSecretKey();
    const seal = createSeal(r, alice, account);
    return finalizeEvent(
      {
        kind: 1059,
        tags: recipients,
        created_at,
        content: encrypt(
          JSON.stringify(seal),
          getConversationKey(ephemeral, account),
        ),
      },
      ephemeral,
    );
  };
  const message = rumor(now - 20, 'synthetic');
  const validWrap = wrap(message);
  assert.equal(unwrapEvent(validWrap, key).id, message.id);
  const rewrapped = createWrap(createSeal(message, alice, account), account);
  const stale = createWrap(
    createSeal(rumor(now - 1000, 'stale'), alice, account),
    account,
  );
  const second = rumor(now - 19, 'next');
  assert.notEqual(validWrap.id, rewrapped.id);
  const olderWrap = wrap(second, now - 171000);
  const noise = Array.from({ length: 500 }, (_, i) => ({
    ...validWrap,
    id: sha('invalid wrap ' + i),
    content: '',
    sig: 'invalid',
  }));
  const inbox = [...noise, validWrap, olderWrap, rewrapped, stale].sort(
    (a, b) => b.created_at - a.created_at,
  );
  const filters = [];
  const controller = new AbortController();
  const published = [];
  const threaded = [];
  const relayList = (key, value) =>
    finalizeEvent(
      { kind: 10050, content: '', tags: [['relay', value]], created_at: now },
      key,
    );
  const adapter = nostr({ pubkey: account, relays: [relay] }, key, {
    async ensureRelay(url) {
      assert.equal(url, relay);
      return {
        subscribe([filter], hooks) {
          assert.deepEqual(filter, {
            kinds: [1059],
            '#p': [account],
            limit: 0,
          });
          hooks.oneose();
          return { close() {} };
        },
      };
    },
    async querySync(urls, filter) {
      assert.deepEqual(urls, [relay]);
      if (filter.kinds.includes(10050))
        return filter.authors[0] === account
          ? [relayList(key, relay)]
          : [relayList(alice, 'wss://outside.invalid/')];
      filters.push(filter);
      return inbox
        .filter(
          (row) =>
            row.created_at >= filter.since && row.created_at <= filter.until,
        )
        .slice(0, filter.limit);
    },
    publish(urls, event) {
      assert.deepEqual(urls, [relay]);
      if (event.kind === 21059) return [Promise.resolve('ok')];
      const rumor = unwrapEvent(event, alice);
      published.push(rumor.content);
      threaded.push(rumor.tags.find(([name]) => name === 'e'));
      return [Promise.resolve('ok')];
    },
    destroy() {},
  });
  const seen = [];
  await adapter.listen(
    {
      cursor: () => now - 60,
      advance() {},
      warn: assert.fail,
      accept: async (event) => {
        seen.push(event);
        if (seen.length === 2) controller.abort();
      },
    },
    controller.signal,
  );
  assert.deepEqual(
    seen.map(({ sender, message: id, text }) => [sender, id, text]),
    [
      [sender, message.id, 'synthetic'],
      [sender, second.id, 'next'],
    ],
  );
  assert.equal(filters[0].since, now - 60 - 172800);
  assert.ok(
    filters.some(
      ({ since, until, limit }) =>
        since === validWrap.created_at &&
        until === since &&
        limit === undefined,
    ),
  );
  assert.equal(
    await adapter.send(sender, 'reply', () => true, message.id),
    'delivered',
  );
  assert.deepEqual(published, ['reply']);
  assert.deepEqual(threaded[0], ['e', message.id, '', 'reply']);

  writeFileSync(
    join(ws.root, 'gateway.json'),
    JSON.stringify({
      nostr: { pubkey: account, relays: [relay] },
      bindings: [
        { channel: 'nostr', account, sender, chat: sender, identity: 'alpha' },
      ],
    }),
  );
  for (let attempt = 0; attempt < 2; attempt++) {
    const lock = lockWorkspace(ws.root);
    const stop = new AbortController();
    let inputs = 0;
    try {
      await runGateway(
        new MemoryStore(ws),
        [
          {
            ...adapter,
            listen(io, signal) {
              return adapter.listen(
                {
                  ...io,
                  cursor: () => io.cursor() ?? now - 60,
                  async accept(event) {
                    await io.accept(event);
                    if (++inputs === 2) stop.abort();
                  },
                },
                signal,
              );
            },
          },
        ],
        Date.now,
        () => scriptedRef,
        stop.signal,
      );
    } finally {
      lock.close();
    }
  }
  assert.deepEqual(published, [
    'reply',
    'No fixture action requested.',
    'No fixture action requested.',
  ]);
  assert.deepEqual(
    channelReceipts(ws).map((r) => r.status),
    ['delivered', 'delivered'],
  );
  const secret = join(ws.root, 'secret');
  writeFileSync(secret, Buffer.from(key).toString('hex'), { mode: 0o600 });
  assert.throws(() => nostrKey(ws.root, secret), /outside the workspace/);
  assert.throws(
    () => nostrKey(ws.root, ws.root + '-missing/key'),
    /HERMITCRAB_NOSTR_KEY_FILE/,
  );
  assert.throws(
    () => nostrKey(ws.root, ws.root + '-missing'),
    /HERMITCRAB_NOSTR_KEY_FILE/,
  );
  adapter.close();
});

test(
  'NIP-17 keeps a WebSocket subscription open and catches up only on connect or reconnect',
  { timeout: 10_000 },
  async () => {
    const key = generateSecretKey();
    const sender = generateSecretKey();
    const account = getPublicKey(key);
    const relay = 'wss://fixture.invalid/';
    const start = Math.floor(Date.now() / 1000) - 60;
    const inbox = finalizeEvent(
      { kind: 10050, content: '', tags: [['relay', relay]], created_at: start },
      key,
    );
    const make = (text, offset) =>
      wrapEvent(
        sender,
        { publicKey: account },
        text,
        undefined,
        undefined,
        start + offset,
      );
    const old = make('backlog', 1);
    const live = make('live', 2);
    const missed = make('missed', 3);
    const sockets = [];
    const requirements = [];
    let backfills = 0;
    const signal = new AbortController();
    class RelaySocket {
      constructor(url) {
        requirements.push(url === relay);
        sockets.push(this);
        queueMicrotask(() => this.onopen?.());
      }
      emit(frame) {
        this.onmessage?.({ data: JSON.stringify(frame) });
      }
      send(data) {
        const [type, id, filter] = JSON.parse(data);
        if (type !== 'REQ') return;
        queueMicrotask(() => {
          if (filter.kinds[0] === 10050) this.emit(['EVENT', id, inbox]);
          else if (filter.limit === 0) {
            this.live = id;
            requirements.push(
              !('until' in filter) && filter['#p'][0] === account,
            );
          } else {
            backfills++;
            requirements.push(!!this.live && filter.since === start - 172800);
            for (const wrap of sockets.length === 1 ? [old] : [old, missed])
              this.emit(['EVENT', id, wrap]);
          }
          this.emit(['EOSE', id]);
        });
      }
      close() {
        this.onclose?.({});
      }
    }
    useWebSocketImplementation(RelaySocket);
    const adapter = nostr(
      { pubkey: account, relays: [relay] },
      key,
      new SimplePool({ enablePing: false, enableReconnect: false }),
    );
    const received = [];
    try {
      await adapter.listen(
        {
          cursor: () => start,
          advance() {},
          warn() {},
          async accept({ text }) {
            received.push(text);
            if (text === 'backlog') {
              const socket = sockets[0];
              socket.emit(['EVENT', socket.live, old]);
              socket.emit(['EVENT', socket.live, live]);
            } else if (text === 'live') sockets[0].close();
            else if (text === 'missed') signal.abort();
          },
        },
        signal.signal,
      );
    } finally {
      adapter.close();
      useWebSocketImplementation(globalThis.WebSocket);
    }
    assert.deepEqual(received, ['backlog', 'live', 'missed']);
    assert.equal(sockets.length, 2);
    assert.equal(backfills, 2);
    assert.ok(requirements.every(Boolean));
  },
);
