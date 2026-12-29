import { fingerprint, key, type Claim } from '../records.js';
import { refuse, sha } from '../workspace.js';

const sentences = new Intl.Segmenter('und', { granularity: 'sentence' });
const words = new Intl.Segmenter('und', { granularity: 'word' });

export function fold(text: string) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

export function canonicalTerm(value: string) {
  return fold(value)
    .replace(/['’]/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

function wordTokens(text: string) {
  const out: { term: string; start: number; end: number }[] = [];
  for (const part of words.segment(text)) {
    if (!part.isWordLike) continue;
    const term = canonicalTerm(part.segment);
    if (term)
      out.push({
        term,
        start: part.index,
        end: part.index + part.segment.length,
      });
  }
  return out;
}

export function terms(text: string) {
  return wordTokens(text).map(({ term }) => term);
}

export function expandRecallTerms(values: readonly string[]) {
  return [...new Set(values.map(canonicalTerm).filter(Boolean))];
}

export function splitSentences(text: string) {
  const clean = text.replace(/\s+/gu, ' ').trim();
  if (!clean) return [];
  return [...sentences.segment(clean)]
    .map(({ segment }) => segment.trim())
    .filter(Boolean);
}

// Exact sentence offsets in the original text, with edge whitespace excluded.
export function sentenceSpans(text: string) {
  const spans: { start: number; end: number; text: string }[] = [];
  for (const { index, segment } of sentences.segment(text)) {
    const text = segment.trim();
    if (!text) continue;
    const start = index + segment.indexOf(text);
    spans.push({ start, end: start + text.length, text });
  }
  return spans;
}

// One edited sentence must be a complete unit. Join a short title-case
// abbreviation before a final full stop (for example a two-letter title) with
// the next segment so an abbreviation does not turn one sentence into two
// units. This uses only Unicode letters and case, never a word list. A
// single-letter token before a full stop is treated as an ambiguous boundary,
// not as a safe sentence end.
export function sentenceUnits(text: string) {
  const units: { start: number; end: number; text: string }[] = [];
  for (const span of sentenceSpans(text)) {
    const previous = units.at(-1);
    if (previous && /(?:^|[^\p{L}])\p{Lu}\p{Ll}\.$/u.test(previous.text)) {
      previous.end = span.end;
      previous.text = text.slice(previous.start, previous.end).trim();
      continue;
    }
    units.push({ ...span });
  }
  return units;
}

// Editing candidates keep raw boundaries and also expose a structural split
// inside one raw segment when terminal punctuation is followed by a letter
// (for example a lowercase sentence after a full stop). Title-case and
// single-letter abbreviations stay joined so a sentence containing them remains
// one editable unit.
export function sentenceEditUnits(text: string) {
  const out: { start: number; end: number; text: string }[] = [];
  for (const unit of sentenceUnits(text)) {
    out.push({ ...unit });
    const segment = text.slice(unit.start, unit.end);
    const cuts: number[] = [];
    for (const match of segment.matchAll(/[.!?]+(?=\s+\p{L})/gu)) {
      if (match[0].length === 1) {
        const before = segment[match.index - 1] ?? '';
        const prior = segment[match.index - 2] ?? '';
        if (/\p{L}/u.test(before) && !/\p{L}/u.test(prior)) continue;
        if (/\p{Lu}/u.test(prior) && /\p{Ll}/u.test(before)) continue;
      }
      cuts.push(match.index + match[0].length);
    }
    let from = 0;
    for (const cut of cuts) {
      const raw = segment.slice(from, cut);
      const trimmed = raw.trim();
      if (trimmed) {
        const offset = unit.start + from + raw.indexOf(trimmed);
        out.push({
          start: offset,
          end: offset + trimmed.length,
          text: trimmed,
        });
      }
      from = cut;
    }
    if (cuts.length) {
      const raw = segment.slice(from);
      const trimmed = raw.trim();
      if (trimmed) {
        const offset = unit.start + from + raw.indexOf(trimmed);
        out.push({
          start: offset,
          end: offset + trimmed.length,
          text: trimmed,
        });
      }
    }
  }
  return out.filter(
    (unit, index, list) =>
      list.findIndex(
        (row) =>
          row.start === unit.start &&
          row.end === unit.end &&
          row.text === unit.text,
      ) === index,
  );
}

export function canonicalClaim(text: string) {
  // Retrieval tokens discard signs, accents and punctuation. Evidence must not.
  return text.normalize('NFC').trim().replace(/\s+/gu, ' ');
}

export function sameClaimText(a: string, b: string) {
  return canonicalClaim(a) === canonicalClaim(b);
}

export function claimIdOf(
  record: string,
  revision: string,
  index: number,
  text: string,
) {
  return sha(
    JSON.stringify(['claim-v1', record, revision, index, canonicalClaim(text)]),
  ).slice(0, 16);
}

// Whether the claim's word sequence appears verbatim inside the note body.
export function containsTokens(
  haystack: readonly string[],
  needle: readonly string[],
  from = 0,
) {
  if (!needle.length) return -1;
  outer: for (
    let i = Math.max(0, from);
    i + needle.length <= haystack.length;
    i++
  ) {
    for (let j = 0; j < needle.length; j++)
      if (haystack[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

// Allow whitespace edits and the sentence endings added by composeClaimsBody.
// Never let a change such as -18 to 18 pass as unchanged evidence.
export function claimsMatchBody(
  body: string,
  claims: readonly Pick<Claim, 'text'>[],
) {
  return (
    sameClaimText(body, composeClaimsBody(claims)) ||
    sameClaimText(body, claims.map((claim) => claim.text).join(' '))
  );
}

// Return the original text left after removing the spans of the supplied claims.
export function residualText(
  body: string,
  claims: readonly Pick<Claim, 'text'>[],
) {
  const tokens = wordTokens(body);
  // The token list never changes across claims; searching it by offset keeps
  // this linear instead of re-slicing (and rebuilding) per occurrence.
  const haystack = tokens.map((token) => token.term);
  const covered = new Array<boolean>(tokens.length).fill(false);
  for (const claim of claims) {
    const needle = terms(claim.text);
    if (!needle.length) continue;
    let from = 0;
    while (from <= haystack.length - needle.length) {
      const at = containsTokens(haystack, needle, from);
      if (at < 0) break;
      const start = from + at;
      for (let i = start; i < start + needle.length; i++) covered[i] = true;
      from = start + needle.length;
    }
  }
  const parts: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    if (covered[i]) {
      i++;
      continue;
    }
    const start = i;
    while (i < tokens.length && !covered[i]) i++;
    parts.push(body.slice(tokens[start].start, tokens[i - 1].end).trim());
  }
  return parts.filter(Boolean).join(' ');
}

export function composeClaimsBody(claims: readonly Pick<Claim, 'text'>[]) {
  return claims
    .map(({ text }) => text.trim())
    .filter(Boolean)
    .map((text) => (/[.!?。！？]$/u.test(text) ? text : `${text}.`))
    .join(' ');
}

export function dedupeClaimsDetailed(claims: readonly Claim[]) {
  const seen = new Map<string, Claim>();
  const byOriginalId = new Map<string, Claim>();
  for (const claim of claims) {
    const id = canonicalClaim(claim.text);
    const prior = seen.get(id);
    if (prior) {
      prior.sources = [...new Set([...prior.sources, ...claim.sources])];
      byOriginalId.set(claim.id, prior);
    } else {
      const copy = { ...claim, sources: [...claim.sources] };
      seen.set(id, copy);
      byOriginalId.set(claim.id, copy);
    }
  }
  return { combined: [...seen.values()], byOriginalId };
}

export function dedupeClaims(claims: readonly Claim[]): Claim[] {
  return dedupeClaimsDetailed(claims).combined;
}

export function informativeTerms(text: string) {
  return [...new Set(terms(text))];
}

export interface RelatedRecord {
  id: string;
  category: string;
  title: string;
  body: string;
  revision: string;
  links?: readonly string[];
}

export interface RelatedInput {
  id?: string;
  title: string;
  body: string;
  links?: readonly string[];
}

export interface RelatedCandidate {
  id: string;
  category: string;
  title: string;
  revision: string;
  score: number;
  exact: boolean;
  matched: string[];
  reasons: string[];
}

// Local lexical candidate selection. Similarity is advisory and never authorizes
// a merge; the caller still validates every participant and cited claim.
export function rankRelated(
  input: RelatedInput,
  records: readonly RelatedRecord[],
  options: { limit?: number } = {},
) {
  const limit = options.limit ?? 8;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20)
    refuse('invalid related candidate limit');
  const query = informativeTerms(`${input.title} ${input.body}`);
  const documents = records.map((record) => {
    const title = terms(record.title);
    const body = terms(record.body);
    return {
      record,
      title,
      body,
      titleSet: new Set(title),
      bodySet: new Set(body),
      length: title.length + body.length,
    };
  });
  const total = documents.length + 1;
  const df = new Map<string, number>();
  for (const term of query) {
    df.set(
      term,
      documents.filter((doc) => doc.titleSet.has(term) || doc.bodySet.has(term))
        .length,
    );
  }
  const idf = (term: string) => {
    const n = df.get(term) ?? 0;
    return Math.log(1 + (total - n + 0.5) / (n + 0.5));
  };
  const average =
    documents.reduce((sum, doc) => sum + doc.length, 0) /
    Math.max(1, documents.length);
  const inputFingerprint = fingerprint(input.body);
  const inputTitle = key(input.title);
  const inputLinks = new Set(input.links ?? []);
  const candidates: RelatedCandidate[] = [];
  for (const doc of documents) {
    if (doc.record.id === input.id) continue;
    const reasons: string[] = [];
    let score = 0;
    let exact = false;
    if (
      inputFingerprint &&
      key(input.body) &&
      fingerprint(doc.record.body) === inputFingerprint
    ) {
      score += 1000;
      exact = true;
      reasons.push('fingerprint');
    }
    if (key(doc.record.title) === inputTitle && inputTitle) {
      score += 25;
      reasons.push('title');
    }
    if (
      input.id &&
      ((doc.record.links ?? []).includes(input.id) ||
        inputLinks.has(doc.record.id))
    ) {
      score += 8;
      reasons.push('link');
    }
    const matched: string[] = [];
    let lexical = 0;
    for (const term of query) {
      const titleTf = doc.titleSet.has(term) ? 1 : 0;
      const bodyTf = doc.bodySet.has(term) ? 1 : 0;
      if (!titleTf && !bodyTf) continue;
      matched.push(term);
      const weight = idf(term);
      const bm25 = (tf: number, length: number, boost: number) =>
        boost *
        weight *
        ((tf * 2.2) /
          (tf + 1.2 * (1 - 0.75 + 0.75 * (length / Math.max(1, average)))));
      if (titleTf) lexical += bm25(1, doc.title.length, 2.2);
      if (bodyTf) lexical += bm25(1, doc.body.length, 1);
    }
    if (matched.length) {
      score += lexical;
      if (score > 0 && !reasons.includes('lexical'))
        reasons.push(`lexical:${matched.slice(0, 4).join(',')}`);
    }
    if (score <= 0 || (!exact && !matched.length && !reasons.includes('link')))
      continue;
    candidates.push({
      id: doc.record.id,
      category: doc.record.category,
      title: doc.record.title,
      revision: doc.record.revision,
      score: Number(score.toFixed(4)),
      exact,
      matched,
      reasons,
    });
  }
  candidates.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return {
    candidates: candidates.slice(0, limit),
    considered: records.length,
    informativeTerms: query,
  };
}

export type ClaimRelation =
  | 'equivalent'
  | 'contradiction'
  | 'different-subject'
  | 'historical'
  | 'ambiguous'
  | 'compatible'
  | 'unrelated';
