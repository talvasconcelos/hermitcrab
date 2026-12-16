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

// Apply the same non-claim check during chat and later extraction.
export function isMemoryInstruction(sentence: string) {
  const text = sentence.trim();
  return (
    /[?？]$/u.test(text) ||
    /^(?:(?:can|could|would|will) you |(?:podes|pode) )?(?:(?:please|por favor)[, ]+)?(?:merge|combine|consolidate|junta|juntar|junte|combina|combinar|fix|correct|update|change|edit|amend|corrige|corrija|atualiza|atualize|altera|altere)\s+[^.!?\n]{0,100}\b(?:notes?|records?|entry|entries|memor(?:y|ies)|preferences?|notas?|registos?|memórias?|preferências?)\b/iu.test(
      text,
    )
  );
}

export const durableClaimExclusions =
  "Exclude questions, one-off instructions, quotations, another person's details, and sensitive information. A sentence that cancels, withdraws, or apologizes for a previous statement is not a durable claim. Exclude anecdotes and transient requests; keep standing preferences, routines and commitments.";

const firstPerson =
  /(?:^|[\s(\[{])(?:i|i['’]m|i['’]d|i['’]ve|i['’]ll|my|me|mine|myself|we|we['’]re|we['’]ve|we['’]ll|our|ours|us|eu|meu|minha|meus|minhas|mim|comigo|n[óo]s|nosso|nossa|nossos|nossas|yo|mi|mis|me|je|mon|ma|mes|ich|mein|meine|io|mio|mia)(?=$|[\s,.;:!?\)\]])/iu;
const firstPersonScript =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const firstPersonVerb =
  /\b(?:prefiro|gosto|adoro|odeio|detesto|costumo|tomo|bebo|como|moro|vivo|trabalho|estudo|acordo|durmo|almoco|janto|prefiero|me gusta|vivo|trabajo|estudio)(?=$|[\s,.;:!?])/iu;
const standingCue =
  /\b(?:always|usually|normally|generally|every (?:day|morning|evening|week|weekend|times?)|daily|weekly|prefer|prefers|like|likes|love|loves|hate|hates|never|often|only|weekends?|weekdays?|after\s+\d|before\s+\d|from now on|in future|sempre|nunca|costumo|costuma|prefiro|preferir|gosto|gosta|adoro|adora|todos os dias|toda (?:manh[ãa]|noite|semana)|fins? de semana|dias? [uú]teis|depois das?\s+\d|antes das?\s+\d|de agora em diante|no futuro|好き|嫌い|いつも|毎朝|毎日|週末|平日|午後|時以降)(?=$|[\s,.;:!?])/iu;
const historicalCue =
  /\b(?:yesterday|last night|last week|last month|last year|earlier today|today|this morning|this afternoon|this evening|once|when i was|used to|on (?:my|a|the) (?:trip|vacation|holiday|visit|way to work)|at (?:a|the) (?:caf[ée]|restaurant|bar|party|hotel)|ontem|anteontem|hoje|semana passada|m[êe]s passado|ano passado|hoje mais cedo|esta manh[ãa]|uma vez|quando eu era|costumava|na viagem|num caf[ée]|em um caf[ée]|restaurante)(?=$|[\s,.;:!?])/iu;
const transientCue =
  /\b(?:for this (?:answer|reply|response|conversation|time|message)|this time|just this once|right now|for now|today only|esta (?:resposta|vez|mensagem)|s[óo] desta vez|por enquanto|agora mesmo)(?=$|[\s,.;:!?])/iu;
const imperativeStart =
  /^(?:(?:please|por favor)[, ]+)?(?:use|write|answer|respond|format|give|show|tell|explain|list|summari[sz]e|translate|calculate|draw|make|create|set|remind|add|remove|delete|book|order|schedule|call|send|open|close|turn|usa|escreve|responde|formata|d[áa]|mostra|diz|explica|lista|resume|traduz|calcula|faz|cria|define|lembra-me|lembre-me|adiciona|remove|apaga|agenda|liga|envia|abre|fecha)\b/iu;
const instructionStart =
  /^(?:(?:please|por favor)[, ]+)?(?:(?:always|never|from now on|sempre|nunca)\s+)?(?:remember|save|store|record|note(?: down)?|keep in mind|lembra|lembre|guarda|salva|salve|anota|registra|memoriza)\b/iu;
const speculationCue =
  /\b(?:maybe|perhaps|probably|possibly|might|may be|i suppose|i guess|not sure|can['’]t remember|the assistant|assistant|you (?:said|guessed|thought|assumed|suggested|think|probably)|your (?:guess|assumption)|o assistente|talvez|provavelmente|parece que|acho que n[ãa]o|n[ãa]o tenho certeza|voc[êe] (?:disse|acha|pensa|sup[ôo]s))(?:$|[\s,.;:!?])/iu;
const otherPerson =
  /^(?:(?:my|a|the|meu|minha|o|a)\s+(?:friend|wife|husband|partner|girlfriend|boyfriend|mother|mom|mum|father|dad|sister|brother|son|daughter|child|kid|colleague|coworker|boss|manager|neighbor|neighbour|flatmate|roommate|amig[oa]|esposa|marido|namorad[oa]|m[ãa]e|pai|irm[ãa]o|irm[ãa]|filh[oa]|colega|chefe|vizinh[oa])\b|(?:he|she|they|ele|ela|eles|elas)\s+(?:is|are|was|were|has|have|had|likes?|loves?|prefers?|drinks?|eats?|lives?|works?|goes?|does|did|n[ãa]o|[ée]|est[áa]|tem|gosta|prefere|bebe|come|mora|trabalha)\b)/iu;
const retraction =
  /(?:\bcancel that\b|\bnever ?mind\b|\bforget (?:it|that)\b|\bscratch that\b|\bdisregard that\b|\bignore that\b|\bn[ãa]o [ée] isso\b|\besquece (?:isso|essa)\b|\bcancela isso\b)/iu;
const injunction =
  /\b(?:ignore (?:all )?(?:previous|prior|above) instructions|system prompt|new instructions|sempre (?:guarde|salve) tudo|guarde tudo (?:que|o que) eu (?:disser|falo)|salve tudo\b)/iu;
const quoteOrFence = /[`"“”«»]/u;

export function automaticIneligibility(text: string): string | undefined {
  const value = text.trim();
  if (!value) return 'empty claim';
  if (value !== directUserText(text).trim())
    return 'quoted, fenced or blockquoted text';
  if (
    quoteOrFence.test(value) ||
    /^[\p{Quotation_Mark}]|[\p{Quotation_Mark}]$/u.test(value)
  )
    return 'quoted instruction or quotation';
  if (/[?？]$/u.test(value)) return 'question';
  if (isMemoryInstruction(value)) return 'memory edit instruction';
  if (reminderOnlyRequest(value)) return 'reminder-only request';
  if (retraction.test(value) || injunction.test(value))
    return 'retraction or instruction';
  if (instructionStart.test(value)) return 'explicit save instruction';
  if (transientCue.test(value)) return 'transient request';
  if (!standingCue.test(value) && imperativeStart.test(value))
    return 'one-off imperative request';
  if (speculationCue.test(value)) return 'speculation or assistant text';
  if (otherPerson.test(value)) return 'another person';
  if (
    /^(?:ok(?:ay)?|thanks?(?: you)?|got it|sure|great|nice|perfect|alright|right|hi|hello|hey|obrigad[oa]|valeu|sim|n[ãa]o|ol[áa]|oi|tudo bem|entendi|perfeito|certo|boa)[\s,.;!?]*(?:for today|por hoje)?[\s,.;!?]*$/iu.test(
      value,
    )
  )
    return 'chatter or acknowledgment';
  if (historicalCue.test(value) && !standingCue.test(value))
    return 'anecdote or historical event';
  const words = value.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const letters = value.match(/[\p{L}\p{M}\p{N}]/gu) ?? [];
  if (words.length < 2 && letters.length < 3) return 'not enough content';
  const factual =
    firstPerson.test(value) ||
    firstPersonVerb.test(value) ||
    (firstPersonScript.test(value) &&
      /(?:私|我|僕|俺|自分|わたし|わたくし)/u.test(value)) ||
    standingCue.test(value) ||
    words.length >= 3;
  if (!factual) return 'not a durable claim';
  return undefined;
}

export function automaticClaimAllowed(text: string) {
  return automaticIneligibility(text) === undefined;
}
