import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  extractHtml,
  fetchPage,
  ingestPage,
  unsafeAddress,
  webUrl,
} from '../dist/web.js';
import { Workspace } from '../dist/workspace.js';
import { RecordStore } from '../dist/stores.js';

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
