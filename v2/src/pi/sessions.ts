import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import {
  AssistantEntry,
  ResetEntry,
  UserEntry,
  defineEntry,
  type EntryRecord,
  type Conversation,
  type ConversationId,
  type Cursor,
  type EntryId,
  type Harness,
  type Page,
  type SubmissionId,
} from '@earendil-works/pi-durable';
import { join } from 'node:path';
import {
  boundedBytes,
  object,
  refuse,
  Refusal,
  uuid,
  type Workspace,
} from '../workspace.js';
import { classifyProviderFailure } from '../providers.js';

// Native input metadata keeps authorization with the file, including after restart.
export const InboundFileEntry = defineEntry<{
  destination: string;
  provider: string;
  modelId: string;
  request?: string;
  quoted?: true;
}>('hermitcrab.inbound-file');
export const QuotedChannelEntry = defineEntry<null>(
  'hermitcrab.quoted-channel-input',
);
export async function inboundFileScope(
  scan: (cursor?: Cursor) => Promise<Page<EntryRecord, Cursor>>,
) {
  let cursor: Cursor | undefined;
  let scanned = 0;
  do {
    const page = await scan(cursor);
    for (const entry of page.items) {
      if (InboundFileEntry.is(entry)) return entry;
      if (++scanned > 100_000)
        refuse('file scope exceeds raw entry scan limit');
    }
    cursor = page.next;
  } while (cursor);
}

export const historyFile = 'history.json';
export const historyBytes = 8 * 1024 * 1024;
const maxEntries = 20_000;
const maxScannedEntries = 100_000;
const maxSessions = 500;
const maxSearchQuery = 256;
const slug = /^[a-z][a-z0-9_]{0,31}$/;
export const piId = (id: string) =>
  /^[1-9][0-9]{0,15}$/.test(id) && Number.isSafeInteger(Number(id));
export const scopeOf = (ws: Workspace) =>
  `${ws.binding.workspace}:${ws.identity}:`;

export function parseRef(ref: string) {
  if (ref.length > 104) refuse('invalid session or entry reference');
  const [origin, identity, conversation, entry, extra] = ref.split(':');
  if (
    !uuid.test(origin) ||
    !slug.test(identity) ||
    !piId(conversation ?? '') ||
    (entry !== undefined && !piId(entry)) ||
    extra !== undefined
  )
    refuse('invalid session or entry reference');
  return {
    origin,
    identity,
    conversation: Number(conversation) as ConversationId,
    entry: entry && Number(entry),
  };
}

export function liveRef(ws: Workspace, ref: string) {
  const parsed = parseRef(ref);
  if (
    parsed.origin !== ws.binding.workspace ||
    parsed.identity !== ws.identity ||
    parsed.entry !== undefined
  )
    refuse('live session not found');
  return parsed.conversation;
}

export type History = {
  ref: string;
  entries: { id: number; kind: 'user' | 'assistant' | 'reset'; text: string }[];
};
const fields = (row: Record<string, unknown>, expected: string[]) =>
  Object.keys(row).length === expected.length &&
  expected.every((key) => Object.hasOwn(row, key));

export function decodeHistory(raw: Buffer, identity: string): History[] {
  let rows: unknown;
  try {
    rows = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  } catch {
    refuse('invalid portable history');
  }
  if (!Array.isArray(rows) || rows.length > maxSessions)
    refuse('invalid portable history');
  const seen = new Set<string>();
  let entries = 0;
  return rows.map((row) => {
    if (
      !object(row) ||
      !fields(row, ['ref', 'entries']) ||
      typeof row.ref !== 'string' ||
      !Array.isArray(row.entries)
    ) {
      refuse('invalid portable history');
    }
    const ref = parseRef(row.ref);
    if (
      ref.identity !== identity ||
      ref.entry !== undefined ||
      seen.has(row.ref)
    )
      refuse('invalid history scope or duplicate session');
    seen.add(row.ref);
    let last = 0;
    const items: History['entries'] = row.entries.map((item) => {
      if (
        ++entries > maxEntries ||
        !object(item) ||
        !fields(item, ['id', 'kind', 'text']) ||
        typeof item.id !== 'number' ||
        !Number.isSafeInteger(item.id) ||
        item.id <= last ||
        typeof item.text !== 'string' ||
        (item.kind !== 'user' &&
          item.kind !== 'assistant' &&
          item.kind !== 'reset') ||
        (item.kind === 'reset' && item.text !== '')
      )
        refuse('invalid portable history entry');
      last = item.id;
      return { id: item.id, kind: item.kind, text: item.text };
    });
    return { ref: row.ref, entries: items };
  });
}

async function* pages<T>(fetch: (cursor?: Cursor) => Promise<Page<T, Cursor>>) {
  let cursor: Cursor | undefined;
  do {
    const page = await fetch(cursor);
    yield* page.items;
    cursor = page.next;
  } while (cursor);
}

export async function latestReset(conversation: Conversation) {
  let scanned = 0;
  for await (const entry of pages((cursor) =>
    conversation.entries({ order: 'descending' }, 100, cursor, ctx),
  )) {
    if (ResetEntry.is(entry)) return entry.id;
    if (++scanned >= maxScannedEntries)
      refuse('session view exceeds raw entry scan limit');
  }
  return 0;
}

export async function histories(
  ws: Workspace,
  harness?: Harness,
  target?: ReturnType<typeof parseRef>,
) {
  ws.authorize();
  if (target && target.identity !== ws.identity) refuse('session not found');
  const live = target?.origin === ws.binding.workspace;
  const raw = live
    ? undefined
    : boundedBytes(join(ws.state, historyFile), historyBytes);
  const archived = raw ? decodeHistory(raw, ws.identity) : [];
  const all = new Map(
    archived
      .filter(
        (row) =>
          !target ||
          row.ref ===
            `${target.origin}:${target.identity}:${target.conversation}`,
      )
      .map((row) => [row.ref, { ...row, live: false }]),
  );
  if (!harness) return [...all.values()];
  let scanned = 0;
  let projected = archived.reduce(
    (count, row) => count + row.entries.length,
    0,
  );
  let totalBytes = 0;
  const countEntry = () => {
    if (++scanned > maxScannedEntries)
      refuse('session view exceeds raw entry scan limit');
  };
  const conversations = async function* () {
    if (target) {
      if (!live) return;
      const conv = await harness.conversation(target.conversation, ctx);
      const row = await conv?.commit(
        (tx) => tx.conversation(target.conversation),
        ctx,
      );
      if (row) yield row;
    } else {
      yield* pages((cursor) =>
        harness.commit((tx) => tx.scanConversations({}, 100, cursor), ctx),
      );
    }
  };
  for await (const row of conversations()) {
    // Exclude task-owned conversations and forks from the owner transcript.
    if (row.owner || row.parent) continue;
    const conv = await harness.conversation(row.id, ctx);
    if (!conv) refuse('session disappeared during read');
    const ref = scopeOf(ws) + row.id;
    if (!all.has(ref) && all.size >= maxSessions)
      refuse('session view exceeds size limit');
    const previousCount = all.get(ref)?.entries.length ?? 0;
    const entries: History['entries'] = [];
    let boundary = false;
    // Keep earlier text and saved-memory evidence readable, but never project
    // the file or later paraphrases into another model's context or an archive.
    // Detect the boundary inline so a file entry committed during the scan is
    // never missed; an explicit earlier entry only needs entries up to it.
    for await (const entry of pages((cursor) =>
      conv.entries(
        {
          order: 'ascending',
          ...(target?.entry !== undefined
            ? { maxEntryId: target.entry as EntryId }
            : {}),
        },
        100,
        cursor,
        ctx,
      ),
    )) {
      countEntry();
      if (InboundFileEntry.is(entry)) {
        boundary = true;
        break;
      }
      if (target?.entry !== undefined && entry.id !== target.entry) continue;
      if (target?.entry !== undefined && entry.id > target.entry) break;
      let kind: 'user' | 'assistant' | 'reset' | undefined;
      if (UserEntry.is(entry) || QuotedChannelEntry.is(entry)) kind = 'user';
      else if (AssistantEntry.is(entry)) kind = 'assistant';
      else if (ResetEntry.is(entry)) kind = 'reset';
      if (!kind) continue;
      const message = entry.model?.[0];
      let text = '';
      if (
        kind !== 'reset' &&
        (message?.role === 'user' || message?.role === 'assistant')
      ) {
        if (typeof message.content === 'string') text = message.content;
        else
          text = message.content
            .filter((c) => c.type === 'text')
            .map((c) => c.text)
            .join('\n');
      }
      if (kind !== 'reset' && !text) continue; // No tool calls, reasoning, usage, provider metadata or non-text blocks.
      const item: History['entries'][number] = { id: entry.id, kind, text };
      totalBytes += Buffer.byteLength(JSON.stringify(item)) + 1;
      if (
        projected - previousCount + entries.length + 1 > maxEntries ||
        totalBytes > historyBytes
      )
        refuse('session view exceeds size limit');
      entries.push(item);
    }
    if (boundary && (target?.entry !== undefined || !entries.length)) continue;
    projected = projected - previousCount + entries.length;
    all.set(ref, { ref, live: true, entries });
  }
  return [...all.values()];
}

export async function sessionView(
  ws: Workspace,
  harness: Harness | undefined,
  action: 'list' | 'search' | 'show' | 'export' | 'failure',
  arg?: string,
) {
  if (
    (action === 'show' || action === 'export' || action === 'failure') &&
    typeof arg !== 'string'
  )
    refuse('invalid session or entry reference');
  if (action === 'failure') {
    ws.authorize();
    // A submission reference uses the same scoped numeric ID format as a session.
    const id = liveRef(ws, arg!) as unknown as SubmissionId;
    const handle = await harness?.submission(id, ctx);
    const submission = await handle?.status(ctx);
    if (
      !submission ||
      submission.type !== 'input' ||
      submission.status !== 'unanswered' ||
      submission.reason !== 'model_error' ||
      submission.entry === undefined
    )
      refuse('no recorded model failure for submission');
    const conv = await harness!.conversation(submission.conversationId, ctx);
    const record = await conv?.commit(
      (tx) => tx.conversation(submission.conversationId),
      ctx,
    );
    if (!conv || !record || record.owner || record.parent)
      refuse('submission not found');
    // Bounded scan, not a transcript copy. Never project error text, arguments,
    // results, detail, or opaque trace carriers, which may contain credentials.
    let model: string | undefined;
    const errorDiagnostics: unknown[] = [];
    let scannedEntries = 0;
    for await (const entry of pages((cursor) =>
      conv.entries(
        { order: 'ascending', minEntryId: submission.entry },
        100,
        cursor,
        ctx,
      ),
    )) {
      if (++scannedEntries > maxScannedEntries)
        refuse('session view exceeds raw entry scan limit');
      if (
        ((UserEntry.is(entry) || QuotedChannelEntry.is(entry)) &&
          entry.id !== submission.entry) ||
        ResetEntry.is(entry)
      )
        break;
      const message = entry.model?.[0];
      if (
        AssistantEntry.is(entry) &&
        message?.role === 'assistant' &&
        message.stopReason === 'error'
      ) {
        const label = `${message.provider}/${message.model}`;
        if (label.length <= 256 && /^[a-zA-Z0-9._:/-]+$/.test(label))
          model = label;
        if (Array.isArray(message.diagnostics))
          errorDiagnostics.push(...message.diagnostics);
      }
    }
    const failure = classifyProviderFailure(errorDiagnostics);
    ws.authorize();
    return {
      submission: scopeOf(ws) + submission.id,
      session: scopeOf(ws) + submission.conversationId,
      // Local requests already supply UUID correlation IDs. Arbitrary request IDs
      // are not safe diagnostic text and are deliberately omitted.
      correlation: uuid.test(submission.requestId ?? '')
        ? submission.requestId
        : undefined,
      outcome: 'unanswered (model_error)',
      failure,
      model,
      message: `Model ${model ?? '(unavailable in the bounded view)'} failed; no answer was completed. Tool effects, if any, remain recorded. Check the model connection and provider sign-in before starting a new turn. ${failure.message}`,
    };
  }
  if (action === 'search' && (!arg?.trim() || arg.length > maxSearchQuery))
    refuse('invalid session search query');
  const target =
    action === 'show' || action === 'export' ? parseRef(arg!) : undefined;
  if (target && target.identity !== ws.identity) refuse('session not found');
  if (action === 'export' && target?.entry !== undefined)
    refuse('session export requires a conversation reference');
  const rows = await histories(ws, harness, target);
  if (action === 'list')
    return rows.map(({ ref, live, entries }) => ({
      ref,
      live,
      entries: entries.length,
    }));
  if (action === 'search') {
    const needle = arg!.trim().replace(/\s+/gu, ' ').toLowerCase();
    return rows.flatMap(({ ref, live, entries }) =>
      entries
        .filter((e) => e.text.toLowerCase().includes(needle))
        .map((e) => ({ ...e, ref: `${ref}:${e.id}`, live })),
    );
  }
  const { identity, origin, conversation, entry } = parseRef(arg!);
  if (identity !== ws.identity) refuse('session not found');
  // Imported history keeps its origin; only live rows must originate in this workspace.
  const row = rows.find(
    (row) =>
      row.ref === `${origin}:${identity}:${conversation}` &&
      (!row.live || origin === ws.binding.workspace),
  );
  if (!row) refuse('session not found');
  if (entry === undefined) return row;
  if (action === 'export')
    refuse('session export requires a conversation reference');
  const match = row.entries.find((e) => e.id === entry);
  if (!match) refuse('entry not found');
  return { ...match, ref: arg, live: row.live };
}

export async function searchTranscript(
  ws: Workspace,
  harness: Harness,
  args: { query?: string; recent?: boolean; max_results?: number },
  before: number,
  allows: (text: string, source: string) => boolean,
) {
  const needle = (args.query ?? '').trim().replace(/\s+/gu, ' ').toLowerCase();
  const limit = args.max_results ?? 3;
  if ((!args.recent && !needle) || (args.query?.length ?? 0) > maxSearchQuery)
    refuse('provide a session search query or recent=true');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10)
    refuse('invalid session search result limit');

  const rows = await histories(ws, harness);
  return rows
    .map(({ ref, live, entries }) => {
      const excerpts: {
        id: number;
        ref: string;
        role: 'user' | 'assistant';
        text: string;
      }[] = [];
      for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i];
        if (live && entry.id >= before) continue;
        if (entry.kind === 'reset') {
          if (args.recent) break;
          continue;
        }
        const display = entry.text.trim().replace(/\s+/gu, ' ');
        const folded = display.toLowerCase();
        const rawMatch = args.recent ? 0 : folded.indexOf(needle);
        let match = rawMatch;
        if (rawMatch > 0) {
          let original = 0;
          let lower = 0;
          for (const char of display) {
            if (lower >= rawMatch) break;
            lower += char.toLowerCase().length;
            original += char.length;
          }
          match = original;
        }
        const source = `${ref}:${entry.id}`;
        if (match < 0 || !allows(entry.text, `pi:${source}`)) continue;
        const start = Math.max(0, match - 80);
        const excerpt = display
          .slice(start, start + (args.recent ? 220 : 400))
          .replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/gu, '');
        excerpts.push({
          id: entry.id,
          ref: source,
          role: entry.kind,
          text: excerpt,
        });
        if (excerpts.length === (args.recent ? 6 : 2)) break;
      }
      return { ref, live, excerpts };
    })
    .filter(({ excerpts }) => excerpts.length)
    .sort(
      (a, b) =>
        Number(b.live) - Number(a.live) || b.excerpts[0].id - a.excerpts[0].id,
    )
    .slice(0, limit)
    .map(({ ref, live, excerpts }) => ({
      ref,
      live,
      excerpts: excerpts.map(({ ref, role, text }) => ({ ref, role, text })),
    }));
}

export async function readTranscriptEntry(
  ws: Workspace,
  harness: Harness,
  ref: string,
  offset: number,
  before: number,
  allows: (text: string, source: string) => boolean,
) {
  const target = parseRef(ref);
  if (target.entry === undefined)
    refuse(
      'provide a transcript entry reference (one entry from session_search or lastEditRef), not a whole-conversation reference',
      'bad_argument',
    );
  if (!Number.isSafeInteger(offset) || offset < 0)
    refuse('offset must be a nonnegative integer', 'bad_argument');
  const view = await sessionView(ws, harness, 'show', ref);
  if (
    !('text' in view) ||
    view.kind === 'reset' ||
    (view.live && view.id >= before) ||
    !allows(view.text, `pi:${ref}`)
  )
    refuse('session entry unavailable', 'not_approved');
  if (
    offset > view.text.length ||
    /^[\udc00-\udfff]/u.test(view.text[offset] ?? '')
  )
    refuse('invalid transcript offset', 'bad_argument');
  const text = view.text
    .slice(offset, offset + 8_000)
    .replace(/[\ud800-\udbff]$/u, '');
  const end = offset + text.length;
  return {
    ref,
    role: view.kind,
    text,
    next_offset: end < view.text.length ? end : null,
  };
}

// Resolve one admitted record source through the owner session resolver. The
// reference comes from visible record provenance, never from tool arguments, and
// every unreadable or out-of-scope source reports unresolved instead of content.
export async function sourceEntry(
  ws: Workspace,
  harness: Harness | undefined,
  source: string,
) {
  const unresolved = (reason: string) => ({
    status: 'unresolved' as const,
    reason,
  });
  if (!source.startsWith('pi:')) return unresolved('unsupported source');
  try {
    const parsed = parseRef(source.slice(3));
    if (parsed.identity !== ws.identity || parsed.entry === undefined)
      return unresolved('foreign source');
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return unresolved('malformed source');
  }
  try {
    const view = await sessionView(ws, harness, 'show', source.slice(3));
    if (!('text' in view) || view.kind !== 'user')
      return unresolved('source unavailable');
    return {
      status: 'resolved' as const,
      ref: source.slice(3),
      live: view.live,
      entry: view.text,
    };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return unresolved('source unavailable');
  }
}
