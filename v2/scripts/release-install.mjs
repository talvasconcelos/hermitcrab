#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const [url, digest, output] = process.argv.slice(2);
if (
  !url ||
  !url.startsWith('https://') ||
  !digest ||
  !/^[0-9a-f]{128}$/iu.test(digest)
) {
  console.error(
    'Usage: node scripts/release-install.mjs HTTPS_URL SHA512 [OUTPUT]',
  );
  process.exit(1);
}
const source = readFileSync(
  fileURLToPath(new URL('../install.sh', import.meta.url)),
  'utf8',
);
const replace = (text, key, value) => {
  const pattern = new RegExp(`^${key}=.*$`, 'mu');
  if (!pattern.test(text)) throw new Error(`install.sh is missing ${key}`);
  return text.replace(pattern, `${key}=${value}`);
};
const release = replace(
  replace(source, 'DEFAULT_ARCHIVE_URL', url),
  'DEFAULT_ARCHIVE_SHA512',
  digest.toLowerCase(),
);
if (output) writeFileSync(output, release, { mode: 0o755 });
else process.stdout.write(release);
