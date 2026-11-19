import { randomUUID } from 'node:crypto';
import { appendFileSync, readdirSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import {
  allocate,
  compose,
  record,
  scan,
  sources,
  stores,
  type StoreName,
} from './records.js';
import { allow } from './policy.js';
import {
  bytes,
  folder,
  publish,
  refuse,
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

  list() {
    return [...this.scan().values()]
      .map(({ id, title, revision }) => ({ id, title, revision }))
      .sort((a, b) => a.title.localeCompare(b.title));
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
  update(id: string, revision: string, body: string) {
    if (!body.trim() || body.length > 32_768 || body.includes('\0'))
      refuse('invalid record body');
    const item = this.item(id);
    if (item.revision !== revision) refuse('stale revision');
    const raw = Buffer.from(item.header + body);
    if (raw.equals(item.raw)) return { status: 'unchanged', id, revision };
    publish(item.path, raw);
    return { status: 'updated', id, store: this.name, revision: sha(raw) };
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
