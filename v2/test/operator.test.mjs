import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { decode } from 'nostr-tools/nip19';
import { operator } from '../dist/operator.js';
import { lockWorkspace, Workspace } from '../dist/workspace.js';
import { cliRun } from './helpers.mjs';

const source = fileURLToPath(new URL('./fixture', import.meta.url));
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const env = { ...process.env, OPENROUTER_API_KEY: '', NODE_OPTIONS: '' };
delete env.NODE_TEST_CONTEXT;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-operator-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(source, root, { recursive: true });
  return root;
}
const run = cliRun({ cli, env });
const ok = (root, args, options) => {
  const result = run(root, args, options);
  assert.equal(result.status, 0, result.stderr);
  return result;
};
const json = (root, args, options) =>
  JSON.parse(
    ok(
      root,
      args.includes('--json') ? args : [...args, '--json'],
      options,
    ).stdout.trim(),
  );
const refused = (root, args, pattern, options) => {
  const result = run(root, args, options);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, pattern);
  return result;
};
const config = (root) =>
  JSON.parse(readFileSync(join(root, 'workspace.json'), 'utf8'));

test('audit includes rotated history in order and denies non-owner access', (t) => {
  const root = fixture(t);
  const audit = join(root, 'system', 'hermitcrab', 'audit');
  mkdirSync(join(audit, 'archive'), { recursive: true });
  const archived = {
    ts: '2026-01-01T00:00:00Z',
    event: 'tool.attempt',
    identity: 'alpha',
    tool: 'memory_save',
  };
  const latest = {
    ts: '2026-01-02T00:00:00Z',
    event: 'tool.result',
    identity: 'alpha',
    status: 'ok',
  };
  writeFileSync(
    join(audit, 'archive', 'audit-20260101.jsonl'),
    JSON.stringify(archived) + '\n',
  );
  writeFileSync(join(audit, 'audit.jsonl'), JSON.stringify(latest) + '\n');
  assert.deepEqual(json(root, ['audit', 'list']), [archived, latest]);
  assert.deepEqual(json(root, ['audit', 'list', '--limit', '1']), [latest]);
  refused(root, ['audit', 'list'], /owner administration required/, {
    identity: 'beta',
  });
});

test('audit listing names the corrupt file and line', (t) => {
  const root = fixture(t);
  const audit = join(root, 'system', 'hermitcrab', 'audit');
  mkdirSync(audit, { recursive: true });
  writeFileSync(
    join(audit, 'audit.jsonl'),
    JSON.stringify({ ts: '2026-01-01T00:00:00Z', event: 'tool.result' }) +
      '\n{oops\n',
  );
  refused(root, ['audit', 'list'], /invalid audit trail at .*audit\.jsonl:2/);
});

test('channels npub is owner-scoped, copyable and needs no secret key or writer lease', (t) => {
  const root = fixture(t);
  const keyPath = join(root, 'missing-assistant.key');
  const options = {
    env: { HOME: root, HERMITCRAB_NOSTR_KEY_FILE: keyPath },
  };
  refused(root, ['channels', 'npub'], /Nostr is not configured/, options);
  const configPath = join(root, 'gateway.json');
  writeFileSync(
    configPath,
    JSON.stringify({
      telegram: { botId: '100' },
      bindings: [
        {
          channel: 'telegram',
          account: '100',
          sender: '200',
          chat: '200',
          identity: 'alpha',
        },
      ],
    }),
  );
  refused(root, ['channels', 'npub'], /Nostr is not configured/, options);
  const account = 'a'.repeat(64);
  const sender = 'b'.repeat(64);
  const configText = JSON.stringify({
    nostr: { pubkey: account, relays: ['wss://127.0.0.1:1/'] },
    bindings: [
      { channel: 'nostr', account, sender, chat: sender, identity: 'alpha' },
    ],
  });
  writeFileSync(configPath, configText);
  const lock = lockWorkspace(root);
  try {
    const result = ok(root, ['channels', 'npub'], options);
    assert.match(result.stdout, /^npub1[a-z0-9]+\n$/);
    const npub = result.stdout.trim();
    assert.deepEqual(decode(npub), { type: 'npub', data: account });
    assert.deepEqual(json(root, ['channels', 'npub'], options), { npub });
    refused(
      root,
      ['channels', 'npub', 'extra'],
      /usage: channels npub/,
      options,
    );
    const denied = refused(
      root,
      ['channels', 'npub'],
      /gateway requires the configured workspace owner/,
      { ...options, identity: 'beta' },
    );
    assert.equal(denied.stdout, '');
    assert.ok(!denied.stderr.includes(npub));
  } finally {
    lock.close();
  }
  assert.equal(existsSync(keyPath), false);
  assert.equal(readFileSync(configPath, 'utf8'), configText);
});

test('help works without a workspace and lists operator commands', () => {
  const result = spawnSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', cli, 'help'],
    { encoding: 'utf8', timeout: 20_000, env },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /model list\|show/);
  assert.match(result.stdout, /doctor/);
  assert.match(result.stdout, /--json/);
});

test('command help works with or without workspace flags and before workspace access', (t) => {
  const root = fixture(t);
  for (const [args, pattern] of [
    [['model', 'add', '--help'], /model add NAME PROVIDER MODEL \[--default\]/],
    [['config', 'set', 'hosted', '-h'], /set hosted PROVIDER\/MODEL\|off/],
    [['chat', '--help'], /Start a fresh chat with the default model/],
    [['help', 'setup'], /setup \[--nostr\]/],
    [['login', '--help'], /Defaults to OAuth/],
    [
      ['channels', 'npub', '--help'],
      /Print only the configured assistant npub/,
    ],
  ]) {
    const result = run(join(root, 'missing'), args);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, pattern);
  }
  const result = spawnSync(
    process.execPath,
    [cli, 'provider', 'login', '--help'],
    {
      encoding: 'utf8',
      env,
    },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Defaults to OAuth/);
  assert.match(result.stdout, /does not select a model or grant consent/);
});

test('CLI defaults to a private ~/.hermitcrab and leaves legacy data untouched', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'hc-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, '.hermitcrab');
  const hc = (...args) =>
    spawnSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', cli, ...args],
      {
        env: { ...env, HOME: home },
        encoding: 'utf8',
        timeout: 20_000,
      },
    );
  assert.match(hc('--help').stdout, /Default workspace: ~\/\.hermitcrab/);
  assert.match(hc('doctor').stderr, /no default workspace/);
  assert.equal(existsSync(root), false);
  mkdirSync(root);
  const legacy = join(root, 'config.json');
  writeFileSync(legacy, 'V1_CANARY');
  const refused = hc('setup');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /init requires an empty directory/);
  assert.equal(readFileSync(legacy, 'utf8'), 'V1_CANARY');
  assert.equal(existsSync(join(root, 'workspace.json')), false);
  rmSync(root, { recursive: true });
  const initialized = hc('init');
  assert.equal(initialized.status, 0, initialized.stderr);
  assert.equal(statSync(root).mode & 0o777, 0o700);
  assert.equal(config(root).owner, 'owner');
  const report = hc('config', 'show', '--json');
  assert.equal(report.status, 0, report.stderr);
  assert.equal(JSON.parse(report.stdout).paths.root, root);
  const alternate = fixture(t);
  const override = hc(
    '--identity',
    'alpha',
    '--workspace',
    alternate,
    'config',
    'show',
    '--json',
  );
  assert.equal(override.status, 0, override.stderr);
  assert.equal(JSON.parse(override.stdout).paths.root, alternate);
});

test('named models validate, list, default, and preserve the file on refusal', (t) => {
  const root = fixture(t);
  assert.deepEqual(json(root, ['model', 'list', '--json']), []);

  const added = json(root, [
    'model',
    'add',
    'local',
    'ollama',
    'lfm3:1.7b',
    '--default',
  ]);
  assert.equal(added.name, 'local');
  assert.equal(config(root).defaultModel, 'local');
  assert.deepEqual(config(root).models.local, {
    provider: 'ollama',
    modelId: 'lfm3:1.7b',
  });

  const rows = json(root, ['model', 'list', '--json']);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].default, true);
  assert.equal(rows[0].selected, true);
  const stored = config(root);
  stored.identities.alpha.model = stored.models.local;
  const workspaceFile = join(root, 'workspace.json');
  writeFileSync(workspaceFile, JSON.stringify(stored));
  assert.equal(json(root, ['model', 'list'])[0].selected, true);
  delete stored.identities.alpha.model;
  writeFileSync(workspaceFile, JSON.stringify(stored));

  const human = ok(root, ['model', 'list']).stdout;
  assert.match(human, /name\s+provider\s+model/);
  assert.match(human, /local\s+ollama\s+lfm3:1\.7b\s+yes\s+yes/);

  refused(
    root,
    ['model', 'add', 'local', 'ollama', 'lfm3:1.7b'],
    /already exists/,
  );
  refused(
    root,
    ['model', 'add', 'bad name', 'ollama', 'lfm3:1.7b'],
    /invalid model name/,
  );
  refused(
    root,
    ['model', 'add', 'x', 'not-a-provider', 'gpt'],
    /unsupported provider/,
  );
  refused(
    root,
    ['model', 'add', 'x', 'openai', 'not-a-model'],
    /model not in the openai catalog/,
  );
  refused(root, ['model', 'set-default', 'missing'], /not found/);
  assert.equal(config(root).defaultModel, 'local');
  assert.deepEqual(Object.keys(config(root).models), ['local']);

  const selected = json(root, ['users', 'model', 'beta', 'local']);
  assert.equal(selected.model, 'local');
  assert.equal(config(root).identities.beta.model, 'local');
  refused(root, ['model', 'remove', 'local'], /default model/);

  json(root, ['model', 'add', 'free', 'openrouter', 'openrouter/free']);
  const hosted = json(root, [
    'config',
    'set',
    'hosted',
    'openrouter/openrouter/free',
  ]);
  assert.equal(hosted.hosted, 'openrouter/openrouter/free');
  assert.deepEqual(config(root).identities.alpha.hosted, {
    enabled: true,
    models: ['openrouter/free', 'openrouter/openrouter/free'],
  });
  json(root, ['users', 'hosted', 'beta', 'openrouter/openrouter/free']);
  assert.equal(config(root).identities.beta.hosted.enabled, true);
  json(root, ['users', 'hosted', 'beta', 'off']);
  assert.deepEqual(config(root).identities.beta.hosted, {
    enabled: false,
    models: [],
  });
  // Consent entries must be the canonical provider/modelId route that
  // hostedAllowed matches; a short form would report enabled while every
  // request stayed denied.
  refused(
    root,
    ['config', 'set', 'hosted', 'openrouter/free'],
    /unknown model for hosted consent/,
  );
  refused(root, ['config', 'set', 'hosted', 'free'], /unknown model/);
  refused(
    root,
    ['users', 'hosted', 'beta', 'openrouter/free'],
    /unknown model for hosted consent/,
  );
  assert.deepEqual(config(root).identities.alpha.hosted.models, [
    'openrouter/free',
    'openrouter/openrouter/free',
  ]);
  json(root, ['users', 'model', 'alpha', 'free']);
  const blockedResult = run(root, ['doctor', '--json']);
  assert.equal(blockedResult.status, 1);
  const blocked = JSON.parse(blockedResult.stdout);
  assert.ok(
    blocked.checks.some(
      (check) => check.id === 'provider-auth' && check.status === 'fail',
    ),
  );
  assert.ok(
    blocked.checks.some(
      (check) => check.id === 'hosted-consent' && check.status === 'ok',
    ),
  );
  json(root, ['users', 'model', 'alpha', 'local']);
  json(root, ['config', 'set', 'hosted', 'off']);
  assert.deepEqual(config(root).identities.alpha.hosted, {
    enabled: false,
    models: [],
  });

  const cleared = json(root, ['model', 'set-default', '--clear']);
  assert.equal(cleared.default, null);
  assert.equal(config(root).defaultModel, undefined);
  refused(root, ['model', 'remove', 'local'], /selected by identity/);
});

test('model commands refuse inherited registry and identity entries', (t) => {
  const root = fixture(t);
  const before = config(root);
  refused(root, ['session', 'new', 'toString'], /unknown model name/);
  refused(root, ['users', 'model', '__proto__', '--clear'], /unknown identity/);
  assert.deepEqual(config(root), before);
});

test('provider, config, status and doctor report actionable state', (t) => {
  const root = fixture(t);
  const providers = json(root, ['provider', 'list', '--json']);
  assert.equal(providers[0].provider, 'ollama');
  assert.deepEqual(
    json(root, ['channels', 'status']).providers?.[0],
    providers[0],
  );
  assert.match(providers[0].endpoint, /^http:\/\/localhost:11434/);
  assert.equal(
    providers.find((row) => row.provider === 'openrouter').ready,
    false,
  );
  assert.equal(
    providers.some((row) => row.provider === 'anthropic' && row.oauth),
    true,
  );
  const models = json(root, ['provider', 'models', 'openai', '--json']);
  assert.ok(models.some((row) => /gpt/i.test(row.id)));
  refused(root, ['provider', 'login', 'ollama'], /need no login/);
  refused(root, ['provider', 'login', 'openai'], /interactive terminal/);

  ok(root, ['config', 'set', 'timezone', 'America/Sao_Paulo']);
  assert.equal(config(root).identities.alpha.timezone, 'America/Sao_Paulo');
  refused(root, ['config', 'set', 'timezone', 'Not/AZone'], /timezone/);
  assert.equal(config(root).identities.alpha.timezone, 'America/Sao_Paulo');

  ok(root, ['model', 'add', 'local', 'ollama', 'lfm3:1.7b', '--default']);
  const status = json(root, ['status', '--json']);
  assert.equal(status.model.provider, 'ollama');
  assert.equal(status.model.source, 'workspace default');
  assert.match(ok(root, ['status']).stdout, /Workspace/);

  const report = json(root, ['doctor', '--json']);
  assert.equal(report.ok, true, JSON.stringify(report.checks));
  assert.ok(
    report.checks.some(
      (check) => check.id === 'model' && check.status === 'ok',
    ),
  );

  const tested = json(root, ['model', 'test', 'local', '--json']);
  assert.equal(tested.configured, true);
  assert.equal(tested.live, 'not-run');
});

test('doctor compares Pi metadata with loaded Ollama allocation without generating or changing models', async (t) => {
  const root = fixture(t);
  const value = config(root);
  for (const identity of ['alpha', 'beta'])
    value.identities[identity].model = {
      provider: 'ollama',
      modelId: 'lfm3:1.7b',
    };
  writeFileSync(join(root, 'workspace.json'), JSON.stringify(value));
  let response;
  const request = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), 'http://localhost:11434/api/ps');
    assert.equal(init.redirect, 'error');
    assert.equal(init.body, undefined);
    assert.equal(init.method, undefined);
    assert.equal(init.headers, undefined);
    assert.ok(init.signal instanceof AbortSignal);
    if (response instanceof Error) throw response;
    return Response.json(response);
  });
  for (const identity of ['alpha', 'beta']) {
    const ws = new Workspace(root, identity);
    for (const [payload, status, detail] of [
      [
        { models: [{ name: 'lfm3:1.7b', context_length: 262144 }] },
        'ok',
        /allocation 262144 tokens/,
      ],
      [
        { models: [{ model: 'lfm3:1.7b', context_length: 4096 }] },
        'warn',
        /allocation 4096 tokens/,
      ],
      [{ models: [] }, 'warn', /allocation unknown/],
      [
        { models: [{ name: 'other', context_length: 262144 }] },
        'warn',
        /allocation unknown/,
      ],
      [
        { models: [{ name: 'lfm3:1.7b', context_length: '262144' }] },
        'warn',
        /allocation unknown/,
      ],
      [
        new Error('synthetic private server error'),
        'warn',
        /allocation unknown/,
      ],
    ]) {
      response = payload;
      const report = await operator('doctor', [], { ws });
      const check = report.json.checks.find(({ id }) => id === 'local-context');
      assert.equal(check.status, status);
      assert.match(check.detail, detail);
      assert.match(check.detail, /Pi declares 262144 context tokens/);
      assert.match(check.detail, /Reply budget 2048 tokens/);
      assert.ok(!report.text.includes('synthetic private server error'));
      if (status === 'warn')
        assert.match(check.action, /do not set Ollama num_ctx/);
    }
  }
  assert.equal(request.mock.callCount(), 12);
  assert.deepEqual(config(root), value);
});

test('user administration is owner-only, reversible, and audited', (t) => {
  const root = fixture(t);
  refused(root, ['users', 'add', 'helper'], /owner/, { identity: 'beta' });
  const added = json(root, ['users', 'add', 'helper']);
  assert.equal(added.status, 'added');
  assert.equal(config(root).identities.helper.active, true);
  assert.equal(
    statSync(
      join(root, 'identities', 'helper', 'memory', 'facts'),
    ).isDirectory(),
    true,
  );

  ok(root, ['model', 'add', 'local', 'ollama', 'lfm3:1.7b', '--default']);
  json(root, ['users', 'model', 'helper', 'local']);
  assert.equal(config(root).identities.helper.model, 'local');

  const suspended = json(root, ['users', 'suspend', 'helper']);
  assert.equal(suspended.status, 'suspend');
  assert.equal(config(root).identities.helper.active, false);
  json(root, ['users', 'restore', 'helper']);
  assert.equal(config(root).identities.helper.active, true);
  assert.equal(config(root).identities.helper.archived, undefined);

  json(root, ['users', 'archive', 'helper']);
  assert.equal(config(root).identities.helper.active, false);
  assert.equal(config(root).identities.helper.archived, true);
  refused(root, ['users', 'suspend', 'alpha'], /owner identity/);

  refused(root, ['users', 'list'], /owner administration required/, {
    identity: 'beta',
  });
  refused(root, ['users', 'status', 'alpha'], /owner administration required/, {
    identity: 'beta',
  });
  const rows = json(root, ['users', 'list', '--json']);
  assert.ok(rows.some((row) => row.identity === 'helper' && row.archived));
  const audited = json(root, ['audit', 'list', '--json']);
  assert.ok(
    audited.some(
      (row) => row.event === 'owner.attempt' && row.command === 'users.add',
    ),
  );
  assert.ok(
    audited.some(
      (row) => row.event === 'owner.result' && row.command === 'users.archive',
    ),
  );
});

test('CLI --json is a flag and -- passes literal --json text', (t) => {
  const root = fixture(t);
  const before = json(root, ['list', 'facts']).length;
  const missingSave = run(root, ['save', 'facts', 'My note', '--json']);
  assert.equal(missingSave.status, 1);
  assert.match(missingSave.stderr, /usage: save/);
  assert.equal(json(root, ['list', 'facts']).length, before);
  const missingJournal = run(root, ['journal', 'append', '--json']);
  assert.equal(missingJournal.status, 1);
  assert.match(missingJournal.stderr, /usage: journal/);
  const missingItem = run(root, ['list', 'add', '--json']);
  assert.equal(missingItem.status, 1);
  assert.match(missingItem.stderr, /usage: list add/);
  const literal = run(root, [
    '--json',
    'save',
    'facts',
    'Literal note',
    '--',
    '--json',
  ]);
  assert.equal(literal.status, 0, literal.stderr);
  const saved = JSON.parse(literal.stdout);
  assert.equal(json(root, ['show', saved.id]).body, '--json');
});

test('profile controls build the exact validated request without JSON editing', (t) => {
  const root = fixture(t);
  writeFileSync(
    join(root, 'identities', 'alpha', 'USER.md'),
    '## Onboarding Insights\n\n- Prefers warm replies\n',
  );
  const shown = json(root, ['profile', 'show', '--json']);
  assert.equal(shown.target, 'USER.md');
  assert.equal(typeof shown.revision, 'string');
  assert.ok(Array.isArray(shown.items));

  const named = json(root, ['profile', 'name', 'Crab', 'direct and warm']);
  assert.equal(named.name, 'Crab');
  assert.equal(named.style, 'direct and warm');
  const identity = readFileSync(
    join(root, 'identities', 'alpha', 'IDENTITY.md'),
    'utf8',
  );
  assert.match(identity, /^Name: Crab$/m);
  assert.match(identity, /^Style: direct and warm$/m);

  const user = readFileSync(
    join(root, 'identities', 'alpha', 'USER.md'),
    'utf8',
  );
  const bullet = (user.match(/^- .+$/m) ?? [''])[0];
  assert.ok(bullet, user);
  const first = json(root, ['profile', 'show', 'USER.md', '--json']);
  const item = first.items.find((row) => row.bullet === bullet);
  assert.ok(item);
  refused(
    root,
    ['profile', 'reject', 'USER.md', item.id, 'stale'],
    /stale profile revision/,
  );
  ok(root, ['profile', 'reject', 'USER.md', item.id, first.revision]);
  const after = json(root, ['profile', 'show', 'USER.md', '--json']);
  assert.equal(
    after.items.some((row) => row.id === item.id),
    false,
  );
  const ws = new Workspace(root, 'alpha');
  const unresolved = join(ws.state, 'onboarding', 'USER.md.unresolved');
  writeFileSync(unresolved, '{');
  const lease = lockWorkspace(ws.system);
  try {
    for (const action of ['show', 'review'])
      refused(
        root,
        ['profile', action, 'USER.md'],
        /unresolved profile transition/,
      );
    assert.equal(readFileSync(unresolved, 'utf8'), '{');
    assert.equal(
      readFileSync(join(ws.identityRoot, 'USER.md'), 'utf8').includes(bullet),
      false,
    );
  } finally {
    lease.close();
  }
});

test('invalid workspace updates never rewrite the document', (t) => {
  const root = fixture(t);
  const path = join(root, 'workspace.json');
  const value = JSON.parse(readFileSync(path, 'utf8'));
  value.identities.alpha.hosted.models = ['not a model'];
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
  const before = readFileSync(path);
  refused(
    root,
    ['model', 'add', 'local', 'ollama', 'lfm3:1.7b'],
    /hosted\.models/,
  );
  assert.deepEqual(readFileSync(path), before);
});

test('status counts receipt filenames without parsing bodies and distinguishes unavailable state', (t) => {
  const root = fixture(t);
  const path = join(root, 'system/hermitcrab/alpha/gateway/receipts');
  assert.equal(json(root, ['channels', 'status']).receipts, 0);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'a'.repeat(64) + '.json'), 'not valid JSON');
  writeFileSync(join(path, 'ignore.txt'), '{}');
  assert.equal(json(root, ['channels', 'status']).receipts, 1);
  assert.equal(json(root, ['status']).gateway.receipts, 1);
  refused(root, ['gateway', 'receipts'], /invalid|Unexpected|JSON/);
  rmSync(path, { recursive: true });
  writeFileSync(path, 'not a directory');
  assert.equal(json(root, ['channels', 'status']).receipts, 'unavailable');
  assert.equal(json(root, ['status']).gateway.receipts, 'unavailable');
});

test('everyday records, lists, reminders and the journal read as plain text and still script as JSON', (t) => {
  const root = fixture(t);
  ok(root, [
    'save',
    'tasks',
    'Buy stamps',
    'Buy stamps on Saturday.',
    '--due',
    '2026-12-06',
  ]);
  const saved = json(root, ['list', 'tasks']);
  assert.equal(saved.length, 1);
  const id = saved[0].id;

  const listed = ok(root, ['list']).stdout;
  assert.match(listed, /^3 records$/mu);
  assert.match(listed, /Buy stamps/u);
  assert.ok(listed.includes(id));
  assert.doesNotMatch(listed, /^\s*[[{]/u);

  const shown = ok(root, ['show', id]).stdout;
  assert.match(shown, /Buy stamps on Saturday\./u);
  assert.match(shown, /due 2026-12-06/u);
  assert.match(ok(root, ['whats-left']).stdout, /Outstanding tasks \(1\)/u);
  assert.match(ok(root, ['recall', 'stamps']).stdout, /1 match for "stamps"/u);

  const revision = json(root, ['show', id]).revision;
  ok(root, ['correct', id, revision, 'Buy stamps on Friday.']);
  const history = ok(root, ['revisions', id]).stdout;
  assert.match(history, /^ {2}1\. [0-9a-f]{12}/mu);
  assert.doesNotMatch(history, /^ {2}\?\./mu);
  assert.match(history, /^ {4}sources: .*owner:cli/mu);

  const now = Date.parse('2026-12-06T08:00:00Z');
  const clock = encodeURIComponent(`Date.now = () => ${now}`);
  ok(
    root,
    [
      'reminder',
      'add',
      'at',
      '2026-12-06T09:00:00.000Z',
      'Call Ada',
      'Call Ada at nine.',
    ],
    { env: { NODE_OPTIONS: `--import=data:text/javascript,${clock}` } },
  );
  const reminded = ok(root, ['reminder', 'list']).stdout;
  assert.match(reminded, /1 reminder/u);
  assert.match(reminded, /Call Ada/u);
  assert.match(reminded, /2026-12-06 09:00:00 UTC/u);

  ok(root, ['store', 'lists', 'save', 'Groceries', '- [ ] milk']);
  const stores = ok(root, ['store', 'lists', 'list']).stdout;
  assert.match(stores, /1 lists record/u);
  assert.match(stores, /1 remaining/u);
  assert.match(ok(root, ['list', 'show', 'Groceries']).stdout, /\[ \] milk/u);
  ok(root, ['list', 'check', 'Groceries', 'milk']);
  assert.match(ok(root, ['list', 'show', 'Groceries']).stdout, /\[x\] milk/u);

  ok(root, ['journal', 'append', 'Quiet day of settled work.']);
  assert.match(ok(root, ['journal', 'list']).stdout, /^\d{4}-\d\d-\d\d$/mu);

  // The same commands keep an exact machine form for scripts.
  assert.equal(json(root, ['list']).length, 3);
  assert.equal(json(root, ['reminder', 'list']).length, 1);
  assert.equal(json(root, ['store', 'lists', 'list']).length, 1);
  assert.equal(json(root, ['journal', 'list']).length, 1);
  assert.equal(json(root, ['whats-left']).tasks.length, 1);
});
