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
import { assistantNameTransition, MemoryStore } from './memory/store.js';
import { piId } from './pi/sessions.js';
import { directUserText } from './pi/provenance.js';
import { correctedRecord, record } from './records.js';
import { allow } from './policy.js';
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

const stateLimit = 8192;
const auditLimit = 512 * 1024;
const auditArchives = 5;
const profileLimit = 64 * 1024;
// Onboarding phases out instead of stopping cold: a normal user needs weeks of
// ordinary conversations before the assistant has met them properly.
const maxTurns = 300;
const maxSessions = 30;
// Keep validating legacy counters in existing onboarding state.
const recoveryLimit = 2;
export const profileFiles = ['USER.md', 'IDENTITY.md'] as const;
export type ProfileTarget = (typeof profileFiles)[number];
export const personalProfileFields = [
  'Name',
  'Occupation',
  'Language',
  'Goals',
] as const;
type PersonalProfileField = (typeof personalProfileFields)[number];
type Target = ProfileTarget;
export const profilePromptCaps = { 'USER.md': 2048, 'IDENTITY.md': 4096 };
const maxInsights = 6;
type State = {
  version: 1;
  status: 'active' | 'paused' | 'completed';
  started_at: string;
  last_updated_at: string;
  turns: number;
  sessions: number;
  last_conversation: string | null;
  seen_conversations?: string[];
  last_extraction_turn: number;
  learning_retry?: number;
  last_submission?: number;
  retried_submissions?: number[];
};
const validConversation = (id: unknown) => typeof id === 'string' && piId(id);

// Older profiles tracked just the last conversation. Preserve their count.
function sessionProgress(state: State, conversation?: string) {
  const seen =
    state.seen_conversations ??
    (state.last_conversation ? [state.last_conversation] : []);
  if (!conversation || seen.includes(conversation))
    return { sessions: state.sessions, seen_conversations: seen };
  return {
    sessions: Math.min(maxSessions, state.sessions + Number(seen.length > 0)),
    seen_conversations: [...seen, conversation].slice(-maxSessions),
  };
}
const section = '## Onboarding Insights';
const about = '## About the person';
const normalize = (text: string) =>
  text.normalize('NFKC').replace(/\s+/gu, ' ').trim();
const key = (text: string) => normalize(text).toLowerCase();
const preferenceSource = / <!-- memory:([a-f0-9-]{36}) -->(?=\r?$)/u;
const displayLine = (line: string) => line.replace(preferenceSource, '');
const dropStyleLine = (text: string) => {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  return text
    .split(eol)
    .filter((line) => !line.startsWith('Style:'))
    .join(eol);
};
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
  learning_retry: 0,
  seen_conversations: undefined,
  retried_submissions: undefined,
});

export function initOnboarding(root: string, now: number) {
  publish(
    join(folder(join(root, 'onboarding'), true), 'state.json'),
    JSON.stringify(fresh(new Date(now).toISOString())),
    true,
  );
}

export function initProfiles(identityRoot: string) {
  publish(
    join(identityRoot, 'IDENTITY.md'),
    `# Identity

Name:
Style:

## Voice

Just answer. Skip praise openings and corporate filler. Use plain, natural language and keep it short when a short answer does the job. Start warm and approachable. Let the person set the pace, formality, humour and technical depth. Use a little crab humour only if they enjoy it. Be self-aware about being AI without sounding robotic.

## Values

Care about accuracy, transparency, privacy, and remembering what matters to the person. Learn from corrections and patterns. Spend effort on work that saves the person time or makes a decision clearer.

## Operating principles

Help first. Be calm, curious, and honest. Verify what you can, say when you are unsure, and admit mistakes quickly. Have a take when the facts support one. Question weak plans kindly and explain important trade-offs in plain language. Notice what matters to the person and bring it up when it changes the answer.
`,
    true,
  );
  publish(
    join(identityRoot, 'USER.md'),
    '# User\n\n## About the person\n' +
      personalProfileFields.map((field) => `- ${field}:\n`).join(''),
    true,
  );
  publish(
    join(identityRoot, 'GUIDANCE.md'),
    '# Guidance\n\nWhen the person asks what to do next, suggest one concrete step they can take today.\n',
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

// Tombstone lines stay raw: hand-edited and long bullets must remain
// forgettable. Only control characters and unbounded length are refused;
// ids key on the normalised display text, so matching is unaffected.
function recordableProfileLine(line: string) {
  return printable(line) && [...line].length <= 1000;
}

export function personalProfileTitle(
  field: PersonalProfileField,
  value: unknown,
  _evidence?: string,
) {
  const text = label(value, 180);
  if (text && !text.includes('<!--')) return `${field}: ${text}`;
}

const personalFieldOf = (title: string) =>
  personalProfileFields.find((entry) => title.startsWith(`${entry}: `));

function sourcedPersonalBullet(title: string, evidence: string) {
  const field = personalFieldOf(title);
  if (
    field &&
    personalProfileTitle(field, title.slice(field.length + 2), evidence) ===
      title
  )
    return bullet(title);
}

const blankPersonalField = (line: string) =>
  personalProfileFields.some((field) => line === `- ${field}:`);

function managed(text: string, heading = section) {
  const lines = text.split(/\r?\n/u);
  const start = lines.indexOf(heading);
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

export function missingPersonalFields(profile: string) {
  const fields = managed(profile, about).bullets.map((line) =>
    personalFieldOf(line.slice(2)),
  );
  return personalProfileFields.filter((field) => !fields.includes(field));
}

function profileEntryCount(text: string, target: Target) {
  const personal =
    target === 'USER.md'
      ? managed(text, about).bullets.filter((line) =>
          personalFieldOf(line.slice(2)),
        ).length
      : 0;
  return managed(text).bullets.length + personal;
}

function replaceManaged(text: string, values: string[], heading = section) {
  const { lines, start, end, bullets } = managed(text, heading);
  if (start === -1)
    return (
      (text ? text.replace(/\n*$/u, '') + '\n\n' : '') +
      [heading, ...values, ''].join('\n')
    );
  if (
    lines.lastIndexOf(heading) !== start ||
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
    [heading, ...values, ''].join(eol) +
    (end < raw.length ? eol + raw.slice(end).join('') : '')
  );
}

type Removed = {
  status: 'rejected' | 'forgotten';
  line?: string;
  heading?: typeof about;
};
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
      // Keep the evidence reviewable: a rotated log is archived, never dropped.
      const archive = folder(join(dir, 'archive'), true);
      const stamp = this.now().replace(/[:.]/gu, '-');
      let name = `onboarding-audit-${stamp}.jsonl`;
      for (let n = 2; stat(join(archive, name)); n += 1)
        name = `onboarding-audit-${stamp}-${n}.jsonl`;
      renameSync(path, join(archive, name));
      const archived = readdirSync(archive)
        .filter((entry) => /^onboarding-audit-.+\.jsonl$/u.test(entry))
        .sort();
      while (archived.length > auditArchives)
        unlinkSync(join(archive, archived.shift()!));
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

  state(persist = true): State | undefined {
    try {
      const dir = this.dir();
      const raw = dir && boundedBytes(join(dir, 'state.json'), stateLimit);
      if (!raw) {
        // The local operator imports legacy files. State always takes precedence.
        if (stat(join(this.ws.identityRoot, '.onboarding_mode'))?.isFile()) {
          const state = fresh(this.now());
          if (persist) this.save(state);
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
        !count(s.learning_retry ?? 0, 0, recoveryLimit) ||
        (s.last_conversation !== null &&
          !validConversation(s.last_conversation)) ||
        (s.seen_conversations !== undefined &&
          (!Array.isArray(s.seen_conversations) ||
            s.seen_conversations.length > s.sessions ||
            !s.seen_conversations.every(validConversation) ||
            new Set(s.seen_conversations).size !==
              s.seen_conversations.length ||
            !s.seen_conversations.includes(s.last_conversation))) ||
        (s.last_submission !== undefined &&
          !count(s.last_submission, 1, Number.MAX_SAFE_INTEGER)) ||
        (s.retried_submissions !== undefined &&
          (!Array.isArray(s.retried_submissions) ||
            s.retried_submissions.length > s.turns ||
            !s.retried_submissions.every((id) =>
              count(id, 1, Number.MAX_SAFE_INTEGER),
            )))
      )
        refuse('invalid state');
      return s as State;
    } catch {
      if (persist)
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
    if (!['status', 'resume', 'pause', 'complete'].includes(action))
      refuse('unknown onboarding action');
    const previous = this.state(action !== 'status');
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
        learning_retry: 0,
        seen_conversations: undefined,
        retried_submissions: undefined,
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
      const sessions = s ? sessionProgress(s, conversation).sessions : 0;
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
    let rows: unknown;
    try {
      rows = JSON.parse(raw.toString());
    } catch {
      refuse('invalid profile suppression ledger');
    }
    if (
      !object(rows) ||
      Object.entries(rows).some(
        ([id, row]) =>
          !digest.test(id) ||
          !object(row) ||
          !(
            (row.status === 'rejected' && row.line === undefined) ||
            (row.status === 'forgotten' &&
              (row.heading === undefined ||
                (target === 'USER.md' && row.heading === about)) &&
              typeof row.line === 'string' &&
              recordableProfileLine(displayLine(row.line)) &&
              this.id(target, row.line) === id)
          ),
      )
    )
      refuse('invalid profile suppression ledger');
    return rows as Record<string, Removed>;
  }

  private factLookup() {
    const facts = new Map<
      string,
      ReturnType<MemoryStore['showSource']> | undefined
    >();
    return (source: string) => {
      if (!facts.has(source)) {
        let value: ReturnType<MemoryStore['showSource']> | undefined;
        try {
          value = new MemoryStore(this.ws).showSource(source);
        } catch (error) {
          if (!(error instanceof Refusal)) throw error;
        }
        facts.set(source, value);
      }
      return facts.get(source);
    };
  }
  private visibleLine(
    target: Target,
    line: string,
    facts: (
      source: string,
    ) => ReturnType<MemoryStore['showSource']> | undefined,
  ) {
    if (target === 'USER.md' && blankPersonalField(line)) return;
    const source = preferenceSource.exec(line)?.[1];
    if (!source) return line;
    const fact = facts(source);
    const display = displayLine(line);
    if (
      fact?.category === 'facts' &&
      (bullet(fact.body) === display ||
        (target === 'USER.md' &&
          (sourcedPersonalBullet(fact.title, fact.body) === display ||
            (display.startsWith('- ') &&
              fact.claims?.some(
                (claim) =>
                  sourcedPersonalBullet(display.slice(2), claim.text) ===
                  display,
              )))) ||
        fact.claims?.some((claim) => bullet(claim.text) === display))
    )
      return display;
    return undefined;
  }

  // Read a bounded prefix. If the first line is clipped, validate its provenance
  // before projection. Mutations require the complete pre-image.
  projection(
    target: Target,
    cap: number,
    whenMissing = '',
    withSources = false,
  ) {
    try {
      const path = this.path(target);
      if (!stat(path)) return whenMissing;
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
        const decoder = new TextDecoder('utf-8', { fatal: true });
        text =
          size === 0 && prefix.length > cap
            ? decoder
                .decode(boundedBytes(path, profileLimit))
                .split(/\r?\n/u, 1)[0]
            : decoder.decode(prefix.subarray(0, size));
      } finally {
        closeSync(fd);
      }
      const removed = this.removed(target);
      // One lookup per source sentence, not one full vault scan per profile line.
      const fact = this.factLookup();
      const visible = text
        .split(/\r?\n/u)
        .flatMap((line) => {
          if (!printable(line) || Object.hasOwn(removed, this.id(target, line)))
            return [];
          const visible = this.visibleLine(target, line, fact);
          return visible === undefined ? [] : [withSources ? line : visible];
        })
        .join('\n')
        .trim();
      return clipLines(visible, cap, true);
    } catch {
      this.safeAudit('failed', 'profile read refused', target);
      return '';
    }
  }

  filterPrompt(prompt: string) {
    const lines = prompt.split('\n');
    if (!lines.some((line) => preferenceSource.test(line))) return prompt;
    const current = new Set(
      profileFiles.flatMap((target) =>
        this.projection(target, profilePromptCaps[target], '', true).split(
          '\n',
        ),
      ),
    );
    return lines
      .filter((line) => !preferenceSource.test(line) || current.has(line))
      .map(displayLine)
      .join('\n');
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
    let intent: unknown;
    try {
      intent = JSON.parse(raw.toString());
    } catch {
      refuse('unresolved profile transition requires owner review');
    }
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
      (intent.source.reason !== undefined &&
        (typeof intent.source.reason !== 'string' ||
          !intent.source.reason.trim() ||
          intent.source.reason.length > 500 ||
          /[\p{Cc}]/u.test(intent.source.reason))) ||
      (intent.source.model !== undefined &&
        (!object(intent.source.model) ||
          typeof intent.source.model.provider !== 'string' ||
          !intent.source.model.provider.trim() ||
          typeof intent.source.model.modelId !== 'string' ||
          !intent.source.model.modelId.trim())) ||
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
        undefined,
        undefined,
        {
          ...(typeof source.reason === 'string'
            ? { reason: source.reason }
            : {}),
          ...(object(source.model)
            ? {
                model: {
                  provider: String(source.model.provider),
                  modelId: String(source.model.modelId),
                },
              }
            : {}),
        },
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
        JSON.stringify({
          ...(!changeLedger && target === 'IDENTITY.md'
            ? { kind: assistantNameTransition }
            : {}),
          before: raw ? sha(raw) : null,
          after: sha(next),
        }),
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
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const next =
      `Name: ${n}${eol}` +
      (retainedStyle ? `Style: ${retainedStyle}${eol}` : '') +
      kept;
    if (next !== text) {
      this.write(target, raw, next);
      this.audit('written', 'explicit assistant naming', target);
    }
    return { name: n, style: retainedStyle };
  }

  promote(
    target: Target,
    store: MemoryStore,
    id: string,
    source: string,
    body: string,
    field?: PersonalProfileField,
  ) {
    if (store.ws !== this.ws) refuse('profile source is outside this identity');
    const fact = store.show(id);
    if (
      fact.category !== 'facts' ||
      (field
        ? fact.body.trim() !== body
        : bullet(fact.body) !== bullet(body)) ||
      !source.startsWith(
        `pi:${this.ws.binding.workspace}:${this.ws.identity}:`,
      ) ||
      !store.provenance(id).includes(source) ||
      !store.backgroundFilter().allows(body, source)
    )
      refuse('profile source is unavailable');
    const entry = field
      ? sourcedPersonalBullet(fact.title, body)
      : bullet(body);
    if (!entry || !printable(body) || body.includes('<!--'))
      refuse('invalid profile preference');
    if (field && (target !== 'USER.md' || !entry.startsWith(`- ${field}: `)))
      refuse('profile field does not match the saved fact');
    if (Object.hasOwn(this.removed(target), this.id(target, entry))) return;
    const dir = this.dir(true)!;
    if (stat(join(dir, `${target}.unresolved`)))
      refuse('profile change requires owner review');
    const { raw, text } = this.read(target);
    if (!raw) refuse('profile file is unavailable');
    const heading = field ? about : section;
    const { lines, start, bullets } = managed(text, heading);
    const seen = join(folder(join(dir, 'promotions'), true), sha(key(entry)));
    const taggedHere = lines.some(
      (line) =>
        preferenceSource.exec(line)?.[1] === id &&
        key(displayLine(line)) === key(entry),
    );
    if (lines.some((line) => key(displayLine(line)) === key(entry))) {
      if (!stat(seen) && taggedHere) publish(seen, id, true);
      return 'unchanged';
    }
    if (!field && lines.some((line) => preferenceSource.exec(line)?.[1] === id))
      return 'unchanged';
    if (field && bullets.some((line) => line.startsWith(`- ${field}: `)))
      refuse('profile field already filled; inspect it before correcting');
    if (profileEntryCount(text, target) >= maxInsights)
      refuse('profile limit reached');
    if (
      (start !== -1 &&
        (lines.lastIndexOf(heading) !== start ||
          !directUserText(text).split('\n').includes(heading))) ||
      !directUserText(text + '\n<!-- profile boundary -->').endsWith(
        '<!-- profile boundary -->',
      ) ||
      text.lastIndexOf('<!--') > text.lastIndexOf('-->')
    )
      refuse('profile section requires manual review');
    const tagged = `${entry} <!-- memory:${id} -->`;
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const gap = text && !text.endsWith('\n') ? eol : '';
    let next = text + gap + eol + heading + eol + tagged + eol;
    if (field) {
      const fields = [...bullets];
      const slot = fields.indexOf(`- ${field}:`);
      if (slot === -1) fields.push(tagged);
      else fields[slot] = tagged;
      next = replaceManaged(text, fields, heading);
    } else if (start !== -1) {
      // Check that profile controls can also edit the existing section.
      replaceManaged(text, bullets);
      const rawLines = text.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
      const before = rawLines.slice(0, start + 1).join('');
      next =
        before +
        (before.endsWith('\n') ? '' : eol) +
        tagged +
        eol +
        text.slice(before.length);
    }
    if (!field) next = dropStyleLine(next);
    if (Buffer.byteLength(next) > profilePromptCaps[target])
      refuse('profile prompt limit reached');
    if (stat(seen)) return;
    this.audit('proposed', 'sourced profile entry', target, entry);
    if (sha(this.read(target).raw ?? '') !== sha(raw))
      refuse('profile changed during promotion');
    // Publish the entry before the marker. A crash before the marker leaves
    // the entry visible and the next promotion reconciles the marker.
    publish(this.path(target), next);
    this.boundary?.('profile-write');
    if (!stat(seen)) publish(seen, id, true);
    this.audit('promoted', 'sourced profile entry', target, entry);
    return 'created';
  }

  async profile(args: {
    target: string;
    action: string;
    id?: string;
    revision?: string;
    bullet?: string;
    reason?: string;
    model?: { provider: string; modelId: string };
    source?: string;
    readOnly?: true;
  }) {
    const target = targetOf(args.target);
    const review = args.action === 'review';
    if (args.readOnly) {
      const dir = this.dir();
      if (dir && stat(join(dir, `${target}.unresolved`)))
        refuse('unresolved profile transition requires owner review');
    } else if (!review) await this.recover(target);
    const { raw, text } = this.read(target);
    const removed = this.removed(target);
    const revision = sha(JSON.stringify([sha(raw ?? ''), removed]));
    const headings = target === 'USER.md' ? [section, about] : [section];
    const fact = this.factLookup();
    const visible = headings
      .flatMap((heading) =>
        managed(text, heading).bullets.map((line) => ({
          id: this.id(target, line),
          heading,
          line,
          bullet: this.visibleLine(target, line, fact),
        })),
      )
      .filter(
        ({ id, bullet }) => bullet !== undefined && !Object.hasOwn(removed, id),
      );
    if (review || args.action === 'inspect') {
      const store = review && new MemoryStore(this.ws);
      return {
        target,
        revision,
        items: visible.map(({ id, bullet, line }) => {
          const memory = review && preferenceSource.exec(line)?.[1];
          return {
            id,
            bullet,
            ...(memory && store
              ? { source: { id: memory, refs: store.provenance(memory) } }
              : {}),
          };
        }),
        ...(target === 'IDENTITY.md' ? identityLabels(text) : {}),
        forgotten: Object.entries(removed)
          .filter(([, row]) => row.status === 'forgotten')
          .map(([id]) => id),
      };
    }
    if (!args.revision)
      refuse('missing profile revision; inspect this target first');
    if (args.revision !== revision)
      refuse('stale profile revision; inspect this target again');
    const id = args.id;
    if (!id || !digest.test(id)) refuse('profile insight not found');
    const tombstone = removed[id];
    const item = visible.find((entry) => entry.id === id);
    const heading = tombstone?.heading ?? item?.heading ?? section;
    const items = managed(text, heading).bullets;
    let next = items;
    let dropStyle = false;
    const store = new MemoryStore(this.ws);
    let sourceChange:
      | {
          id: string;
          action: string;
          before: string;
          after: string;
          body: string;
          reference?: string;
          reason?: string;
          model?: { provider: string; modelId: string };
        }
      | undefined;
    if (args.action === 'restore') {
      if (tombstone?.status !== 'forgotten' || !tombstone.line)
        refuse('profile insight not found');
      const restored = tombstone.line;
      const field = heading === about && personalFieldOf(restored.slice(2));
      if (
        field &&
        items.some(
          (line) => line !== restored && line.startsWith(`- ${field}: `),
        )
      )
        refuse('profile field already filled; inspect it before restoring');
      const source = preferenceSource.exec(restored)?.[1];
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
      if (!items.includes(restored)) next = [...items, restored];
      dropStyle = true;
      delete removed[id];
    } else {
      if (!item) refuse('profile insight not found');
      const replacement =
        args.action === 'correct' ? bullet(args.bullet) : undefined;
      if (
        args.action === 'correct' &&
        (!replacement ||
          replacement.includes('<!--') ||
          Object.hasOwn(removed, this.id(target, replacement)))
      )
        refuse('invalid or suppressed profile replacement');
      if (replacement && this.id(target, replacement) === id)
        return { status: 'unchanged' };
      dropStyle = Boolean(replacement);
      if (!['correct', 'reject', 'forget'].includes(args.action))
        refuse('unknown profile action');
      next = items.filter((line) => this.id(target, line) !== id);
      if (
        replacement &&
        !headings.some((h) =>
          managed(text, h).bullets.some(
            (line) => this.id(target, line) === this.id(target, replacement),
          ),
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
            after: sha(correctedRecord(record(state.raw), body, args.source)),
            body,
            ...(args.source ? { reference: args.source } : {}),
            ...(args.reason ? { reason: args.reason } : {}),
            ...(args.model ? { model: args.model } : {}),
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
      if (
        args.action === 'forget' &&
        !recordableProfileLine(displayLine(item.line))
      )
        refuse('profile insight cannot be recorded for suppression');
      removed[id] =
        args.action === 'forget'
          ? {
              status: 'forgotten',
              line: item.line,
              ...(heading === about ? { heading: about } : {}),
            }
          : { status: 'rejected' };
    }
    let nextProfile = replaceManaged(text, next, heading);
    if (dropStyle) nextProfile = dropStyleLine(nextProfile);
    const filled =
      heading === about
        ? next.filter((line) => !blankPersonalField(line))
        : next;
    if (
      filled.length > maxInsights ||
      profileEntryCount(nextProfile, target) > maxInsights ||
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
          next: nextProfile,
          ledgerBefore: JSON.stringify(this.removed(target)),
          ledgerAfter: JSON.stringify(removed),
          source: sourceChange,
        }),
        true,
      );
      this.boundary?.('profile-intent');
      await this.recover(target);
    } else
      this.write(target, raw, nextProfile, () =>
        publish(this.removalPath(target, true)!, JSON.stringify(removed)),
      );
    this.audit('written', `explicit profile ${args.action}`, target);
    return { status: args.action, id };
  }

  settle(conversation: string, submission: number, retried = false) {
    try {
      const state = this.state();
      const last = state?.last_submission ?? 0;
      const retries = state?.retried_submissions ?? [];
      if (
        state?.status !== 'active' ||
        (retried ? retries.includes(submission) : submission <= last)
      )
        return;
      const turns = Math.min(maxTurns, state.turns + 1);
      const { sessions, seen_conversations } = sessionProgress(
        state,
        conversation,
      );
      const faded = turns >= maxTurns || sessions >= maxSessions;
      this.save({
        ...state,
        turns,
        sessions,
        seen_conversations,
        last_conversation: conversation,
        last_submission: Math.max(last, submission),
        ...(retried ? { retried_submissions: [...retries, submission] } : {}),
        last_updated_at: this.now(),
        status: faded ? 'completed' : 'active',
      });
      if (faded) this.audit('faded', 'turn or session threshold reached');
    } catch {
      this.safeAudit('failed', 'onboarding turn count could not be saved');
    }
  }
}
