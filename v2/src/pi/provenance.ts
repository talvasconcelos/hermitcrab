import { sentenceUnits } from '../memory/notes.js';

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

export function oneQuotedSpan(text: string) {
  const trimmed = text.replace(/[.,!?;:]+$/u, '').trim();
  if (trimmed.length < 2) return false;
  const pairs: [string, string][] = [
    ['"', '"'],
    ["'", "'"],
    ['`', '`'],
    ['“', '”'],
    ['„', '“'],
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

// Match complete original sentences, including scripts without spaces after punctuation.
export function sourceSentence(source: string, evidence: string) {
  const direct = directUserText(source).trim();
  const text = evidence.trim();
  return (
    Boolean(text) &&
    Boolean(userRequest(source, direct)) &&
    sentenceUnits(direct).some(({ text: sentence }) => sentence === text)
  );
}
