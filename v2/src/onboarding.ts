import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  readdirSync,
  renameSync,
  unlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { MemoryStore } from './memory/store.js';
import { record, withSource } from './records.js';
import { allow } from './policy.js';
import { directUserText } from './pi/provenance.js';
import {
  boundedBytes,
  folder,
  object,
  publish,
  refuse,
  Refusal,
  sha,
  stat,
  type Workspace,
} from './workspace.js';

const stateLimit = 4096;
const auditLimit = 512 * 1024;
const profileLimit = 64 * 1024;
const maxTurns = 12;
const maxSessions = 3;
const extractEvery = 3;
// Live free-router extraction exhausted 1,024 tokens and then the five-second deadline.
export const extractionTimeout = 10_000;
export const profileFiles = ['USER.md', 'IDENTITY.md'] as const;
type Target = (typeof profileFiles)[number];
type State = {
  version: 1;
  status: 'active' | 'paused' | 'completed';
  started_at: string;
  last_updated_at: string;
  turns: number;
  sessions: number;
  last_conversation: string | null;
  last_extraction_turn: number;
  last_submission?: number;
};
type ChatText = { role: 'user' | 'assistant'; text: string };
const section = '## Onboarding Insights';
// One admission rule for onboarding and reflection: an always-loaded profile
// holds only explicit cross-topic defaults, never contextual facts.
export const profileAdmission =
  'Admit an insight to a profile only under this rule: it must be an explicit cross-topic default — a standing preference about how the assistant should reply or what applies across topics, stated by the user in their own words. Contextual or topic-specific claims (for example recipe units, one project, one document, or the current request) are not profile insights; they stay in retrievable memory. USER.md receives only those cross-topic defaults. IDENTITY.md receives only the assistant\'s chosen name, role, or standing persona that the user explicitly set. Mark every insight with "scope":"cross-topic" or "scope":"contextual"; a contextual entry is refused.';
const normalize = (text: string) =>
  text.normalize('NFKC').replace(/\s+/gu, ' ').trim();
const key = (text: string) => normalize(text).toLowerCase();
const preferenceSource = / <!-- memory:([a-f0-9-]{36}) -->$/u;
const displayLine = (line: string) => line.replace(preferenceSource, '');
const printable = (text: string) => !/[\p{C}\p{Zl}\p{Zp}]/u.test(text);
const count = (n: unknown, min: number, max: number): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= max;
const timestamp = (s: unknown) =>
  typeof s === 'string' &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString() === s;
const fresh = (now: string): State => ({
  version: 1,
  status: 'active',
  started_at: now,
  last_updated_at: now,
  turns: 0,
  sessions: 1,
  last_conversation: null,
  last_extraction_turn: 0,
});

export function initOnboarding(root: string, now: number) {
  publish(
    join(folder(join(root, 'onboarding'), true), 'state.json'),
    JSON.stringify(fresh(new Date(now).toISOString())),
    true,
  );
}

export function clipLines(value: string, cap: number, keepPrefix = false) {
  if (Buffer.byteLength(value) <= cap) return value;
  const prefix = Buffer.from(value).subarray(0, cap + 1);
  const at = prefix.lastIndexOf(10);
  if (at >= 0) return prefix.subarray(0, at).toString();
  if (!keepPrefix || cap <= 0) return '';
  let end = cap;
  while ((prefix[end] & 0xc0) === 0x80) end--;
  return prefix.subarray(0, end).toString();
}

function targetOf(value: unknown): Target {
  if (value !== 'USER.md' && value !== 'IDENTITY.md') refuse('unknown profile');
  return value;
}

function label(value: unknown, cap: number) {
  return typeof value === 'string' &&
    printable(value) &&
    value.trim() &&
    [...value.trim()].length <= cap
    ? value.trim()
    : undefined;
}

export function identityLabels(text: string) {
  const lines = text.split(/\r?\n/u);
  const get = (prefix: string, cap: number) =>
    label(
      lines.find((line) => line.startsWith(prefix))?.slice(prefix.length),
      cap,
    );
  return { name: get('Name:', 40), style: get('Style:', 80) };
}

function bullet(value: unknown) {
  if (typeof value !== 'string' || value.length > 1000) return;
  const body = normalize(value).replace(/^- /u, '');
  if (body && printable(body) && [...body].length <= 198) return '- ' + body;
}

function managed(text: string) {
  const lines = text.split(/\r?\n/u);
  const start = lines.indexOf(section);
  if (start === -1) return { lines, start, end: -1, bullets: [] as string[] };
  const next = lines.findIndex(
    (line, i) => i > start && /^#{1,2}\s/u.test(line),
  );
  const end = next === -1 ? lines.length : next;
  return {
    lines,
    start,
    end,
    bullets: lines
      .slice(start + 1, end)
      .filter((line) => line.startsWith('- ')),
  };
}

function replaceManaged(text: string, values: string[]) {
  const { lines, start, end, bullets } = managed(text);
  if (start === -1)
    return (
      (text ? text.replace(/\n*$/u, '') + '\n\n' : '') +
      [section, ...values, ''].join('\n')
    );
  if (
    lines.lastIndexOf(section) !== start ||
    lines
      .slice(start + 1, end)
      .some((line) => line.trim() && !bullets.includes(line))
  )
    refuse('profile section requires manual review');
  // Splice the original bytes around the managed section, including CRLF.
  const raw = text.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
  const eol = raw[start]?.endsWith('\r\n') ? '\r\n' : '\n';
  return (
    raw.slice(0, start).join('') +
    [section, ...values, ''].join(eol) +
    (end < raw.length ? eol + raw.slice(end).join('') : '')
  );
}

type Removed = { status: 'rejected' | 'forgotten'; line?: string };
const digest = /^[a-f0-9]{64}$/u;

export class Onboarding {
  constructor(
    private readonly ws: Workspace,
    private readonly clock: () => number,
    private readonly boundary?: (step: string) => void,
  ) {}

  private now() {
    return new Date(this.clock()).toISOString();
  }
  private dir(create = false) {
    this.ws.authorize();
    const dir = join(this.ws.state, 'onboarding');
    return create || stat(dir) ? folder(dir, create) : undefined;
  }

  audit(event: string, reason: string, target?: Target, evidence?: string) {
    const dir = this.dir(true)!;
    const path = join(dir, 'audit.jsonl');
    const current = stat(path);
    const row =
      JSON.stringify({
        at: this.now(),
        event,
        target: target ?? null,
        // Store a fingerprint, not another copy of potentially private evidence.
        evidence: evidence === undefined ? null : sha(normalize(evidence)),
        reason,
      }) + '\n';
    if (current && !current.isFile()) refuse('invalid onboarding audit');
    if (current && current.size + Buffer.byteLength(row) > auditLimit) {
      const rotated = join(dir, 'audit.1.jsonl');
      if (stat(rotated) && !stat(rotated)?.isFile())
        refuse('invalid onboarding audit');
      if (current.size > auditLimit) unlinkSync(path);
      else renameSync(path, rotated);
    }
    // Atomic rows cost up to one 512 KiB read and rewrite each, but a killed
    // writer cannot leave a partial JSONL row.
    const before = boundedBytes(path, auditLimit);
    publish(path, Buffer.concat([before ?? Buffer.alloc(0), Buffer.from(row)]));
  }

  private safeAudit(
    event: string,
    reason: string,
    target?: Target,
    evidence?: string,
  ) {
    try {
      this.audit(event, reason, target, evidence);
    } catch {
      /* Optional work. */
    }
  }

  state(): State | undefined {
    try {
      const dir = this.dir();
      const raw = dir && boundedBytes(join(dir, 'state.json'), stateLimit);
      if (!raw) {
        // The local operator imports legacy files. State always takes precedence.
        if (stat(join(this.ws.identityRoot, '.onboarding_mode'))?.isFile()) {
          const state = fresh(this.now());
          this.save(state);
          return state;
        }
        return;
      }
      const s: unknown = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(raw),
      );
      if (
        !object(s) ||
        s.version !== 1 ||
        typeof s.status !== 'string' ||
        !['active', 'paused', 'completed'].includes(s.status) ||
        Object.keys(s).some(
          (key) => key !== 'last_submission' && !Object.hasOwn(fresh(''), key),
        ) ||
        !timestamp(s.started_at) ||
        !timestamp(s.last_updated_at) ||
        !count(s.turns, 0, maxTurns) ||
        !count(s.sessions, 1, maxSessions) ||
        !count(s.last_extraction_turn, 0, s.turns) ||
        (s.last_conversation !== null &&
          (typeof s.last_conversation !== 'string' ||
            !/^[1-9][0-9]{0,15}$/u.test(s.last_conversation) ||
            !Number.isSafeInteger(Number(s.last_conversation)))) ||
        (s.last_submission !== undefined &&
          !count(s.last_submission, 1, Number.MAX_SAFE_INTEGER))
      )
        refuse('invalid state');
      return s as State;
    } catch {
      this.safeAudit('state_invalid', 'state refused; owner reset required');
      return refuse('invalid onboarding state; use onboarding reset');
    }
  }

  private save(state: State) {
    publish(join(this.dir(true)!, 'state.json'), JSON.stringify(state));
  }

  control(action: string) {
    if (action === 'reset') {
      this.save(fresh(this.now()));
      return { status: 'active', turns: 0, sessions: 1 };
    }
    const previous = this.state();
    if (action === 'status')
      return previous ?? { status: 'completed', turns: 0, sessions: 0 };
    const now = this.now();
    const next: State = { ...(previous ?? fresh(now)), last_updated_at: now };
    if (action === 'resume')
      Object.assign(next, {
        status: 'active',
        turns: 0,
        sessions: 1,
        last_conversation: null,
        last_extraction_turn: 0,
      });
    else if (action === 'pause') next.status = 'paused';
    else if (action === 'complete') next.status = 'completed';
    else refuse('unknown onboarding action');
    this.save(next);
    return next;
  }

  tier(conversation?: string) {
    try {
      const s = this.state();
      const sessions = s
        ? s.sessions +
          Number(
            Boolean(
              conversation &&
              s.last_conversation &&
              conversation !== s.last_conversation,
            ),
          )
        : 0;
      if (
        s?.status === 'active' &&
        s.turns < maxTurns &&
        sessions < maxSessions
      )
        return s.turns < 6 && sessions === 1 ? 'full' : 'brief';
    } catch {
      /* Invalid state is already audited. */
    }
    return 'none';
  }

  private path(target: Target) {
    this.ws.authorize();
    return join(this.ws.identityRoot, target);
  }

  private removalPath(target: Target, create = false) {
    const dir = this.dir(create);
    return dir && join(dir, `${target}.removed.json`);
  }

  private removed(target: Target): Record<string, Removed> {
    const path = this.removalPath(target);
    const raw = path && boundedBytes(path, profileLimit);
    if (!raw) return {};
    const rows: unknown = JSON.parse(raw.toString());
    if (
      !object(rows) ||
      Object.entries(rows).some(
        ([id, row]) =>
          !digest.test(id) ||
          !object(row) ||
          !(
            (row.status === 'rejected' && row.line === undefined) ||
            (row.status === 'forgotten' &&
              typeof row.line === 'string' &&
              bullet(displayLine(row.line)) === displayLine(row.line) &&
              this.id(target, row.line) === id)
          ),
      )
    )
      refuse('invalid profile suppression ledger');
    return rows as Record<string, Removed>;
  }

  private visibleLine(line: string) {
    const source = preferenceSource.exec(line)?.[1];
    if (!source) return line;
    try {
      const fact = new MemoryStore(this.ws).show(source);
      if (fact.category === 'facts' && bullet(fact.body) === displayLine(line))
        return displayLine(line);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
    }
    return undefined;
  }

  // Only the bounded prefix is read for prompt composition; never load the rest
  // of a large file just to truncate it. Mutations require the complete pre-image.
  projection(target: Target, cap: number) {
    try {
      const path = this.path(target);
      if (!stat(path)) return '';
      const fd = openSync(
        path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      let text: string;
      try {
        const info = fstatSync(fd);
        if (!info.isFile() || info.nlink !== 1) refuse('invalid profile');
        const prefix = Buffer.alloc(Math.min(info.size, cap + 1));
        let size = 0;
        while (size < prefix.length) {
          const n = readSync(fd, prefix, size, prefix.length - size, null);
          if (!n) refuse('profile changed while reading');
          size += n;
        }
        if (size > cap) {
          // Bounded prefix + file metadata identifies the observed projection
          // without reading a possibly unbounded profile.
          const revision = sha(
            JSON.stringify([
              info.size,
              info.mtimeMs,
              info.ctimeMs,
              cap,
              sha(prefix),
            ]),
          );
          try {
            const marker = join(this.dir(true)!, target + '.truncated');
            if (boundedBytes(marker, 64)?.toString() !== revision) {
              this.audit('skipped', 'profile prompt truncated', target);
              publish(marker, revision);
            }
          } catch {
            /* Unavailable audit must not hide the profile. */
          }
          size = prefix.lastIndexOf(10) + 1;
        }
        text = new TextDecoder('utf-8', { fatal: true }).decode(
          prefix.subarray(0, size),
        );
      } finally {
        closeSync(fd);
      }
      const removed = this.removed(target);
      return text
        .split(/\r?\n/u)
        .flatMap((line) => {
          if (!printable(line) || Object.hasOwn(removed, this.id(target, line)))
            return [];
          const visible = this.visibleLine(line);
          return visible === undefined ? [] : [visible];
        })
        .join('\n')
        .trim();
    } catch {
      this.safeAudit('failed', 'profile read refused', target);
      return '';
    }
  }

  private id(target: Target, line: string) {
    return sha(
      JSON.stringify([
        this.ws.binding.workspace,
        this.ws.identity,
        target,
        key(displayLine(line)),
      ]),
    );
  }

  private read(target: Target) {
    const raw = boundedBytes(this.path(target), profileLimit);
    return {
      raw,
      text: raw ? new TextDecoder('utf-8', { fatal: true }).decode(raw) : '',
    };
  }

  async recover(target: Target) {
    this.ws.authorize();
    const path = join(this.dir(true)!, `${target}.unresolved`);
    const raw = boundedBytes(path, profileLimit * 5);
    if (!raw) return;
    allow(this.ws, 'memory:write');
    const intent = JSON.parse(raw.toString());
    if (
      !object(intent) ||
      intent.kind !== 'profile-source' ||
      JSON.stringify(intent.binding) !== JSON.stringify(this.ws.binding) ||
      intent.target !== target ||
      typeof intent.next !== 'string' ||
      !(intent.before === null || typeof intent.before === 'string') ||
      typeof intent.ledgerBefore !== 'string' ||
      typeof intent.ledgerAfter !== 'string' ||
      !object(intent.source) ||
      typeof intent.source.id !== 'string' ||
      typeof intent.source.before !== 'string' ||
      typeof intent.source.after !== 'string' ||
      typeof intent.source.body !== 'string' ||
      !['correct', 'forget', 'reject', 'restore'].includes(
        String(intent.source.action),
      )
    )
      refuse('unresolved profile transition requires owner review');
    const current = this.read(target);
    const ledger = JSON.stringify(this.removed(target));
    const before = intent.before;
    if (
      (current.text !== (before ?? '') && current.text !== intent.next) ||
      (ledger !== intent.ledgerBefore && ledger !== intent.ledgerAfter)
    )
      refuse('profile transition conflicts with owner edits');
    const source = intent.source;
    const store = new MemoryStore(
      this.ws,
      async (step) => {
        this.boundary?.('memory-' + step);
      },
      { target, checksum: sha(raw) },
    );
    const state = store.profileSource(source.id as string);
    if (state.revision !== source.before && state.revision !== source.after)
      refuse('profile transition conflicts with source edits');
    if (source.action === 'correct') {
      const result = await store.correct(
        source.id as string,
        source.before as string,
        source.body as string,
        'profile:' + sha(raw),
        typeof source.reference === 'string' ? source.reference : undefined,
      );
      if (result.status === 'unresolved')
        refuse('unresolved profile source correction');
    } else if (source.action === 'restore') {
      if (state.suppressed) await store.restore(source.id as string);
    } else {
      await store.forget(source.id as string);
    }
    this.boundary?.('profile-source');
    // Recheck after every awaited source operation; never overwrite an owner edit.
    if (
      this.read(target).text !== current.text ||
      JSON.stringify(this.removed(target)) !== ledger
    )
      refuse('profile transition conflicts with owner edits');
    const after = store.profileSource(source.id as string);
    if (
      after.revision !== source.after ||
      after.suppressed !==
        (source.action === 'forget' || source.action === 'reject')
    )
      refuse('unresolved profile source transition');
    this.write(
      target,
      before === null ? undefined : Buffer.from(before as string),
      intent.next as string,
      () =>
        publish(this.removalPath(target, true)!, intent.ledgerAfter as string),
      sha(raw),
    );
  }

  private write(
    target: Target,
    raw: Buffer | undefined,
    next: string,
    changeLedger?: () => void,
    transition?: string,
  ) {
    if (Buffer.byteLength(next) > profileLimit)
      refuse('profile exceeds size limit');
    const dir = this.dir(true)!;
    const pending = join(dir, `${target}.unresolved`);
    if (transition) {
      if (sha(boundedBytes(pending, profileLimit * 5) ?? '') !== transition)
        refuse('profile transition changed');
    } else {
      if (stat(pending)) refuse('profile write requires owner review');
      publish(
        pending,
        JSON.stringify({ before: raw ? sha(raw) : null, after: sha(next) }),
        true,
      );
    }
    const versions = folder(
      join(folder(join(dir, 'versions'), true), target),
      true,
    );
    const last = readdirSync(versions)
      .filter((entry) => /^\d{12}\.md$/u.test(entry))
      .sort()
      .at(-1);
    const order = (last ? Number(last.slice(0, 12)) : 0) + 1;
    // A missing file has no pre-image; the marker records its absence.
    if (raw)
      publish(
        join(versions, `${String(order).padStart(12, '0')}.md`),
        raw,
        true,
      );
    changeLedger?.();
    this.boundary?.('profile-ledger');
    publish(this.path(target), next);
    this.boundary?.('profile-write');
    unlinkSync(pending);
  }

  name(name: unknown, style: unknown) {
    const n = label(name, 40);
    const s = label(style, 80);
    if (!n || (style !== undefined && !s))
      refuse('invalid assistant name or style');
    const target = 'IDENTITY.md';
    const { raw, text } = this.read(target);
    const kept = text.replace(/^(?:Name:|Style:)[^\n]*(?:\n|$)/gmu, '');
    const retainedStyle = s ?? identityLabels(text).style;
    const next =
      `Name: ${n}\n` +
      (retainedStyle ? `Style: ${retainedStyle}\n` : '') +
      kept;
    if (next !== text) {
      this.write(target, raw, next);
      this.audit('written', 'explicit assistant naming', target);
    }
    return { name: n, style: retainedStyle };
  }

  async profile(args: {
    target: string;
    action: string;
    id?: string;
    revision?: string;
    bullet?: string;
    source?: string;
  }) {
    const target = targetOf(args.target);
    await this.recover(target);
    const { raw, text } = this.read(target);
    const removed = this.removed(target);
    const revision = sha(JSON.stringify([sha(raw ?? ''), removed]));
    const items = managed(text).bullets;
    const visible = items
      .map((line) => ({
        id: this.id(target, line),
        line,
        bullet: this.visibleLine(line),
      }))
      .filter(
        ({ id, bullet }) => bullet !== undefined && !Object.hasOwn(removed, id),
      );
    if (args.action === 'inspect')
      return {
        target,
        revision,
        items: visible.map(({ id, bullet }) => ({ id, bullet })),
        ...(target === 'IDENTITY.md' ? identityLabels(text) : {}),
        forgotten: Object.entries(removed)
          .filter(([, row]) => row.status === 'forgotten')
          .map(([id]) => id),
      };
    if (!args.revision)
      refuse('missing profile revision; inspect this target first');
    if (args.revision !== revision)
      refuse('stale profile revision; inspect this target again');
    const id = args.id;
    if (!id || !digest.test(id)) refuse('profile insight not found');
    let next = items;
    const tombstone = removed[id];
    const store = new MemoryStore(this.ws);
    let sourceChange:
      | {
          id: string;
          action: string;
          before: string;
          after: string;
          body: string;
          reference?: string;
        }
      | undefined;
    if (args.action === 'restore') {
      if (tombstone?.status !== 'forgotten' || !tombstone.line)
        refuse('profile insight not found');
      const source = preferenceSource.exec(tombstone.line)?.[1];
      if (source) {
        const state = store.profileSource(source);
        sourceChange = {
          id: source,
          action: args.action,
          before: state.revision,
          after: state.revision,
          body: '',
        };
      }
      if (!items.includes(tombstone.line)) next = [...items, tombstone.line];
      delete removed[id];
    } else {
      const item = visible.find((i) => i.id === id);
      if (!item) refuse('profile insight not found');
      const replacement =
        args.action === 'correct' ? bullet(args.bullet) : undefined;
      if (
        args.action === 'correct' &&
        (!replacement || Object.hasOwn(removed, this.id(target, replacement)))
      )
        refuse('invalid or suppressed profile replacement');
      if (replacement && this.id(target, replacement) === id)
        return { status: 'unchanged' };
      if (!['correct', 'reject', 'forget'].includes(args.action))
        refuse('unknown profile action');
      next = items.filter((line) => this.id(target, line) !== id);
      if (
        replacement &&
        !next.some(
          (line) => this.id(target, line) === this.id(target, replacement),
        )
      )
        next.push(replacement);
      const source = preferenceSource.exec(item.line)?.[1];
      if (source) {
        if (replacement) {
          const state = store.profileSource(source);
          const body = replacement.slice(2);
          sourceChange = {
            id: source,
            action: args.action,
            before: state.revision,
            after: sha(
              args.source
                ? withSource(
                    Buffer.from(record(state.raw).header + body),
                    args.source,
                  )
                : Buffer.from(record(state.raw).header + body),
            ),
            body,
            ...(args.source ? { reference: args.source } : {}),
          };
          next = next.map((line) =>
            line === replacement ? `${line} <!-- memory:${source} -->` : line,
          );
        } else {
          const state = store.profileSource(source);
          sourceChange = {
            id: source,
            action: args.action,
            before: state.revision,
            after: state.revision,
            body: '',
          };
        }
      }
      removed[id] =
        args.action === 'forget'
          ? { status: 'forgotten', line: item.line }
          : { status: 'rejected' };
    }
    if (
      next.length > 6 ||
      Buffer.byteLength(JSON.stringify(removed)) > profileLimit
    )
      refuse('profile limit reached');
    if (sourceChange) {
      publish(
        join(this.dir(true)!, `${target}.unresolved`),
        JSON.stringify({
          kind: 'profile-source',
          binding: this.ws.binding,
          target,
          before: raw?.toString() ?? null,
          next: replaceManaged(text, next),
          ledgerBefore: JSON.stringify(this.removed(target)),
          ledgerAfter: JSON.stringify(removed),
          source: sourceChange,
        }),
        true,
      );
      this.boundary?.('profile-intent');
      await this.recover(target);
    } else
      this.write(target, raw, replaceManaged(text, next), () =>
        publish(this.removalPath(target, true)!, JSON.stringify(removed)),
      );
    this.audit('written', `explicit profile ${args.action}`, target);
    return { status: args.action, id };
  }

  async settle(
    conversation: string,
    submission: number,
    prepare: () => Promise<ChatText[]>,
    beforeModel: () => Promise<boolean>,
    model: (messages: ChatText[]) => Promise<string>,
    allows: (text: string) => boolean,
  ) {
    const started = this.clock();
    let phase = 'state';
    try {
      const state = this.state();
      if (
        state?.status !== 'active' ||
        submission <= (state.last_submission ?? 0)
      )
        return;
      const turns = Math.min(maxTurns, state.turns + 1);
      const sessions = Math.min(
        maxSessions,
        state.sessions +
          Number(
            Boolean(
              state.last_conversation &&
              state.last_conversation !== conversation,
            ),
          ),
      );
      const faded = turns >= maxTurns || sessions >= maxSessions;
      const extract =
        !faded && turns - state.last_extraction_turn >= extractEvery;
      const next: State = {
        ...state,
        turns,
        sessions,
        last_conversation: conversation,
        last_submission: submission,
        last_updated_at: this.now(),
        status: faded ? 'completed' : 'active',
        last_extraction_turn: extract ? turns : state.last_extraction_turn,
      };
      // Claim before any optional work; never replay an attempted provider call.
      this.save(next);
      if (faded) this.audit('faded', 'turn or session threshold reached');
      if (!extract) return;
      phase = 'priority';
      if (!(await beforeModel())) {
        this.audit('skipped', 'reminder priority or shutdown');
        return;
      }
      phase = 'evidence';
      const messages = await prepare();
      if (!messages.some(({ role }) => role === 'user')) {
        this.audit('skipped', 'no eligible user evidence');
        return;
      }
      phase = 'model';
      const output = await model(messages);
      phase = 'apply';
      this.apply(output, messages, allows);
    } catch (error) {
      const category =
        error instanceof Error &&
        ['TimeoutError', 'AbortError', 'ProviderError', 'LengthError'].includes(
          error.name,
        )
          ? error.name
          : error instanceof Refusal
            ? 'Refusal'
            : 'Error';
      this.safeAudit(
        'failed',
        `optional learning failed: phase=${phase}; category=${category}; duration_ms=${Math.max(0, this.clock() - started)}`,
      );
    }
  }

  promotePreferences(
    output: string,
    facts: readonly { id: string; text: string }[],
    allows: (text: string) => boolean,
  ) {
    const grounded = new Map(
      facts.map(({ id, text }) => [normalize(text), id]),
    );
    this.apply(output, [], allows, grounded);
  }

  private apply(
    output: string,
    messages: ChatText[],
    allows: (text: string) => boolean,
    grounded?: ReadonlyMap<string, string>,
  ) {
    let value: unknown;
    try {
      if (output.length <= 8000) value = JSON.parse(output);
    } catch {
      /* Refuse below. */
    }
    if (
      !object(value) ||
      typeof value.skip !== 'boolean' ||
      !Array.isArray(value.insights) ||
      Object.keys(value).some((k) => k !== 'skip' && k !== 'insights') ||
      value.insights.length > 12 ||
      (value.skip && value.insights.length)
    ) {
      this.audit('validation_failed', 'invalid extraction payload');
      return;
    }
    if (value.skip || !value.insights.length) {
      this.audit('skipped', 'no insight');
      return;
    }
    const user = messages
      .filter(({ role }) => role === 'user')
      .map(({ text }) => normalize(directUserText(text)));
    for (const row of value.insights) {
      const target =
        object(row) &&
        (row.target === 'IDENTITY.md' || row.target === 'USER.md')
          ? row.target
          : undefined;
      let line = object(row) ? bullet(row.bullet) : undefined;
      const evidence =
        object(row) &&
        typeof row.evidence === 'string' &&
        row.evidence.length <= 3000
          ? normalize(row.evidence)
          : '';
      const source = grounded?.get(evidence);
      if (
        !target ||
        !line ||
        !evidence ||
        !object(row) ||
        Object.keys(row).length !== 6 ||
        (row.scope !== 'cross-topic' && row.scope !== 'contextual') ||
        typeof row.reason !== 'string' ||
        row.reason.length > 300 ||
        typeof row.confidence !== 'number' ||
        row.confidence < 0.75 ||
        row.confidence > 1 ||
        (grounded
          ? !source || target !== 'USER.md' || line !== bullet(evidence)
          : !user.some((text) => text.includes(evidence))) ||
        !allows(evidence) ||
        !allows(line)
      ) {
        this.audit(
          'validation_failed',
          'claim declined by schema, confidence, or evidence gate',
          target,
          evidence || undefined,
        );
        continue;
      }
      if (object(row) && row.scope === 'contextual') {
        this.audit(
          'skipped',
          'contextual claim stays in retrievable memory',
          target,
          evidence,
        );
        continue;
      }
      if (target === 'USER.md' && !grounded) {
        if (Object.hasOwn(this.removed(target), this.id(target, line))) {
          this.audit('skipped', 'suppressed profile insight', target, evidence);
          continue;
        }
        // New preferences use the same evidence text as memory extraction/reflection.
        line = bullet(evidence);
        if (
          !line ||
          !user.some(
            (text) =>
              text === evidence ||
              text.split(/(?<=[.!?])\s+/u).includes(evidence),
          )
        ) {
          this.audit(
            'validation_failed',
            'preference requires a complete evidence sentence',
            target,
            evidence,
          );
          continue;
        }
      }
      try {
        const { raw, text } = this.read(target);
        const items = managed(text).bullets;
        if (Object.hasOwn(this.removed(target), this.id(target, line)))
          this.audit('skipped', 'suppressed profile insight', target, evidence);
        else if (
          items.some((item) => this.id(target, item) === this.id(target, line))
        ) {
          if (source) {
            const linked = `${line} <!-- memory:${source} -->`;
            const next = items.map((item) =>
              this.id(target, item) === this.id(target, line) ? linked : item,
            );
            if (next.some((item, i) => item !== items[i]))
              this.write(target, raw, replaceManaged(text, next));
          }
          this.audit(
            'duplicate',
            'profile insight already exists',
            target,
            evidence,
          );
        } else if (items.length >= 6)
          this.audit('skipped', 'profile section full', target, evidence);
        else {
          const linked = source ? `${line} <!-- memory:${source} -->` : line;
          this.write(target, raw, replaceManaged(text, [...items, linked]));
          this.audit('written', 'grounded profile insight', target, evidence);
        }
      } catch {
        this.safeAudit(
          'failed',
          'profile write refused or requires review',
          target,
          evidence,
        );
      }
    }
  }
}
