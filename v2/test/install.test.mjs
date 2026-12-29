import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('package manifest declares docs, quickstart, changelog, README and LICENSE', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.license, 'MIT');
  for (const entry of [
    'docs/',
    'LICENSE',
    'CHANGELOG.md',
    'QUICKSTART.md',
    'README.md',
  ])
    assert.ok(pkg.files.includes(entry), entry);
  for (const name of [
    'docs/README.md',
    'LICENSE',
    'CHANGELOG.md',
    'QUICKSTART.md',
    'README.md',
  ])
    assert.equal(existsSync(join(root, name)), true, name);
});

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
    // dist entry point and the launcher the installer verifies after npm returns.
    writeFileSync(
      join(home, 'npm'),
      `#!/bin/sh
printf '%s\n' "$@" > "$INSTALL_ARGS"
printf 'NO_UPDATE_NOTIFIER=%s\nnpm_config_update_notifier=%s\n' "$NO_UPDATE_NOTIFIER" "$npm_config_update_notifier" > "$INSTALL_ENV"
for package do :; done
cat "$package" > "$INSTALL_RECORD"
[ -n "$INSTALL_NO_DIST" ] && exit 0
mkdir -p "$HERMITCRAB_INSTALL_PREFIX/lib/node_modules/hermitcrab/dist" "$HERMITCRAB_INSTALL_PREFIX/bin"
: > "$HERMITCRAB_INSTALL_PREFIX/lib/node_modules/hermitcrab/dist/cli.js"
[ -n "$INSTALL_NO_HC" ] && exit 0
printf '#!/bin/sh\nexit 0\n' > "$HERMITCRAB_INSTALL_PREFIX/bin/hc"
chmod 700 "$HERMITCRAB_INSTALL_PREFIX/bin/hc"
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
            INSTALL_ARGS: join(home, 'npm-args'),
            INSTALL_ENV: join(home, 'npm-env'),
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
    const noLauncher = run([digest], { INSTALL_NO_HC: '1' });
    assert.equal(noLauncher.status, 1);
    assert.match(noLauncher.stderr, /has no hc launcher/);
    const valid = run([digest]);
    assert.equal(valid.status, 0, valid.stderr);
    assert.equal(readFileSync(record, 'utf8'), archive);
    const args = readFileSync(join(home, 'npm-args'), 'utf8');
    for (const flag of [
      '--no-audit',
      '--no-fund',
      '--no-update-notifier',
      '--ignore-scripts',
    ])
      assert.match(args, new RegExp(flag));
    const npmEnv = readFileSync(join(home, 'npm-env'), 'utf8');
    assert.match(npmEnv, /NO_UPDATE_NOTIFIER=1/);
    assert.match(npmEnv, /npm_config_update_notifier=false/);
    // Captured output is not a terminal, so the wizard stays closed.
    assert.match(valid.stdout, /Installed HermitCrab\. Run:/);
    assert.match(valid.stdout, /bin\/hc setup/);
  },
);

test(
  'installer opens the wizard through the controlling terminal, even when piped',
  { skip: process.platform !== 'linux' },
  (t) => {
    const home = mkdtempSync(join(tmpdir(), 'hc-install-wizard-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const prefix = join(home, 'prefix');
    const archive = join(home, 'fixture.tgz');
    writeFileSync(archive, 'synthetic archive bytes');
    // A launcher that reports the descriptors it was handed and a distinct
    // status, so the test sees the exec'd wizard rather than the fallback text.
    writeFileSync(
      join(home, 'npm'),
      `#!/bin/sh
for package do :; done
mkdir -p "$HERMITCRAB_INSTALL_PREFIX/lib/node_modules/hermitcrab/dist" "$HERMITCRAB_INSTALL_PREFIX/bin"
: > "$HERMITCRAB_INSTALL_PREFIX/lib/node_modules/hermitcrab/dist/cli.js"
printf '#!/bin/sh\n[ -t 0 ] && echo WIZARD_STDIN_TTY\n[ -t 1 ] && echo WIZARD_STDOUT_TTY\nexit 7\n' > "$HERMITCRAB_INSTALL_PREFIX/bin/hc"
chmod 700 "$HERMITCRAB_INSTALL_PREFIX/bin/hc"
`,
      { mode: 0o700 },
    );
    const installer = fileURLToPath(new URL('../install.sh', import.meta.url));
    // The documented one-liner pipes the installer into sh, so stdin is the
    // script rather than the terminal.
    const oneLine = join(home, 'one-line.sh');
    writeFileSync(oneLine, '#!/bin/sh\ncat "$1" | sh -s -- "$2"\n', {
      mode: 0o700,
    });
    const env = {
      ...process.env,
      HOME: home,
      PATH: `${home}:${process.env.PATH}`,
      HERMITCRAB_INSTALL_PREFIX: prefix,
    };
    delete env.HERMITCRAB_NO_WIZARD;
    const pty = fileURLToPath(new URL('./pty_driver.py', import.meta.url));
    const wizard = spawnSync(
      'python3',
      [pty, '--exec', 'sh', oneLine, installer, archive],
      { env, encoding: 'utf8', timeout: 60_000 },
    );
    assert.equal(wizard.status, 7, wizard.stderr);
    assert.match(wizard.stdout, /WIZARD_STDIN_TTY/);
    assert.match(wizard.stdout, /WIZARD_STDOUT_TTY/);
    assert.doesNotMatch(wizard.stdout, /Installed HermitCrab\. Run:/);
    const declined = spawnSync(
      'python3',
      [pty, '--exec', 'sh', oneLine, installer, archive],
      { env: { ...env, HERMITCRAB_NO_WIZARD: '1' }, encoding: 'utf8' },
    );
    assert.equal(declined.status, 0, declined.stderr);
    assert.match(declined.stdout, /Installed HermitCrab\. Run:/);
    assert.doesNotMatch(declined.stdout, /WIZARD_/);
    const captured = spawnSync('sh', [oneLine, installer, archive], {
      env,
      encoding: 'utf8',
      timeout: 60_000,
    });
    assert.equal(captured.status, 0, captured.stderr);
    assert.match(captured.stdout, /Installed HermitCrab\. Run:/);
    assert.doesNotMatch(captured.stdout, /WIZARD_/);
  },
);

test(
  'kit folder installs with one command and verifies SHA512SUMS before npm',
  { skip: process.platform !== 'linux' },
  (t) => {
    const root = mkdtempSync(join(tmpdir(), 'hc-install-kit-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const home = join(root, 'home');
    const kit = join(root, 'kit');
    mkdirSync(kit, { recursive: true });
    mkdirSync(home, { recursive: true });
    const archiveName = 'hermitcrab-0.2.0-beta.4.tgz';
    const archive = join(kit, archiveName);
    const archiveBytes = 'synthetic archive bytes';
    writeFileSync(archive, archiveBytes);
    const installerCopy = join(kit, 'install.sh');
    copyFileSync(new URL('../install.sh', import.meta.url), installerCopy);
    const digest = createHash('sha512').update(archiveBytes).digest('hex');
    const sums = join(kit, 'SHA512SUMS');
    writeFileSync(sums, `${digest}  ${archiveName}\n`);
    const record = join(home, 'npm-package');
    writeFileSync(
      join(home, 'npm'),
      `#!/bin/sh
for package do :; done
cat "$package" > "$INSTALL_RECORD"
mkdir -p "$HERMITCRAB_INSTALL_PREFIX/lib/node_modules/hermitcrab/dist" "$HERMITCRAB_INSTALL_PREFIX/bin"
: > "$HERMITCRAB_INSTALL_PREFIX/lib/node_modules/hermitcrab/dist/cli.js"
printf '#!/bin/sh\\nexit 0\\n' > "$HERMITCRAB_INSTALL_PREFIX/bin/hc"
chmod 700 "$HERMITCRAB_INSTALL_PREFIX/bin/hc"
`,
      { mode: 0o700 },
    );
    const env = {
      ...process.env,
      HOME: home,
      HERMITCRAB_INSTALL_PREFIX: join(home, '.local'),
      INSTALL_RECORD: record,
      PATH: `${home}:${process.env.PATH}`,
    };
    delete env.HERMITCRAB_NO_WIZARD;
    const installed = spawnSync('sh', [installerCopy], {
      cwd: root,
      encoding: 'utf8',
      env,
    });
    assert.equal(installed.status, 0, installed.stderr);
    assert.equal(readFileSync(record, 'utf8'), archiveBytes);
    assert.match(installed.stdout, /Verified the package SHA-512 digest\./);
    assert.match(installed.stdout, /Installed HermitCrab\. Run:/);
    const explicit = spawnSync('sh', [installerCopy, archive], {
      cwd: root,
      encoding: 'utf8',
      env: { ...env, INSTALL_RECORD: join(home, 'explicit-record') },
    });
    assert.equal(explicit.status, 0, explicit.stderr);
    assert.equal(
      readFileSync(join(home, 'explicit-record'), 'utf8'),
      archiveBytes,
    );
    writeFileSync(sums, `${'0'.repeat(128)}  ${archiveName}\n`);
    rmSync(record);
    const corrupt = spawnSync('sh', [installerCopy], {
      cwd: root,
      encoding: 'utf8',
      env,
    });
    assert.equal(corrupt.status, 1);
    assert.match(corrupt.stderr, /Package SHA-512 digest does not match\./);
    assert.equal(existsSync(record), false);
    writeFileSync(sums, `${digest}  some-other-archive.tgz\n`);
    const missingEntry = spawnSync('sh', [installerCopy], {
      cwd: root,
      encoding: 'utf8',
      env,
    });
    assert.equal(missingEntry.status, 1);
    assert.match(
      missingEntry.stderr,
      /No entry for hermitcrab-0\.2\.0-beta\.4\.tgz/,
    );
    const help = spawnSync('sh', [installerCopy, '--help'], {
      encoding: 'utf8',
      env,
    });
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /bash install\.sh/);
    assert.match(help.stdout, /HTTPS_URL EXPECTED_SHA512/);
  },
);

test(
  'published release copy downloads its embedded archive URL and digest, preserving local and explicit modes',
  { skip: process.platform !== 'linux' },
  (t) => {
    const root = mkdtempSync(join(tmpdir(), 'hc-install-release-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const home = join(root, 'home');
    const stubs = join(root, 'stubs');
    const releaseDir = join(root, 'release');
    mkdirSync(home, { recursive: true });
    mkdirSync(stubs, { recursive: true });
    mkdirSync(releaseDir, { recursive: true });
    const archiveBytes = 'published release archive bytes';
    const archiveSource = join(root, 'archive-source');
    writeFileSync(archiveSource, archiveBytes);
    const digest = createHash('sha512').update(archiveBytes).digest('hex');
    const releaseUrl =
      'https://github.com/talvasconcelos/hermitcrab/releases/download/v0.2.0-beta.4/hermitcrab-0.2.0-beta.4.tgz';
    const installer = join(releaseDir, 'install.sh');
    const generated = spawnSync(
      process.execPath,
      [
        fileURLToPath(
          new URL('../scripts/release-install.mjs', import.meta.url),
        ),
        releaseUrl,
        digest,
        installer,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(generated.status, 0, generated.stderr);
    writeFileSync(
      join(stubs, 'curl'),
      `#!/bin/sh
out=
url=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --output) out=$2; shift 2 ;;
    --) shift; url=$1; break ;;
    *) shift ;;
  esac
done
printf '%s\n' "$url" > "$CURL_URL"
cat "$CURL_SOURCE" > "$out"
`,
      { mode: 0o700 },
    );
    writeFileSync(
      join(stubs, 'npm'),
      `#!/bin/sh
for package do :; done
cat "$package" > "$INSTALL_RECORD"
mkdir -p "$HERMITCRAB_INSTALL_PREFIX/lib/node_modules/hermitcrab/dist" "$HERMITCRAB_INSTALL_PREFIX/bin"
: > "$HERMITCRAB_INSTALL_PREFIX/lib/node_modules/hermitcrab/dist/cli.js"
printf '#!/bin/sh\\nexit 0\\n' > "$HERMITCRAB_INSTALL_PREFIX/bin/hc"
chmod 700 "$HERMITCRAB_INSTALL_PREFIX/bin/hc"
`,
      { mode: 0o700 },
    );
    const env = {
      ...process.env,
      HOME: home,
      HERMITCRAB_INSTALL_PREFIX: join(home, '.local'),
      HERMITCRAB_NO_WIZARD: '1',
      HERMITCRAB_NO_PATH_SETUP: '1',
      PATH: `${stubs}:${process.env.PATH}`,
      CURL_SOURCE: archiveSource,
      CURL_URL: join(root, 'curl-url'),
      INSTALL_RECORD: join(root, 'installed-package'),
    };
    const published = spawnSync('sh', [installer], {
      cwd: root,
      encoding: 'utf8',
      env,
    });
    assert.equal(published.status, 0, published.stderr);
    assert.match(published.stdout, /Verified the package SHA-512 digest\./);
    assert.equal(
      readFileSync(join(root, 'curl-url'), 'utf8').trim(),
      releaseUrl,
    );
    assert.equal(
      readFileSync(join(root, 'installed-package'), 'utf8'),
      archiveBytes,
    );
    rmSync(join(root, 'curl-url'));
    const overrideUrl =
      'https://example.invalid/explicit-hermitcrab-0.2.0-beta.4.tgz';
    const explicit = spawnSync('sh', [installer, overrideUrl, digest], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...env,
        CURL_URL: join(root, 'curl-url'),
        INSTALL_RECORD: join(root, 'explicit-package'),
      },
    });
    assert.equal(explicit.status, 0, explicit.stderr);
    assert.equal(
      readFileSync(join(root, 'curl-url'), 'utf8').trim(),
      overrideUrl,
    );
    assert.equal(
      readFileSync(join(root, 'explicit-package'), 'utf8'),
      archiveBytes,
    );
    rmSync(join(root, 'curl-url'));
    const archiveName = 'hermitcrab-0.2.0-beta.4.tgz';
    writeFileSync(join(releaseDir, archiveName), archiveBytes);
    writeFileSync(
      join(releaseDir, 'SHA512SUMS'),
      `${digest}  ${archiveName}\n`,
    );
    const local = spawnSync('sh', [installer], {
      cwd: root,
      encoding: 'utf8',
      env: { ...env, INSTALL_RECORD: join(root, 'local-package') },
    });
    assert.equal(local.status, 0, local.stderr);
    assert.match(local.stdout, /Verified the package SHA-512 digest\./);
    assert.equal(existsSync(join(root, 'curl-url')), false);
    assert.equal(
      readFileSync(join(root, 'local-package'), 'utf8'),
      archiveBytes,
    );
  },
);

test(
  'installer adds the prefix to shell profiles once and skips when already on PATH',
  { skip: process.platform !== 'linux' },
  (t) => {
    const root = mkdtempSync(join(tmpdir(), 'hc-install-path-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const home = join(root, 'home');
    mkdirSync(home, { recursive: true });
    const archive = join(root, 'fixture.tgz');
    writeFileSync(archive, 'synthetic archive bytes');
    writeFileSync(join(home, '.bashrc'), '# existing profile line\n');
    writeFileSync(
      join(home, 'npm'),
      `#!/bin/sh
mkdir -p "$HERMITCRAB_INSTALL_PREFIX/lib/node_modules/hermitcrab/dist" "$HERMITCRAB_INSTALL_PREFIX/bin"
: > "$HERMITCRAB_INSTALL_PREFIX/lib/node_modules/hermitcrab/dist/cli.js"
printf '#!/bin/sh\\nexit 0\\n' > "$HERMITCRAB_INSTALL_PREFIX/bin/hc"
chmod 700 "$HERMITCRAB_INSTALL_PREFIX/bin/hc"
`,
      { mode: 0o700 },
    );
    const prefix = join(home, '.local');
    const env = {
      ...process.env,
      HOME: home,
      HERMITCRAB_INSTALL_PREFIX: prefix,
      HERMITCRAB_NO_WIZARD: '1',
      PATH: `${home}:${process.env.PATH}`,
    };
    delete env.HERMITCRAB_NO_PATH_SETUP;
    const installer = fileURLToPath(new URL('../install.sh', import.meta.url));
    const first = spawnSync('sh', [installer, archive], {
      encoding: 'utf8',
      env,
    });
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /Added .* to PATH in .*\.bashrc/);
    const bashrc = readFileSync(join(home, '.bashrc'), 'utf8');
    assert.match(bashrc, /# existing profile line/);
    const marker = `# HermitCrab installer: ${prefix}/bin`;
    assert.equal(bashrc.split(marker).length - 1, 1);
    assert.match(bashrc, /PATH=".*\/\.local\/bin":"\$PATH"; export PATH/);
    assert.equal(existsSync(join(home, '.profile')), false);
    const second = spawnSync('sh', [installer, archive], {
      encoding: 'utf8',
      env,
    });
    assert.equal(second.status, 0, second.stderr);
    assert.equal(readFileSync(join(home, '.bashrc'), 'utf8'), bashrc);
    const homeAlreadyOnPath = join(root, 'home2');
    mkdirSync(homeAlreadyOnPath, { recursive: true });
    const onPath = spawnSync('sh', [installer, archive], {
      encoding: 'utf8',
      env: {
        ...env,
        HOME: homeAlreadyOnPath,
        PATH: `${prefix}/bin:${homeAlreadyOnPath}:${home}:${process.env.PATH}`,
      },
    });
    assert.equal(onPath.status, 0, onPath.stderr);
    assert.equal(existsSync(join(homeAlreadyOnPath, '.profile')), false);
  },
);

test(
  'installer reuses a private Node runtime and writes launchers that work without system node',
  { skip: process.platform !== 'linux' },
  (t) => {
    const root = mkdtempSync(join(tmpdir(), 'hc-install-runtime-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const home = join(root, 'home');
    mkdirSync(home, { recursive: true });
    const prefix = join(root, 'prefix');
    const runtimeBin = join(prefix, 'lib', 'hermitcrab', 'node', 'bin');
    mkdirSync(runtimeBin, { recursive: true });
    symlinkSync(process.execPath, join(runtimeBin, 'node'));
    writeFileSync(
      join(runtimeBin, 'npm'),
      `#!/bin/sh
mkdir -p "$HERMITCRAB_INSTALL_PREFIX/lib/node_modules/hermitcrab/dist" "$HERMITCRAB_INSTALL_PREFIX/lib/node_modules/hermitcrab/scripts" "$HERMITCRAB_INSTALL_PREFIX/bin"
printf 'console.log("installed-ok");\\n' > "$HERMITCRAB_INSTALL_PREFIX/lib/node_modules/hermitcrab/dist/cli.js"
: > "$HERMITCRAB_INSTALL_PREFIX/lib/node_modules/hermitcrab/scripts/demo-reliability.mjs"
printf '#!/bin/sh\\nexit 1\\n' > "$HERMITCRAB_INSTALL_PREFIX/bin/hc"
chmod 700 "$HERMITCRAB_INSTALL_PREFIX/bin/hc"
`,
      { mode: 0o700 },
    );
    const archive = join(root, 'fixture.tgz');
    writeFileSync(archive, 'synthetic archive bytes');
    const installer = fileURLToPath(new URL('../install.sh', import.meta.url));
    const env = {
      ...process.env,
      HOME: home,
      HERMITCRAB_INSTALL_PREFIX: prefix,
      HERMITCRAB_NO_WIZARD: '1',
      HERMITCRAB_NO_PATH_SETUP: '1',
      PATH: '/usr/bin:/bin',
    };
    delete env.NODE_OPTIONS;
    const installed = spawnSync('sh', [installer, archive], {
      encoding: 'utf8',
      env,
    });
    assert.equal(installed.status, 0, installed.stderr);
    const launcher = join(prefix, 'bin', 'hc');
    assert.equal(lstatSync(launcher).isSymbolicLink(), false);
    assert.match(readFileSync(launcher, 'utf8'), /lib\/hermitcrab\/node\/bin/);
    const version = spawnSync(launcher, ['--version'], {
      encoding: 'utf8',
      env: { ...env, NODE_OPTIONS: '' },
    });
    assert.equal(version.status, 0, version.stderr);
    assert.equal(version.stdout.trim(), 'installed-ok');
    const demo = spawnSync(join(prefix, 'bin', 'hc-demo'), [], {
      encoding: 'utf8',
      env: { ...env, NODE_OPTIONS: '' },
    });
    assert.equal(demo.status, 0, demo.stderr);
  },
);

test(
  'installer verifies a downloaded Node runtime before installing',
  { skip: process.platform !== 'linux' },
  (t) => {
    const root = mkdtempSync(join(tmpdir(), 'hc-install-node-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const home = join(root, 'home');
    const stubs = join(root, 'stubs');
    mkdirSync(home, { recursive: true });
    mkdirSync(stubs, { recursive: true });
    const archive = join(root, 'fixture.tgz');
    writeFileSync(archive, 'synthetic archive bytes');
    writeFileSync(
      join(stubs, 'curl'),
      `#!/bin/sh
while [ "$1" != --output ]; do shift; done
printf 'not a real node archive' > "$2"
`,
      { mode: 0o700 },
    );
    const prefix = join(root, 'prefix');
    const installer = fileURLToPath(new URL('../install.sh', import.meta.url));
    const env = {
      ...process.env,
      HOME: home,
      HERMITCRAB_INSTALL_PREFIX: prefix,
      HERMITCRAB_NO_WIZARD: '1',
      HERMITCRAB_NO_PATH_SETUP: '1',
      PATH: `${stubs}:/usr/bin:/bin`,
    };
    delete env.NODE_OPTIONS;
    const result = spawnSync('sh', [installer, archive], {
      encoding: 'utf8',
      env,
    });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /downloaded Node\.js archive failed its checksum check/,
    );
    assert.equal(existsSync(prefix), false);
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
  const installed = join(prefix, 'lib', 'node_modules', 'hermitcrab');
  assert.equal(existsSync(join(installed, 'src')), false);
  assert.equal(
    existsSync(join(installed, 'node_modules', 'typescript')),
    false,
  );
  assert.equal(existsSync(join(installed, 'dist', 'pi', 'scripted.js')), false);
  assert.equal(existsSync(join(installed, 'dist-test')), false);
  for (const name of [
    'docs/README.md',
    'LICENSE',
    'CHANGELOG.md',
    'QUICKSTART.md',
    'README.md',
  ])
    assert.equal(existsSync(join(installed, name)), true, name);
  assert.equal(
    JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8')).license,
    'MIT',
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
  const scriptedWorkspace = join(home, 'scripted-workspace');
  mkdirSync(scriptedWorkspace);
  ok(
    run(
      'scripted workspace init',
      hc,
      [
        '--workspace',
        scriptedWorkspace,
        '--identity',
        'alpha',
        'init',
        '--empty',
      ],
      { env: { ...env, NODE_OPTIONS: '' } },
    ),
  );
  const scripted = run(
    'scripted provider refusal',
    hc,
    [
      '--workspace',
      scriptedWorkspace,
      '--identity',
      'alpha',
      'turn',
      'scripted',
      'fixture',
      'probe',
      'hello',
    ],
    { env: { ...env, NODE_OPTIONS: '' } },
  );
  assert.equal(scripted.status, 1);
  assert.match(scripted.stderr, /unsupported provider scripted/u);
  const guard = join(home, 'network-guard.mjs');
  writeFileSync(
    guard,
    `globalThis.fetch = async (url) => {
    if (String(url) === 'http://127.0.0.1:11434/v1/models') return Response.json({data:[{id:'synthetic'}]});
    throw new Error('Unexpected network request');
  };`,
  );
  env.NODE_OPTIONS = `--import=${new URL('file://' + guard).href}`;
  ok(run('setup', hc, ['setup'], { input: '1\n\n1\n1\n' }));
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
  // A repeat installation must replace the program only. Compare the workspace
  // byte for byte, including file modes, so keys and configuration prove intact.
  const snapshot = (root) => {
    const entries = {};
    for (const relative of readdirSync(root, { recursive: true }).sort()) {
      const path = join(root, relative);
      const info = lstatSync(path);
      entries[relative] = info.isSymbolicLink()
        ? `link:${readlinkSync(path)}`
        : info.isDirectory()
          ? 'dir'
          : `file:${info.mode.toString(8)}:${createHash('sha256').update(readFileSync(path)).digest('hex')}`;
    }
    return entries;
  };
  const workspace = join(home, '.hermitcrab');
  const before = snapshot(workspace);
  assert.ok(Object.keys(before).length > 0);
  ok(
    run('reinstall package', 'sh', [installer, join(home, archive)], {
      timeout: 180_000,
      env: { ...env, NODE_OPTIONS: '' },
    }),
  );
  assert.deepEqual(snapshot(workspace), before);
});
