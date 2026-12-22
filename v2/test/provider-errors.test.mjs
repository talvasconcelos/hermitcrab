import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { MemoryStore } from '../dist/memory/store.js';
import { operator } from '../dist/operator.js';
import { sessionView } from '../dist/pi/sessions.js';
import { openRuntime } from '../dist/pi/runtime.js';
import {
  boundedProviderFetch,
  classifyProviderFailure,
} from '../dist/providers.js';
import { Workspace } from '../dist/workspace.js';

const clock = () => Date.parse('2026-12-15T12:00:00Z');
const secret = 'SECRET_PROVIDER_KEY_CANARY';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-provider-errors-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('./fixture', import.meta.url), root, { recursive: true });
  const ws = new Workspace(root, 'alpha');
  mkdirSync(ws.identityRoot, { recursive: true });
  writeFileSync(join(ws.identityRoot, 'USER.md'), '# Local profile\n');
  writeFileSync(join(ws.identityRoot, 'IDENTITY.md'), 'Name: Helper\n');
  return root;
}

function configureProbe(root, port) {
  writeFileSync(
    join(root, 'models.json'),
    JSON.stringify({
      providers: {
        probe: {
          api: 'openai-completions',
          apiKey: secret,
          baseUrl: `http://127.0.0.1:${port}/v1`,
          models: [
            { id: 'probe-model', contextWindow: 32768, maxTokens: 1024 },
          ],
        },
      },
    }),
  );
}

async function withServer(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  );
  return server.address().port;
}

async function probeTurn(root, label = 'probe') {
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  const runtime = await openRuntime(
    store,
    { provider: 'probe', modelId: 'probe-model' },
    clock,
  );
  let result;
  try {
    result = await runtime.turn({
      request: `provider-errors-${label}`,
      prompt: 'Synthetic endpoint check.',
    });
  } finally {
    await runtime.close();
  }
  let failureReport;
  if (result.status === 'unanswered' && result.reason === 'model_error') {
    const reader = await openRuntime(store, undefined, clock);
    try {
      failureReport = await sessionView(
        store.ws,
        reader.harness,
        'failure',
        result.submission,
      );
    } finally {
      await reader.close();
    }
  }
  return { result, failureReport };
}

test(
  'bounds endpoint waits and classifies connectivity, auth, rate limit and timeout without secrets',
  { timeout: 10_000 },
  async (t) => {
    const cyclic = new Error('401 Unauthorized');
    cyclic.cause = cyclic;
    const nestedCause = new Error('opaque outer');
    const innerCause = Object.assign(new Error('opaque inner'), {
      code: 'ECONNRESET',
    });
    nestedCause.cause = innerCause;
    innerCause.cause = nestedCause;
    for (const [error, kind] of [
      [
        Object.assign(new Error('opaque'), { code: 'ECONNREFUSED' }),
        'connectivity',
      ],
      [nestedCause, 'connectivity'],
      [Object.assign(new Error('different prose'), { status: 401 }), 'auth'],
      [Object.assign(new Error('another wording'), { status: 403 }), 'auth'],
      [Object.assign(new Error('same wording'), { status: 429 }), 'rate_limit'],
      [Object.assign(new Error('opaque'), { code: 'ETIMEDOUT' }), 'timeout'],
      [
        Object.assign(new Error('opaque'), {
          name: 'TimeoutError',
        }),
        'timeout',
      ],
      [
        Object.assign(new Error('same message'), { code: 'ECONNREFUSED' }),
        'connectivity',
      ],
      [Object.assign(new Error('same message'), { code: 'EOTHER' }), 'unknown'],
      [new Error('401 Unauthorized'), 'unknown'],
      ['401 Unauthorized', 'unknown'],
      [{ message: '429 Too Many Requests' }, 'unknown'],
      [new Error('429 Too Many Requests'), 'unknown'],
      [new Error('fetch failed'), 'unknown'],
      [cyclic, 'unknown'],
      [
        Object.assign(new Error(`401 Unauthorized ${secret}`), { status: 401 }),
        'auth',
      ],
    ]) {
      const failure = classifyProviderFailure(error);
      assert.equal(failure.kind, kind, String(error));
      assert.ok(failure.message.length > 0);
      assert.doesNotMatch(failure.message, new RegExp(secret));
    }

    const hanging = await withServer(t, () => {});
    const started = Date.now();
    await assert.rejects(
      boundedProviderFetch(
        globalThis.fetch,
        `http://127.0.0.1:${hanging}/v1/chat/completions`,
        { method: 'POST', body: '{}' },
        undefined,
        50,
      ),
      (error) => {
        assert.equal(classifyProviderFailure(error).kind, 'timeout');
        return true;
      },
    );
    assert.ok(Date.now() - started < 2000, 'timeout must stay bounded');

    // Create then close a port so the fixture is a real unavailable loopback endpoint.
    const unavailable = createServer();
    await new Promise((resolve) => unavailable.listen(0, '127.0.0.1', resolve));
    const deadPort = unavailable.address().port;
    await new Promise((resolve) => unavailable.close(resolve));
    await assert.rejects(
      boundedProviderFetch(
        globalThis.fetch,
        `http://127.0.0.1:${deadPort}/v1/chat/completions`,
        { method: 'POST', body: '{}' },
        undefined,
        1000,
      ),
      (error) => {
        assert.equal(classifyProviderFailure(error).kind, 'connectivity');
        return true;
      },
    );
  },
);

test('model failures distinguish auth and rate limit locally and keep secrets out of reports', async (t) => {
  const root = fixture(t);
  let mode = 'auth';
  const port = await withServer(t, (_req, res) => {
    const status = mode === 'auth' ? 401 : 429;
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        error: {
          message:
            status === 401
              ? `invalid api key ${secret}`
              : `rate limit exceeded ${secret}`,
          code: status === 429 ? 'insufficient_quota' : 'invalid_api_key',
        },
      }),
    );
  });
  configureProbe(root, port);
  for (const [nextMode, kind] of [
    ['auth', 'auth'],
    ['rate', 'rate_limit'],
  ]) {
    mode = nextMode;
    const { result, failureReport } = await probeTurn(root, nextMode);
    assert.equal(result.status, 'unanswered');
    assert.equal(result.reason, 'model_error');
    assert.equal(result.failure?.kind, kind);
    assert.match(result.failure?.message ?? '', /authentication|rate limit/);
    assert.doesNotMatch(JSON.stringify(result), new RegExp(secret));
    assert.equal(failureReport?.failure?.kind, kind);
    assert.doesNotMatch(JSON.stringify(failureReport), new RegExp(secret));
    assert.match(
      failureReport?.message ?? '',
      /no answer was completed.*Check the model connection and provider sign-in/,
    );
  }
});

test('ordinary doctor stays offline and makes no endpoint request', async (t) => {
  const root = fixture(t);
  const ws = new Workspace(root, 'alpha');
  const configPath = join(root, 'workspace.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  config.identities.alpha.model = {
    provider: 'openrouter',
    modelId: 'deepseek/deepseek-v4.1-flash',
  };
  writeFileSync(configPath, JSON.stringify(config));
  const calls = [];
  const mock = t.mock.method(globalThis, 'fetch', async (input) => {
    calls.push(String(input));
    throw new Error(`offline doctor attempted ${String(input)}`);
  });
  const report = await operator('doctor', [], { ws });
  assert.equal(mock.mock.callCount(), 0);
  assert.deepEqual(calls, []);
  assert.doesNotMatch(JSON.stringify(report), new RegExp(secret));
});
