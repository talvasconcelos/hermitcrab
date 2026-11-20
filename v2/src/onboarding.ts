import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  readdirSync,
  renameSync,
  rmdirSync,
  unlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  boundedBytes,
  folder,
  object,
  publish,
  refuse,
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
export const extractionTimeout = 5000;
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
const normalize = (text: string) =>
  text.normalize('NFKC').replace(/\s+/gu, ' ').trim();
const key = (text: string) => normalize(text).toLowerCase();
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

// Native archives replace a genuinely empty root. Only init's untouched seed
// (not paused, resumed, used, or audited state) may be discarded for an import.
export function pristineOnboarding(root: string) {
  const dir = join(root, 'onboarding');
  if (readdirSync(folder(dir)).join() !== 'state.json') return;
  const path = join(dir, 'state.json');
  const raw = boundedBytes(path, stateLimit);
  if (!raw) return;
  try {
    const state = JSON.parse(raw.toString());
    if (
      !timestamp(state.started_at) ||
      raw.toString() !== JSON.stringify(fresh(state.started_at))
    )
      return;
  } catch {
    return;
  }
  return () => {
    unlinkSync(path);
    rmdirSync(dir);
    return () => publish(join(folder(dir, true), 'state.json'), raw, true);
  };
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
  ) {}

  private now() {
    return new Date(this.clock()).toISOString();
  }
  private dir(create = false) {
    this.ws.authorize();
    const dir = join(this.ws.identityRoot, 'onboarding');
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
              bullet(row.line) === row.line &&
              this.id(target, row.line) === id)
          ),
      )
    )
      refuse('invalid profile suppression ledger');
    return rows as Record<string, Removed>;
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
        .filter(
          (line) =>
            printable(line) && !Object.hasOwn(removed, this.id(target, line)),
        )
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
        key(line),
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

  private write(
    target: Target,
    raw: Buffer | undefined,
    next: string,
    changeLedger?: () => void,
  ) {
    if (Buffer.byteLength(next) > profileLimit)
      refuse('profile exceeds size limit');
    const dir = this.dir(true)!;
    const pending = join(dir, `${target}.unresolved`);
    if (stat(pending)) refuse('profile write requires owner review');
    publish(
      pending,
      JSON.stringify({ before: raw ? sha(raw) : null, after: sha(next) }),
      true,
    );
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
    publish(this.path(target), next);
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

  profile(args: {
    target: string;
    action: string;
    id?: string;
    revision?: string;
    bullet?: string;
  }) {
    const target = targetOf(args.target);
    const { raw, text } = this.read(target);
    const removed = this.removed(target);
    const revision = sha(JSON.stringify([sha(raw ?? ''), removed]));
    const items = managed(text).bullets;
    const visible = items
      .map((line) => ({ id: this.id(target, line), bullet: line }))
      .filter(({ id }) => !Object.hasOwn(removed, id));
    if (args.action === 'inspect')
      return {
        target,
        revision,
        items: visible,
        ...(target === 'IDENTITY.md' ? identityLabels(text) : {}),
        forgotten: Object.entries(removed)
          .filter(([, row]) => row.status === 'forgotten')
          .map(([id]) => id),
      };
    if (args.revision !== revision) refuse('stale profile revision');
    const id = args.id;
    if (!id || !digest.test(id)) refuse('profile insight not found');
    let next = items;
    const tombstone = removed[id];
    if (args.action === 'restore') {
      if (tombstone?.status !== 'forgotten' || !tombstone.line)
        refuse('profile insight not found');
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
      if (replacement && !next.some((line) => key(line) === key(replacement)))
        next.push(replacement);
      removed[id] =
        args.action === 'forget'
          ? { status: 'forgotten', line: item.bullet }
          : { status: 'rejected' };
    }
    if (
      next.length > 6 ||
      Buffer.byteLength(JSON.stringify(removed)) > profileLimit
    )
      refuse('profile limit reached');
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
      if (!(await beforeModel())) {
        this.audit('skipped', 'reminder priority or shutdown');
        return;
      }
      const messages = await prepare();
      if (!messages.some(({ role }) => role === 'user')) {
        this.audit('skipped', 'no eligible user evidence');
        return;
      }
      const output = await model(messages);
      this.apply(output, messages, allows);
    } catch {
      this.safeAudit('failed', 'optional learning did not finish');
    }
  }

  private apply(
    output: string,
    messages: ChatText[],
    allows: (text: string) => boolean,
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
      .map(({ text }) => normalize(text));
    for (const row of value.insights) {
      const target =
        object(row) &&
        (row.target === 'IDENTITY.md' || row.target === 'USER.md')
          ? row.target
          : undefined;
      const line = object(row) ? bullet(row.bullet) : undefined;
      const evidence =
        object(row) &&
        typeof row.evidence === 'string' &&
        row.evidence.length <= 3000
          ? normalize(row.evidence)
          : '';
      if (
        !target ||
        !line ||
        !evidence ||
        !object(row) ||
        Object.keys(row).length !== 5 ||
        typeof row.reason !== 'string' ||
        row.reason.length > 300 ||
        typeof row.confidence !== 'number' ||
        row.confidence < 0.75 ||
        row.confidence > 1 ||
        !user.some((text) => text.includes(evidence)) ||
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
      try {
        const { raw, text } = this.read(target);
        const items = managed(text).bullets;
        if (Object.hasOwn(this.removed(target), this.id(target, line)))
          this.audit('skipped', 'suppressed profile insight', target, evidence);
        else if (items.some((item) => key(item) === key(line)))
          this.audit(
            'duplicate',
            'profile insight already exists',
            target,
            evidence,
          );
        else if (items.length >= 6)
          this.audit('skipped', 'profile section full', target, evidence);
        else {
          this.write(target, raw, replaceManaged(text, [...items, line]));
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
