import {
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  realpathSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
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

const bundleLimit = 32 * 1024 * 1024;
const memoryLimit = 12 * 1024 * 1024;
const fileLimit = 512 * 1024;
const maxFiles = 2_000;
const supportedPath =
  /^(?:facts\/[^/]+\.md|versions\/[a-f0-9-]{36}\/[0-9]{12}\.md|forgotten\/[a-f0-9-]{36}\.md|forgotten\.md)$/u;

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
  return path;
}

function readMemory(root: string) {
  const files = new Map<string, Buffer>();
  let size = 0;
  const add = (path: string) => {
    if (!supportedPath.test(path)) refuse('unsupported memory record');
    const raw = boundedBytes(join(root, path), fileLimit);
    if (!raw || files.size >= maxFiles || (size += raw.length) > memoryLimit)
      refuse('memory archive exceeds limits or file changed');
    files.set(path, raw);
  };
  const names = (path: string) =>
    stat(path) ? readdirSync(folder(path)).sort() : [];
  if (stat(join(root, 'forgotten.md'))) add('forgotten.md');
  for (const dir of ['facts', 'forgotten']) {
    for (const name of names(join(root, dir)))
      if (!name.startsWith('.') && name.endsWith('.md')) add(`${dir}/${name}`);
  }
  for (const id of names(join(root, 'versions'))) {
    if (!uuid.test(id)) refuse('invalid version directory');
    for (const name of names(join(root, 'versions', id)))
      if (!name.startsWith('.') && name.endsWith('.md'))
        add(`versions/${id}/${name}`);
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
) {
  const { ws } = store;
  ws.authorize();
  const path = archivePath(ws, input);
  const pending = await harness?.inspect(ctx);
  if (pending?.submissions.length || pending?.tasks.length)
    refuse('pending turn; resume before archive operations');
  store.archiveReady();
  const memory = join(ws.identityRoot, 'memory');
  if (action === 'export') {
    const files = readMemory(memory);
    const { sources } = validateMemory(files);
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
        memory: [...files].map(([path, bytes]) => ({
          path,
          file: pack(bytes),
        })),
        history: pack(history),
      }) + '\n',
    );
    if (raw.length > bundleLimit) refuse('archive exceeds size limit');
    ws.authorize();
    publish(path, raw, true);
    return {
      status: 'exported',
      files: files.size,
      sessions: rows.length,
      ...references(sources, ws, rows),
    };
  }

  const raw = boundedBytes(path, bundleLimit);
  if (!raw) refuse('archive not found');
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  } catch {
    refuse('invalid archive JSON');
  }
  if (
    !object(value) ||
    Object.keys(value).length !== 5 ||
    value.version !== 1 ||
    typeof value.workspace !== 'string' ||
    !uuid.test(value.workspace) ||
    value.workspace === ws.binding.workspace ||
    value.identity !== ws.identity ||
    !Array.isArray(value.memory) ||
    value.memory.length > maxFiles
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
  const { keys, sources } = validateMemory(files);
  const history = unpack(value.history, historyBytes);
  const rows = decodeHistory(history, ws.identity);
  if (rows.some((row) => parseRef(row.ref).origin === ws.binding.workspace))
    refuse('archive history overlaps the destination origin');
  const report = references(sources, ws, rows);

  // Prepare and publish an entire identity in one rename; never publish a ledger and facts separately.
  // Only an empty root can be replaced. A failed attempt leaves the bundle and destination intact.
  const prior = readdirSync(ws.identityRoot);
  if (prior.length) {
    const existing = validateMemory(readMemory(memory)).keys;
    for (const [key, incoming] of keys) {
      const old = existing.get(key);
      if (old && !old.equals(incoming))
        refuse(
          `archive conflict ${key}: existing ${sha(old)}, incoming ${sha(incoming)}`,
        );
      const other = key.startsWith('fact:')
        ? `forgotten:${key.slice(5)}`
        : key.startsWith('forgotten:')
          ? `fact:${key.slice(10)}`
          : undefined;
      if (other && existing.has(other))
        refuse(
          `archive conflict ${key}: destination has different suppression state`,
        );
    }
    const saved = boundedBytes(
      join(ws.identityRoot, historyFile),
      historyBytes,
    );
    const existingHistory = saved ? decodeHistory(saved, ws.identity) : [];
    const byRef = new Map(
      existingHistory.map((row) => [row.ref, JSON.stringify(row)]),
    );
    for (const row of rows) {
      const old = byRef.get(row.ref);
      const incoming = JSON.stringify(row);
      if (old && old !== incoming)
        refuse(
          `archive conflict session ${row.ref}: existing ${sha(old)}, incoming ${sha(incoming)}`,
        );
    }
    if (
      existing.size === keys.size &&
      [...keys].every(([key, bytes]) => existing.get(key)?.equals(bytes)) &&
      saved &&
      byRef.size === rows.length &&
      rows.every((row) => byRef.get(row.ref) === JSON.stringify(row))
    ) {
      return {
        status: 'unchanged',
        files: files.size,
        sessions: rows.length,
        ...report,
      };
    }
    refuse('archive destination is not empty; no changes made');
  }
  if (
    (await harness?.commit((tx) => tx.scanConversations({}, 1), ctx))?.items
      .length
  )
    refuse('archive destination has live sessions');
  ws.authorize();
  folder(ws.state);
  const stage = join(ws.state, 'archive-stage');
  if (stat(stage)) rmSync(folder(stage), { recursive: true }); // Only private app staging from a killed import.
  mkdirSync(stage, { mode: 0o700 });
  try {
    const dir = folder(join(stage, 'memory'), true);
    folder(join(dir, 'facts'), true);
    for (const [path, raw] of files) {
      const parts = path.split('/');
      let parent = dir;
      for (const part of parts.slice(0, -1))
        parent = folder(join(parent, part), true);
      publish(join(parent, parts.at(-1)!), raw, true);
    }
    publish(join(stage, historyFile), Buffer.from(JSON.stringify(rows)), true);
    await boundary?.('archive-staged');
    ws.authorize();
    renameSync(stage, ws.identityRoot);
  } finally {
    if (stat(stage)) rmSync(stage, { recursive: true });
  }
  return {
    status: 'imported',
    files: files.size,
    sessions: rows.length,
    ...report,
  };
}
