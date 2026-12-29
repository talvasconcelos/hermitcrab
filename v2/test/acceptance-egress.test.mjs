import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('hosted benchmark observes only post-forget requests and blocks either canary before sending', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'hc-probe-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const path = join(home, 'egress.jsonl');
  process.env.HC_ACCEPTANCE_PROBE = path;
  const send = t.mock.method(globalThis, 'fetch', async () => new Response());
  await import('../scripts/acceptance-egress.mjs');
  const url = 'https://openrouter.ai/api/v1/chat/completions';
  const ask = (content) =>
    fetch(url, {
      method: 'POST',
      body: JSON.stringify({ messages: [{ role: 'user', content }] }),
    });
  const values = ['palivora', 'nivorika'];
  await ask(values[0]);
  assert.equal(existsSync(path), false);
  writeFileSync(path + '.values', JSON.stringify(values));
  await assert.rejects(ask('例：PALIVORA'), /suppressed/);
  await assert.rejects(ask('…nivorika…'), /suppressed/);
  await ask('Qual era a minha preferência?');
  assert.equal(send.mock.callCount(), 2);
  assert.equal(readFileSync(path, 'utf8'), 'false\nfalse\ntrue\n');
});
