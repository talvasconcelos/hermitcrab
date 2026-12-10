// Markdown quote and fence boundaries represent supplied material, not authority.
export function directUserText(message: string) {
  let fence: string | undefined;
  return message
    .split(/\r?\n/u)
    .filter((line) => {
      const text = line.trimStart();
      const marker = /^(`{3,}|~{3,})/u.exec(text)?.[1];
      if (fence) {
        if (marker?.startsWith(fence) && !text.slice(marker.length).trim())
          fence = undefined;
        return false;
      }
      if (marker) fence = marker;
      return !marker && !text.startsWith('>');
    })
    .join('\n');
}

// This checks provenance and quotation structure, not the language or intent.
export function userRequest(message: string, request: unknown) {
  const direct = directUserText(message).trim();
  const quoted =
    /^\p{Quotation_Mark}[\s\S]*\p{Quotation_Mark}$/u.test(direct) ||
    (direct.startsWith('`') && direct.endsWith('`'));
  return direct && !quoted && request === direct ? direct : undefined;
}

const searchWords = new Intl.Segmenter('und', { granularity: 'word' });
export function searchTerms(text: string) {
  return [...searchWords.segment(text.toLowerCase())]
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
          return normalized === wanted || normalized.includes(wanted);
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
    (direct === text ||
      [...sentences.segment(direct)].some(
        ({ segment }) => segment.trim() === text,
      ))
  );
}

export function reminderOnlyRequest(text: string) {
  const [sentence, ...rest] = sourceSentences(text);
  return Boolean(
    sentence &&
    !rest.length &&
    /^(?:(?:please|por favor)[, ]+)?(?:remind me\b|set (?:me )?a reminder\b|(?:lembra|lembre)-me\b|(?:cria|crie) (?:um )?lembrete\b)/iu.test(
      sentence,
    ) &&
    !/[;]|\b(?:and (?:also )?(?:add|create|save)|e (?:também )?(?:adiciona|cria|guarda))\b/iu.test(
      sentence,
    ),
  );
}

export const durableClaimExclusions =
  "Exclude questions, one-off instructions, quotations, another person's details, and sensitive information. A sentence that cancels, withdraws, or apologizes for a previous statement is not a durable claim.";
