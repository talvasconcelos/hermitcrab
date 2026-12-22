import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { isMap, isScalar, parseDocument, stringify } from 'yaml';
import {
  bytes,
  filename,
  folder,
  object,
  publish,
  refuse,
  Refusal,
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

const utf8 = new TextDecoder('utf-8', { fatal: true });

export const key = (text: string) =>
  text.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');

// Exact-content suppression compares this fingerprint; a revision compares raw bytes.
export const fingerprint = (body: string) => sha(key(body));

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

export interface Claim {
  id: string;
  text: string;
  record: string;
  revision: string;
  sources: string[];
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
  const match = /^(---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$))([\s\S]*)$/.exec(text);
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
    header: /\r?\n$/u.test(match[1]) ? match[1] : match[1] + '\n',
    body: match[3],
    raw,
    revision: sha(raw),
    provenance: meta.provenance,
  };
}

const claimIdPattern = /^[a-f0-9]{8,64}$/u;
const claimTextLimit = 32_768;

// Optional claim provenance lives in frontmatter so a note stays plain Markdown
// and older records without the field keep their exact legacy meaning.
export function claimsOf(item: Pick<Item, 'frontmatter'>): Claim[] {
  const raw = metaOf(item.frontmatter).claims;
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 200) refuse('invalid fact claims');
  const claims = raw.map((value) => {
    if (
      !object(value) ||
      Object.keys(value).some(
        (key) => !['id', 'text', 'record', 'revision', 'sources'].includes(key),
      ) ||
      typeof value.id !== 'string' ||
      !claimIdPattern.test(value.id) ||
      typeof value.text !== 'string' ||
      !value.text.trim() ||
      value.text.length > claimTextLimit ||
      /[\u0000\r\n]/u.test(value.text) ||
      typeof value.record !== 'string' ||
      !uuid.test(value.record) ||
      typeof value.revision !== 'string' ||
      !/^[a-f0-9]{64}$/u.test(value.revision)
    )
      refuse('invalid fact claims');
    const sources = value.sources ?? [];
    if (
      !Array.isArray(sources) ||
      sources.length > 100 ||
      sources.some(
        (source) =>
          typeof source !== 'string' ||
          !source.trim() ||
          source.length > 500 ||
          /[\u0000\r\n]/u.test(source),
      )
    )
      refuse('invalid fact claims');
    return {
      id: value.id,
      text: value.text,
      record: value.record,
      revision: value.revision,
      sources: [...sources],
    };
  });
  if (new Set(claims.map((claim) => claim.id)).size !== claims.length)
    refuse('invalid fact claims');
  return claims;
}

function documentOf(item: Pick<Item, 'frontmatter'>) {
  const doc = parseDocument(item.frontmatter, { schema: 'core' });
  if (doc.errors.length || doc.warnings.length || !isMap(doc.contents))
    refuse('invalid fact frontmatter');
  return doc;
}

function validateProvenanceValues(values: readonly string[]) {
  const unique = [...new Set(values)];
  if (
    unique.length > 50 ||
    unique.some(
      (source) =>
        typeof source !== 'string' ||
        !source.trim() ||
        source.length > 500 ||
        /[\u0000\r\n]/u.test(source),
    )
  )
    refuse('invalid fact provenance');
  return unique;
}

function validateClaimsForWrite(claims: readonly Claim[]) {
  const serialized = claims.map((claim) => ({
    id: claim.id,
    text: claim.text,
    record: claim.record,
    revision: claim.revision,
    ...(claim.sources.length ? { sources: claim.sources } : {}),
  }));
  if (serialized.length)
    claimsOf({ frontmatter: stringify({ claims: serialized }) });
  return serialized;
}

// Keep unrelated frontmatter fields and body bytes while replacing one managed field.
function withField(
  item: Pick<Item, 'frontmatter' | 'body'> & { raw?: Buffer },
  field: string,
  value: unknown,
) {
  const current = metaOf(item.frontmatter)[field];
  if (JSON.stringify(current ?? null) === JSON.stringify(value ?? null))
    return (
      item.raw ?? Buffer.from(`---\n${item.frontmatter}\n---\n${item.body}`)
    );
  const doc = documentOf(item);
  if (value === undefined) doc.delete(field);
  else doc.set(field, value);
  const frontmatter = doc.toString().trimEnd();
  const raw = Buffer.from(`---\n${frontmatter}\n---\n${item.body}`);
  return item.raw && raw.equals(item.raw) ? item.raw : raw;
}

export function withClaims(
  item: Pick<Item, 'frontmatter' | 'body'> & { raw?: Buffer },
  claims: readonly Claim[],
) {
  const serialized = validateClaimsForWrite(claims);
  return withField(item, 'claims', claims.length ? serialized : undefined);
}

export function withProvenance(
  item: Pick<Item, 'frontmatter' | 'body'> & { raw?: Buffer },
  values: readonly string[],
) {
  const unique = validateProvenanceValues(values);
  return withField(
    item,
    'provenance',
    unique.length ? unique.map((source) => ({ source })) : undefined,
  );
}

export function withRelatedLinks(
  item: Pick<Item, 'frontmatter' | 'body'> & { raw?: Buffer },
  links: readonly string[],
) {
  const meta = metaOf(item.frontmatter);
  const existing = Array.isArray(meta.related)
    ? meta.related.filter((value): value is string => typeof value === 'string')
    : [];
  const merged = [...new Set([...existing, ...links])];
  if (merged.length > 24) refuse('too many related records');
  return withField(item, 'related', merged.length ? merged : undefined);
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

export const derivedTitleLimit = 160;
export const derivedTitle = (body: string) =>
  body
    .trim()
    .replace(/\s+/gu, ' ')
    .slice(0, derivedTitleLimit)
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
    claims?: Claim[];
    due?: string;
    priority?: string;
  },
  body: string,
) {
  if (typeof fields.id !== 'string' || !uuid.test(fields.id))
    refuse('invalid fact ID');
  if (
    typeof fields.title !== 'string' ||
    !fields.title.trim() ||
    fields.title.length > 200 ||
    /[\u0000\r\n]/u.test(fields.title)
  )
    refuse('invalid fact title');
  const claims = fields.claims
    ? validateClaimsForWrite(fields.claims)
    : undefined;
  const provenance = fields.provenance
    ? validateProvenanceValues(fields.provenance)
    : undefined;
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
  if (provenance?.length)
    meta.provenance = provenance.map((source) => ({ source }));
  if (claims?.length) meta.claims = claims;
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

function validCalendarDate(year: number, month: number, day: number) {
  if (
    !Number.isSafeInteger(year) ||
    year < 1 ||
    month < 1 ||
    month > 12 ||
    day < 1
  )
    return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= days[month - 1]!;
}

function validateDueDate(value: string) {
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/u.exec(value);
  if (iso) {
    if (!validCalendarDate(Number(iso[1]), Number(iso[2]), Number(iso[3])))
      refuse('invalid due date');
    return;
  }
  const dayFirst = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/u.exec(value);
  if (dayFirst) {
    const first = Number(dayFirst[1]);
    const second = Number(dayFirst[2]);
    const year = Number(dayFirst[3]);
    if (
      !validCalendarDate(year, second, first) &&
      !validCalendarDate(year, first, second)
    )
      refuse('invalid due date');
    return;
  }
  if (
    /^\d[\d\s.,/-]*$/u.test(value) ||
    /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?:\b|\s)/u.test(value) ||
    /^\d{1,2}[-/.]\d{1,2}[-/.]\d{4}(?:\b|\s)/u.test(value)
  )
    refuse('invalid due date');
}

export function priorityRank(priority?: string) {
  switch (priority) {
    case 'p1':
      return 0;
    case 'p2':
      return 1;
    case 'p3':
      return 2;
    default:
      return undefined;
  }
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
  const value = text(due, 'due date', 128);
  if (value !== undefined) validateDueDate(value);
  const priorityValue = text(priority, 'priority', 32);
  if (priorityValue !== undefined && priorityRank(priorityValue) === undefined)
    refuse('invalid priority');
  return {
    due: value,
    priority: priorityValue,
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
export function withSource(raw: Buffer, source: string, repeat = false) {
  if (!source.trim() || source.length > 500 || /[\u0000\r\n]/u.test(source))
    refuse('invalid fact provenance');
  const meta = metaOf(record(raw).frontmatter);
  const existing = Array.isArray(meta.provenance) ? meta.provenance : [];
  if (existing.some((item) => object(item) && item.source === source)) {
    if (repeat) return raw;
    refuse('source already attached');
  }
  if (existing.length >= 50) refuse('fact provenance is full');
  return Buffer.from(
    `---\n${stringify({
      ...meta,
      provenance: [...existing, { source }],
    }).trimEnd()}\n---\n${record(raw).body}`,
  );
}

// A correction may repeat the source already recorded on the record.
export const withSourceOnce = (raw: Buffer, source: string) =>
  withSource(raw, source, true);

export const titleFollowsBody = (item: Pick<Item, 'title' | 'body'>) =>
  item.title === derivedTitle(item.body);

export function correctedRecord(
  item: Item,
  body: string,
  source?: string,
  schedule?: { due?: string | null; priority?: string | null; title?: string },
) {
  let updated: Buffer = Buffer.from(item.header + body);
  if (schedule?.title !== undefined)
    updated = withTitle(record(updated), schedule.title);
  else if (titleFollowsBody(item)) {
    const title = derivedTitle(body);
    updated = withTitle(record(updated), title || item.title);
  }
  if (schedule && schedule.due !== undefined)
    updated = withField(
      record(updated),
      'due',
      schedule.due === null ? undefined : schedule.due,
    );
  if (schedule && schedule.priority !== undefined)
    updated = withField(
      record(updated),
      'priority',
      schedule.priority === null ? undefined : schedule.priority,
    );
  // A no-op correction changes nothing, including provenance.
  if (!source || updated.equals(item.raw)) return updated;
  return withSourceOnce(updated, source);
}

export function allocate(dir: string, title: string) {
  const base = slug(title);
  let name = `${base}.md`;
  for (let n = 2; filename(name) && stat(join(dir, name)); n++)
    name = `${base}-${n}.md`;
  if (!filename(name)) refuse('invalid record filename');
  return join(dir, name);
}

export function publishAllocated(
  dir: string,
  title: string,
  raw: string | Buffer,
) {
  const base = slug(title);
  for (let n = 1; ; n++) {
    const name = n === 1 ? `${base}.md` : `${base}-${n}.md`;
    if (!filename(name)) refuse('invalid record filename');
    const path = join(dir, name);
    try {
      if (stat(path)) continue;
      publish(path, raw, true);
      return path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
      if (error instanceof Refusal && error.message === 'unsafe workspace path')
        continue;
      throw error;
    }
  }
}

export type Unreadable = { file: string; message: string };

// Records are found by frontmatter ID, never by path. `depth` is the number of
// folder levels to descend: knowledge uses its collections, other stores stay flat
// so a hand-made subfolder cannot resurrect a record the owner meant to retire.
// Dot-directories are skipped everywhere, keeping a .trash or .archive out of view.
// A vault is owner-editable Markdown: one hand edit must not hide every other
// record. Callers that pass `invalid` get the unreadable files and the reason back
// with the rest of the folder; callers that do not keep the strict all-or-nothing
// behaviour, now naming the file in the refusal.
export function scan(dir: string, depth = 0, invalid?: Unreadable[]) {
  const rows: {
    record: ReturnType<typeof record>;
    path: string;
    name: string;
  }[] = [];
  const seen = new Map<string, string>();
  const complain = (file: string, error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    if (!invalid)
      throw error instanceof Refusal
        ? new Refusal(`${error.message}: ${file}`, error.code)
        : error;
    invalid.push({ file, message });
  };
  if (!stat(dir)) return rows;
  const walk = (at: string, prefix: string, left: number) => {
    let names: string[];
    try {
      names = readdirSync(folder(at)).sort();
    } catch (error) {
      complain(prefix || at, error);
      return;
    }
    for (const name of names) {
      if (name.startsWith('.')) continue;
      const path = join(at, name);
      const file = prefix ? join(prefix, name) : name;
      let info: ReturnType<typeof stat>;
      try {
        info = stat(path);
      } catch (error) {
        if (!invalid) throw error;
        complain(file, error);
        continue;
      }
      if (info?.isDirectory()) {
        if (left > 0) walk(path, join(prefix, name), left - 1);
        continue;
      }
      if (!info || !filename(name)) continue;
      let item: ReturnType<typeof record>;
      try {
        const raw = bytes(path);
        // An editor or sync client can replace the file between readdir and
        // read; that is unreadable state, not a crash.
        if (!raw) refuse('memory file unavailable');
        item = record(raw);
      } catch (error) {
        if (!invalid && !(error instanceof Refusal)) throw error;
        complain(file, error);
        continue;
      }
      if (seen.has(item.id)) {
        const message = `ambiguous record ID (also in ${seen.get(item.id)})`;
        if (!invalid) refuse(message);
        invalid.push({ file, message });
        continue;
      }
      seen.set(item.id, file);
      rows.push({ record: item, path, name: file });
    }
  };
  walk(dir, '', depth);
  return rows;
}
