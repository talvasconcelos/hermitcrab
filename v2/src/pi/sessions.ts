import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import {
  AssistantEntry,
  ResetEntry,
  UserEntry,
  type ConversationId,
  type Cursor,
  type Harness,
  type Page,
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

export const historyFile = 'history.json';
export const historyBytes = 8 * 1024 * 1024;
const maxEntries = 20_000;
const maxScannedEntries = 100_000;
const maxSessions = 500;
const slug = /^[a-z][a-z0-9_]{0,31}$/;
const piId = (id: string) =>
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

export async function histories(ws: Workspace, harness?: Harness) {
  ws.authorize();
  const raw = boundedBytes(join(ws.identityRoot, historyFile), historyBytes);
  const archived = raw ? decodeHistory(raw, ws.identity) : [];
  const all = new Map(
    archived.map((row) => [row.ref, { ...row, live: false }]),
  );
  if (!harness) return [...all.values()];
  let scanned = 0;
  let projected = archived.reduce(
    (count, row) => count + row.entries.length,
    0,
  );
  let totalBytes = raw?.length ?? 0;
  for await (const row of pages((cursor) =>
    harness.commit((tx) => tx.scanConversations({}, 100, cursor), ctx),
  )) {
    // The owner CLI does not create forks or expose Pi-internal task-owned conversations.
    if (row.owner || row.parent)
      refuse('unsupported Pi conversation ownership');
    const conv = await harness.conversation(row.id, ctx);
    if (!conv) refuse('session disappeared during read');
    const ref = scopeOf(ws) + row.id;
    if (!all.has(ref) && all.size >= maxSessions)
      refuse('session view exceeds size limit');
    projected -= all.get(ref)?.entries.length ?? 0;
    const entries: History['entries'] = [];
    for await (const entry of pages((cursor) =>
      conv.entries({ order: 'ascending' }, 100, cursor, ctx),
    )) {
      if (++scanned > maxScannedEntries)
        refuse('session view exceeds raw entry scan limit');
      const kind = UserEntry.is(entry)
        ? 'user'
        : AssistantEntry.is(entry)
          ? 'assistant'
          : ResetEntry.is(entry)
            ? 'reset'
            : undefined;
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
      if (++projected > maxEntries || totalBytes > historyBytes)
        refuse('session view exceeds size limit');
      entries.push(item);
    }
    all.set(ref, { ref, live: true, entries });
  }
  return [...all.values()];
}

export async function sessionView(
  ws: Workspace,
  harness: Harness | undefined,
  action: 'list' | 'search' | 'show' | 'export',
  arg?: string,
) {
  if (action === 'search' && (!arg?.trim() || arg.length > 256))
    refuse('invalid session search query');
  const rows = await histories(ws, harness);
  if (action === 'list')
    return rows.map(({ ref, live, entries }) => ({
      ref,
      live,
      entries: entries.length,
    }));
  if (action === 'search') {
    const needle = arg!.toLowerCase();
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
