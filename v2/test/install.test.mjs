import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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

test(
  'HTTPS installation requires a matching digest before invoking npm',
  { skip: process.platform !== 'linux' },
  (t) => {
    const home = mkdtempSync(join(tmpdir(), 'hc-install-digest-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const record = join(home, 'npm-package');
    const archive = 'synthetic archive bytes';
    writeFileSync(
      join(home, 'curl'),
      `#!/bin/sh
while [ "$1" != --output ]; do shift; done
printf '%s' '${archive}' > "$2"
`,
      { mode: 0o700 },
    );
    // The stub records the package and, unless asked otherwise, lays down the
    // dist entry point the installer verifies after npm returns.
    writeFileSync(
      join(home, 'npm'),
      `#!/bin/sh
for package do :; done
cat "$package" > "$INSTALL_RECORD"
[ -n "$INSTALL_NO_DIST" ] && exit 0
mkdir -p "$HERMITCRAB_INSTALL_PREFIX/lib/node_modules/hermitcrab-v2/dist"
: > "$HERMITCRAB_INSTALL_PREFIX/lib/node_modules/hermitcrab-v2/dist/cli.js"
`,
      { mode: 0o700 },
    );
    const installer = fileURLToPath(new URL('../install.sh', import.meta.url));
    const noHome = spawnSync('sh', [installer, join(home, 'fixture.tgz')], {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: undefined,
        HERMITCRAB_INSTALL_PREFIX: undefined,
      },
    });
    assert.equal(noHome.status, 1);
    assert.match(noHome.stderr, /Set HOME or HERMITCRAB_INSTALL_PREFIX/);
    const run = (args = [], extra = {}) =>
      spawnSync(
        'sh',
        [installer, 'https://example.invalid/fixture.tgz', ...args],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: `${home}:${process.env.PATH}`,
            HERMITCRAB_INSTALL_PREFIX: home,
            INSTALL_RECORD: record,
            ...extra,
          },
        },
      );
    const absent = run();
    assert.equal(absent.status, 1);
    assert.match(absent.stderr, /EXPECTED_SHA512/);
    const mismatch = run(['0'.repeat(128)]);
    assert.equal(mismatch.status, 1);
    assert.match(mismatch.stderr, /SHA-512 digest does not match/);
    assert.equal(existsSync(record), false);
    const digest = createHash('sha512').update(archive).digest('hex');
    const unpacked = run([digest], { INSTALL_NO_DIST: '1' });
    assert.equal(unpacked.status, 1);
    assert.match(unpacked.stderr, /has no dist\/cli\.js/);
    const valid = run([digest]);
    assert.equal(valid.status, 0, valid.stderr);
    assert.equal(readFileSync(record, 'utf8'), archive);
  },
);

test('standalone Linux package installs offline, completes setup and starts/stops its gateway without a checkout', (t) => {
  if (process.platform !== 'linux') {
    t.skip('offline installation requires Linux network namespaces');
    return;
  }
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
    npm_config_update_notifier: 'false',
    OPENAI_API_KEY: '',
    OPENROUTER_API_KEY: '',
  };
  delete env.NODE_TEST_CONTEXT;
  const run = (step, cmd, args, extra = {}) => {
    const timeout = extra.timeout ?? 60_000;
    const start = performance.now();
    const result = spawnSync(
      'bwrap',
      [
        '--unshare-net',
        '--ro-bind',
        '/',
        '/',
        '--tmpfs',
        '/tmp',
        '--bind',
        home,
        home,
        '--dev-bind',
        '/dev',
        '/dev',
        cmd,
        ...args,
      ],
      {
        cwd: home,
        env,
        encoding: 'utf8',
        timeout,
        ...extra,
      },
    );
    const elapsed = Math.round(performance.now() - start);
    t.diagnostic(`${step}: ${elapsed}ms (deadline ${timeout}ms)`);
    return { ...result, step, elapsed, timeout };
  };
  const ok = (result) => {
    assert.equal(
      result.status,
      0,
      `${result.step} failed after ${result.elapsed}ms (deadline ${result.timeout}ms): ` +
        `${result.error?.message ?? result.signal ?? `exit ${result.status}`}\n${result.stderr || result.stdout}`,
    );
    return result;
  };
  t.after(() => {
    if (existsSync(hc)) run('cleanup gateway', hc, ['gateway', 'stop']);
    rmSync(home, { recursive: true, force: true });
  });
  const sandbox = run('Bubblewrap setup', '/bin/true', []);
  if (
    ['ENOENT', 'EACCES', 'EPERM'].includes(sandbox.error?.code) ||
    (sandbox.status !== 0 &&
      /^bwrap:.*(?:Operation not permitted|Permission denied|No permissions to create|unprivileged user namespaces)/imu.test(
        sandbox.stderr ?? '',
      ))
  ) {
    t.skip('Bubblewrap cannot create an isolated network namespace');
    return;
  }
  ok(sandbox);
  assert.equal(existsSync(env.npm_config_cache), false);
  ok(
    run('network isolation', process.execPath, [
      '-e',
      `
    const net = require('node:net');
    const socket = net.connect(443, '203.0.113.1');
    socket.on('error', (error) => {
      if (['ENETUNREACH', 'EHOSTUNREACH', 'ECONNREFUSED'].includes(error.code))
        process.exit(0);
      console.error(error.code);
      process.exit(1);
    });
    socket.on('connect', () => process.exit(1));
    setTimeout(() => process.exit(1), 1000).unref();
  `,
    ]),
  );
  const archive = ok(
    run(
      'npm pack',
      'npm',
      ['pack', '--ignore-scripts', '--silent', '--pack-destination', home],
      {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        timeout: 180_000,
      },
    ),
  ).stdout.trim();
  const installer = join(home, 'install.sh');
  copyFileSync(new URL('../install.sh', import.meta.url), installer);
  const absent = run('missing package', 'sh', [
    installer,
    join(home, 'absent.tgz'),
  ]);
  assert.equal(absent.status, 1);
  assert.equal(existsSync(prefix), false);
  ok(run('install package', 'sh', [installer, join(home, archive)]));
  const installed = join(prefix, 'lib', 'node_modules', 'hermitcrab-v2');
  assert.equal(existsSync(join(installed, 'src')), false);
  assert.equal(
    existsSync(join(installed, 'node_modules', 'typescript')),
    false,
  );
  const manifest = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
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
    manifest.dependencies['@earendil-works/pi-durable'],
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
  ok(run('setup', hc, ['setup'], { input: '1\n\nyes\n1\n' }));
  ok(run('gateway start', hc, ['gateway', 'start', '--json']));
  const status = JSON.parse(
    ok(run('gateway status', hc, ['gateway', 'status', '--json'])).stdout,
  );
  assert.equal(status.running, true);
  ok(run('gateway stop', hc, ['gateway', 'stop']));
  const stopped = JSON.parse(
    ok(run('gateway status', hc, ['gateway', 'status', '--json'])).stdout,
  );
  assert.equal(stopped.running, false);
});
