import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  allocate,
  compose,
  key,
  record,
  scan,
  sources,
  stores,
  statusOf,
  type StoreName,
} from './records.js';
import { allow } from './policy.js';
import {
  bytes,
  folder,
  publish,
  refuse,
  Refusal,
  sha,
  stat,
  uuid,
  Workspace,
} from './workspace.js';

type Item = ReturnType<typeof record> & { path: string; name: string };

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
    const item = /^[-*+] \[([ xX])\][ \t]+(.+)$/u.exec(text);
    if (item && itemKey(item[2])) {
      entries.push({
        text: item[2].trim(),
        done: item[1] !== ' ',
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
  return (
    body.slice(0, start + 3) +
    (operation === 'check' ? 'x' : ' ') +
    body.slice(start + 4)
  );
}

// Everyday stores hold readable Markdown records. They share the identity-scoped
// record shape with memory, but not its correction journal: a stale revision is
// refused, and removal moves the record to operational trash instead of rewriting it.
export class RecordStore {
  constructor(
    readonly ws: Workspace,
    readonly name: StoreName,
  ) {}

  private dir(create = false) {
    storeName(this.name);
    this.ws.authorize();
    const path = join(this.ws.identityRoot, this.name);
    return create ? folder(path, true) : path;
  }
  private scan() {
    const byId = new Map<string, Item>();
    for (const { record: item, path, name } of scan(this.dir())) {
      if (byId.has(item.id))
        refuse('ambiguous record ID; inspect the identity files');
      byId.set(item.id, { ...item, path, name });
    }
    return byId;
  }
  private item(id: string) {
    if (!uuid.test(id)) refuse('invalid record ID');
    const found = this.scan().get(id);
    if (!found) refuse('record not found');
    return found;
  }

  find(id: string) {
    if (!uuid.test(id)) refuse('invalid record ID');
    return this.scan().get(id);
  }

  // Lists may be addressed by exact ID or by a unique title, as an owner would.
  checklistRecord(ref: string) {
    if (this.name !== 'lists') refuse('invalid checklist store');
    const name = ref.trim();
    if (!name || name.length > 200 || /[\u0000-\u001f\u007f]/u.test(name))
      refuse('invalid checklist name or ID');
    const records = this.scan();
    if (uuid.test(name)) return records.get(name);
    const matches = [...records.values()].filter(
      (item) => key(item.title) === key(name),
    );
    if (matches.length > 1) refuse('ambiguous checklist title; use its ID');
    return matches[0];
  }

  list() {
    return [...this.scan().values()]
      .map((item) => {
        const { id, title, revision } = item;
        const row = { id, title, revision, status: statusOf(item) };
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
  show(id: string) {
    const { title, revision, frontmatter, body } = this.item(id);
    return { id, store: this.name, title, revision, frontmatter, body };
  }
  create(input: { title: string; body: string; source: string }) {
    const title = input.title.trim();
    if (!title || title.length > 200 || /[\u0000\r\n]/u.test(title))
      refuse('invalid record title');
    if (
      !input.body.trim() ||
      input.body.length > 32_768 ||
      input.body.includes('\0')
    )
      refuse('invalid record body');
    if (!input.source.trim() || input.source.length > 500)
      refuse('invalid record provenance');
    const existing = [...this.scan().values()].filter(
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
    const raw = compose(
      {
        id: randomUUID(),
        title,
        type: this.name,
        provenance: [input.source],
      },
      input.body,
    );
    publish(allocate(this.dir(true), title), raw, true);
    return {
      status: 'created',
      id: record(raw).id,
      store: this.name,
      revision: sha(raw),
    };
  }
  // A checklist edit keeps the displaced bytes as an exact pre-image, so a toggle is
  // reviewable and reversible without a second place to store list content.
  private revisions(id: string) {
    const root = join(this.dir(), 'versions', id);
    if (!stat(root)) return [];
    return readdirSync(folder(root))
      .filter((name) => /^[0-9]{12}\.md$/.test(name))
      .map((name) => Number(name.slice(0, -3)))
      .sort((a, b) => a - b);
  }
  private snapshot(item: Item) {
    const order = (this.revisions(item.id).at(-1) ?? 0) + 1;
    const root = folder(join(this.dir(), 'versions'), true);
    const dir = folder(join(root, item.id), true);
    publish(join(dir, `${String(order).padStart(12, '0')}.md`), item.raw, true);
    return order;
  }
  update(id: string, revision: string, body: string) {
    if (
      (this.name !== 'lists' && !body.trim()) ||
      body.length > 32_768 ||
      body.includes('\0')
    )
      refuse('invalid record body');
    const item = this.item(id);
    if (item.revision !== revision) refuse('stale revision');
    const raw = Buffer.from(item.header + body);
    if (raw.equals(item.raw)) return { status: 'unchanged', id, revision };
    if (this.name === 'lists') this.snapshot(item);
    publish(item.path, raw);
    return { status: 'updated', id, store: this.name, revision: sha(raw) };
  }
  undo(id: string, version?: number) {
    if (this.name !== 'lists') refuse('undo is available for checklists');
    const item = this.item(id);
    const selected = version ?? this.revisions(id).at(-1);
    if (selected === undefined) refuse('no snapshot');
    const name = `${String(selected).padStart(12, '0')}.md`;
    const previous = bytes(join(this.dir(), 'versions', id, name));
    if (!previous || record(previous).id !== id) refuse('snapshot not found');
    return this.update(id, item.revision, record(previous).body);
  }
  remove(id: string) {
    const item = this.item(id);
    const trash = folder(
      join(folder(join(this.ws.system, 'trash'), true), this.ws.identity),
      true,
    );
    renameSync(item.path, join(trash, `${this.name}-${id}-${item.name}`));
    return { status: 'removed', id, store: this.name, name: item.name };
  }
  purge(id: string) {
    allow(this.ws, 'admin');
    const item = this.item(id);
    if (this.name === 'lists') {
      const root = join(this.dir(), 'versions');
      if (stat(root)) {
        const dir = join(folder(root), id);
        if (stat(dir)) rmSync(folder(dir), { recursive: true });
      }
    }
    unlinkSync(item.path);
    return { status: 'purged', id, store: this.name };
  }
}

const date = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u;

// The journal is owner-readable narrative, not a record store: one append-only file
// per UTC day. It is never rewritten and never carries a record ID.
export class Journal {
  constructor(
    readonly ws: Workspace,
    private readonly now = () => new Date(),
  ) {}

  private root(create = false) {
    this.ws.authorize();
    const path = join(this.ws.identityRoot, 'journal');
    return create ? folder(path, true) : path;
  }
  dates() {
    const root = this.root();
    if (!stat(root)) return [];
    return readdirSync(folder(root))
      .filter((name) => name.endsWith('.md') && date.test(name.slice(0, -3)))
      .map((name) => name.slice(0, -3))
      .sort();
  }
  show(day = this.now().toISOString().slice(0, 10)) {
    if (!date.test(day)) refuse('invalid journal date');
    const raw = bytes(join(this.root(), `${day}.md`));
    if (!raw) refuse('journal entry not found');
    return { date: day, body: raw.toString() };
  }
  append(text: string) {
    const body = text.trim();
    if (!body || body.length > 4000 || body.includes('\0'))
      refuse('invalid journal entry');
    const at = this.now();
    const day = at.toISOString().slice(0, 10);
    const path = join(this.root(true), `${day}.md`);
    if (stat(path) && !stat(path)?.isFile()) refuse('invalid journal entry');
    const fresh = !stat(path);
    appendFileSync(
      path,
      `${fresh ? `# Journal ${day}\n` : ''}\n## ${at
        .toISOString()
        .slice(11, 16)} UTC\n\n${body}\n`,
      { mode: 0o600, flag: 'a' },
    );
    return { status: 'appended', date: day, revision: sha(bytes(path)!) };
  }
}
