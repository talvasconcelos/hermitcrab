import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseDocument, stringify } from 'yaml';
import {
  bytes,
  filename,
  folder,
  object,
  refuse,
  sha,
  stat,
  uuid,
} from './workspace.js';

export const categories = [
  'facts',
  'decisions',
  'goals',
  'tasks',
  'reflections',
] as const;
export type Category = (typeof categories)[number];
export const stores = [
  'knowledge',
  'people',
  'lists',
  'projects',
  'reminders',
  'scratchpads',
] as const;
export type StoreName = (typeof stores)[number];

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// Exact-content suppression compares this fingerprint; a revision compares raw bytes.
export const fingerprint = (body: string) =>
  sha(body.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' '));
export const key = (text: string) =>
  text.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');

// Filenames are human hints. The UUID in the frontmatter is record identity, so a
// rename never changes which record a file holds.
export function slug(title: string) {
  const text = title
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
  return (text || 'record').slice(0, 60).replace(/-+$/u, '') || 'record';
}

export interface Item {
  id: string;
  title: string;
  type?: string;
  frontmatter: string;
  header: string;
  body: string;
  raw: Buffer;
  revision: string;
  provenance: unknown;
}

export function record(raw: Buffer): Item {
  let text: string;
  try {
    text = utf8.decode(raw);
  } catch {
    refuse('invalid fact encoding');
  }
  const match = /^(---\r?\n([\s\S]*?)\r?\n---\r?\n)([\s\S]*)$/.exec(text);
  if (!match) refuse('invalid fact frontmatter');
  const meta = metaOf(match[2]);
  if (typeof meta.id !== 'string' || !uuid.test(meta.id))
    refuse('invalid fact ID');
  if (typeof meta.title !== 'string' || !meta.title.trim())
    refuse('invalid fact title');
  return {
    id: meta.id,
    title: meta.title,
    type: typeof meta.type === 'string' ? meta.type : undefined,
    frontmatter: match[2],
    header: match[1],
    body: match[3],
    raw,
    revision: sha(raw),
    provenance: meta.provenance,
  };
}

export function metaOf(frontmatter: string) {
  let meta: unknown;
  try {
    const doc = parseDocument(frontmatter, { schema: 'core' });
    if (doc.errors.length || doc.warnings.length)
      refuse('invalid fact frontmatter');
    meta = doc.toJS({ maxAliasCount: 0 });
  } catch {
    refuse('invalid fact frontmatter');
  }
  if (!object(meta)) refuse('invalid fact frontmatter');
  return meta;
}

export const lifecycle = {
  tasks: ['open', 'in_progress', 'done', 'deferred'],
  goals: ['active', 'achieved', 'abandoned'],
  decisions: ['active', 'superseded'],
} as const;

const lifecycleValues = (type?: string): readonly string[] | undefined =>
  type !== undefined && Object.hasOwn(lifecycle, type)
    ? lifecycle[type as keyof typeof lifecycle]
    : undefined;

export function statusOf(item: Item, type = item.type) {
  const { status } = metaOf(item.frontmatter);
  return typeof status === 'string' ? status : lifecycleValues(type)?.[0];
}

// Rewrite only the frontmatter status line. Body bytes, line endings, unknown
// fields and any other formatting are kept exactly as they were.
export function withStatus(item: Item, value: string, type = item.type) {
  const values = lifecycleValues(type);
  if (!values) refuse('record category has no lifecycle status');
  if (!values.includes(value)) refuse('invalid status for record category');
  const { status } = metaOf(item.frontmatter);
  if (status === value) return item.raw;
  const nl = item.header.includes('\r\n') ? '\r\n' : '\n';
  const lines = item.frontmatter.split(/\r?\n/u);
  const line = `status: ${value}`;
  const index = lines.findIndex((entry) => /^status:/u.test(entry));
  if (index === -1) lines.push(line);
  else lines[index] = line;
  return Buffer.from(`---${nl}${lines.join(nl)}${nl}---${nl}${item.body}`);
}

export function compose(
  fields: {
    id: string;
    title: string;
    type?: string;
    provenance?: string[];
  },
  body: string,
) {
  const meta: Record<string, unknown> = {
    id: fields.id,
    title: fields.title,
  };
  if (fields.type) meta.type = fields.type;
  if (fields.provenance?.length)
    meta.provenance = fields.provenance.map((source) => ({ source }));
  return Buffer.from(`---\n${stringify(meta).trimEnd()}\n---\n${body}`);
}

export function sources(raw: Buffer) {
  const { provenance } = record(raw);
  if (provenance === undefined) return [];
  if (!Array.isArray(provenance)) refuse('invalid fact provenance');
  return provenance.map((item) => {
    if (!object(item) || typeof item.source !== 'string' || !item.source.trim())
      refuse('invalid fact provenance');
    return item.source;
  });
}

// Attach one confirmed source without touching the body or unknown frontmatter fields.
export function withSource(raw: Buffer, source: string) {
  if (!source.trim() || source.length > 500 || /[\u0000\r\n]/u.test(source))
    refuse('invalid fact provenance');
  const meta = metaOf(record(raw).frontmatter);
  const existing = Array.isArray(meta.provenance) ? meta.provenance : [];
  if (existing.some((item) => object(item) && item.source === source))
    refuse('source already attached');
  if (existing.length >= 50) refuse('fact provenance is full');
  return Buffer.from(
    `---\n${stringify({
      ...meta,
      provenance: [...existing, { source }],
    }).trimEnd()}\n---\n${record(raw).body}`,
  );
}

export function allocate(dir: string, title: string) {
  const base = slug(title);
  let name = `${base}.md`;
  for (let n = 2; filename(name) && stat(join(dir, name)); n++)
    name = `${base}-${n}.md`;
  if (!filename(name)) refuse('invalid record filename');
  return join(dir, name);
}

export function scan(dir: string) {
  const rows: {
    record: ReturnType<typeof record>;
    path: string;
    name: string;
  }[] = [];
  if (!stat(dir)) return rows;
  for (const name of readdirSync(folder(dir)).sort().filter(filename)) {
    const path = join(dir, name);
    rows.push({ record: record(bytes(path)!), path, name });
  }
  return rows;
}
