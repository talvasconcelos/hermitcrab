import { createHash } from 'node:crypto';
import { Decrypter, Encrypter } from 'age-encryption';
import {
  closeSync,
  constants,
  cpSync,
  createReadStream,
  createWriteStream,
  existsSync,
  fstatSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { create, extract } from 'tar';
import { critical, isOwner } from './policy.js';
import { interaction } from './provider-auth.js';
import {
  digest,
  object,
  publish,
  refuse,
  stat,
  uuid,
  type Workspace,
} from './workspace.js';

const manifest = 'backup.json';
const ageHeader = Buffer.from('age-encryption.org/v1\n');

async function backupPassphrase(confirm: boolean) {
  if (!process.stdin.isTTY)
    refuse('encrypted backups require a terminal for the passphrase');
  const prompt = interaction(process.stderr);
  try {
    const value = await prompt.run.prompt({
      type: 'secret',
      message: 'Backup passphrase:',
    });
    if (!value) refuse('enter a backup passphrase');
    if (confirm) {
      if (value.length < 16 || /^\d+$/u.test(value))
        refuse('use a passphrase of at least 16 characters');
      const repeated = await prompt.run.prompt({
        type: 'secret',
        message: 'Confirm passphrase:',
      });
      if (value !== repeated) refuse('passphrases do not match');
    }
    return value;
  } finally {
    prompt.close();
  }
}

function safePath(path: string) {
  const target = resolve(path);
  if (critical.some((root) => target === root || target.startsWith(root + sep)))
    refuse('path is outside every allowed root');
  let existing = target;
  while (!existsSync(existing)) existing = dirname(existing);
  if (realpathSync(existing) !== existing)
    refuse('backup path must not use symlinks');
  return target;
}

function treeDigest(root: string) {
  const hash = createHash('sha256');
  const buffer = Buffer.alloc(64 * 1024);
  const walk = (relative = '') => {
    for (const name of readdirSync(join(root, relative)).sort()) {
      if (!relative && name === manifest) continue;
      const entry = join(relative, name);
      const path = join(root, entry);
      const info = stat(path);
      if (!info) refuse('backup file disappeared during verification');
      if (info.isDirectory()) {
        hash.update(JSON.stringify([entry, 'directory']) + '\n');
        walk(entry);
        continue;
      }
      const fd = openSync(
        path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const before = fstatSync(fd);
        if (!before.isFile() || before.nlink !== 1)
          refuse('invalid backup file');
        hash.update(JSON.stringify([entry, 'file', before.size]) + '\n');
        let count = 0;
        for (let n: number; (n = readSync(fd, buffer)) > 0; count += n)
          hash.update(buffer.subarray(0, n));
        if (count !== before.size || fstatSync(fd).mtimeMs !== before.mtimeMs)
          refuse('backup file changed during verification');
      } finally {
        closeSync(fd);
      }
    }
  };
  walk();
  return hash.digest('hex');
}

function backupDestination(ws: Workspace, input: string) {
  ws.authorize();
  if (!isOwner(ws)) refuse('owner administration required');
  const destination = safePath(input);
  if (destination.startsWith(ws.root + sep) || destination === ws.root)
    refuse('backup destination must be outside the workspace');
  if (stat(join(ws.root, manifest)))
    refuse('workspace contains the reserved backup manifest name');
  return destination;
}

function manifestFor(ws: Workspace, checksum: string) {
  return (
    JSON.stringify(
      {
        version: 2,
        workspace: ws.binding.workspace,
        identity: ws.identity,
        digest: checksum,
        created: new Date().toISOString(),
      },
      null,
      2,
    ) + '\n'
  );
}

function created(
  ws: Workspace,
  destination: string,
  checksum: string,
  encrypted: boolean,
) {
  return {
    status: 'created',
    destination,
    workspace: ws.binding.workspace,
    digest: checksum,
    encrypted,
    note: 'Start the gateway on the restored copy, never on both at once.',
  };
}

function copyDirectoryContents(source: string, destination: string) {
  // The destination is already prepared; strict copies must target new entries.
  for (const name of readdirSync(source)) {
    cpSync(join(source, name), join(destination, name), {
      recursive: true,
      dereference: false,
      preserveTimestamps: true,
      errorOnExist: true,
      force: false,
    });
  }
}

export function createBackup(ws: Workspace, input: string) {
  const destination = backupDestination(ws, input);
  if (existsSync(destination) && readdirSync(destination).length)
    refuse('backup destination must be empty');
  const checksum = treeDigest(ws.root);
  mkdirSync(destination, { recursive: true, mode: 0o700 });
  try {
    copyDirectoryContents(ws.root, destination);
    if (treeDigest(destination) !== checksum)
      refuse('backup copy digest mismatch');
  } catch (error) {
    // A failed copy must stay retryable: the next attempt requires an empty
    // destination, so remove whatever this one wrote.
    for (const name of readdirSync(destination))
      rmSync(join(destination, name), { recursive: true, force: true });
    throw error;
  }
  publish(join(destination, manifest), manifestFor(ws, checksum));
  return created(ws, destination, checksum, false);
}

export async function createEncryptedBackup(
  ws: Workspace,
  input: string,
  passphrase = () => backupPassphrase(true),
) {
  const destination = backupDestination(ws, input);
  if (stat(destination)) refuse('encrypted backup destination already exists');
  const encrypter = new Encrypter();
  encrypter.setPassphrase(await passphrase());
  const checksum = treeDigest(ws.root);
  mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
  const stage = mkdtempSync(join(dirname(destination), '.hc-seal-'));
  try {
    publish(join(stage, manifest), manifestFor(ws, checksum));
    const manifestArchive = join(stage, 'manifest.tar');
    await create({ cwd: stage, file: manifestArchive, strict: true }, [
      manifest,
    ]);
    const archive = create({ cwd: ws.root, strict: true }, [
      '.',
      `@${manifestArchive}`,
    ]);
    const data = Readable.from(archive, { objectMode: false });
    try {
      const sealed = await encrypter.encrypt(
        Readable.toWeb(data) as ReadableStream<Uint8Array>,
      );
      const output = join(stage, 'sealed');
      await pipeline(
        sealed,
        createWriteStream(output, { mode: 0o600, flags: 'wx' }),
      );
      if (treeDigest(ws.root) !== checksum)
        refuse('workspace changed during backup');
      linkSync(output, destination);
    } finally {
      data.destroy();
      archive.destroy();
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  return created(ws, destination, checksum, true);
}

function verifyClone(source: string, identity: string) {
  if (!stat(join(source, manifest))?.isFile())
    refuse('invalid backup manifest');
  const raw = readFileSync(join(source, manifest));
  let value: unknown;
  try {
    value = JSON.parse(raw.toString());
  } catch {
    refuse('invalid backup manifest');
  }
  if (
    !object(value) ||
    (value.version !== 1 && value.version !== 2) ||
    typeof value.workspace !== 'string' ||
    !uuid.test(value.workspace) ||
    typeof value.identity !== 'string' ||
    (value.version === 2 &&
      (typeof value.digest !== 'string' || !digest.test(value.digest)))
  )
    refuse('invalid backup manifest');
  if (!stat(join(source, 'workspace.json'))?.isFile())
    refuse('backup is missing workspace.json');
  let config: unknown;
  try {
    config = JSON.parse(
      readFileSync(join(source, 'workspace.json')).toString(),
    );
  } catch {
    refuse('invalid backup workspace.json');
  }
  if (
    !object(config) ||
    config.id !== value.workspace ||
    !object(config.identities) ||
    !Object.hasOwn(config.identities, identity)
  )
    refuse('backup does not contain this identity');
  const checksum = treeDigest(source);
  if (value.version === 2 && value.digest !== checksum)
    refuse('backup digest mismatch');
  return {
    workspace: value.workspace,
    verified: value.version === 2,
    checksum,
  };
}

export async function restoreBackup(
  root: string,
  input: string,
  identity: string,
  passphrase = () => backupPassphrase(false),
) {
  const source = safePath(input);
  const target = resolve(root);
  const kind = stat(source);
  if (!kind) refuse('backup not found');
  if (readdirSync(target).length)
    refuse('restore target must be an empty directory');
  const encrypted = kind.isFile();
  if (encrypted) {
    const fd = openSync(
      source,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const header = Buffer.alloc(ageHeader.length);
      readSync(fd, header);
      if (!header.equals(ageHeader))
        refuse('expected a HermitCrab backup directory or an age backup file');
    } finally {
      closeSync(fd);
    }
  }
  const original = encrypted ? undefined : verifyClone(source, identity);
  const stage = mkdtempSync(join(dirname(target), '.hc-restore-'));
  try {
    if (encrypted) {
      const decrypter = new Decrypter();
      decrypter.addPassphrase(await passphrase());
      const sealed = createReadStream(source, {
        fd: openSync(
          source,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        ),
      });
      try {
        const archive = await decrypter.decrypt(
          Readable.toWeb(sealed) as ReadableStream<Uint8Array>,
        );
        await pipeline(
          archive,
          async function* (chunks) {
            for await (const chunk of chunks) yield Buffer.from(chunk);
          },
          extract({
            cwd: stage,
            strict: true,
            preserveOwner: false,
            umask: 0o077,
            filter: (path, entry) => {
              if (
                path.startsWith('/') ||
                path.split('/').includes('..') ||
                !('type' in entry) ||
                !['File', 'Directory'].includes(entry.type)
              )
                refuse('unsupported encrypted backup archive entry');
              return true;
            },
          }),
        );
      } catch {
        refuse(
          'could not decrypt or unpack the backup; check the passphrase and file',
        );
      } finally {
        sealed.destroy();
      }
    } else {
      copyDirectoryContents(source, stage);
    }
    const checked = verifyClone(stage, identity);
    if (original && checked.checksum !== original.checksum)
      refuse('restored copy digest mismatch');
    rmSync(join(stage, manifest));
    renameSync(stage, target);
    return {
      status: 'restored',
      workspace: checked.workspace,
      identity,
      digest: checked.checksum,
      verified: checked.verified,
      encrypted,
      note: 'Start the gateway on this copy. Do not run the old copy against the same channel bindings.',
    };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
