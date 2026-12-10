import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';

const dist = new URL('../dist/', import.meta.url);
const { version } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url)),
);
let revision;
try {
  revision = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], {
    cwd: new URL('..', import.meta.url),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
} catch {
  // Source archives can build without Git metadata.
}
const hash = createHash('sha256');
for (const name of readdirSync(dist, { recursive: true })
  .filter((name) => name.endsWith('.js'))
  .sort()) {
  hash
    .update(name)
    .update('\0')
    .update(readFileSync(new URL(name, dist)))
    .update('\0');
}
const build = [version, revision, hash.digest('hex').slice(0, 12)]
  .filter(Boolean)
  .join('+');
writeFileSync(new URL('build.json', dist), JSON.stringify(build) + '\n');
