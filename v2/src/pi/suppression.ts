import { refuse } from '../workspace.js';
import type { MemoryStore } from '../memory/store.js';
import type { Message } from '@earendil-works/pi-ai';

import {
  CompactionEntry,
  ResetEntry,
  type Cursor,
  type EntryRecord,
  type Page,
} from '@earendil-works/pi-durable';

const withheld = '[A saved detail was removed.]';
const compactionPrefix =
  'The conversation history before this point was compacted into the following summary:';
const verifiedCache = new Map<
  string,
  { summaries: Set<string>; sources: Set<string> }
>();

function compactionSummaryMessages(messages: readonly Message[]) {
  return messages.filter(
    (m) =>
      m.role === 'user' &&
      (typeof m.content === 'string'
        ? m.content.startsWith(compactionPrefix)
        : m.content.some(
            (p) => p.type === 'text' && p.text.startsWith(compactionPrefix),
          )),
  );
}

export function includesForgotten(
  value: unknown,
  allows: (text: string) => boolean,
  depth = 0,
): boolean {
  if (depth > 32) return true;
  if (typeof value === 'string') {
    if (!allows(value)) return true;
    if (/^\s*[{[]/u.test(value)) {
      let decoded: unknown;
      try {
        decoded = JSON.parse(value);
      } catch {
        return false;
      }
      return includesForgotten(decoded, allows, depth + 1);
    }
    return false;
  }
  return (
    value !== null &&
    typeof value === 'object' &&
    Object.values(value).some((item) =>
      includesForgotten(item, allows, depth + 1),
    )
  );
}

// Only Pi's own marker can attest to a summary. Recheck its raw history
// against today's ledger, including prior compactions and source references.
export async function verifiedSummaries(
  messages: readonly Message[],
  filter: ReturnType<MemoryStore['backgroundFilter']>,
  scope: string,
  scan: (cursor?: Cursor) => Promise<Page<EntryRecord, Cursor>>,
) {
  const { allows } = filter;
  const summaries = compactionSummaryMessages(messages);
  if (!filter.hasSources && !summaries.length)
    return { summaries: new Set<string>(), sources: new Set<string>() };
  const cacheKey = `${scope}\0${filter.revision}`;
  const cached = verifiedCache.get(cacheKey);
  if (
    cached &&
    summaries.every((message) => cached.summaries.has(JSON.stringify(message)))
  )
    return cached;
  const verified = { summaries: new Set<string>(), sources: new Set<string>() };
  let cursor: Cursor | undefined;
  let clean = true;
  let scanned = 0;
  let first: number | undefined;
  do {
    const page = await scan(cursor);
    for (const entry of page.items) {
      if (++scanned > 100000) refuse('suppression history exceeds scan limit');
      if (ResetEntry.is(entry)) {
        clean = true;
        verified.summaries.clear();
        verified.sources.clear();
        first = undefined;
        continue;
      }
      first ??= entry.id;
      if (!allows('', `pi:${scope}${entry.conversationId}:${entry.id}`)) {
        clean = false;
        for (const m of entry.model ?? [])
          verified.sources.add(JSON.stringify(m));
      }
      if (
        entry.edits?.length ||
        (clean && includesForgotten(entry.model, allows))
      )
        clean = false;
      if (CompactionEntry.is(entry)) {
        if (!entry.head || entry.head <= first || entry.head >= entry.id)
          clean = false;
        if (clean)
          for (const m of entry.model ?? [])
            verified.summaries.add(JSON.stringify(m));
      }
    }
    cursor = page.next;
  } while (cursor);
  verifiedCache.set(cacheKey, verified);
  if (verifiedCache.size > 8) {
    const oldest = verifiedCache.keys().next().value;
    if (oldest !== undefined) verifiedCache.delete(oldest);
  }
  return verified;
}

export function forgetFromMessage(
  message: Message,
  allows: (text: string) => boolean,
  verified?: Awaited<ReturnType<typeof verifiedSummaries>>,
): Message {
  const hidden = (text: unknown) => includesForgotten(text, allows);
  const omit = (text: string) =>
    (verified?.sources.size && verified.sources.has(JSON.stringify(message))) ||
    (text.startsWith(compactionPrefix) &&
      !verified?.summaries.has(JSON.stringify(message))) ||
    hidden(text);
  if (message.role === 'system') {
    let sections = message.sections;
    for (const [name, text] of Object.entries(sections ?? {})) {
      if (!text || !hidden(text)) continue;
      const clean = text
        .split('\n')
        .filter((line) => !hidden(line))
        .join('\n');
      sections = { ...sections, [name]: hidden(clean) ? null : clean };
    }
    const content = hidden(message.content) ? '' : message.content;
    return sections === message.sections && content === message.content
      ? message
      : { ...message, content, sections };
  }
  if (message.role === 'user') {
    if (typeof message.content === 'string')
      return omit(message.content)
        ? { ...message, content: withheld }
        : message;
    if (message.content.some((part) => part.type === 'text' && omit(part.text)))
      return { ...message, content: withheld };
    return message;
  }
  if (message.role === 'toolResult') {
    if (
      message.content.some((part) => part.type === 'text' && hidden(part.text))
    )
      return { ...message, content: [{ type: 'text', text: withheld }] };
    return message;
  }
  if (!message.content.some((part) => hidden(part))) return message;
  return {
    ...message,
    content: message.content.flatMap((part): typeof message.content => {
      if (!hidden(part)) return [part];
      if (part.type === 'thinking') return [];
      if (part.type === 'toolCall') return [{ ...part, arguments: {} }];
      return [{ type: 'text', text: withheld }];
    }),
  };
}

// A reply can paraphrase a removed detail from the same user/tool exchange.
// Mask that exchange as a unit and retain its message roles and tool call IDs.
export function forgetFromMessages(
  messages: readonly Message[],
  allows: (text: string) => boolean,
  verified?: Awaited<ReturnType<typeof verifiedSummaries>>,
) {
  const output = messages.map((message) =>
    forgetFromMessage(message, allows, verified),
  );
  let start = 0;
  let hidden = false;
  const finish = (end: number) => {
    if (!hidden) return;
    for (let i = start; i < end; i++) {
      const row = output[i];
      if (row.role === 'system') continue;
      if (row.role === 'user') output[i] = { ...row, content: withheld };
      else if (row.role === 'toolResult')
        output[i] = { ...row, content: [{ type: 'text', text: withheld }] };
      else
        output[i] = {
          ...row,
          content: [
            { type: 'text', text: withheld },
            ...row.content.flatMap((part) =>
              part.type === 'toolCall' ? [{ ...part, arguments: {} }] : [],
            ),
          ],
        };
    }
  };
  for (const [i, message] of messages.entries()) {
    if (message.role === 'user') {
      finish(i);
      start = i;
      hidden = false;
    }
    hidden ||= message.role !== 'system' && message !== output[i];
  }
  finish(output.length);
  return output;
}
