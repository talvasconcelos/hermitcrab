import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { parseDocument } from 'yaml';
import {
  allocate,
  publishAllocated,
  collectionOf,
  compose,
  defaultCollection,
  key,
  knowledgeCollections,
  metaOf,
  record,
  scan,
  sources,
  stores,
  withSourceOnce,
  withTitle,
  statusOf,
  type KnowledgeCollection,
  type StoreName,
  type Unreadable,
} from './records.js';
import { allow } from './policy.js';
import {
  normalizeRevisionDetail,
  readRevisionDetail,
  revisionMetaPath,
  writeRevisionDetail,
  type RevisionDetail,
} from './revisions.js';
import {
  boundedBytes,
  bytes,
  folder,
  localDay,
  localTime,
  object,
  publish,
  refuse,
  Refusal,
  sha,
  stat,
  uuid,
  Workspace,
} from './workspace.js';

type Item = ReturnType<typeof record> & { path: string; name: string };
export type ContactFields = {
  role?: string;
  status?: 'active' | 'inactive';
  timezone?: string;
  aliases?: string[];
  tags?: string[];
};

function contactOf(item: ReturnType<typeof record>): ContactFields {
  const value = metaOf(item.frontmatter).contact;
  if (!object(value)) return {};
  const strings = (input: unknown) =>
    Array.isArray(input)
      ? input
          .filter(
            (entry): entry is string =>
              typeof entry === 'string' && entry.length <= 120,
          )
          .slice(0, 20)
      : undefined;
  return {
    role: typeof value.role === 'string' ? value.role.slice(0, 40) : undefined,
    status: value.status === 'inactive' ? 'inactive' : 'active',
    timezone:
      typeof value.timezone === 'string'
        ? value.timezone.slice(0, 80)
        : undefined,
    aliases: strings(value.aliases),
    tags: strings(value.tags),
  };
}

function validateContactFields(fields: ContactFields): ContactFields {
  const normalized: ContactFields = {};
  if (fields.role !== undefined) {
    if (
      typeof fields.role !== 'string' ||
      !fields.role.trim() ||
      fields.role.length > 40 ||
      /[\u0000-\u001f\u007f]/u.test(fields.role)
    )
      refuse('invalid contact role');
    normalized.role = fields.role.trim();
  }
  if (fields.status !== undefined) {
    if (fields.status !== 'active' && fields.status !== 'inactive')
      refuse('invalid contact status');
    normalized.status = fields.status;
  }
  if (fields.timezone !== undefined) {
    if (
      typeof fields.timezone !== 'string' ||
      !fields.timezone.trim() ||
      fields.timezone.length > 80 ||
      /[\u0000-\u001f\u007f]/u.test(fields.timezone)
    )
      refuse('invalid contact timezone');
    try {
      new Intl.DateTimeFormat('en', { timeZone: fields.timezone });
    } catch {
      refuse('invalid contact timezone');
    }
    normalized.timezone = fields.timezone.trim();
  }
  for (const [key, values] of [
    ['aliases', fields.aliases],
    ['tags', fields.tags],
  ] as const) {
    if (values === undefined) continue;
    if (
      !Array.isArray(values) ||
      values.length > 20 ||
      values.some(
        (value) =>
          typeof value !== 'string' ||
          !value.trim() ||
          value.length > 120 ||
          /[\p{Cc}]/u.test(value),
      )
    )
      refuse('invalid contact aliases or tags');
    normalized[key] = values.map((value) => value.trim());
  }
  return normalized;
}

function contactRecord(
  item: ReturnType<typeof record>,
  body: string,
  fields: ContactFields,
) {
  const doc = parseDocument(item.frontmatter, { schema: 'core' });
  doc.set(
    'contact',
    Object.fromEntries(
      Object.entries({
        ...contactOf(item),
        ...validateContactFields(fields),
      }).filter(([, value]) => value !== undefined),
    ),
  );
  return Buffer.from(`---\n${doc.toString().trimEnd()}\n---\n${body}`);
}

export const storeName = (value: string): StoreName => {
  if (!(stores as readonly string[]).includes(value)) refuse('invalid store');
  return value as StoreName;
};

// Checklist items are flat Markdown task-list lines outside fenced code blocks.
// Every other byte, including line endings, is preserved when one item changes.
const itemKey = (text: string) =>
  key(text)
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();

export function checklist(body: string) {
  if (body.length > 32_768 || body.includes('\0'))
    refuse('invalid checklist body');
  const entries: { text: string; done: boolean; start: number; end: number }[] =
    [];
  let fence: string | undefined;
  for (const line of body.matchAll(/[^\r\n]+(?:\r\n|\n|\r)?|\r\n|\n|\r/gu)) {
    const text = line[0].replace(/\r?\n$|\r$/u, '');
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(text);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim())
        fence = undefined;
      continue;
    }
    if (marker) {
      fence = marker[1];
      continue;
    }
    const item = /^([ \t]*)[-*+][ \t]+\[([ xX])\][ \t]+(.+)$/u.exec(text);
    if (item && itemKey(item[3])) {
      if (item[1]) continue;
      entries.push({
        text: item[3].trim(),
        done: item[2] !== ' ',
        start: line.index,
        end: line.index + line[0].length,
      });
    } else if (
      /^[ \t]*[-*+][ \t]*\[/u.test(text) &&
      !/^[ \t]*[-*+][ \t]+\[[^\]]+\](?:\(|\[)/u.test(text)
    ) {
      refuse('malformed checklist line; use - [ ] or - [x] and item text');
    }
  }
  if (fence) refuse('unclosed checklist code fence');
  return entries;
}

export function checklistView(body: string) {
  const items = checklist(body).map(({ text, done }) => ({ text, done }));
  const remaining = items.filter((item) => !item.done).map((item) => item.text);
  return {
    items,
    remaining,
    remainingCount: remaining.length,
    completedCount: items.length - remaining.length,
  };
}

const itemText = (value: string) => {
  if (
    value.length > 200 ||
    /[\u0000-\u001f\u007f\u2028\u2029]/u.test(value) ||
    !itemKey(value)
  )
    refuse('invalid checklist item text');
  return value.trim();
};

export function addItems(body: string, items: readonly string[]) {
  if (!items.length || items.length > 20)
    refuse('provide 1–20 checklist items');
  const seen = new Set(checklist(body).map((item) => itemKey(item.text)));
  const lines: string[] = [];
  for (const value of items) {
    const text = itemText(value);
    const id = itemKey(text);
    if (!seen.has(id)) {
      seen.add(id);
      lines.push(`- [ ] ${text}`);
    }
  }
  if (!lines.length) return body;
  const newline = body.match(/\r?\n/u)?.[0] ?? '\n';
  return (
    body +
    (body && !body.endsWith('\n') ? newline : '') +
    lines.join(newline) +
    newline
  );
}

// Item identity is normalized text, as in the Python line. An exact match wins; a
// substring match is accepted only when it identifies exactly one item.
export function editItem(
  body: string,
  operation: 'check' | 'uncheck' | 'remove',
  query: string,
) {
  const normalized = itemKey(itemText(query));
  const items = checklist(body);
  const exact = items.filter((item) => itemKey(item.text) === normalized);
  const matches = exact.length
    ? exact
    : items.filter((item) => {
        const candidate = itemKey(item.text);
        return candidate.includes(normalized) || normalized.includes(candidate);
      });
  if (!matches.length) refuse('checklist item not found');
  if (matches.length !== 1)
    refuse('ambiguous checklist item; use its full unique text');
  const { start, end, done } = matches[0];
  if (operation === 'remove') return body.slice(0, start) + body.slice(end);
  if (done === (operation === 'check')) return body;
  // The bullet and the bracket need not be one space apart in a hand-written line.
  const mark = start + body.slice(start, end).indexOf('[') + 1;
  return (
    body.slice(0, mark) +
    (operation === 'check' ? 'x' : ' ') +
    body.slice(mark + 1)
  );
}

// Everyday stores hold readable Markdown records with the same identity-scoped
// revision history as memory: corrections keep exact pre-images in private state,
// a stale revision is refused, and removal moves the record to operational trash.
export class RecordStore {
  // Files skipped by the last scan; see MemoryStore for the read/write split.
  private unreadable: Unreadable[] = [];

  constructor(
    readonly ws: Workspace,
    readonly name: StoreName,
    private readonly now = () => new Date(),
  ) {}

  private dir(create = false, collection?: KnowledgeCollection) {
    storeName(this.name);
    this.ws.authorize();
    const base = join(this.ws.identityRoot, this.name);
    if (!collection) return create ? folder(base, true) : base;
    const path = join(base, collection);
    if (!create) return path;
    folder(base, true);
    return folder(path, true);
  }
  private scan() {
    const byId = new Map<string, Item>();
    const unreadable: Unreadable[] = [];
    // Only knowledge descends into its collection folders; every other store stays
    // flat, so a stray subfolder cannot hide a record or resurrect a retired one.
    for (const { record: item, path, name } of scan(
      this.dir(),
      this.name === 'knowledge' ? 1 : 0,
      unreadable,
    )) {
      if (byId.has(item.id))
        refuse('ambiguous record ID; inspect the identity files');
      byId.set(item.id, { ...item, path, name });
    }
    this.unreadable = unreadable;
    return byId;
  }
  get invalid() {
    return this.unreadable.map(
      ({ file, message }) => `${this.name}/${file}: ${message}`,
    );
  }
  private requireReadable() {
    const facts = this.scan();
    if (!this.unreadable.length) return facts;
    const shown = this.invalid.slice(0, 5).join('; ');
    const rest =
      this.unreadable.length > 5
        ? ` and ${this.unreadable.length - 5} more`
        : '';
    refuse(
      `unreadable ${this.name} files: ${shown}${rest}. Fix the frontmatter in those files before saving.`,
      'store_unreadable',
    );
  }
  assertReadable() {
    this.requireReadable();
  }
  // The frontmatter field wins; a hand-filed document keeps its folder, so moving a
  // file between collections by hand is enough to reclassify it.
  private collection(item: Item): KnowledgeCollection {
    return (
      item.collection ??
      collectionOf(item.name.split('/')[0]) ??
      defaultCollection
    );
  }
  private item(id: string, facts = this.scan()) {
    if (!uuid.test(id)) refuse('invalid record ID');
    const found = facts.get(id);
    if (!found) refuse('record not found');
    return found;
  }

  find(id: string) {
    if (!uuid.test(id)) refuse('invalid record ID');
    return this.scan().get(id);
  }

  // Bounded keyword search for prompt retrieval. No index exists to rebuild.
  search(query: string, limit = 5, includeInactive = false) {
    const terms = [
      ...new Set(
        query
          .normalize('NFKC')
          .toLowerCase()
          .match(/[\p{L}\p{N}]+/gu) ?? [],
      ),
    ];
    if (!terms.length || limit < 1 || limit > 20) return [];
    return [...this.scan().values()]
      .filter(
        (item) =>
          this.name !== 'people' ||
          includeInactive ||
          contactOf(item).status !== 'inactive',
      )
      .map((item) => {
        const title = key(
          [
            item.title,
            ...(this.name === 'people' ? (contactOf(item).aliases ?? []) : []),
          ].join(' '),
        );
        const body = item.body.normalize('NFKC').toLowerCase();
        let score = 0;
        for (const term of terms) {
          if (title.includes(term)) score += 3;
          if (body.includes(term)) score += 1;
        }
        return { item, score };
      })
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score || a.item.id.localeCompare(b.item.id))
      .slice(0, limit)
      .map(({ item }) => ({
        id: item.id,
        store: this.name,
        title: item.title,
        excerpt: item.body.replace(/\s+/gu, ' ').trim().slice(0, 200),
      }));
  }

  // Exact provenance lookup for ingestion deduplication.
  findSource(source: string) {
    return [...this.scan().values()].filter((item) =>
      sources(item.raw).includes(source),
    );
  }

  // Lists may be addressed by exact ID or by a unique title, as an owner would.
  checklistRecord(ref: string) {
    if (this.name !== 'lists') refuse('invalid checklist store');
    return this.named(ref, 'checklist');
  }

  named(ref: string, label: 'checklist' | 'person') {
    const name = ref.trim();
    if (!name || name.length > 200 || /[\u0000-\u001f\u007f]/u.test(name))
      refuse(`invalid ${label} name or ID`);
    const records = this.scan();
    if (uuid.test(name)) return records.get(name);
    const matches = [...records.values()].filter(
      (item) =>
        key(item.title) === key(name) ||
        (label === 'person' &&
          contactOf(item).aliases?.some((alias) => key(alias) === key(name))),
    );
    if (matches.length > 1) refuse(`ambiguous ${label} title; use its ID`);
    return matches[0];
  }

  private primaryPath() {
    this.ws.authorize();
    return join(this.ws.state, 'primary-person');
  }
  private primaryPerson() {
    const id = boundedBytes(this.primaryPath(), 64)?.toString().trim();
    if (id !== undefined && !uuid.test(id))
      refuse('invalid primary contact ID');
    return id;
  }
  setPrimaryPerson(id: string, revision: string) {
    if (this.name !== 'people')
      refuse('primary is only available for contacts');
    const item = this.item(id);
    if (item.revision !== revision) refuse('stale revision');
    if (contactOf(item).status === 'inactive') refuse('contact is inactive');
    publish(this.primaryPath(), `${id}\n`);
    return { id, primary: true };
  }

  list() {
    const primary = this.name === 'people' ? this.primaryPerson() : undefined;
    return [...this.scan().values()]
      .map((item) => {
        const { id, title, revision } = item;
        const row = {
          id,
          title,
          revision,
          status: statusOf(item),
          ...(this.name === 'knowledge'
            ? { collection: this.collection(item) }
            : {}),
        };
        if (this.name === 'people') {
          const contact = contactOf(item);
          const status = contact.status ?? 'active';
          return {
            ...row,
            ...contact,
            status,
            primary: status === 'active' && id === primary,
          };
        }
        if (this.name !== 'lists') return row;
        try {
          const { remainingCount, completedCount } = checklistView(item.body);
          return { ...row, remainingCount, completedCount };
        } catch (error) {
          if (!(error instanceof Refusal)) throw error;
          return { ...row, invalidChecklist: true };
        }
      })
      .sort((a, b) => a.title.localeCompare(b.title));
  }
  // Unticked checklist lines per project record, in title order. A malformed
  // checklist is reported instead of hiding the rest of the projects.
  followUps() {
    if (this.name !== 'projects')
      refuse('follow-ups are available for projects');
    return [...this.scan().values()]
      .sort((a, b) => a.title.localeCompare(b.title))
      .map((item) => {
        const row = { id: item.id, title: item.title, revision: item.revision };
        try {
          return { ...row, ...checklistView(item.body) };
        } catch (error) {
          if (!(error instanceof Refusal)) throw error;
          return { ...row, invalidChecklist: true };
        }
      });
  }
  // Checklist rows with their parsed items in title order, from one scan. Callers
  // that need the items must not re-read each record by ID.
  checklists() {
    if (this.name !== 'lists') refuse('checklists are available for lists');
    return [...this.scan().values()]
      .sort((a, b) => a.title.localeCompare(b.title))
      .map((item) => {
        let view;
        try {
          view = checklistView(item.body);
        } catch (error) {
          if (!(error instanceof Refusal)) throw error;
          return {
            id: item.id,
            title: item.title,
            invalidChecklist: true as const,
          };
        }
        if (!view.remainingCount) return;
        return {
          id: item.id,
          title: item.title,
          remaining: view.remainingCount,
          completed: view.completedCount,
          items: view.items.filter((row) => !row.done).slice(0, 10),
          ...(view.remainingCount > 10
            ? { itemsTruncated: true as const }
            : {}),
        };
      })
      .filter((row) => row !== undefined);
  }
  show(id: string) {
    const item = this.item(id);
    const { title, revision, frontmatter, body } = item;
    const contact = this.name === 'people' ? contactOf(item) : undefined;
    return {
      id,
      store: this.name,
      title,
      revision,
      frontmatter,
      body,
      ...(this.name === 'knowledge'
        ? { collection: this.collection(item) }
        : {}),
      ...(contact
        ? {
            ...contact,
            status: contact.status ?? 'active',
            primary:
              contact.status !== 'inactive' && this.primaryPerson() === id,
          }
        : {}),
    };
  }
  create(input: {
    title: string;
    body: string;
    source: string;
    collection?: string;
    contact?: ContactFields;
  }) {
    const title = input.title.trim();
    if (!title || title.length > 200 || /[\u0000\r\n]/u.test(title))
      refuse('invalid record title');
    if (
      !input.body.trim() ||
      input.body.length > 32_768 ||
      input.body.includes('\0')
    )
      refuse('invalid record body');
    if (
      typeof input.source !== 'string' ||
      !input.source.trim() ||
      input.source.length > 500 ||
      /[\u0000\r\n]/u.test(input.source)
    )
      refuse('invalid record provenance');
    const facts = this.requireReadable();
    let collection: KnowledgeCollection | undefined;
    if (this.name === 'knowledge') {
      collection =
        input.collection === undefined
          ? defaultCollection
          : collectionOf(input.collection);
      if (!collection)
        refuse(
          `invalid knowledge collection; use ${knowledgeCollections.join(', ')}`,
        );
    }
    const existing = [...facts.values()].filter(
      (item) =>
        item.title === title &&
        item.body === input.body &&
        sources(item.raw).includes(input.source),
    );
    if (existing.length > 1)
      refuse('ambiguous record ID; inspect the identity files');
    if (existing.length)
      return {
        status: 'unchanged',
        id: existing[0].id,
        store: this.name,
        revision: existing[0].revision,
      };
    const draft = compose(
      {
        id: randomUUID(),
        title,
        type: this.name,
        ...(collection ? { collection } : {}),
        journal: localDay(this.now(), this.ws.authorize().timezone ?? 'UTC'),
        provenance: [input.source],
      },
      input.body,
    );
    const raw =
      this.name === 'people' && input.contact
        ? contactRecord(record(draft), input.body, input.contact)
        : draft;
    publishAllocated(this.dir(true, collection), title, raw);
    return {
      status: 'created',
      id: record(raw).id,
      store: this.name,
      ...(collection ? { collection } : {}),
      revision: sha(raw),
    };
  }
  // Every change keeps the displaced bytes as an exact pre-image, so a
  // correction is reviewable and reversible without a second vault copy.
  private orders(id: string) {
    const root = join(this.ws.state, 'store-versions', this.name, id);
    if (!stat(root)) return [];
    return readdirSync(folder(root))
      .filter((name) => /^[0-9]{12}\.md$/.test(name))
      .map((name) => {
        if (!Number(name.slice(0, -3))) refuse('invalid snapshot order');
        return Number(name.slice(0, -3));
      })
      .sort((a, b) => a - b);
  }
  private snapshot(item: Item) {
    const order = (this.orders(item.id).at(-1) ?? 0) + 1;
    const root = folder(
      join(folder(join(this.ws.state, 'store-versions'), true), this.name),
      true,
    );
    const dir = folder(join(root, item.id), true);
    publish(join(dir, `${String(order).padStart(12, '0')}.md`), item.raw, true);
    return order;
  }
  private place(item: Item, raw: Buffer, title: string) {
    if (title === item.title) {
      publish(item.path, raw);
      return;
    }
    const target = allocate(dirname(item.path), title);
    if (target === item.path) {
      publish(item.path, raw);
      return;
    }
    publish(target, raw);
    try {
      unlinkSync(item.path);
    } catch (error) {
      try {
        unlinkSync(target);
      } catch {
        // Best-effort rollback of the not-yet-published rename.
      }
      throw error;
    }
  }
  update(
    id: string,
    revision: string,
    body: string,
    contact?: ContactFields,
    source?: string,
    edit?: { replace?: string },
    detail?: RevisionDetail,
    title?: string,
  ) {
    const nextTitle = title === undefined ? undefined : title.trim();
    if (
      nextTitle !== undefined &&
      (!nextTitle || nextTitle.length > 200 || /[\u0000\r\n]/u.test(nextTitle))
    )
      refuse('invalid record title');
    if (
      (this.name !== 'lists' && this.name !== 'scratchpads' && !body.trim()) ||
      body.length > 32_768 ||
      body.includes('\0')
    )
      refuse('invalid record body');
    if (
      source !== undefined &&
      (typeof source !== 'string' ||
        !source.trim() ||
        source.length > 500 ||
        /[\u0000\r\n]/u.test(source))
    )
      refuse('invalid fact provenance');
    const facts = this.requireReadable();
    const item = this.item(id, facts);
    if (item.revision !== revision) refuse('stale revision');
    let nextBody = body;
    if (edit) {
      if (edit.replace !== undefined) {
        const target = edit.replace.trim();
        const parts = item.body.split(/(\r?\n[ \t]*\r?\n)/u);
        const paragraphMatches = parts.flatMap((part, index) =>
          index % 2 === 0 && part.trim() && part.trim() === target
            ? [index]
            : [],
        );
        if (paragraphMatches.length === 1) {
          parts[paragraphMatches[0]] = body;
          nextBody = parts.join('');
        } else {
          const lines = item.body.split(/(\r?\n)/u);
          const lineMatches = lines.flatMap((part, index) =>
            index % 2 === 0 && part.trim() && part.trim() === target
              ? [index]
              : [],
          );
          if (lineMatches.length !== 1)
            refuse(
              'replace must match one unique complete old line or paragraph from store_read, not the new text; body is the replacement text.',
              'bad_argument',
            );
          lines[lineMatches[0]] = body;
          nextBody = lines.join('');
        }
      } else if (/\r?\n[ \t]*\r?\n/u.test(item.body.trim())) {
        refuse(
          'This record has multiple paragraphs. Set replace to one unique complete old line or paragraph from store_read and body to the replacement text.',
          'bad_argument',
        );
      }
    }
    if (nextBody.length > 32_768 || nextBody.includes('\0'))
      refuse('invalid correction body');
    const base = record(
      nextTitle === undefined || nextTitle === item.title
        ? item.raw
        : withTitle(item, nextTitle),
    );
    let raw: Buffer =
      this.name === 'people' && contact
        ? contactRecord(base, nextBody, contact)
        : Buffer.from(base.header + nextBody);
    if (source !== undefined) raw = withSourceOnce(raw, source);
    if (raw.equals(item.raw)) return { status: 'unchanged', id, revision };
    const version = this.snapshot(item);
    const meta =
      detail === undefined && source === undefined
        ? undefined
        : normalizeRevisionDetail({
            ...(detail ?? {}),
            ...(source ? { source } : {}),
            at: detail?.at ?? new Date(this.now()).toISOString(),
          });
    if (meta)
      writeRevisionDetail(
        join(this.ws.state, 'store-versions', this.name, id),
        version,
        meta,
      );
    this.place(item, raw, nextTitle ?? item.title);
    return {
      status: 'updated',
      id,
      store: this.name,
      revision: sha(raw),
      version,
    };
  }
  // Inspect the current record together with its ordered pre-images. The
  // history is identity-local private state and stays out of the vault.
  revisions(id: string) {
    const facts = this.requireReadable();
    const item = this.item(id, facts);
    const dir = join(this.ws.state, 'store-versions', this.name, id);
    return {
      id,
      store: this.name,
      revision: item.revision,
      revisions: this.orders(id).map((order) => {
        const path = join(dir, `${String(order).padStart(12, '0')}.md`);
        const raw = bytes(path);
        if (!raw || record(raw).id !== id) refuse('invalid snapshot binding');
        const previous = record(raw);
        const info = stat(path);
        const detail = readRevisionDetail(dir, order);
        return {
          version: order,
          revision: previous.revision,
          sources: sources(raw),
          createdAt: (info?.mtime ?? new Date(0)).toISOString(),
          body: previous.body,
          ...(detail?.reason ? { reason: detail.reason } : {}),
          ...(detail?.source ? { source: detail.source } : {}),
          ...(detail?.model ? { model: detail.model } : {}),
          ...(detail?.action ? { action: detail.action } : {}),
          ...(detail?.at ? { at: detail.at } : {}),
        };
      }),
    };
  }
  undo(id: string, version?: number) {
    if (!uuid.test(id)) refuse('invalid record ID');
    const facts = this.requireReadable();
    const item = this.item(id, facts);
    const selected = version ?? this.orders(id).at(-1);
    if (selected === undefined) refuse('no snapshot');
    if (
      !Number.isSafeInteger(selected) ||
      selected < 1 ||
      selected > 999999999999
    )
      refuse('invalid snapshot order');
    const name = `${String(selected).padStart(12, '0')}.md`;
    const previous = bytes(
      join(this.ws.state, 'store-versions', this.name, id, name),
    );
    if (!previous || record(previous).id !== id) refuse('snapshot not found');
    const snapshotVersion = this.snapshot(item);
    const meta = normalizeRevisionDetail({
      action: 'undo',
      at: new Date(this.now()).toISOString(),
    });
    if (meta)
      writeRevisionDetail(
        join(this.ws.state, 'store-versions', this.name, id),
        snapshotVersion,
        meta,
      );
    const restored = record(previous);
    this.place(item, previous, restored.title);
    return {
      status: 'updated',
      id,
      store: this.name,
      revision: sha(previous),
      version: snapshotVersion,
    };
  }
  remove(id: string) {
    const facts = this.requireReadable();
    const item = this.item(id, facts);
    const trash = folder(
      join(folder(join(this.ws.system, 'trash'), true), this.ws.identity),
      true,
    );
    renameSync(
      item.path,
      join(trash, `${this.name}-${id}-${item.name.replaceAll('/', '-')}`),
    );
    return { status: 'removed', id, store: this.name, name: item.name };
  }
  purge(id: string) {
    allow(this.ws, 'admin');
    if (!uuid.test(id)) refuse('invalid record ID');
    const facts = this.requireReadable();
    const item = facts.get(id);
    const trash = join(this.ws.system, 'trash', this.ws.identity);
    const trashPrefix = `${this.name}-${id}-`;
    const trashed = stat(trash)
      ? readdirSync(folder(trash)).filter((name) =>
          name.startsWith(trashPrefix),
        )
      : [];
    if (!item && !trashed.length) refuse('record not found');
    if (item) unlinkSync(item.path);
    const root = join(this.ws.state, 'store-versions', this.name);
    if (stat(root)) {
      const dir = join(folder(root), id);
      const meta = revisionMetaPath(dir);
      if (stat(meta)) unlinkSync(meta);
      if (stat(dir)) rmSync(folder(dir), { recursive: true });
    }
    for (const name of trashed) {
      try {
        unlinkSync(join(trash, name));
      } catch {
        // Best-effort cleanup of an earlier trash copy.
      }
    }
    return { status: 'purged', id, store: this.name };
  }
}

const date = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u;

// The journal is owner-readable narrative, not a record store: one append-only file
// per identity-local day. It is never rewritten and never carries a record ID.
export class Journal {
  constructor(
    readonly ws: Workspace,
    private readonly now = () => new Date(),
  ) {}

  private zone() {
    return this.ws.authorize().timezone ?? 'UTC';
  }
  private root(create = false) {
    this.ws.authorize();
    const path = join(this.ws.identityRoot, 'journal');
    return create ? folder(path, true) : path;
  }
  private keyLedger(day: string) {
    return join(this.ws.state, 'journal-keys', `${day}.keys`);
  }
  private recorded(day: string, idempotencyKey: string) {
    const raw = bytes(this.keyLedger(day));
    return raw
      ? raw.toString().split(/\r?\n/u).includes(idempotencyKey)
      : false;
  }
  private recordKey(day: string, idempotencyKey: string) {
    const dir = folder(join(this.ws.state, 'journal-keys'), true);
    appendFileSync(join(dir, `${day}.keys`), `${idempotencyKey}\n`, {
      mode: 0o600,
      flag: 'a',
    });
  }
  dates() {
    const root = this.root();
    if (!stat(root)) return [];
    return readdirSync(folder(root))
      .filter((name) => name.endsWith('.md') && date.test(name.slice(0, -3)))
      .map((name) => name.slice(0, -3))
      .sort();
  }
  show(day = localDay(this.now(), this.zone())) {
    if (!date.test(day)) refuse('invalid journal date');
    const raw = bytes(join(this.root(), `${day}.md`));
    if (!raw) refuse('journal entry not found');
    return { date: day, body: raw.toString() };
  }
  ensure(at = this.now(), selected?: string) {
    const zone = this.zone();
    const day = selected ?? localDay(at, zone);
    if (!date.test(day)) refuse('invalid journal date');
    const path = join(this.root(true), `${day}.md`);
    const info = stat(path);
    if (info && !info.isFile()) refuse('invalid journal entry');
    if (!info)
      publish(
        path,
        `---\ntype: journal\ndate: ${day}\n---\n\n# Journal ${day}\n`,
        true,
      );
    return { day, path };
  }
  append(
    text: string,
    idempotencyKey?: string,
    links: readonly string[] = [],
    selected?: string,
  ) {
    const body = text.trim();
    if (!body || body.length > 4000 || body.includes('\0'))
      refuse('invalid journal entry');
    if (idempotencyKey !== undefined && !/^[a-f0-9]{64}$/u.test(idempotencyKey))
      refuse('invalid journal entry key');
    const at = this.now();
    const zone = this.zone();
    const { day, path } = this.ensure(at, selected);
    const existing = bytes(path)?.toString() ?? '';
    if (idempotencyKey && this.recorded(day, idempotencyKey))
      return { status: 'unchanged', date: day, revision: sha(existing) };
    const related = links.length
      ? `\nRelated memory: ${links.join(', ')}\n`
      : '';
    appendFileSync(
      path,
      `\n## ${localTime(at, zone)} ${zone}\n${idempotencyKey ? `<!-- journal:${idempotencyKey} -->\n` : ''}\n${body}\n${related}`,
      { mode: 0o600, flag: 'a' },
    );
    if (idempotencyKey) this.recordKey(day, idempotencyKey);
    return { status: 'appended', date: day, revision: sha(bytes(path)!) };
  }
}
