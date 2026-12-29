import { fixtureArgs } from '../dist-test/fixture-args.js';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  extractHtml,
  fetchPage,
  ingestPage,
  searchWeb,
  unsafeAddress,
  webUrl,
} from '../dist/web.js';
import { Workspace } from '../dist/workspace.js';
import { RecordStore } from '../dist/stores.js';
import { MemoryStore } from '../dist/memory/store.js';
import { openRuntime } from '../dist/pi/runtime.js';
import { sse } from './helpers.mjs';

const source = fileURLToPath(new URL('./fixture', import.meta.url));
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const env = { ...process.env, NODE_OPTIONS: '', OPENROUTER_API_KEY: '' };
delete env.NODE_TEST_CONTEXT;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-web-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(source, root, { recursive: true });
  return root;
}
const run = (root, args) =>
  spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      cli,
      '--workspace',
      root,
      '--identity',
      'alpha',
      ...args,
    ],
    { encoding: 'utf8', timeout: 30_000, env },
  );
const json = (root, args) => {
  const result = run(root, [...args, '--json']);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
};

test('private, loopback and reserved destinations are refused', () => {
  for (const address of [
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fc00::1',
    'fe80::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '64:ff9b::1',
    '2002::1',
    '3fff::1',
    '2001:db8::1',
  ])
    assert.equal(unsafeAddress(address), true, address);
  for (const address of ['1.1.1.1', '93.184.216.34', '2606:2800:220:1::1'])
    assert.equal(unsafeAddress(address), false, address);
});

test('URLs are limited to credential-free http(s)', () => {
  assert.equal(
    webUrl('https://example.com/a?b=1#frag').toString(),
    'https://example.com/a?b=1',
  );
  assert.throws(() => webUrl('file:///etc/passwd'), /only http and https/);
  assert.throws(() => webUrl('https://user:pass@example.com/'), /credentials/);
  assert.throws(() => webUrl('not a url'), /invalid URL/);
  return assert.rejects(
    () => fetchPage('http://127.0.0.1:9/'),
    /private or reserved/,
  );
});

test('HTML extraction keeps readable text and drops active content', () => {
  const page = extractHtml(
    `<html><head><title>Tea &amp; Coffee</title><style>body{}</style></head>
     <body><script>alert('x')</script><nav>menu</nav>
     <h1>Brew</h1><p>Use 90&nbsp;°C &lt;water&gt;.</p><ul><li>Leaf</li><li>Pot</li></ul></body></html>`,
  );
  assert.equal(page.title, 'Tea & Coffee');
  assert.match(page.text, /Brew/);
  assert.match(page.text, /90 °C <water>/);
  assert.match(page.text, /Leaf/);
  assert.doesNotMatch(page.text, /alert|menu|body\{\}/);
  assert.equal(
    extractHtml('<title>&#x110000; &#1114112; &#x1f41a;</title>').title,
    '&#x110000; &#1114112; 🐚',
  );
  const unicode = extractHtml(
    '<p>İstanbul</p><TITLE>Daily summary</TITLE><SCRIPT>hidden</SCRIPT><p>Second paragraph</p>',
  );
  assert.equal(unicode.title, 'Daily summary');
  assert.match(unicode.text, /Second paragraph/u);
  assert.doesNotMatch(unicode.text, /hidden/u);
});

test('search skips malformed result links and rejects failed Brave responses', async (t) => {
  const key = process.env.BRAVE_API_KEY;
  t.after(() => {
    if (key === undefined) delete process.env.BRAVE_API_KEY;
    else process.env.BRAVE_API_KEY = key;
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  process.env.BRAVE_API_KEY = '';
  t.mock.method(dns, 'lookup', async () => [
    { address: '93.184.216.34', family: 4 },
  ]);
  let mode = 'html';
  t.mock.method(https, 'request', (_options, callback) => {
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.end = () => {
      const res = new EventEmitter();
      res.statusCode = mode === 'http-error' ? 503 : 200;
      res.headers = { 'content-type': 'text/html' };
      res.destroy = () => res;
      callback(res);
      if (mode === 'stream-error') {
        assert.ok(res.listenerCount('error'));
        res.emit('error', new Error('synthetic response failure'));
        return;
      }
      const body =
        mode === 'html'
          ? '<a class="result__a" href="/l/?uddg=%EA">Broken</a><a class="result__a" href="https://example.com/ok">Valid</a>'
          : '{"web":{"results":[]}}';
      res.emit('data', Buffer.from(body));
      res.emit('end');
    };
    return req;
  });
  syncBuiltinESMExports();
  assert.deepEqual(await searchWeb('fixture', 5), [
    { title: 'Valid', url: 'https://example.com/ok', snippet: '' },
  ]);
  process.env.BRAVE_API_KEY = 'synthetic-only';
  mode = 'http-error';
  await assert.rejects(searchWeb('fixture', 5), /search request failed/);
  mode = 'stream-error';
  await assert.rejects(searchWeb('fixture', 5), /synthetic response failure/);
});

test('fallback search parses snippets and falls back when DuckDuckGo is challenged', async (t) => {
  const key = process.env.BRAVE_API_KEY;
  t.after(() => {
    if (key === undefined) delete process.env.BRAVE_API_KEY;
    else process.env.BRAVE_API_KEY = key;
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  process.env.BRAVE_API_KEY = '';
  t.mock.method(dns, 'lookup', async () => [
    { address: '93.184.216.34', family: 4 },
  ]);
  let mode = 'html';
  const hosts = [];
  t.mock.method(https, 'request', (options, callback) => {
    hosts.push(options.hostname);
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.end = () => {
      const res = new EventEmitter();
      res.statusCode = mode === 'challenge' ? 202 : 200;
      res.headers = { 'content-type': 'text/html' };
      res.destroy = () => res;
      callback(res);
      if (options.hostname === 'html.duckduckgo.com' && mode === 'html') {
        res.emit(
          'data',
          Buffer.from(
            '<a class="result__a" href="https://example.com/a">First <b>Title</b></a>' +
              '<a class="result__snippet" href="https://example.com/a">Snippet <b>one</b> &amp; more.</a>',
          ),
        );
      } else if (options.hostname === 'html.duckduckgo.com') {
        res.emit('data', Buffer.from('<html>anomaly challenge</html>'));
      } else if (options.hostname === 'www.bing.com') {
        res.headers = { 'content-type': 'text/xml' };
        res.emit(
          'data',
          Buffer.from(
            '<?xml version="1.0"?><rss><channel><item>' +
              '<title>Bing &amp; result</title><link>https://example.org/b</link>' +
              '<description>Backup <b>snippet</b>.</description></item></channel></rss>',
          ),
        );
      } else assert.fail(`unexpected search host ${options.hostname}`);
      res.emit('end');
    };
    return req;
  });
  syncBuiltinESMExports();
  assert.deepEqual(await searchWeb('fixture', 5), [
    {
      title: 'First Title',
      url: 'https://example.com/a',
      snippet: 'Snippet one & more.',
    },
  ]);
  mode = 'challenge';
  assert.deepEqual(await searchWeb('fixture', 5), [
    {
      title: 'Bing & result',
      url: 'https://example.org/b',
      snippet: 'Backup snippet.',
    },
  ]);
  assert.deepEqual(hosts, [
    'html.duckduckgo.com',
    'html.duckduckgo.com',
    'www.bing.com',
  ]);
});

test('outbound User-Agent names HermitCrab without a v2 marker', async (t) => {
  const key = process.env.BRAVE_API_KEY;
  t.after(() => {
    if (key === undefined) delete process.env.BRAVE_API_KEY;
    else process.env.BRAVE_API_KEY = key;
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  process.env.BRAVE_API_KEY = '';
  t.mock.method(dns, 'lookup', async () => [
    { address: '93.184.216.34', family: 4 },
  ]);
  let agent;
  t.mock.method(https, 'request', (options, callback) => {
    agent = options.headers['user-agent'];
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.end = () => {
      const res = new EventEmitter();
      res.statusCode = 200;
      res.headers = { 'content-type': 'text/html' };
      res.destroy = () => res;
      callback(res);
      res.emit(
        'data',
        Buffer.from(
          '<a class="result__a" href="https://example.com/ok">Valid</a>',
        ),
      );
      res.emit('end');
    };
    return req;
  });
  syncBuiltinESMExports();
  assert.deepEqual(await searchWeb('fixture', 1), [
    { title: 'Valid', url: 'https://example.com/ok', snippet: '' },
  ]);
  assert.equal(agent, 'HermitCrab');
});

test('URL ingestion keeps provenance, deduplicates and updates changed text', async (t) => {
  const root = fixture(t);
  const ws = new Workspace(root, 'alpha');
  const page = {
    url: 'https://example.com/article',
    title: 'An article',
    text: 'First readable version.',
    contentType: 'text/html',
    bytes: 20,
  };
  const first = await ingestPage(ws, page.url, async () => page);
  assert.equal(first.status, 'ingested');
  const store = new RecordStore(ws, 'knowledge');
  const item = store.show(first.id);
  assert.match(item.frontmatter, /url:https:\/\/example\.com\/article/);
  assert.equal(item.title, 'An article');
  assert.equal(item.body, page.text);

  const again = await ingestPage(ws, page.url, async () => page);
  assert.equal(again.status, 'unchanged');
  assert.equal(again.id, first.id);
  assert.equal(new RecordStore(ws, 'knowledge').list().length, 1);

  const changed = await ingestPage(ws, page.url, async () => ({
    ...page,
    text: 'Second readable version.',
  }));
  assert.equal(changed.status, 'updated');
  assert.equal(changed.id, first.id);
  assert.equal(
    new RecordStore(ws, 'knowledge').show(first.id).body,
    'Second readable version.',
  );
  assert.equal(new RecordStore(ws, 'knowledge').list().length, 1);
});

for (const identity of ['alpha', 'beta'])
  for (const scenario of [
    'multilingual expansion',
    'jet fuel',
    'original request',
    'catalog miss',
    'quoted topic',
    'rephrased query',
    'model expansion',
    'credential-like query',
  ])
    test(`research search: ${identity}, ${scenario}`, async (t) => {
      const root = fixture(t);
      const ws = new Workspace(root, identity);
      const denied =
        scenario === 'quoted topic' || scenario === 'credential-like query';
      // Entry 75's research request contains no private user data.
      const prompt =
        scenario === 'jet fuel'
          ? 'research on jet engine fuel'
          : scenario === 'quoted topic'
            ? '> research about arkade'
            : scenario === 'credential-like query'
              ? 'Search for sk-syntheticTEST12345.'
              : 'yeah, in the meantime, research about arkade for me please, just give me a summary of what it is';
      const query =
        scenario === 'jet fuel'
          ? 'jet engine fuel'
          : scenario === 'rephrased query'
            ? 'arkade summary'
            : scenario === 'model expansion'
              ? 'arkade protocol overview'
              : scenario === 'credential-like query'
                ? 'sk-syntheticTEST12345'
                : 'arkade';
      const saved = scenario === 'multilingual expansion';
      const store = new MemoryStore(ws);
      const search = { query: saved ? 'arkade 日本語' : query };
      const searches = [];
      t.mock.method(dns, 'lookup', async (host) => {
        assert.equal(host, 'html.duckduckgo.com');
        return [{ address: '93.184.216.34', family: 4 }];
      });
      t.mock.method(https, 'request', (options, callback) => {
        assert.equal(options.hostname, 'html.duckduckgo.com');
        searches.push(
          new URL(options.path, 'https://html.duckduckgo.com').searchParams.get(
            'q',
          ),
        );
        const req = new EventEmitter();
        req.setTimeout = () => req;
        req.end = () => {
          const response = new EventEmitter();
          response.statusCode = 200;
          response.headers = { 'content-type': 'text/html' };
          callback(response);
          response.emit(
            'data',
            Buffer.from(
              '<a class="result__a" href="https://example.com/arkade">Synthetic Arkade source</a>',
            ),
          );
          response.emit('end');
        };
        return req;
      });
      const braveKey = process.env.BRAVE_API_KEY;
      process.env.BRAVE_API_KEY = '';
      syncBuiltinESMExports();
      t.after(() => {
        if (braveKey === undefined) delete process.env.BRAVE_API_KEY;
        else process.env.BRAVE_API_KEY = braveKey;
        t.mock.restoreAll();
        syncBuiltinESMExports();
      });
      const calls = [];
      let sawMiss = false;
      let webResult;

      t.mock.method(globalThis, 'fetch', async (url, init) => {
        assert.equal(String(url), 'http://localhost:11434/v1/chat/completions');
        const payload = JSON.parse(init.body);
        const guide = payload.messages
          .filter(({ role }) => role === 'system')
          .map(({ content }) => content)
          .join('\n');
        // The fixture checks the actual model-visible policy, not model cognition.
        assert.match(
          guide,
          /Discover by capability or tool name, not by the research topic/,
        );
        assert.match(
          guide,
          /only a tool-catalog miss, not evidence the topic lacks information/,
        );
        assert.match(
          guide,
          /After an authorization denial, do not repeat the same call without changed authorization/,
        );
        assert.match(guide, /one short paragraph/);
        assert.match(guide, /distinct validation modes/);
        assert.match(guide, /Cite only inspected evidence/);
        assert.doesNotMatch(guide, /custody, exit steps|timelocks and expiry/);
        const offered = payload.tools.map(({ function: tool }) => tool.name);
        const last = payload.messages.at(-1);
        let call;
        if (calls.length === 0) {
          assert.deepEqual(offered, [
            'whats_left',
            'memory_inspect',
            'memory_recall',
            'session_read',
            'remember',
            'memory_save',
            'memory_correct',
            'list_items',
            'list_add',
            'list_check',
            'list_uncheck',
            'web_search',
            'reminder_list',
            'reminder_create',
            'tool_search',
          ]);
          // web_search is core, so the research call needs no discovery; the
          // catalog-miss scenario still proves a miss is not evidence.
          call =
            scenario === 'catalog miss'
              ? ['tool_search', { query: 'arkade', limit: 1 }]
              : ['web_search', search];
        } else if (
          last.role === 'tool' &&
          last.content === 'No matching tools found.'
        ) {
          assert.equal(scenario, 'catalog miss');
          assert.ok(offered.includes('web_search'));
          sawMiss = true;
          call = ['web_search', search];
        } else {
          webResult = last.content;
          assert.match(
            webResult,
            denied
              ? /Search requires a direct user message|search query contains credential-like material/
              : /Synthetic Arkade source/,
          );
        }
        if (call) calls.push(call);
        const delta = call
          ? {
              role: 'assistant',
              tool_calls: [
                {
                  index: 0,
                  id: `research-${calls.length}`,
                  type: 'function',
                  function: {
                    name: call[0],
                    arguments: JSON.stringify(fixtureArgs(call[0], call[1])),
                  },
                },
              ],
            }
          : {
              role: 'assistant',
              content: denied
                ? 'The quoted topic does not authorize a web search.'
                : 'Found a synthetic research source.',
            };
        return new Response(
          `data: ${JSON.stringify({
            id: 'research-fixture',
            object: 'chat.completion.chunk',
            model: 'lfm3:1.7b',
            choices: [
              { index: 0, delta, finish_reason: call ? 'tool_calls' : 'stop' },
            ],
          })}\n\ndata: [DONE]\n\n`,
          { headers: { 'content-type': 'text/event-stream' } },
        );
      });
      const now = Date.UTC(2026, 1, 1);
      const runtime = await openRuntime(
        store,
        {
          provider: 'ollama',
          modelId: 'lfm3:1.7b',
        },
        () => now,
      );
      try {
        const turn = await runtime.turn({
          request: 'research-discovery',
          prompt,
        });
        assert.equal(turn.status, 'done');
      } finally {
        await runtime.close();
      }
      assert.equal(sawMiss, scenario === 'catalog miss');
      assert.deepEqual(calls.at(-1), ['web_search', search]);
      assert.deepEqual(searches, denied ? [] : [search.query]);
      assert.ok(webResult);
      const egress = readFileSync(
        join(ws.system, 'audit', 'audit.jsonl'),
        'utf8',
      )
        .trim()
        .split('\n')
        .map(JSON.parse)
        .filter((row) => row.event === 'tool.egress');
      assert.deepEqual(
        egress.map((row) => row.query),
        denied ? [] : [search.query],
      );
      if (!denied) assert.match(egress[0].args, /^[a-f0-9]{16}$/u);
    });

test('research guidance exposes fetch for supplied URLs and records only inspected sources', async (t) => {
  const root = fixture(t);
  const { pages, unfetched } = JSON.parse(
    readFileSync(new URL('./research-source.json', import.meta.url)),
  );
  pages.push({
    url: 'https://example.com/home-compost',
    title: 'Home compost guidance',
    text: 'Synthetic garden guidance: mix dry leaves with vegetable scraps and keep the pile moist. Meat scraps are excluded. The linked product page has not been inspected.',
  });
  const inspected = [];
  t.mock.method(dns, 'lookup', async () => [
    { address: '93.184.216.34', family: 4 },
  ]);
  t.mock.method(https, 'request', (options, callback) => {
    const url = new URL(options.path, `https://${options.hostname}`).href;
    const page = pages.find((page) => page.url === url);
    assert.ok(page, 'only the two authorized source pages are fetched');
    inspected.push(url);
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.end = () => {
      const response = new EventEmitter();
      response.statusCode = 200;
      response.headers = { 'content-type': 'text/html' };
      callback(response);
      response.emit(
        'data',
        Buffer.from(
          `<title>${page.title}</title><p>${page.text}</p><a href="${unfetched}">Product</a>`,
        ),
      );
      response.emit('end');
    };
    return req;
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  let current = 0;
  const firstOffers = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), 'http://localhost:11434/v1/chat/completions');
    const payload = JSON.parse(init.body);
    const guide = payload.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n');
    assert.match(guide, /one short paragraph/);
    assert.match(guide, /distinct validation modes/);
    assert.match(guide, /Cite only inspected evidence/);
    assert.doesNotMatch(
      guide,
      /base-protocol outputs|issued assets|custody, exit steps|timelocks and expiry/,
    );
    const last = payload.messages.at(-1);
    let call;
    if (last.role === 'user')
      firstOffers.push(payload.tools.map((tool) => tool.function.name));
    if (!payload.tools.some((tool) => tool.function.name === 'web_fetch'))
      call = ['tool_search', { query: 'web_fetch', limit: 1 }];
    else if (
      last.role !== 'tool' ||
      !last.content.includes(pages[current].text)
    )
      call = ['web_fetch', { url: pages[current].url }];
    // Scripted completion verifies context/wiring, not an actual model's factual judgment.
    const summaries = [
      `Arkade Assets adds issued assets to Arkade. The article says offchain operations use signer validation without an external asset indexer; onchain asset transitions require indexers. [ArkLabs](${pages[0].url})`,
      `A VTXO is a virtual Bitcoin output, distinct from issued assets. Unilateral exit requires transaction data, broadcasting and confirmations, fees and timelocks, before batch expiry. The documented presigned BTC-only helper excludes asset-bearing VTXOs. [SDK](${pages[1].url})`,
      `Mix dry leaves and vegetable scraps, keep the pile moist and exclude meat scraps. [Garden guidance](${pages[2].url})`,
    ];
    const summary = summaries[current];
    const delta = call
      ? {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: `source-${current}-${inspected.length}`,
              type: 'function',
              function: {
                name: call[0],
                arguments: JSON.stringify(fixtureArgs(call[0], call[1])),
              },
            },
          ],
        }
      : { role: 'assistant', content: summary };
    return new Response(
      `data: ${JSON.stringify({ id: 'source-fixture', object: 'chat.completion.chunk', model: 'lfm3:1.7b', choices: [{ index: 0, delta, finish_reason: call ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`,
      { headers: { 'content-type': 'text/event-stream' } },
    );
  });
  const runtime = await openRuntime(
    new MemoryStore(new Workspace(root, 'alpha')),
    { provider: 'ollama', modelId: 'lfm3:1.7b' },
  );
  try {
    for (current = 0; current < pages.length; current++) {
      const instructions = [
        'give a brief summary of Arkade Assets',
        'explain VTXOs and unilateral exit constraints briefly',
        'summarize home compost advice briefly',
      ];
      const turn = await runtime.turn({
        request: `source-${current}`,
        prompt: `Inspect ${pages[current].url} and ${instructions[current]}.`,
      });
      assert.equal(turn.status, 'done');
      const answer = turn.answer
        .flatMap((m) => m.content)
        .filter((p) => p.type === 'text')
        .map((p) => p.text)
        .join('');
      assert.ok(answer.length < 650);
      assert.ok(answer.includes(pages[current].url));
      assert.ok(!answer.includes(unfetched));
      assert.match(
        answer,
        current === 2
          ? /exclude meat scraps/
          : current
            ? /fees and timelocks/
            : /offchain.*onchain/,
      );
    }
  } finally {
    await runtime.close();
  }
  assert.equal(firstOffers.length, pages.length);
  for (const names of firstOffers)
    assert.equal(names.filter((name) => name === 'web_fetch').length, 1);
  assert.deepEqual(
    inspected,
    pages.map((p) => p.url),
  );
  const ws = new Workspace(root, 'alpha');
  const egress = readFileSync(join(ws.system, 'audit', 'audit.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map(JSON.parse)
    .filter((row) => row.event === 'tool.egress');
  assert.deepEqual(
    egress.map((row) => row.host),
    pages.map((page) => new URL(page.url).hostname),
  );
  assert.ok(egress.every((row) => !('url' in row)));
});

test('a URL in the current message offers web_fetch without fetching by itself', async (t) => {
  const root = fixture(t);
  const lookups = [];
  const requests = [];
  const payloads = [];
  t.mock.method(dns, 'lookup', async () => {
    lookups.push('lookup');
    return [{ address: '93.184.216.34', family: 4 }];
  });
  t.mock.method(https, 'request', () => {
    requests.push('request');
    throw new Error('unexpected network request');
  });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), 'http://localhost:11434/v1/chat/completions');
    payloads.push(JSON.parse(init.body));
    return sse('Noted. I have not fetched the page.');
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const runtime = await openRuntime(
    new MemoryStore(new Workspace(root, 'alpha')),
    { provider: 'ollama', modelId: 'lfm3:1.7b' },
  );
  try {
    const turn = await runtime.turn({
      request: 'url-only',
      prompt: 'Keep https://example.com/page in mind for later.',
    });
    assert.equal(turn.status, 'done');
  } finally {
    await runtime.close();
  }
  assert.equal(payloads.length, 1);
  assert.equal(
    payloads[0].tools
      .map(({ function: tool }) => tool.name)
      .filter((name) => name === 'web_fetch').length,
    1,
  );
  assert.deepEqual(lookups, []);
  assert.deepEqual(requests, []);
  const audit = join(
    new Workspace(root, 'alpha').system,
    'audit',
    'audit.jsonl',
  );
  if (existsSync(audit))
    assert.doesNotMatch(readFileSync(audit, 'utf8'), /tool\.egress/);
});

test('a recent search result remains fetchable on the next turn', async (t) => {
  const root = fixture(t);
  const target = 'https://example.com/research-target';
  const fetched = [];
  const key = process.env.BRAVE_API_KEY;
  t.mock.method(dns, 'lookup', async () => [
    { address: '93.184.216.34', family: 4 },
  ]);
  t.mock.method(https, 'request', (options, callback) => {
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.end = () => {
      const res = new EventEmitter();
      res.statusCode = 200;
      res.destroy = () => res;
      callback(res);
      if (options.hostname === 'html.duckduckgo.com') {
        res.headers = { 'content-type': 'text/html' };
        res.emit(
          'data',
          Buffer.from(
            `<a class="result__a" href="${target}">Synthetic target</a>` +
              `<a class="result__snippet" href="${target}">Snippet from synthetic result.</a>`,
          ),
        );
      } else if (options.hostname === 'example.com') {
        fetched.push(new URL(options.path, 'https://example.com').href);
        res.headers = { 'content-type': 'text/html' };
        res.emit(
          'data',
          Buffer.from(
            '<title>Synthetic page</title><p>Inspected research body.</p>',
          ),
        );
      } else assert.fail(`unexpected host ${options.hostname}`);
      res.emit('end');
    };
    return req;
  });
  syncBuiltinESMExports();
  process.env.BRAVE_API_KEY = '';
  let stage = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), 'http://localhost:11434/v1/chat/completions');
    const payload = JSON.parse(init.body);
    const names = payload.tools.map(({ function: tool }) => tool.name);
    const last = payload.messages.at(-1);
    if (stage === 0) {
      stage = 1;
      return sse(
        { tool: 'web_search', args: { query: 'synthetic research' } },
        'tool_calls',
      );
    }
    if (stage === 1) {
      stage = 2;
      assert.match(last.content, /Snippet from synthetic result/);
      return sse('I found a lead.');
    }
    if (stage === 2) {
      if (!names.includes('web_fetch')) {
        stage = 3;
        return sse(
          { tool: 'tool_search', args: { query: 'web_fetch', limit: 1 } },
          'tool_calls',
        );
      }
      stage = 4;
      return sse({ tool: 'web_fetch', args: { url: target } }, 'tool_calls');
    }
    if (stage === 3) {
      assert.ok(names.includes('web_fetch'));
      stage = 4;
      return sse({ tool: 'web_fetch', args: { url: target } }, 'tool_calls');
    }
    assert.equal(stage, 4);
    stage = 5;
    assert.match(last.content, /Inspected research body/);
    return sse('Read the inspected source.');
  });
  t.after(() => {
    if (key === undefined) delete process.env.BRAVE_API_KEY;
    else process.env.BRAVE_API_KEY = key;
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const runtime = await openRuntime(
    new MemoryStore(new Workspace(root, 'alpha')),
    { provider: 'ollama', modelId: 'lfm3:1.7b' },
  );
  try {
    const first = await runtime.turn({
      request: 'recent-search-1',
      prompt: 'Please research the synthetic research topic online.',
    });
    assert.equal(first.status, 'done');
    const second = await runtime.turn({
      request: 'recent-search-2',
      prompt: 'Can you open the source you found?',
    });
    assert.equal(second.status, 'done');
  } finally {
    await runtime.close();
  }
  assert.deepEqual(fetched, [target]);
});

test('web tools are registered and refuse a private URL without network', (t) => {
  const root = fixture(t);
  const prompt = JSON.stringify({
    call: {
      name: 'web_fetch',
      arguments: { url: 'http://127.0.0.1:9/secret' },
    },
  });
  const result = run(root, [
    'turn',
    'scripted',
    'fixture',
    '44444444-4444-4444-8444-444444444444',
    prompt,
  ]);
  assert.equal(result.status, 0, result.stderr);
  const turn = JSON.parse(result.stdout);
  const text = turn.answer
    .flatMap((message) => message.content)
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('\n');
  assert.match(text, /private or reserved/);
  assert.doesNotMatch(text, /secret/);
  const knowledge = json(root, ['store', 'knowledge', 'list']);
  assert.deepEqual(knowledge, []);
});
