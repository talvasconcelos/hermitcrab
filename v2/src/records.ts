import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { isMap, isScalar, parseDocument, stringify } from 'yaml';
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
// Knowledge is a library, not one pile: the v1 collections keep a large corpus
// navigable by hand, and the folder mirrors this field. `notes` is the default for
// hand-written material and for records written before collections existed.
export const knowledgeCollections = [
  'articles',
  'books',
  'docs',
  'notes',
] as const;
export type KnowledgeCollection = (typeof knowledgeCollections)[number];
export const defaultCollection: KnowledgeCollection = 'notes';
export const collectionOf = (
  value: unknown,
): KnowledgeCollection | undefined =>
  typeof value === 'string' &&
  (knowledgeCollections as readonly string[]).includes(value)
    ? (value as KnowledgeCollection)
    : undefined;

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
  collection?: KnowledgeCollection;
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
    collection: collectionOf(meta.collection),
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
  tasks: ['open', 'in_progress', 'done', 'deferred', 'cancelled'],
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

export const derivedTitle = (body: string) =>
  body
    .trim()
    .replace(/\s+/gu, ' ')
    .slice(0, 160)
    .replace(/[\ud800-\udbff]$/u, '')
    .trimEnd();

export function withTitle(item: Item, value: string) {
  return withScalar(item, 'title', value);
}

export function withStatus(item: Item, value: string, type: Category) {
  const values = lifecycleValues(type);
  if (!values) refuse('record category has no lifecycle status');
  if (!values.includes(value)) refuse('invalid status for record category');
  return withScalar(item, 'status', value);
}

// Use the parsed field's source range so unrelated YAML and body bytes survive.
function withScalar(item: Item, field: 'title' | 'status', value: string) {
  const encoded = field === 'title' ? JSON.stringify(value) : value;
  const { frontmatter, header, body } = item;
  const map = parseDocument(frontmatter, {
    schema: 'core',
    keepSourceTokens: true,
  }).contents;
  if (!isMap(map) || !map.srcToken) refuse('invalid fact frontmatter');
  const headerStart = header.indexOf('\n') + 1;
  const newline = header.slice(3, headerStart);
  const entry = map.items.find(
    ({ key }) => isScalar(key) && key.value === field,
  );
  const node = entry?.value;
  if (isScalar(node) && node.value === value) return item.raw;
  let start: number, end: number, replacement: string;
  if (node && 'range' in node && node.range) {
    [start, end] = node.range;
    const old = frontmatter.slice(start, end);
    const blockComment =
      isScalar(node) &&
      (node.type === 'BLOCK_FOLDED' || node.type === 'BLOCK_LITERAL')
        ? (old.split(/\r?\n/u, 1)[0].match(/[ \t]+#.*$/u)?.[0] ?? '')
        : '';
    const lineBreaks = old.match(/(?:\r?\n)+$/u)?.[0] ?? '';
    replacement =
      (frontmatter[start - 1] === ':' ? ' ' : '') +
      encoded +
      (start === end && frontmatter[end] === '#' ? ' ' : '') +
      blockComment +
      lineBreaks;
  } else if (entry && isScalar(entry.key) && entry.key.range) {
    // An explicit key without a value indicator is also a YAML null.
    start = end = entry.key.range[1];
    replacement =
      map.srcToken.type === 'block-map'
        ? `${newline}${' '.repeat(map.srcToken.indent)}: ${encoded}`
        : `: ${encoded}`;
  } else {
    const token = map.srcToken;
    if (token.type === 'block-map') {
      start = end = token.offset;
      replacement = `${field}: ${encoded}${newline}${' '.repeat(token.indent)}`;
    } else {
      start = end = token.offset + 1;
      replacement = `${field}: ${encoded}, `;
    }
  }
  return Buffer.from(
    header.slice(0, headerStart) +
      frontmatter.slice(0, start) +
      replacement +
      frontmatter.slice(end) +
      header.slice(headerStart + frontmatter.length) +
      body,
  );
}

export function vaultLink(path: string) {
  if (/[#|^:%\[\]\\\p{C}\p{Zl}\p{Zp}]/u.test(path))
    refuse('invalid vault link filename');
  return `[[${path.replace(/\.md$/u, '')}]]`;
}

export function compose(
  fields: {
    id: string;
    title: string;
    type?: string;
    collection?: string;
    journal?: string;
    related?: string[];
    relatedGoal?: string;
    provenance?: string[];
    due?: string;
    priority?: string;
  },
  body: string,
) {
  const meta: Record<string, unknown> = {
    id: fields.id,
    title: fields.title,
  };
  if (fields.type) meta.type = fields.type;
  if (fields.collection) meta.collection = fields.collection;
  // Quoted so the frontmatter stays valid YAML while Obsidian still renders the
  // day as a wikilink to that day's journal entry.
  if (fields.journal) meta.journal = `[[${fields.journal}]]`;
  if (fields.related?.length) meta.related = fields.related;
  if (fields.relatedGoal) meta.related_goal = fields.relatedGoal;
  if (fields.due !== undefined) meta.due = fields.due;
  if (fields.priority !== undefined) meta.priority = fields.priority;
  if (fields.provenance?.length)
    meta.provenance = fields.provenance.map((source) => ({ source }));
  return Buffer.from(`---\n${stringify(meta).trimEnd()}\n---\n${body}`);
}

// Scheduling fields are optional and read back verbatim. A prose deadline
// ("next week") is preserved rather than guessed into a date.
export function scheduleOf(item: Item) {
  const meta = metaOf(item.frontmatter);
  return {
    due: typeof meta.due === 'string' ? meta.due : undefined,
    priority: typeof meta.priority === 'string' ? meta.priority : undefined,
  };
}

export function scheduleFields(due: unknown, priority: unknown) {
  const text = (value: unknown, field: string, limit: number) => {
    if (value === undefined) return undefined;
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      value.length > limit ||
      /[\u0000-\u001f\u007f]/u.test(value)
    )
      refuse(`invalid ${field}`);
    return value.trim();
  };
  return {
    due: text(due, 'due date', 128),
    priority: text(priority, 'priority', 32),
  };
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

export function correctedRecord(item: Item, body: string, source?: string) {
  const updated = Buffer.from(item.header + body);
  const titled =
    item.title === derivedTitle(item.body)
      ? withTitle(record(updated), derivedTitle(body))
      : updated;
  return source ? withSource(titled, source) : titled;
}

export function allocate(dir: string, title: string) {
  const base = slug(title);
  let name = `${base}.md`;
  for (let n = 2; filename(name) && stat(join(dir, name)); n++)
    name = `${base}-${n}.md`;
  if (!filename(name)) refuse('invalid record filename');
  return join(dir, name);
}

// Records are found by frontmatter ID, never by path. `depth` is the number of
// folder levels to descend: knowledge uses its collections, other stores stay flat
// so a hand-made subfolder cannot resurrect a record the owner meant to retire.
// Dot-directories are skipped everywhere, keeping a .trash or .archive out of view.
export function scan(dir: string, depth = 0) {
  const rows: {
    record: ReturnType<typeof record>;
    path: string;
    name: string;
  }[] = [];
  if (!stat(dir)) return rows;
  const walk = (at: string, prefix: string, left: number) => {
    for (const name of readdirSync(folder(at)).sort()) {
      if (name.startsWith('.')) continue;
      const path = join(at, name);
      const info = stat(path);
      if (info?.isDirectory()) {
        if (left > 0) walk(path, join(prefix, name), left - 1);
        continue;
      }
      if (!info || !filename(name)) continue;
      rows.push({
        record: record(bytes(path)!),
        path,
        name: prefix ? join(prefix, name) : name,
      });
    }
  };
  walk(dir, '', depth);
  return rows;
}
