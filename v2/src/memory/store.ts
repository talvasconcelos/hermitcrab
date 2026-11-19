import { randomUUID } from 'node:crypto';
import { readdirSync, unlinkSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseDocument } from 'yaml';
import {
  bytes,
  digest,
  filename,
  folder,
  object,
  publish,
  refuse,
  Refusal,
  sha,
  stat,
  uuid,
  Workspace,
} from '../workspace.js';

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export const fingerprint = (body: string) =>
  sha(body.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' '));

function record(raw: Buffer) {
  let text: string;
  try {
    text = utf8.decode(raw);
  } catch {
    refuse('invalid fact encoding');
  }
  const match = /^(---\r?\n([\s\S]*?)\r?\n---\r?\n)([\s\S]*)$/.exec(text);
  if (!match) refuse('invalid fact frontmatter');
  let meta: unknown;
  try {
    const doc = parseDocument(match[2], { schema: 'core' });
    if (doc.errors.length || doc.warnings.length)
      refuse('invalid fact frontmatter');
    meta = doc.toJS({ maxAliasCount: 0 });
  } catch {
    refuse('invalid fact frontmatter');
  }
  if (!object(meta) || typeof meta.id !== 'string' || !uuid.test(meta.id))
    refuse('invalid fact ID');
  if (typeof meta.title !== 'string' || !meta.title.trim())
    refuse('invalid fact title');
  return {
    id: meta.id,
    title: meta.title,
    frontmatter: match[2],
    header: match[1],
    body: match[3],
    raw,
    revision: sha(raw),
    provenance: meta.provenance,
  };
}
type Fact = ReturnType<typeof record> & { path: string };
type Tombstone = {
  id: string;
  name: string;
  revision: string;
  fingerprint: string;
};
type Intent = {
  binding: Workspace['binding'];
  operation: string;
  args: string;
  id: string;
  fact: string;
  snapshot: string;
  order: number;
  before: string;
  after: string;
  original: string;
  intended: string;
};
type Outcome = {
  status: 'corrected' | 'unchanged' | 'unresolved';
  id: string;
  revision?: string;
  version?: number;
};
export type Boundary = (
  step:
    | 'intent'
    | 'snapshot'
    | 'rename'
    | 'forget-ledger'
    | 'restore-copy'
    | 'archive-staged',
) => Promise<void>;
const ledgerHeader = '# Forgotten facts\n\n```json\n';
const ledgerFooter = '\n```\n';

export class MemoryStore {
  constructor(
    readonly ws: Workspace,
    private readonly boundary?: Boundary,
  ) {}

  private memory() {
    this.ws.authorize();
    return folder(join(this.ws.identityRoot, 'memory'));
  }
  private factsDir() {
    return folder(join(this.memory(), 'facts'));
  }
  private versions(id: string, create = false) {
    const root = join(this.memory(), 'versions');
    if (!create && !stat(root)) return undefined;
    const path = join(folder(root, create), id);
    return !create && !stat(path) ? undefined : folder(path, create);
  }
  private ledger(): Tombstone[] {
    return decodeLedger(bytes(join(this.memory(), 'forgotten.md')));
  }
  private saveLedger(rows: Tombstone[]) {
    publish(
      join(this.memory(), 'forgotten.md'),
      `${ledgerHeader}${JSON.stringify(rows, null, 2)}${ledgerFooter}`,
    );
  }
  archiveReady() {
    const dir = join(this.ws.state, 'corrections');
    if (stat(dir))
      for (const name of readdirSync(folder(dir))) {
        if (
          /^[a-f0-9]{64}\.json$/.test(name) &&
          this.marker(join(dir, name)) !== 'verified'
        ) {
          refuse('unresolved correction requires owner review');
        }
      }
  }
  private suppressed(id: string, body: string) {
    return this.ledger().some(
      (row) => row.id === id || row.fingerprint === fingerprint(body),
    );
  }
  private scan() {
    const dir = this.factsDir();
    const byId = new Map<string, Fact>();
    for (const name of readdirSync(dir).sort().filter(filename)) {
      const path = join(dir, name);
      const fact = { ...record(bytes(path)!), path };
      if (byId.has(fact.id))
        refuse('ambiguous fact ID; inspect the identity files');
      byId.set(fact.id, fact);
    }
    return byId;
  }
  private fact(id: string) {
    if (!uuid.test(id)) refuse('invalid fact ID');
    const fact = this.scan().get(id);
    if (!fact || this.suppressed(id, fact.body)) refuse('fact not found');
    return fact;
  }

  list() {
    const rows = this.ledger();
    return [...this.scan().values()]
      .filter(
        ({ id, body }) =>
          !rows.some(
            (row) => row.id === id || row.fingerprint === fingerprint(body),
          ),
      )
      .map(({ id, title, revision }) => ({ id, title, revision }));
  }
  show(id: string) {
    const { title, revision, frontmatter, body } = this.fact(id);
    return { id, title, revision, frontmatter, body };
  }
  private orders(id: string) {
    const dir = this.versions(id);
    if (!dir) return [];
    return readdirSync(dir)
      .filter(filename)
      .map((name) => {
        if (!/^[0-9]{12}\.md$/.test(name) || !Number(name.slice(0, -3)))
          refuse('invalid snapshot order');
        const raw = bytes(join(dir, name));
        if (!raw || record(raw).id !== id) refuse('invalid snapshot binding');
        return Number(name.slice(0, -3));
      })
      .sort((a, b) => a - b);
  }
  private snapshot(id: string, order: number, create = false) {
    if (!Number.isSafeInteger(order) || order < 1 || order > 999999999999)
      refuse('invalid snapshot order');
    const dir = this.versions(id, create);
    return dir && join(dir, `${String(order).padStart(12, '0')}.md`);
  }
  private intents() {
    folder(this.ws.system);
    folder(this.ws.state);
    return folder(join(this.ws.state, 'corrections'), true);
  }
  private marker(path: string) {
    const status = bytes(`${path}.status`)?.toString();
    if (
      status !== undefined &&
      status !== 'verified' &&
      status !== 'unresolved'
    )
      refuse('invalid correction status');
    return status;
  }
  private intent(path: string): Intent {
    try {
      const { checksum, data } = JSON.parse(bytes(path)!.toString());
      if (
        !object(data) ||
        sha(JSON.stringify(data)) !== checksum ||
        typeof data.id !== 'string' ||
        !uuid.test(data.id) ||
        ![data.operation, data.args, data.before, data.after].every(
          (s) => typeof s === 'string' && digest.test(s),
        ) ||
        typeof data.original !== 'string' ||
        typeof data.intended !== 'string' ||
        typeof data.fact !== 'string' ||
        typeof data.snapshot !== 'string' ||
        typeof data.order !== 'number'
      )
        refuse('invalid correction intent');
      const intent = data as Intent;
      const original = Buffer.from(intent.original, 'base64');
      const intended = Buffer.from(intent.intended, 'base64');
      if (
        original.toString('base64') !== intent.original ||
        intended.toString('base64') !== intent.intended
      ) {
        refuse('invalid correction intent');
      }
      const old = record(original);
      const next = record(intended);
      if (
        old.revision !== intent.before ||
        next.revision !== intent.after ||
        old.id !== intent.id ||
        next.id !== intent.id ||
        old.revision === next.revision
      )
        refuse('invalid correction intent');
      return intent;
    } catch {
      refuse('invalid correction intent');
    }
  }
  private clearToWrite(id: string) {
    const dir = this.intents();
    for (const name of readdirSync(dir).filter((n) =>
      /^[a-f0-9]{64}\.json$/.test(n),
    )) {
      const path = join(dir, name);
      if (this.marker(path) !== 'verified' && this.intent(path).id === id)
        refuse('unresolved correction requires owner review');
    }
  }
  private async reconcile(
    path: string,
    intent: Intent,
    fresh: boolean,
  ): Promise<Outcome> {
    const unresolved = (): Outcome => {
      publish(`${path}.status`, 'unresolved');
      return { status: 'unresolved', id: intent.id };
    };
    try {
      const marker = this.marker(path);
      if (marker === 'unresolved')
        return { status: 'unresolved', id: intent.id };
      if (JSON.stringify(intent.binding) !== JSON.stringify(this.ws.binding))
        return unresolved();
      const fact = this.fact(intent.id);
      const original = Buffer.from(intent.original, 'base64');
      const intended = Buffer.from(intent.intended, 'base64');
      const snapshot = this.snapshot(intent.id, intent.order);
      if (
        !snapshot ||
        relative(this.ws.root, snapshot) !== intent.snapshot ||
        relative(this.ws.root, fact.path) !== intent.fact ||
        this.suppressed(intent.id, record(intended).body)
      )
        return unresolved();
      const saved = bytes(snapshot);
      if (fact.revision === intent.after && saved?.equals(original)) {
        if (marker !== 'verified') publish(`${path}.status`, 'verified');
      } else if (
        !marker &&
        fact.revision === intent.before &&
        saved === undefined
      ) {
        publish(snapshot, original, true);
        await this.boundary?.('snapshot');
        const current = this.fact(intent.id);
        if (
          current.path !== fact.path ||
          current.revision !== intent.before ||
          !bytes(snapshot)?.equals(original) ||
          this.suppressed(intent.id, record(intended).body)
        )
          return unresolved();
        publish(fact.path, intended);
        await this.boundary?.('rename');
        return await this.reconcile(path, intent, false);
      } else return unresolved();
      return {
        status: 'corrected',
        id: intent.id,
        revision: intent.after,
        version: intent.order,
      };
    } catch (error) {
      if (!fresh || error instanceof Refusal) return unresolved();
      throw error;
    }
  }
  private async replace(
    id: string,
    revision: string,
    operation: string,
    args: string,
    replacement: (fact: Fact) => Buffer,
  ): Promise<Outcome> {
    if (!uuid.test(id) || !digest.test(revision))
      refuse('invalid fact ID or revision');
    const key = sha(operation);
    const path = join(this.intents(), `${key}.json`);
    if (bytes(path)) {
      const intent = this.intent(path);
      if (
        intent.operation !== key ||
        intent.args !== args ||
        intent.id !== id ||
        intent.before !== revision
      )
        refuse('correction operation binding mismatch');
      return this.reconcile(path, intent, false);
    }
    this.clearToWrite(id);
    const fact = this.fact(id);
    if (fact.revision !== revision) refuse('stale revision');
    const intended = replacement(fact);
    const next = record(intended);
    if (next.id !== id || this.suppressed(id, next.body))
      refuse('replacement is suppressed or outside fact binding');
    if (fact.raw.equals(intended)) return { status: 'unchanged', id, revision };
    const order = (this.orders(id).at(-1) ?? 0) + 1;
    const snapshot = this.snapshot(id, order, true)!;
    const data: Intent = {
      binding: this.ws.binding,
      operation: key,
      args,
      id,
      fact: relative(this.ws.root, fact.path),
      snapshot: relative(this.ws.root, snapshot),
      order,
      before: revision,
      after: next.revision,
      original: fact.raw.toString('base64'),
      intended: intended.toString('base64'),
    };
    publish(
      path,
      JSON.stringify({ checksum: sha(JSON.stringify(data)), data }),
      true,
    );
    await this.boundary?.('intent');
    return this.reconcile(path, data, true);
  }
  correct(id: string, revision: string, body: string, taskId?: string) {
    if (!body.trim() || body.length > 32_768 || body.includes('\0'))
      refuse('invalid correction body');
    return this.replace(
      id,
      revision,
      taskId ? `pi:${taskId}` : `owner:${randomUUID()}`,
      sha(JSON.stringify([id, revision, body])),
      (fact) => Buffer.from(fact.header + body),
    );
  }
  undo(id: string, version?: number) {
    const fact = this.fact(id);
    const selected = version ?? this.orders(id).at(-1);
    if (selected === undefined) refuse('no snapshot');
    const path = this.snapshot(id, selected);
    const previous = path && bytes(path);
    if (!previous || record(previous).id !== id) refuse('snapshot not found');
    return this.replace(
      id,
      fact.revision,
      `owner:${randomUUID()}`,
      sha(JSON.stringify([id, selected])),
      () => previous,
    );
  }

  async forget(id: string) {
    if (!uuid.test(id)) refuse('invalid fact ID');
    this.clearToWrite(id);
    const rows = this.ledger();
    const active = this.scan().get(id);
    let row = rows.find((item) => item.id === id);
    if (!row) {
      const fact = this.fact(id);
      row = {
        id,
        name: relative(this.factsDir(), fact.path),
        revision: fact.revision,
        fingerprint: fingerprint(fact.body),
      };
      this.saveLedger([...rows, row]);
      await this.boundary?.('forget-ledger');
    }
    const archive = join(
      folder(join(this.memory(), 'forgotten'), true),
      `${id}.md`,
    );
    const saved = bytes(archive);
    if (saved && sha(saved) !== row.revision)
      refuse('unresolved forget: archive changed');
    if (active) {
      if (
        active.path !== join(this.factsDir(), row.name) ||
        active.revision !== row.revision
      )
        refuse('unresolved forget: active file changed');
      if (!saved) publish(archive, active.raw, true);
      if (sha(bytes(active.path) ?? '') !== row.revision)
        refuse('unresolved forget: active file changed');
      unlinkSync(active.path);
    } else if (!saved) refuse('unresolved forget: fact missing');
    return { id, status: 'forgotten' };
  }
  async restore(id: string) {
    if (!uuid.test(id)) refuse('invalid fact ID');
    this.clearToWrite(id);
    const rows = this.ledger();
    const row = rows.find((item) => item.id === id);
    if (!row) refuse('forgotten fact not found');
    const remaining = rows.filter((item) => item.id !== id);
    if (remaining.some((item) => item.fingerprint === row.fingerprint))
      refuse('fact remains suppressed by another ledger row');
    const dir = folder(join(this.memory(), 'forgotten'), true);
    const archive = join(dir, `${id}.md`);
    const saved = bytes(archive);
    const target = join(this.factsDir(), row.name);
    const active = this.scan().get(id);
    const valid = (raw: Buffer) =>
      sha(raw) === row.revision &&
      record(raw).id === id &&
      fingerprint(record(raw).body) === row.fingerprint;
    if (saved && !valid(saved)) refuse('unresolved restore: archive changed');
    if (
      active
        ? active.path !== target || !valid(active.raw)
        : !!bytes(target) || !saved
    )
      refuse('unresolved restore: active files conflict');
    if (!active) publish(target, saved!, true);
    await this.boundary?.('restore-copy');
    const current = bytes(target);
    if (
      !current ||
      !valid(current) ||
      (saved && !bytes(archive)?.equals(saved))
    )
      refuse('unresolved restore: files changed');
    if (saved) unlinkSync(archive);
    this.saveLedger(remaining);
    return { id, status: 'restored' };
  }
}

function decodeLedger(raw?: Buffer): Tombstone[] {
  const text = raw?.toString();
  if (text === undefined) return [];
  if (!text.startsWith(ledgerHeader) || !text.endsWith(ledgerFooter))
    refuse('invalid suppression ledger');
  let rows: unknown;
  try {
    rows = JSON.parse(text.slice(ledgerHeader.length, -ledgerFooter.length));
  } catch {
    refuse('invalid suppression ledger');
  }
  if (
    !Array.isArray(rows) ||
    rows.some(
      (row) =>
        !object(row) ||
        typeof row.id !== 'string' ||
        !uuid.test(row.id) ||
        typeof row.name !== 'string' ||
        !filename(row.name) ||
        typeof row.revision !== 'string' ||
        !digest.test(row.revision) ||
        typeof row.fingerprint !== 'string' ||
        !digest.test(row.fingerprint),
    ) ||
    new Set(rows.map((row) => row.id)).size !== rows.length
  ) {
    refuse('invalid suppression ledger');
  }
  return rows as Tombstone[];
}

export function validateMemory(files: ReadonlyMap<string, Buffer>) {
  const keys = new Map<string, Buffer>();
  const sources = new Set<string>();
  const ledger = decodeLedger(files.get('forgotten.md'));
  const active = new Set<string>();
  const forgotten = new Map<string, string>();
  const safeName = (name: string) =>
    filename(name) &&
    name.length <= 200 &&
    !/[\\\u0000-\u001f\u007f]/u.test(name);
  for (const [path, raw] of files) {
    if (path === 'forgotten.md') {
      keys.set('ledger', raw);
      continue;
    }
    const [dir, name, version, extra] = path.split('/');
    if (extra !== undefined || !name) refuse('unsupported memory record');
    const fact = record(raw);
    let key: string;
    if (dir === 'facts' && version === undefined && safeName(name)) {
      key = `fact:${fact.id}`;
      active.add(fact.id);
    } else if (
      dir === 'versions' &&
      name === fact.id &&
      version &&
      /^[0-9]{12}\.md$/.test(version) &&
      Number(version.slice(0, -3))
    ) {
      key = `version:${fact.id}:${version.slice(0, -3)}`;
    } else if (
      dir === 'forgotten' &&
      version === undefined &&
      name === `${fact.id}.md`
    ) {
      key = `forgotten:${fact.id}`;
      forgotten.set(fact.id, fingerprint(fact.body));
    } else refuse('unsupported memory record');
    if (keys.has(key)) refuse('ambiguous memory record ID');
    keys.set(key, raw);
    const { provenance } = fact;
    if (provenance !== undefined) {
      if (!Array.isArray(provenance)) refuse('invalid fact provenance');
      for (const item of provenance) {
        if (
          !object(item) ||
          typeof item.source !== 'string' ||
          !item.source.trim()
        )
          refuse('invalid fact provenance');
        sources.add(item.source);
      }
    }
  }
  if (
    forgotten.size !== ledger.length ||
    ledger.some(
      (row) =>
        active.has(row.id) ||
        !safeName(row.name) ||
        forgotten.get(row.id) !== row.fingerprint ||
        sha(keys.get(`forgotten:${row.id}`)!) !== row.revision,
    )
  ) {
    refuse('unresolved suppression state; finish forget or restore first');
  }
  return { keys, sources };
}
