import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('standalone Linux package installs offline, completes setup and starts/stops its gateway without a checkout', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'hc-install-'));
  const prefix = join(home, 'installed gateway');
  const hc = join(prefix, 'bin', 'hc');
  const env = {
    ...process.env,
    HOME: home,
    HERMITCRAB_INSTALL_PREFIX: prefix,
    NODE_OPTIONS: '',
    npm_config_cache: join(home, 'cache'),
    npm_config_offline: 'true',
    OPENAI_API_KEY: '',
    OPENROUTER_API_KEY: '',
  };
  delete env.NODE_TEST_CONTEXT;
  const run = (cmd, args, extra = {}) =>
    spawnSync(cmd, args, {
      cwd: home,
      env,
      encoding: 'utf8',
      timeout: 60_000,
      ...extra,
    });
  const ok = (result) => {
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return result;
  };
  t.after(() => {
    if (existsSync(hc)) run(hc, ['gateway', 'stop']);
    rmSync(home, { recursive: true, force: true });
  });
  const archive = ok(
    run(
      'npm',
      ['pack', '--ignore-scripts', '--silent', '--pack-destination', home],
      {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
      },
    ),
  ).stdout.trim();
  const installer = join(home, 'install.sh');
  copyFileSync(new URL('../install.sh', import.meta.url), installer);
  const absent = run('sh', [installer, join(home, 'absent.tgz')]);
  assert.equal(absent.status, 1);
  assert.equal(existsSync(prefix), false);
  ok(run('sh', [installer, join(home, archive)]));
  const installed = join(prefix, 'lib', 'node_modules', 'hermitcrab-v2');
  assert.equal(existsSync(join(installed, 'src')), false);
  assert.equal(
    existsSync(join(installed, 'node_modules', 'typescript')),
    false,
  );
  assert.equal(
    JSON.parse(
      readFileSync(
        join(
          installed,
          'node_modules',
          '@earendil-works',
          'pi-durable',
          'package.json',
        ),
      ),
    ).version,
    '1.6.1',
  );
  const guard = join(home, 'network-guard.mjs');
  writeFileSync(
    guard,
    `globalThis.fetch = async (url) => {
    if (String(url) === 'http://127.0.0.1:11434/v1/models') return Response.json({data:[{id:'synthetic'}]});
    throw new Error('Unexpected network request');
  };`,
  );
  env.NODE_OPTIONS = `--import=${new URL('file://' + guard).href}`;
  ok(run(hc, ['setup'], { input: '1\n\nyes\n1\n' }));
  ok(run(hc, ['gateway', 'start', '--json']));
  const status = JSON.parse(
    ok(run(hc, ['gateway', 'status', '--json'])).stdout,
  );
  assert.equal(status.running, true);
  ok(run(hc, ['gateway', 'stop']));
  const stopped = JSON.parse(
    ok(run(hc, ['gateway', 'status', '--json'])).stdout,
  );
  assert.equal(stopped.running, false);
});
