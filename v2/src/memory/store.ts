import { randomUUID } from 'node:crypto';
import { readdirSync, rmSync, unlinkSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import {
  allocate,
  categories,
  compose,
  fingerprint,
  key,
  record,
  scan,
  scheduleFields,
  scheduleOf,
  sources,
  statusOf,
  withSource,
  withStatus,
  type Category,
} from '../records.js';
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

import { Audit } from '../audit.js';
import { allow } from '../policy.js';

export { fingerprint };

export const memoryCategory = (value: string): Category => {
  if (!(categories as readonly string[]).includes(value))
    refuse('invalid memory category');
  return value as Category;
};

export const sessionReviewTitle = /^Session review (\d{4}-\d{2}-\d{2}): /u;
const recordLimit = 5_000;
const ledgerHeader = '# Forgotten facts\n\n```json\n';
const ledgerFooter = '\n```\n';

type Fact = ReturnType<typeof record> & {
  path: string;
  name: string;
  category: Category;
};
type Tombstone = {
  id: string;
  category: Category;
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

export class MemoryStore {
  constructor(
    readonly ws: Workspace,
    private readonly boundary?: Boundary,
    private readonly profileOperation?: { target: string; checksum: string },
  ) {}

  private memory(create = false) {
    this.ws.authorize();
    const path = join(this.ws.identityRoot, 'memory');
    return create ? folder(path, true) : path;
  }
  private dir(category: Category, create = false) {
    if (!categories.includes(category)) refuse('invalid memory category');
    const path = join(this.memory(create), category);
    return create ? folder(path, true) : path;
  }
  private versions(id: string, create = false) {
    const memory = join(this.ws.state, 'memory');
    if (!create && !stat(memory)) return undefined;
    const root = join(folder(memory, create), 'versions');
    if (!create && !stat(root)) return undefined;
    const path = join(folder(root, create), id);
    return !create && !stat(path) ? undefined : folder(path, create);
  }
  private ledger(): Tombstone[] {
    for (const target of ['USER.md', 'IDENTITY.md']) {
      const pending = bytes(
        join(this.ws.state, 'onboarding', `${target}.unresolved`),
      );
      if (
        pending &&
        (this.profileOperation?.target !== target ||
          this.profileOperation.checksum !== sha(pending))
      )
        refuse(
          'pending profile transition; inspect the profile to recover or resolve the conflict',
        );
    }
    return decodeLedger(bytes(join(this.ws.state, 'memory', 'forgotten.md')));
  }
  // Recovery reads only the identity-bound source, including a suppressed archive.
  profileSource(id: string) {
    if (!uuid.test(id)) refuse('invalid fact ID');
    const row = this.ledger().find((item) => item.id === id);
    const active = this.scan().get(id);
    const saved = bytes(join(this.ws.state, 'memory', 'forgotten', `${id}.md`));
    const raw = active?.raw ?? saved;
    if (
      !raw ||
      record(raw).id !== id ||
      (row && record(raw).revision !== row.revision) ||
      (saved && !saved.equals(raw))
    )
      refuse('unresolved profile source');
    return { raw, suppressed: Boolean(row), revision: sha(raw) };
  }
  private saveLedger(rows: Tombstone[]) {
    publish(
      join(folder(join(this.ws.state, 'memory'), true), 'forgotten.md'),
      `${ledgerHeader}${JSON.stringify(rows, null, 2)}${ledgerFooter}`,
    );
  }
  private saveLedgerAudited(rows: Tombstone[], event: string, id: string) {
    new Audit(join(this.ws.system, 'audit')).record(event, {
      identity: this.ws.identity,
      id,
      rows: rows.length,
    });
    this.saveLedger(rows);
  }
  archiveReady() {
    this.ledger();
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
  private suppression() {
    const rows = this.ledger();
    return {
      ids: new Set(rows.map((row) => row.id)),
      fingerprints: new Set(rows.map((row) => row.fingerprint)),
    };
  }
  private suppressed(id: string, body: string) {
    const rows = this.ledger();
    return rows.some(
      (row) => row.id === id || row.fingerprint === fingerprint(body),
    );
  }
  // Background prompts use the same tombstones, plus known source refs and
  // normalized forgotten text to reject entries that include a forgotten quote.
  backgroundFilter() {
    const rows = this.ledger();
    const forgotten = rows.map((row) => {
      const dir = folder(join(this.ws.state, 'memory', 'forgotten'));
      const raw = bytes(join(dir, `${row.id}.md`));
      if (!raw || sha(raw) !== row.revision)
        refuse('unresolved suppression state; finish forget or restore first');
      const item = record(raw);
      if (item.id !== row.id || fingerprint(item.body) !== row.fingerprint)
        refuse('unresolved suppression state; finish forget or restore first');
      return {
        body: key(item.body),
        refs: new Set(sources(raw)),
        fingerprint: row.fingerprint,
      };
    });
    return {
      revision: sha(JSON.stringify(rows)),
      allows: (text: string, ref?: string) => {
        const normalized = key(text);
        return !forgotten.some(
          (row) =>
            (ref && row.refs.has(ref)) ||
            (row.body && normalized.includes(row.body)) ||
            fingerprint(text) === row.fingerprint,
        );
      },
    };
  }
  private scan() {
    const byId = new Map<string, Fact>();
    for (const category of categories) {
      for (const { record: item, path, name } of scan(
        join(this.memory(), category),
      )) {
        if (byId.has(item.id))
          refuse('ambiguous fact ID; inspect the identity files');
        if (byId.size >= recordLimit)
          refuse('identity memory exceeds the record limit');
        byId.set(item.id, { ...item, path, name, category });
      }
    }
    return byId;
  }
  private fact(id: string) {
    if (!uuid.test(id)) refuse('invalid fact ID');
    const fact = this.scan().get(id);
    if (!fact || this.suppressed(id, fact.body)) refuse('fact not found');
    return fact;
  }

  list(category?: Category) {
    const { ids, fingerprints } = this.suppression();
    return [...this.scan().values()]
      .filter(
        ({ id, body, category: own }) =>
          (!category || own === category) &&
          !(ids.has(id) || fingerprints.has(fingerprint(body))),
      )
      .map((fact) => ({
        id: fact.id,
        title: fact.title,
        revision: fact.revision,
        category: fact.category,
        status: statusOf(fact, fact.category),
        ...scheduleOf(fact),
      }));
  }
  show(id: string) {
    const fact = this.fact(id);
    const { title, revision, frontmatter, body, category } = fact;
    return {
      id,
      category,
      title,
      revision,
      frontmatter,
      body,
      status: statusOf(fact, category),
      ...scheduleOf(fact),
    };
  }

  // Sources of one visible record, under the same identity and suppression rules
  // as every other read. Callers decide which sources they can resolve.
  provenance(id: string) {
    return sources(this.fact(id).raw);
  }

  findSourceRecord(category: Category, source: string, body: string) {
    const { ids, fingerprints } = this.suppression();
    const claim = fingerprint(body);
    if (fingerprints.has(claim)) return undefined;
    return [...this.scan().values()].find(
      (fact) =>
        fact.category === category &&
        !ids.has(fact.id) &&
        fingerprint(fact.body) === claim &&
        sources(fact.raw).includes(source),
    )?.id;
  }

  // Query-based recall: a bounded deterministic scan of the identity's own records.
  // No index exists to rebuild, and forgotten content is filtered by the same rules
  // as every other read.
  recall(
    query: string,
    category?: Category,
    limit = 10,
    context?: { previous?: string; reviews?: 'only' | 'omit' },
  ) {
    if (!query.trim() || query.length > 500) refuse('invalid recall query');
    if (category && !categories.includes(category))
      refuse('invalid memory category');
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50)
      refuse('invalid recall limit');
    const words = (text: string) =>
      key(text).match(context ? /[\p{L}\p{M}\p{N}]+/gu : /[\p{L}\p{N}]+/gu) ??
      [];
    const terms = [...new Set(words(query))];
    if (!terms.length) refuse('invalid recall query');
    const previous = [...new Set(words(context?.previous ?? ''))];
    const { ids, fingerprints } = this.suppression();
    const scored: { score: number; fact: Fact; reviewDay?: string }[] = [];
    const fallback: typeof scored = [];
    for (const fact of this.scan().values()) {
      if (category && fact.category !== category) continue;
      if (ids.has(fact.id) || fingerprints.has(fingerprint(fact.body)))
        continue;
      const review =
        context?.reviews && fact.category === 'reflections'
          ? fact.title.match(sessionReviewTitle)
          : null;
      if (
        (context?.reviews === 'only' && !review) ||
        (context?.reviews === 'omit' && review)
      )
        continue;
      const title = key(
        review ? fact.title.slice(review[0].length) : fact.title,
      );
      const body = (review ? fact.body.split('\n')[0] : fact.body)
        .normalize('NFKC')
        .toLowerCase();
      const titleWords = context ? new Set(words(title)) : undefined;
      const bodyWords = context ? new Set(words(body)) : undefined;
      const rank = (queryTerms: string[]) => {
        let score = 0;
        for (const term of queryTerms) {
          if (titleWords?.has(term) ?? title.includes(term)) score += 3;
          if (bodyWords?.has(term) ?? body.includes(term)) score += 1;
        }
        // A lone body word in a sentence is weak evidence for injecting a record.
        return context && queryTerms.length > 1 && score === 1 ? 0 : score;
      };
      const score = rank(terms);
      const reviewDay = review?.[1];
      if (score) scored.push({ score, fact, reviewDay });
      else if (!scored.length && previous.length) {
        const prior = rank(previous);
        if (prior) fallback.push({ score: prior, fact, reviewDay });
      }
    }
    return (scored.length ? scored : fallback)
      .sort(
        (a, b) =>
          (b.reviewDay ?? '').localeCompare(a.reviewDay ?? '') ||
          b.score - a.score ||
          `${a.fact.category}:${a.fact.id}`.localeCompare(
            `${b.fact.category}:${b.fact.id}`,
          ),
      )
      .slice(0, limit)
      .map(({ fact }) => ({
        id: fact.id,
        category: fact.category,
        title: fact.title,
        revision: fact.revision,
        status: statusOf(fact, fact.category),
        ...scheduleOf(fact),
        excerpt: fact.body.replace(/\s+/gu, ' ').trim().slice(0, 160),
      }));
  }

  // One category in a stable order (record ID, never title, mtime or readdir
  // order). The caller decides which statuses count as outstanding work.
  memoryList(category: Category) {
    if (!categories.includes(category)) refuse('invalid memory category');
    const { ids, fingerprints } = this.suppression();
    return [...this.scan().values()]
      .filter(
        (fact) =>
          fact.category === category &&
          !ids.has(fact.id) &&
          !fingerprints.has(fingerprint(fact.body)),
      )
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((fact) => ({
        id: fact.id,
        category: fact.category,
        title: fact.title,
        revision: fact.revision,
        status: statusOf(fact, fact.category),
        ...scheduleOf(fact),
      }));
  }

  whatsLeft() {
    return (['tasks', 'goals'] as const)
      .flatMap((category) => this.memoryList(category))
      .filter((row) =>
        (row.category === 'tasks'
          ? ['open', 'in_progress']
          : ['active']
        ).includes(row.status ?? ''),
      );
  }

  // Explicit save. Deduplication never merges distinct claims: an exact repeat from
  // the same source returns the stored record, a confirmed second source attaches
  // once, and a shared title with different content goes to review unwritten.
  async create(
    input: {
      category: Category;
      title: string;
      body: string;
      source: string;
      due?: string;
      priority?: string;
    },
    taskId?: string,
  ) {
    const title = input.title.trim();
    const body = input.body;
    if (!title || title.length > 200 || /[\u0000\r\n]/u.test(title))
      refuse('invalid record title');
    if (!body.trim() || body.length > 32_768 || body.includes('\0'))
      refuse('invalid record body');
    if (
      !input.source.trim() ||
      input.source.length > 500 ||
      /[\u0000\r\n]/u.test(input.source)
    )
      refuse('invalid fact provenance');
    const category = input.category;
    const { due, priority } = scheduleFields(input.due, input.priority);
    if (
      (due !== undefined || priority !== undefined) &&
      !['tasks', 'goals'].includes(category)
    )
      refuse('due dates and priority apply to tasks and goals');
    const dir = this.dir(category, true);
    if (this.ledger().some((row) => row.fingerprint === fingerprint(body)))
      refuse(
        'content was forgotten; restore the forgotten record before saving it again',
      );
    const name = key(title);
    const matches = [...this.scan().values()]
      .filter((fact) => key(fact.title) === name)
      .sort((a, b) => a.id.localeCompare(b.id));
    const exact = matches.filter(
      (fact) => fingerprint(fact.body) === fingerprint(body),
    );
    if (exact.length > 1)
      refuse('ambiguous record ID; inspect the identity files');
    const found = exact[0];
    if (found) {
      if (found.category !== category)
        refuse('a matching record exists in another memory category');
      if (sources(found.raw).includes(input.source))
        return {
          status: 'unchanged',
          id: found.id,
          category: found.category,
          revision: found.revision,
          ...scheduleOf(found),
        };
      const outcome = await this.replace(
        found.id,
        found.revision,
        taskId ? `pi:${taskId}` : `owner:${randomUUID()}`,
        sha(JSON.stringify(['attach', found.id, input.source])),
        (fact) => withSource(fact.raw, input.source),
      );
      return {
        status: outcome.status === 'corrected' ? 'attached' : outcome.status,
        id: found.id,
        category: found.category,
        revision: outcome.revision,
        version: outcome.version,
        ...scheduleOf(found),
      };
    }
    if (matches.length)
      return {
        status: 'review',
        candidates: matches.map((fact) => ({
          id: fact.id,
          category: fact.category,
          title: fact.title,
          revision: fact.revision,
        })),
      };
    const path = allocate(dir, title);
    const id = randomUUID();
    const raw = compose(
      {
        id,
        title,
        type: category,
        provenance: [input.source],
        ...(due !== undefined ? { due } : {}),
        ...(priority !== undefined ? { priority } : {}),
      },
      body,
    );
    publish(path, raw, true);
    return {
      status: 'created',
      id,
      category,
      name: basename(path),
      revision: sha(raw),
      ...(due !== undefined ? { due } : {}),
      ...(priority !== undefined ? { priority } : {}),
    };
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
  correct(
    id: string,
    revision: string,
    body: string,
    taskId?: string,
    source?: string,
  ) {
    if (!body.trim() || body.length > 32_768 || body.includes('\0'))
      refuse('invalid correction body');
    if (
      source !== undefined &&
      (!source.trim() || source.length > 500 || /[\u0000\r\n]/u.test(source))
    )
      refuse('invalid fact provenance');
    return this.replace(
      id,
      revision,
      taskId ? `pi:${taskId}` : `owner:${randomUUID()}`,
      sha(JSON.stringify([id, revision, body, ...(source ? [source] : [])])),
      (fact) =>
        source
          ? withSource(Buffer.from(fact.header + body), source)
          : Buffer.from(fact.header + body),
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

  // A status change is a frontmatter-only edit. Memory categories keep the ordinary
  // pre-image, snapshot and correction safety; no record is moved or archived by it.
  setStatus(id: string, value: string) {
    const fact = this.fact(id);
    const raw = withStatus(fact, value, fact.category);
    if (raw.equals(fact.raw))
      return {
        status: 'unchanged',
        id,
        category: fact.category,
        value,
      };
    return this.replace(
      id,
      fact.revision,
      `owner:${randomUUID()}`,
      sha(JSON.stringify([id, value])),
      () => raw,
    ).then((outcome) => ({ ...outcome, category: fact.category, value }));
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
        category: fact.category,
        name: fact.name,
        revision: fact.revision,
        fingerprint: fingerprint(fact.body),
      };
      this.saveLedgerAudited([...rows, row], 'memory.forgotten', id);
      await this.boundary?.('forget-ledger');
    }
    const archive = join(
      folder(join(this.ws.state, 'memory', 'forgotten'), true),
      `${id}.md`,
    );
    const saved = bytes(archive);
    if (saved && sha(saved) !== row.revision)
      refuse('unresolved forget: archive changed');
    if (active) {
      if (
        active.path !== join(this.dir(row.category), row.name) ||
        active.revision !== row.revision
      )
        refuse('unresolved forget: active file changed');
      if (!saved) publish(archive, active.raw, true);
      if (sha(bytes(active.path) ?? '') !== row.revision)
        refuse('unresolved forget: active file changed');
      unlinkSync(active.path);
    } else if (!saved) refuse('unresolved forget: fact missing');
    return { id, category: row.category, status: 'forgotten' };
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
    const dir = folder(join(this.ws.state, 'memory', 'forgotten'), true);
    const archive = join(dir, `${id}.md`);
    const saved = bytes(archive);
    const target = join(this.dir(row.category), row.name);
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
    this.saveLedgerAudited(remaining, 'memory.restored', id);
    return { id, category: row.category, status: 'restored' };
  }

  // Irreversible. Only the owner identity, and only under an approval the CLI checks.
  purge(id: string, category: Category) {
    allow(this.ws, 'admin');
    this.clearToWrite(id);
    const fact = this.fact(id);
    if (fact.category !== category) refuse('record is not in that category');
    const dir = this.versions(id);
    if (dir) rmSync(dir, { recursive: true });
    unlinkSync(fact.path);
    return { id, category: fact.category, status: 'purged' };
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
        (row.category !== undefined &&
          !categories.includes(row.category as Category)) ||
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
  return (rows as Partial<Tombstone>[]).map((row) => ({
    ...(row as Tombstone),
    category: (row.category as Category | undefined) ?? 'facts',
  }));
}

export function validateMemory(files: ReadonlyMap<string, Buffer>) {
  const keys = new Map<string, Buffer>();
  const paths = new Map<string, string>();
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
    if (
      (categories as readonly string[]).includes(dir) &&
      version === undefined &&
      safeName(name)
    ) {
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
    paths.set(key, path);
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
  return { keys, paths, sources };
}
