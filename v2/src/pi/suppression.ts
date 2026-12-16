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

// Structural secret checks replace language-specific keyword lists. They match
// credential formats, opaque tokens and assignments, never prose cue words.
const privateKeyFormat = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/u;
const urlCredential = /:\/\/[^\s/@]+:[^\s/@]+@/u;
const providerToken =
  /(?:nsec1[02-9ac-hj-np-z]{16,}|sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]+|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+)/u;
const variableAssignment = /(?<![A-Za-z0-9_])[A-Z][A-Z0-9_]{2,}\s*=\s*\S+/u;
const flagAssignment = /(?:^|\s)--?[A-Za-z0-9][A-Za-z0-9-]*=\S+/u;
const candidateToken =
  /(?<![A-Za-z0-9])[A-Za-z0-9!#$%^&*+_=~.]{6,}(?![A-Za-z0-9])/gu;
const asciiDigit = /[0-9]/u;
const hexDigest = /^[a-f0-9]{16,}$/u;
function tokenIsCredentialLike(token: string) {
  if (hexDigest.test(token) || token.length < 8) return false;
  const classes = [
    /[a-z]/u.test(token),
    /[A-Z]/u.test(token),
    asciiDigit.test(token),
    /[!#$%^&*+_=~]/u.test(token),
  ].filter(Boolean).length;
  return classes >= 3;
}
export function hasStructuredCredential(value: string): boolean {
  const text = value.normalize('NFKC');
  if (
    privateKeyFormat.test(text) ||
    urlCredential.test(text) ||
    providerToken.test(text) ||
    variableAssignment.test(text) ||
    flagAssignment.test(text)
  )
    return true;
  for (const match of text.matchAll(candidateToken))
    if (tokenIsCredentialLike(match[0])) return true;
  return false;
}

type VerifiedSummarySet = {
  summaries: Set<string>;
  compaction: Set<string>;
  sources: Set<string>;
};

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

// Only Pi's own compaction entry can attest to a summary. Recheck its raw
// history against today's ledger, including prior compactions and source refs.
export async function verifiedSummaries(
  filter: ReturnType<MemoryStore['backgroundFilter']>,
  scope: string,
  scan: (cursor?: Cursor) => Promise<Page<EntryRecord, Cursor>>,
): Promise<VerifiedSummarySet> {
  const { allows } = filter;
  const verified: VerifiedSummarySet = {
    summaries: new Set<string>(),
    compaction: new Set<string>(),
    sources: new Set<string>(),
  };
  const compactionIds = new Set<number>();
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
        verified.compaction.clear();
        verified.sources.clear();
        compactionIds.clear();
        first = undefined;
        continue;
      }
      first ??= entry.id;
      if (!allows('', `pi:${scope}${entry.conversationId}:${entry.id}`)) {
        clean = false;
        for (const m of entry.model ?? [])
          verified.sources.add(JSON.stringify(m));
      }
      for (const edit of entry.edits ?? [])
        if (edit.action === 'replace' && compactionIds.has(edit.target))
          for (const m of edit.messages)
            verified.compaction.add(JSON.stringify(m));
      if (
        entry.edits?.length ||
        (clean && includesForgotten(entry.model, allows))
      )
        clean = false;
      if (CompactionEntry.is(entry)) {
        compactionIds.add(entry.id);
        for (const m of entry.model ?? [])
          verified.compaction.add(JSON.stringify(m));
        if (!entry.head || entry.head <= first || entry.head >= entry.id)
          clean = false;
        if (clean)
          for (const m of entry.model ?? [])
            verified.summaries.add(JSON.stringify(m));
      }
    }
    cursor = page.next;
  } while (cursor);
  return verified;
}

export function forgetFromMessage(
  message: Message,
  allows: (text: string) => boolean,
  verified: VerifiedSummarySet,
): Message {
  const hidden = (text: unknown) => includesForgotten(text, allows);
  const id = JSON.stringify(message);
  const omit = (text: string) =>
    (verified.sources.size > 0 && verified.sources.has(id)) ||
    (verified.compaction.has(id) && !verified.summaries.has(id)) ||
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
  verified: VerifiedSummarySet,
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
