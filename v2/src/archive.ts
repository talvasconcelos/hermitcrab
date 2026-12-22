import {
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  realpathSync,
  unlinkSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Audit } from './audit.js';
import { archiveLimit as bundleLimit, consume } from './approvals.js';
import { zone } from './policy.js';
import { categories, collectionOf, record, stores } from './records.js';
import {
  validateMemory,
  type Boundary,
  type MemoryStore,
} from './memory/store.js';
import {
  decodeHistory,
  histories,
  historyBytes,
  historyFile,
  parseRef,
} from './pi/sessions.js';
import {
  boundedBytes,
  digest,
  folder,
  object,
  publish,
  refuse,
  Refusal,
  sha,
  stat,
  uuid,
  type Workspace,
} from './workspace.js';
import type { Harness } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';

const memoryLimit = 12 * 1024 * 1024;
const fileLimit = 512 * 1024;
const maxFiles = 2_000;
const supportedPath = new RegExp(
  `^(?:(?:${categories.join('|')})/[^/]+\\.md|archive/[0-9]{4}/(?:${categories.join('|')})/[^/]+\\.md|versions/[a-f0-9-]{36}/[0-9]{12}\\.md|forgotten/[a-f0-9-]{36}\\.md|forgotten\\.md)$`,
  'u',
);
const storePath = new RegExp(
  `^(?:(?:${stores.join('|')})/[^/]+\\.md|knowledge/(?:articles|books|docs|notes)/[^/]+\\.md|journal/[0-9]{4}-[0-9]{2}-[0-9]{2}\\.md)$`,
  'u',
);
const storeVersionPath = new RegExp(
  `^(?:${stores.join('|')})/versions/[a-f0-9-]{36}/[0-9]{12}\\.md$`,
  'u',
);
const journalPath = /^journal\/[0-9]{4}-[0-9]{2}-[0-9]{2}\.md$/u;

function archivePath(ws: Workspace, input: string) {
  const path = resolve(input);
  const rel = relative(ws.root, path);
  const error =
    'archive path must be outside the workspace with a canonical parent';
  if (!(rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)))
    refuse(error);
  let parent: string;
  try {
    parent = realpathSync(folder(dirname(path)));
  } catch {
    refuse(error);
  }
  if (parent !== dirname(path)) refuse(error);
  try {
    if (realpathSync(path) !== path) refuse(error);
  } catch (caught) {
    if (caught instanceof Refusal) throw caught;
    if ((caught as NodeJS.ErrnoException)?.code !== 'ENOENT') refuse(error);
    if (lstatSync(path, { throwIfNoEntry: false })) refuse(error);
  }
  // A non-owner identity has no path outside its own root, including a bundle path.
  return { path, placement: zone(ws, path) };
}

// Bundle paths stay logical; private pre-images and suppression never enter the vault.
function memoryPath(root: string, state: string, path: string) {
  return join(
    /^(?:versions\/|forgotten\/|forgotten\.md$)/u.test(path)
      ? join(state, 'memory')
      : root,
    path,
  );
}
function storePathOnDisk(root: string, state: string, path: string) {
  const match = /^([^/]+)\/versions\/(.+)$/u.exec(path);
  return match
    ? join(state, 'store-versions', match[1], match[2])
    : join(root, path);
}
function readMemory(root: string, state: string) {
  const files = new Map<string, Buffer>();
  let size = 0;
  const add = (path: string) => {
    if (!supportedPath.test(path)) refuse('unsupported memory record');
    const raw = boundedBytes(memoryPath(root, state, path), fileLimit);
    if (!raw || files.size >= maxFiles || (size += raw.length) > memoryLimit)
      refuse('memory archive exceeds limits or file changed');
    files.set(path, raw);
  };
  const names = (path: string) =>
    stat(path) ? readdirSync(folder(path)).sort() : [];
  if (stat(memoryPath(root, state, 'forgotten.md'))) add('forgotten.md');
  for (const dir of [...categories, 'forgotten']) {
    for (const name of names(memoryPath(root, state, `${dir}/`)))
      if (!name.startsWith('.') && name.endsWith('.md')) add(`${dir}/${name}`);
  }
  const archive = memoryPath(root, state, 'archive/');
  for (const year of names(archive)) {
    if (year.startsWith('.')) continue;
    if (!/^[0-9]{4}$/u.test(year))
      refuse(`unsupported memory archive path: archive/${year}`);
    for (const category of names(join(archive, year))) {
      if (category.startsWith('.')) continue;
      if (!(categories as readonly string[]).includes(category))
        refuse(`unsupported memory archive path: archive/${year}/${category}`);
      for (const name of names(join(archive, year, category)))
        if (!name.startsWith('.') && name.endsWith('.md'))
          add(`archive/${year}/${category}/${name}`);
    }
  }
  for (const id of names(memoryPath(root, state, 'versions/'))) {
    if (id.endsWith('.json')) continue;
    if (!uuid.test(id)) refuse('invalid version directory');
    for (const name of names(memoryPath(root, state, `versions/${id}`)))
      if (!name.startsWith('.') && name.endsWith('.md'))
        add(`versions/${id}/${name}`);
  }
  return files;
}

function readStores(root: string, state: string) {
  const files = new Map<string, Buffer>();
  let size = 0;
  // Knowledge records live one folder deeper, in their collections; every other
  // store stays flat. A collection folder and a loose record never collide.
  const storeFiles = (dir: string, name: string) => {
    const rows: string[] = [];
    for (const file of stat(dir) ? readdirSync(folder(dir)).sort() : []) {
      if (file.startsWith('.')) continue;
      const path = join(dir, file);
      if (stat(path)?.isDirectory()) {
        if (name !== 'knowledge' || !collectionOf(file)) continue;
        for (const nested of readdirSync(folder(path)).sort()) {
          if (nested.startsWith('.') || !nested.endsWith('.md')) continue;
          rows.push(`${file}/${nested}`);
        }
        continue;
      }
      if (file.endsWith('.md')) rows.push(file);
    }
    return rows;
  };
  for (const name of [...stores, 'journal']) {
    const dir = join(root, name);
    for (const file of storeFiles(dir, name)) {
      const path = `${name}/${file}`;
      if (!storePath.test(path)) refuse('unsupported store record');
      const raw = boundedBytes(join(dir, file), fileLimit);
      if (!raw || files.size >= maxFiles || (size += raw.length) > memoryLimit)
        refuse('store archive exceeds limits or file changed');
      if (!journalPath.test(path)) record(raw);
      files.set(path, raw);
    }
    const versions = join(state, 'store-versions', name);
    if (!stat(versions)) continue;
    for (const id of readdirSync(folder(versions)).sort()) {
      if (!stat(join(versions, id))?.isDirectory()) continue;
      if (!uuid.test(id)) refuse('invalid store version directory');
      for (const file of readdirSync(folder(join(versions, id))).sort()) {
        if (!file.endsWith('.md')) continue;
        const path = `${name}/versions/${id}/${file}`;
        if (!storeVersionPath.test(path)) refuse('unsupported store record');
        const raw = boundedBytes(join(versions, id, file), fileLimit);
        if (
          !raw ||
          files.size >= maxFiles ||
          (size += raw.length) > memoryLimit
        )
          refuse('store archive exceeds limits or file changed');
        if (record(raw).id !== id) refuse('store version binding mismatch');
        files.set(path, raw);
      }
    }
  }
  return files;
}

const pack = (raw: Buffer) => ({
  bytes: raw.length,
  sha256: sha(raw),
  base64: raw.toString('base64'),
});
function unpack(value: unknown, max: number) {
  if (
    !object(value) ||
    Object.keys(value).length !== 3 ||
    typeof value.bytes !== 'number' ||
    !Number.isSafeInteger(value.bytes) ||
    value.bytes < 0 ||
    value.bytes > max ||
    typeof value.sha256 !== 'string' ||
    !digest.test(value.sha256) ||
    typeof value.base64 !== 'string' ||
    value.base64.length !== 4 * Math.ceil(value.bytes / 3)
  )
    refuse('invalid archive record');
  const raw = Buffer.from(value.base64, 'base64');
  if (
    raw.length !== value.bytes ||
    raw.toString('base64') !== value.base64 ||
    sha(raw) !== value.sha256
  )
    refuse('archive record integrity mismatch');
  return raw;
}

function references(
  sources: Set<string>,
  ws: Workspace,
  rows: ReturnType<typeof decodeHistory>,
) {
  const entries = new Set(
    rows.flatMap((row) => row.entries.map((e) => `${row.ref}:${e.id}`)),
  );
  let unresolvedReferences = 0;
  let externalSources = 0;
  for (const source of sources) {
    if (!source.startsWith('pi:')) {
      externalSources++;
      continue;
    }
    const ref = source.slice(3);
    try {
      const parsed = parseRef(ref);
      if (
        parsed.identity === ws.identity &&
        parsed.entry !== undefined &&
        entries.has(ref)
      )
        continue;
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
    }
    unresolvedReferences++;
  }
  return { unresolvedReferences, externalSources };
}

export async function archive(
  store: MemoryStore,
  harness: Harness | undefined,
  action: 'export' | 'import',
  input: string,
  boundary?: Boundary,
  token?: string,
) {
  const { ws } = store;
  ws.authorize();
  const { path, placement } = archivePath(ws, input);
  const audit = new Audit(join(ws.system, 'audit'));
  // The bundle path is an owner CLI choice, not model input: it is recorded rather
  // than prompted for. Non-owners cannot reach this branch (zone refuses them).
  if (placement === 'outside')
    audit.record('archive.placement', {
      identity: ws.identity,
      action,
      placement,
      path: sha(path).slice(0, 16),
    });
  const pending = await harness?.inspect(ctx);
  if (pending?.submissions.length || pending?.tasks.length)
    refuse('pending turn; resume before archive operations');
  store.archiveReady();
  const memory = join(ws.identityRoot, 'memory');
  if (action === 'export') {
    const files = readMemory(memory, ws.state);
    const { sources } = validateMemory(files);
    const extras = readStores(ws.identityRoot, ws.state);
    const rows = (await histories(ws, harness)).map(({ ref, entries }) => ({
      ref,
      entries,
    }));
    const history = Buffer.from(JSON.stringify(rows));
    if (history.length > historyBytes) refuse('archive history exceeds limits');
    const raw = Buffer.from(
      JSON.stringify({
        version: 1,
        workspace: ws.binding.workspace,
        identity: ws.identity,
        memory: [...files].map(([file, bytes]) => ({
          path: file,
          file: pack(bytes),
        })),
        ...(extras.size
          ? {
              stores: [...extras].map(([file, bytes]) => ({
                path: file,
                file: pack(bytes),
              })),
            }
          : {}),
        history: pack(history),
      }) + '\n',
    );
    if (raw.length > bundleLimit) refuse('archive exceeds size limit');
    ws.authorize();
    publish(path, raw, true);
    return {
      status: 'exported',
      files: files.size,
      stores: extras.size,
      sessions: rows.length,
      ...references(sources, ws, rows),
    };
  }

  const raw = boundedBytes(path, bundleLimit);
  if (!raw) refuse('archive not found');
  const approvalArgs = [path, sha(raw)];
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  } catch {
    refuse('invalid archive JSON');
  }
  if (
    !object(value) ||
    !['version', 'workspace', 'identity', 'memory', 'history'].every((key) =>
      Object.hasOwn(value, key),
    ) ||
    Object.keys(value).some(
      (key) =>
        ![
          'version',
          'workspace',
          'identity',
          'memory',
          'stores',
          'history',
        ].includes(key),
    ) ||
    value.version !== 1 ||
    typeof value.workspace !== 'string' ||
    !uuid.test(value.workspace) ||
    value.workspace === ws.binding.workspace ||
    value.identity !== ws.identity ||
    !Array.isArray(value.memory) ||
    value.memory.length > maxFiles ||
    (value.stores !== undefined &&
      (!Array.isArray(value.stores) || value.stores.length > maxFiles))
  )
    refuse('unsupported archive version or scope');
  const files = new Map<string, Buffer>();
  let size = 0;
  for (const row of value.memory) {
    if (
      !object(row) ||
      Object.keys(row).length !== 2 ||
      typeof row.path !== 'string' ||
      row.path.length > 255 ||
      !supportedPath.test(row.path) ||
      files.has(row.path)
    )
      refuse('invalid or duplicate archive path');
    const raw = unpack(row.file, fileLimit);
    if ((size += raw.length) > memoryLimit)
      refuse('memory archive exceeds size limit');
    files.set(row.path, raw);
  }
  const extras = new Map<string, Buffer>();
  let storeSize = 0;
  for (const row of Array.isArray(value.stores) ? value.stores : []) {
    if (
      !object(row) ||
      Object.keys(row).length !== 2 ||
      typeof row.path !== 'string' ||
      row.path.length > 255 ||
      (!storePath.test(row.path) && !storeVersionPath.test(row.path)) ||
      row.path
        .split('/')
        .some(
          (part) =>
            !part ||
            part.startsWith('.') ||
            part.length > 200 ||
            /[\\\u0000-\u001f\u007f]/u.test(part),
        ) ||
      extras.has(row.path)
    )
      refuse('invalid or duplicate archive path');
    const raw = unpack(row.file, fileLimit);
    if ((storeSize += raw.length) > memoryLimit)
      refuse('store archive exceeds size limit');
    if (!journalPath.test(row.path)) {
      const bound = /^[^/]+\/versions\/([a-f0-9-]{36})\/[0-9]{12}\.md$/u.exec(
        row.path,
      );
      if (bound && record(raw).id !== bound[1])
        refuse('store version binding mismatch');
      if (!bound) record(raw);
    }
    extras.set(row.path, raw);
  }
  const { keys, paths, sources } = validateMemory(files);
  const history = unpack(value.history, historyBytes);
  const rows = decodeHistory(history, ws.identity);
  if (rows.some((row) => parseRef(row.ref).origin === ws.binding.workspace))
    refuse('archive history overlaps the destination origin');
  const report = references(sources, ws, rows);
  const counts = {
    files: files.size,
    stores: extras.size,
    sessions: rows.length,
  };

  // The destination is replaced as a whole only when it is empty. Otherwise the
  // bundle must be either an exact repeat or a set of additions the owner approved;
  // any divergence is reported and left untouched.
  const prior = readdirSync(ws.identityRoot);
  if (prior.length) {
    const validatedExisting = validateMemory(readMemory(memory, ws.state));
    const existing = validatedExisting.keys;
    const existingByPath = new Map(
      [...validatedExisting.paths].map(([key, path]) => [path, key]),
    );
    for (const [key, incoming] of keys) {
      const old = existing.get(key);
      if (old && !old.equals(incoming))
        refuse(
          `archive conflict ${key}: existing ${sha(old)}, incoming ${sha(incoming)}`,
        );
      let other: string | undefined;
      if (key.startsWith('fact:')) other = `forgotten:${key.slice(5)}`;
      else if (key.startsWith('forgotten:')) other = `fact:${key.slice(10)}`;
      if (other && existing.has(other))
        refuse(
          `archive conflict ${key}: destination has different suppression state`,
        );
    }
    const saved = boundedBytes(join(ws.state, historyFile), historyBytes);
    const existingHistory = saved ? decodeHistory(saved, ws.identity) : [];
    const byRef = new Map(existingHistory.map((row) => [row.ref, row]));
    for (const row of rows) {
      const old = byRef.get(row.ref);
      const incoming = JSON.stringify(row);
      if (old && JSON.stringify(old) !== incoming)
        refuse(
          `archive conflict session ${row.ref}: existing ${sha(JSON.stringify(old))}, incoming ${sha(incoming)}`,
        );
      if (!old) byRef.set(row.ref, row);
    }
    const mergedHistory = Buffer.from(JSON.stringify([...byRef.values()]));
    if (mergedHistory.length > historyBytes)
      refuse('archive history exceeds limits');
    decodeHistory(mergedHistory, ws.identity);
    const newHistory = !saved || byRef.size !== existingHistory.length;
    const additions = new Map<string, Buffer>();
    const current = readStores(ws.identityRoot, ws.state);
    for (const [file, incoming] of extras) {
      const old = current.get(file);
      if (old && !old.equals(incoming))
        refuse(
          `archive conflict ${file}: existing ${sha(old)}, incoming ${sha(incoming)}`,
        );
      if (!old) additions.set(file, incoming);
    }
    const newMemory = [...keys.keys()].some((key) => !existing.has(key));
    if (!newMemory && !additions.size && !newHistory) {
      return { status: 'unchanged', ...counts, ...report };
    }
    if (!token)
      refuse('archive destination is not empty; owner approval is required');
    consume(ws, audit, 'import', approvalArgs, token);
    let imported = 0;
    const written: string[] = [];
    try {
      for (const [file, data] of additions) {
        const target = storePathOnDisk(ws.identityRoot, ws.state, file);
        mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
        publish(target, data, true);
        written.push(target);
        imported++;
      }
      for (const [key] of keys) {
        if (existing.has(key)) continue;
        const file = paths.get(key)!;
        const occupant = existingByPath.get(file);
        if (occupant && occupant !== key)
          refuse(
            `archive conflict ${file}: destination holds a different record`,
          );
        const target = memoryPath(memory, ws.state, file);
        mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
        publish(target, keys.get(key)!, true);
        written.push(target);
        imported++;
      }
      if (newHistory) {
        // Publish last, atomically: a failed or interrupted replacement leaves the
        // previous history intact, and no later write can trigger its rollback.
        publish(join(ws.state, historyFile), mergedHistory, !saved);
        imported++;
      }
    } catch {
      // Other additions are new files only, so they can be undone exactly. The token
      // stays spent; a retry recomputes the same plan from the untouched bundle.
      for (const target of written) {
        try {
          unlinkSync(target);
        } catch {
          // A leftover addition is byte-identical to the bundle and reported next run.
        }
      }
      refuse('archive merge failed; additions rolled back');
    }
    return { status: 'merged', imported, ...counts, ...report };
  }
  if (
    (await harness?.commit((tx) => tx.scanConversations({}, 1), ctx))?.items
      .length
  )
    refuse('archive destination has live sessions');
  if (token) consume(ws, audit, 'import', approvalArgs, token);
  ws.authorize();
  folder(ws.state);
  const stage = join(ws.state, 'archive-stage');
  if (stat(stage)) rmSync(folder(stage), { recursive: true }); // Only private app staging from a killed import.
  mkdirSync(stage, { mode: 0o700 });
  try {
    const dir = folder(join(stage, 'memory'), true);
    const internal = new Map<string, Buffer>();
    for (const category of categories) folder(join(dir, category), true);
    for (const [file, data] of files) {
      const destination = memoryPath(memory, ws.state, file);
      if (!destination.startsWith(memory + '/')) {
        internal.set(destination, data);
        continue;
      }
      const parts = file.split('/');
      let parent = dir;
      for (const part of parts.slice(0, -1))
        parent = folder(join(parent, part), true);
      publish(join(parent, parts.at(-1)!), data, true);
    }
    for (const [file, data] of extras) {
      const destination = storePathOnDisk(ws.identityRoot, ws.state, file);
      if (!destination.startsWith(ws.identityRoot + '/')) {
        internal.set(destination, data);
        continue;
      }
      const target = join(stage, file);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      publish(target, data, true);
    }
    const historyData = Buffer.from(JSON.stringify(rows));
    if (historyData.length > historyBytes)
      refuse('archive history exceeds limits');
    const historyTarget = join(ws.state, historyFile);
    const oldHistory = boundedBytes(historyTarget, historyBytes);
    if (oldHistory && !oldHistory.equals(historyData))
      refuse('archive internal state conflict');
    for (const [target, data] of internal) {
      const old = boundedBytes(target, fileLimit);
      if (old && !old.equals(data)) refuse('archive internal state conflict');
    }
    await boundary?.('archive-staged');
    ws.authorize();
    const written: string[] = [];
    try {
      for (const [target, data] of internal) {
        if (stat(target)) continue;
        mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
        publish(target, data, true);
        written.push(target);
      }
      renameSync(stage, ws.identityRoot);
    } catch (error) {
      for (const target of written) {
        try {
          unlinkSync(target);
        } catch {
          // Best-effort rollback; keep the original failure.
        }
      }
      throw error;
    }
    if (!oldHistory) publish(historyTarget, historyData, true);
  } finally {
    if (stat(stage)) rmSync(stage, { recursive: true });
  }
  return { status: 'imported', ...counts, ...report };
}
