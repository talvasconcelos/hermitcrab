import { fingerprint, key, type Claim } from '../records.js';
import { refuse, sha } from '../workspace.js';

const sentences = new Intl.Segmenter('und', { granularity: 'sentence' });

const numberWords: Record<string, string> = {
  zero: '0',
  one: '1',
  two: '2',
  three: '3',
  four: '4',
  five: '5',
  six: '6',
  seven: '7',
  eight: '8',
  nine: '9',
  ten: '10',
  eleven: '11',
  twelve: '12',
  thirteen: '13',
  fourteen: '14',
  fifteen: '15',
  sixteen: '16',
  seventeen: '17',
  eighteen: '18',
  nineteen: '19',
  twenty: '20',
  thirty: '30',
  forty: '40',
  fifty: '50',
  sixty: '60',
  seventy: '70',
  eighty: '80',
  ninety: '90',
  um: '1',
  uma: '1',
  dois: '2',
  duas: '2',
  tres: '3',
  quatro: '4',
  cinco: '5',
  seis: '6',
  sete: '7',
  oito: '8',
  nove: '9',
  dez: '10',
  onze: '11',
  doze: '12',
  treze: '13',
  catorze: '14',
  quatorze: '14',
  quinze: '15',
  dezasseis: '16',
  dezesseis: '16',
  dezassete: '17',
  dezessete: '17',
  dezoito: '18',
  dezanove: '19',
  dezenove: '19',
  vinte: '20',
  trinta: '30',
  quarenta: '40',
  cinquenta: '50',
  sessenta: '60',
  setenta: '70',
  oitenta: '80',
  noventa: '90',
};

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
  const folded = fold(value).replace(/['’]/gu, '');
  return numberWords[folded] ?? folded;
}

// Deterministic recall normalization: fold case and accents, join the
// common work-out phrase, singularize its inflections and map the everyday
// exercise paraphrase. Ranking still uses the same lexical scores.
export function normalizeRecallText(text: string) {
  return fold(text)
    .replace(/\bwork(?:s|ed|ing)?[\s-]+out\b/gu, 'workout')
    .replace(/\bworkouts\b/gu, 'workout')
    .replace(/\bexercis(?:e|es|ed|ing)\b/gu, 'workout');
}

export function terms(text: string) {
  const raw = fold(text)
    .replace(/['’]/gu, '')
    .match(/[\p{L}\p{N}]+/gu);
  return (raw ?? []).map((word) => numberWords[word] ?? word);
}

export function expandRecallTerms(values: readonly string[]) {
  return [...new Set(values.map(canonicalTerm))];
}

export function splitSentences(text: string) {
  const clean = text.replace(/\s+/gu, ' ').trim();
  if (!clean) return [];
  return [...sentences.segment(clean)]
    .map(({ segment }) => segment.trim())
    .filter(Boolean);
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
) {
  if (!needle.length) return -1;
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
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
  const regex = /[\p{L}\p{M}\p{N}]+/gu;
  const tokens: { term: string; start: number; end: number }[] = [];
  for (const match of body.matchAll(regex))
    tokens.push({
      term: canonicalTerm(match[0]),
      start: match.index!,
      end: match.index! + match[0].length,
    });
  const covered = new Array<boolean>(tokens.length).fill(false);
  for (const claim of claims) {
    const needle = terms(claim.text);
    if (!needle.length) continue;
    const haystack = tokens.map((token) => token.term);
    let from = 0;
    while (from <= haystack.length - needle.length) {
      const at = containsTokens(haystack.slice(from), needle);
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

function equivalenceKey(text: string) {
  // Move only an explicit recurring time phrase. Sorting words can reverse
  // roles or conditions, so preserve the entire clause in its original order.
  return canonicalClaim(text).replace(
    /^Every (morning|afternoon|evening|night|day|week|month|year),? (I [^,;:.!?]+)(\.?)$/u,
    '$2 every $1$3',
  );
}

export function dedupeClaimsDetailed(claims: readonly Claim[]) {
  const seen = new Map<string, Claim>();
  const byOriginalId = new Map<string, Claim>();
  for (const claim of claims) {
    const id = equivalenceKey(claim.text);
    const prior = seen.get(id);
    if (prior) {
      prior.sources = [...new Set([...prior.sources, ...claim.sources])];
      if (
        !prior.text.includes(claim.text) &&
        claim.text.length > prior.text.length
      )
        prior.text = claim.text;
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

const stopWords = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'but',
  'by',
  'do',
  'for',
  'from',
  'i',
  'im',
  'in',
  'is',
  'it',
  'my',
  'of',
  'on',
  'or',
  'the',
  'this',
  'that',
  'to',
  'we',
  'what',
  'with',
  'you',
  'your',
  'where',
  'when',
  'how',
  'who',
  'whom',
  'which',
  'why',
  'whose',
  'do',
  'does',
  'did',
  'am',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'have',
  'has',
  'had',
  'can',
  'could',
  'should',
  'would',
  'will',
  'shall',
  'may',
  'might',
  'must',
  'me',
  'him',
  'her',
  'them',
  'they',
  'he',
  'she',
  'its',
  'his',
  'prefer',
  'prefers',
  'prefiro',
  'prefere',
  'preferir',
  'like',
  'likes',
  'gosto',
  'gosta',
  'love',
  'hate',
  'o',
  'a',
  'os',
  'as',
  'e',
  'em',
  'no',
  'na',
  'nos',
  'nas',
  'de',
  'do',
  'da',
  'dos',
  'das',
  'que',
  'um',
  'uma',
  'com',
  'sem',
  'para',
  'por',
  'meu',
  'minha',
  'eu',
  'nao',
  'não',
]);

export function informativeTerms(text: string) {
  return [
    ...new Set(
      terms(text).filter((term) => !stopWords.has(term) && term.length > 0),
    ),
  ];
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
    if (fingerprint(doc.record.body) === inputFingerprint) {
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

const otherSubject =
  /^(?:(?:my|a|the|meu|minha|o|a)\s+(?:friend|wife|husband|partner|girlfriend|boyfriend|mother|mom|mum|father|dad|sister|brother|son|daughter|child|kid|colleague|coworker|boss|manager|neighbor|neighbour|flatmate|roommate|amig[oa]|esposa|marido|namorad[oa]|m[ãa]e|pai|irm[ãa]o|irm[ãa]|filh[oa]|colega|chefe|vizinh[oa])\b|(?:he|she|they|ele|ela|eles|elas)\s+(?:is|are|was|were|has|have|had|likes?|loves?|prefers?|drinks?|eats?|lives?|works?|goes?|does|did|n[ãa]o|[ée]|est[áa]|tem|gosta|prefere|bebe|come|mora|trabalha)\b)/iu;
const firstSubject =
  /(?:^|[\s(\[{])(?:i|i['’]m|i['’]d|i['’]ve|i['’]ll|my|me|mine|myself|we|our|eu|meu|minha|meus|minhas|mim|comigo|n[óo]s|nosso|nossa)(?=$|[\s,.;:!?\)\]])/iu;
const historical =
  /\b(?:yesterday|last night|last week|last month|last year|earlier today|once|when i was|used to|in (?:19|20)\d\d|ontem|semana passada|m[êe]s passado|ano passado|quando eu era|costumava|uma vez)\b/iu;
const pastVerb =
  /\b(?:lived|had|ate|drank|went|visited|stayed|worked|was|were|morava|vivi|morei|comi|bebi|fui|visitei|fiquei|trabalhava)\b/iu;
const negative =
  /\b(?:not|no|never|dont|doesnt|didnt|isnt|without|none|nunca|nao|não|sem|nem)\b/iu;

function residence(text: string) {
  const match =
    /\b(?:(?:i|we)\s+(?:live|reside|stay|am living|moved to|move to|relocated to)|(?:eu\s+)?(?:moro|vivo|estou morando|me mudei para))\s+(?:(?:in|to|at|em|no|na|para)\s+)?([a-zà-ÿ'-]+)/iu.exec(
      text,
    );
  return match ? canonicalTerm(match[1]) : undefined;
}

const qualifierPattern =
  /\b(?:at|in|on|after|before|with|without|only|every|when|weekends?|weekdays?|de|no|na|em|depois|antes|com|sem|s[óo]|somente|aos|nas|todos os dias|fins? de semana)\b[^,.;!?]*/giu;

function qualifiers(text: string) {
  return (text.match(qualifierPattern) ?? [])
    .map((phrase) => terms(phrase).join(' '))
    .filter(Boolean)
    .sort();
}

function predicateOf(text: string) {
  const slot =
    /\b(i|we|eu)\s+(?:(?:do not|don['’]?t|dont|never|no longer|nunca|nao|não)\s+)?(prefer|prefiro|like|gosto|love|adoro|hate|odeio|detesto|drink|bebo|eat|como|take|tomo|have|tenho|add|adiciono|switch|troco|buy|compro|use|uso|live|moro|reside|vivo|work|trabalho)\b/iu.exec(
      text,
    );
  if (slot) {
    const verb = canonicalTerm(slot[2]);
    const rest = text.slice(slot.index + slot[0].length).trim();
    const cut = rest.search(
      /[,.;!?]|\b(?:at|in|on|after|before|with|without|only|every|when|weekends?|weekdays?|de|no|na|em|depois|antes|com|sem|s[óo]|somente|aos|nas)\b/iu,
    );
    const object = terms(cut < 0 ? rest : rest.slice(0, cut)).join(' ');
    return { predicate: verb, object };
  }
  const copula = /\b(?:i am|i['’]m|im|eu sou|eu estou)\b\s+(.+)$/iu.exec(text);
  if (copula) {
    const rest = copula[1].trim();
    const cut = rest.search(
      /[,.;!?]|\b(?:at|in|on|after|before|with|without|only|every|de|no|na|em|com|sem|s[óo])\b/iu,
    );
    return {
      predicate: 'be',
      object: terms(cut < 0 ? rest : rest.slice(0, cut)).join(' '),
    };
  }
  return { predicate: undefined, object: '' };
}

export function analyzeClaim(raw: string) {
  const text = raw.trim();
  const folded = fold(text);
  const foldedNoApostrophe = folded.replace(/['’]/gu, '');
  const subject = otherSubject.test(text)
    ? 'other'
    : firstSubject.test(text)
      ? 'first'
      : 'unknown';
  const tense =
    historical.test(text) ||
    (pastVerb.test(text) &&
      !/\b(?:now|today|still|currently|agora|atualmente)\b/iu.test(text))
      ? 'historical'
      : 'present';
  const residenceValue = residence(text);
  const predicate = residenceValue ? 'live' : predicateOf(text).predicate;
  const object = residenceValue ?? predicateOf(text).object;
  return {
    text,
    folded,
    subject,
    tense,
    polarity: negative.test(foldedNoApostrophe) ? 'negative' : 'positive',
    predicate,
    object,
    qualifiers: qualifiers(text),
    tokens: terms(text),
  };
}

export function claimRelation(a: string, b: string): ClaimRelation {
  const left = analyzeClaim(a);
  const right = analyzeClaim(b);
  if (equivalenceKey(a) === equivalenceKey(b)) return 'equivalent';
  if (left.subject === 'other' || right.subject === 'other')
    return 'different-subject';
  if (left.tense === 'historical' || right.tense === 'historical')
    return 'historical';
  const leftSorted = [...left.tokens].sort().join(' ');
  const rightSorted = [...right.tokens].sort().join(' ');
  if (leftSorted && leftSorted === rightSorted) return 'ambiguous';
  if (
    left.predicate &&
    left.predicate === right.predicate &&
    left.object &&
    left.object === right.object &&
    left.qualifiers.join('|') === right.qualifiers.join('|') &&
    left.polarity === right.polarity
  )
    return 'ambiguous';
  if (
    left.predicate &&
    left.predicate === right.predicate &&
    (left.object !== right.object || left.polarity !== right.polarity)
  ) {
    if (left.polarity !== right.polarity) return 'contradiction';
    if (
      left.predicate !== 'live' &&
      left.qualifiers.length &&
      right.qualifiers.length &&
      left.qualifiers.join('|') !== right.qualifiers.join('|')
    )
      return 'compatible';
    return 'contradiction';
  }
  if (
    left.predicate &&
    right.predicate &&
    left.object &&
    right.object &&
    (left.object === right.object || left.predicate === right.predicate)
  )
    return 'ambiguous';
  const leftSet = new Set(left.tokens);
  const rightSet = new Set(right.tokens);
  const shared = [...leftSet].filter((token) => rightSet.has(token)).length;
  const union = new Set([...leftSet, ...rightSet]).size;
  if (shared && shared / union >= 0.6) return 'ambiguous';
  return 'unrelated';
}
