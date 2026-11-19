import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, basename } from 'node:path';

export class Refusal extends Error {}
export function refuse(message: string): never {
  throw new Refusal(message);
}
export const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export const digest = /^[a-f0-9]{64}$/;
export const sha = (bytes: string | Buffer) =>
  createHash('sha256').update(bytes).digest('hex');
export const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function stat(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (
    info &&
    (info.isSymbolicLink() ||
      (!info.isDirectory() && (!info.isFile() || info.nlink !== 1)))
  ) {
    refuse('unsafe workspace path');
  }
  return info;
}
export function folder(path: string, create = false) {
  if (create && !stat(path)) mkdirSync(path, { mode: 0o700 });
  if (!stat(path)?.isDirectory()) refuse('invalid workspace directory');
  return path;
}
export function bytes(path: string): Buffer | undefined {
  const info = stat(path);
  if (!info) return undefined;
  if (!info.isFile()) refuse('expected workspace file');
  return readFileSync(path);
}
export function boundedBytes(path: string, limit: number) {
  if (!stat(path)) return undefined;
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.size > limit)
      refuse('invalid file or file exceeds size limit');
    const raw = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < raw.length) {
      const count = readSync(fd, raw, offset, raw.length - offset, null);
      if (!count) break;
      offset += count;
    }
    if (offset !== info.size) refuse('file changed while reading');
    return raw.subarray(0, offset);
  } finally {
    closeSync(fd);
  }
}

export function publish(
  path: string,
  data: string | Buffer,
  exclusive = false,
) {
  const tmp = join(dirname(path), `.hc-${randomUUID()}.tmp`);
  writeFileSync(tmp, data, { flag: 'wx', mode: 0o600 });
  try {
    if (exclusive) linkSync(tmp, path);
    else {
      stat(path);
      renameSync(tmp, path);
    }
  } finally {
    if (lstatSync(tmp, { throwIfNoEntry: false })) unlinkSync(tmp);
  }
}

export interface Identity {
  active: boolean;
  hosted: { enabled: boolean; models: string[] };
  model?: unknown;
}
export interface Binding {
  workspace: string;
  identity: string;
  root: string;
}
export function lockWorkspace(input: string) {
  const root = resolve(input);
  if (!stat(root)?.isDirectory() || realpathSync(root) !== root)
    refuse('invalid workspace path');
  // Child locks the parent's open file description (fd 3); the parent retains it until exit.
  const fd = openSync(root, 'r');
  try {
    const lock = spawnSync('flock', ['-n', '-E', '73', '3'], {
      stdio: ['ignore', 'ignore', 'ignore', fd],
    });
    if (lock.status === 73) refuse('workspace already has a writer');
    if (lock.status !== 0)
      refuse('workspace writer lock unavailable (requires util-linux flock)');
    return { root, close: () => closeSync(fd) };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

export class Workspace {
  readonly binding: Binding;
  readonly identityRoot: string;
  readonly system: string;
  readonly state: string;
  readonly database: string;

  constructor(
    readonly root: string,
    readonly identity: string,
  ) {
    const { id } = this.config();
    // Roots are derived from slugs, not configurable aliases or paths.
    this.identityRoot = folder(
      join(folder(join(root, 'identities')), identity),
    );
    this.binding = { workspace: id, identity, root: `identities/${identity}` };
    this.system = folder(
      join(folder(join(root, 'system'), true), 'hermitcrab-v2'),
      true,
    );
    const registry = join(this.system, 'workspace-id');
    const previous = bytes(registry);
    if (!previous) publish(registry, id, true);
    else if (previous.toString() !== id) refuse('workspace binding changed');
    this.state = folder(join(this.system, identity), true);
    this.database = join(this.system, 'pi.sqlite');
  }

  config(): { id: string; policy: Identity; owner?: string } {
    let value: unknown;
    try {
      value = JSON.parse(
        bytes(join(this.root, 'workspace.json'))?.toString() ?? '',
      );
    } catch {
      refuse('invalid workspace.json');
    }
    if (!object(value) || value.version !== 2 || value.disposable !== true)
      refuse('expected disposable v2 workspace');
    if (typeof value.id !== 'string' || !uuid.test(value.id))
      refuse('invalid workspace.id');
    if (!object(value.identities)) refuse('invalid identities');
    for (const [slug, spec] of Object.entries(value.identities)) {
      if (!/^[a-z][a-z0-9_]{0,31}$/.test(slug))
        refuse('invalid identities key');
      if (!object(spec) || typeof spec.active !== 'boolean')
        refuse('invalid identities.active');
      if ('root' in spec) refuse('invalid identities.root (roots are derived)');
      if (!object(spec.hosted) || typeof spec.hosted.enabled !== 'boolean')
        refuse('invalid identities.hosted.enabled');
      if (
        !Array.isArray(spec.hosted.models) ||
        spec.hosted.models.some(
          (m) =>
            typeof m !== 'string' || !/^[a-z0-9._-]+\/[a-z0-9._:-]+$/i.test(m),
        )
      ) {
        refuse('invalid identities.hosted.models');
      }
    }
    if (!Object.hasOwn(value.identities, this.identity))
      refuse('unknown identity');
    if (
      'owner' in value &&
      (typeof value.owner !== 'string' ||
        !Object.hasOwn(value.identities, value.owner))
    )
      refuse('invalid workspace.owner (expected a configured identity slug)');
    const policy = value.identities[this.identity] as Identity;
    if (!policy.active) refuse('identity disabled');
    return {
      id: value.id,
      policy,
      owner: typeof value.owner === 'string' ? value.owner : undefined,
    };
  }

  owner() {
    return this.config().owner;
  }

  authorize() {
    const { id, policy } = this.config();
    if (id !== this.binding.workspace) refuse('workspace binding changed');
    folder(dirname(this.identityRoot));
    folder(this.identityRoot);
    return policy;
  }
  checkDatabase() {
    folder(dirname(this.system));
    folder(this.system);
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      const path = this.database + suffix;
      if (stat(path) && !stat(path)?.isFile()) refuse('invalid SQLite path');
    }
  }
}

export function filename(name: string) {
  return (
    name.length > 3 &&
    basename(name) === name &&
    !name.startsWith('.') &&
    name.endsWith('.md')
  );
}
