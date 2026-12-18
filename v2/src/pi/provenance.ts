// Markdown quote and fence boundaries represent supplied material, not authority.
export function directUserText(message: string) {
  let fence: string | undefined;
  const kept: string[] = [];
  for (const line of message.split(/\r?\n/u)) {
    const text = line.trimStart();
    const marker = /^(`{3,}|~{3,})/u.exec(text)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && !text.slice(marker.length).trim())
        fence = undefined;
      continue;
    }
    if (
      marker &&
      !(marker.startsWith('`') && text.slice(marker.length).includes('`'))
    ) {
      fence = marker;
      continue;
    }
    if (!text.startsWith('>')) kept.push(line);
  }
  return kept.join('\n');
}

function oneQuotedSpan(text: string) {
  const trimmed = text.replace(/[.,!?;:]+$/u, '').trim();
  if (trimmed.length < 2) return false;
  const pairs: [string, string][] = [
    ['"', '"'],
    ["'", "'"],
    ['`', '`'],
    ['“', '”'],
    ['‘', '’'],
    ['«', '»'],
    ['「', '」'],
    ['『', '』'],
  ];
  return pairs.some(([open, close]) => {
    if (!trimmed.startsWith(open) || !trimmed.endsWith(close)) return false;
    const inner = trimmed.slice(open.length, -close.length);
    return Boolean(inner) && !inner.includes(open) && !inner.includes(close);
  });
}

// This checks provenance and quotation structure, not the language or intent.
export function userRequest(message: string, request: unknown) {
  const direct = directUserText(message).trim();
  return direct && !oneQuotedSpan(direct) && request === direct
    ? direct
    : undefined;
}

const searchWords = new Intl.Segmenter('und', { granularity: 'word' });
export function searchTerms(text: string) {
  return [...searchWords.segment(text.normalize('NFKC').toLowerCase())]
    .filter(({ isWordLike }) => isWordLike)
    .map(({ segment }) => segment);
}

const sentences = new Intl.Segmenter('und', { granularity: 'sentence' });

export function sourceSentences(source: string) {
  const direct = directUserText(source).trim();
  if (!userRequest(source, direct)) return [];
  return [...sentences.segment(direct)]
    .map(({ segment }) => segment.trim())
    .filter(Boolean);
}

// Resolve a model's near-copy to the one complete sentence it identifies, so a
// transcription slip cannot change what is stored. The host stores the original.
export function resolvedSentence(source: string, claim: string) {
  const direct = directUserText(source).trim();
  if (!userRequest(source, direct)) return undefined;
  const normalize = (value: string) =>
    value.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();
  const wanted = normalize(claim);
  if (!wanted) return undefined;
  const matches = [
    ...new Set(
      [...sentences.segment(direct)]
        .map(({ segment }) => segment.trim())
        .filter((text) => {
          const normalized = normalize(text);
          const words = [...searchWords.segment(wanted)].filter(
            ({ isWordLike }) => isWordLike,
          );
          return (
            normalized === wanted ||
            (normalized.includes(wanted) &&
              words.length >= 2 &&
              wanted.length >= normalized.length / 2)
          );
        }),
    ),
  ];
  return matches.length === 1 ? matches[0] : undefined;
}

// Match complete original sentences, including scripts without spaces after punctuation.
export function sourceSentence(source: string, evidence: string) {
  const direct = directUserText(source).trim();
  const text = evidence.trim();
  return (
    Boolean(text) &&
    Boolean(userRequest(source, direct)) &&
    [...sentences.segment(direct)].some(
      ({ segment }) => segment.trim() === text,
    )
  );
}
