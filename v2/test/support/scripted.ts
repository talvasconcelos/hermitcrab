import { fixtureArgs } from './fixture-args.js';
import {
  getCurrentTools,
  type ProviderStreams,
  type ToolCall,
} from '@earendil-works/pi-ai';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type FauxContentBlock,
  type FauxResponseFactory,
} from '@earendil-works/pi-ai/providers/faux';

export const scriptedRef = { provider: 'scripted', modelId: 'fixture' };
function parseFixtureInput(
  raw: string,
): { command: Record<string, unknown>; source?: string } | undefined {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      return { command: parsed as Record<string, unknown> };
  } catch {
    /* Fixture prose may precede one JSON command line. */
  }
  const lines = raw.split(/\r?\n/u);
  let index = lines.length - 1;
  while (index >= 0 && !lines[index].trim()) index--;
  if (index < 0) return undefined;
  try {
    const parsed = JSON.parse(lines[index].trim());
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      ('call' in parsed ||
        'id' in parsed ||
        'rounds' in parsed ||
        'cutoff' in parsed ||
        'write' in parsed)
    )
      return {
        command: parsed as Record<string, unknown>,
        ...(index > 0 ? { source: lines.slice(0, index).join('\n') } : {}),
      };
  } catch {
    /* Not a fixture command line. */
  }
  return undefined;
}
export function scriptedProvider() {
  const faux = fauxProvider({
    api: 'scripted',
    provider: scriptedRef.provider,
    models: [
      {
        id: scriptedRef.modelId,
        name: 'HermitCrab fixture',
        input: ['text'],
        contextWindow: 32000,
        maxTokens: 2048,
      },
    ],
    tokenSize: { min: 32, max: 32 },
  });
  const respond: FauxResponseFactory = (context) => {
    const start = context.messages.findLastIndex((m) => m.role === 'user');
    const input = start >= 0 ? context.messages[start] : undefined;
    const tail = start >= 0 ? context.messages.slice(start + 1) : [];
    const stepBase = start >= 0 ? start : context.messages.length;
    const results = tail.filter((m) => m.role === 'toolResult');
    let result = results.at(-1);
    const inputText =
      input?.role === 'user'
        ? typeof input.content === 'string'
          ? input.content
          : input.content
              .filter((c) => c.type === 'text')
              .map((c) => c.text)
              .join('')
        : '';
    let sleepEvidence: { turns?: { turn: number; day: string }[] } | undefined;
    try {
      const parsed: unknown = JSON.parse(inputText);
      if (
        parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        Array.isArray((parsed as { turns?: unknown }).turns) &&
        Array.isArray((parsed as { notes?: unknown }).notes) &&
        Array.isArray((parsed as { pairs?: unknown }).pairs)
      )
        sleepEvidence = parsed as typeof sleepEvidence;
    } catch {
      /* Not a Sleep evidence payload. */
    }
    const sleep =
      sleepEvidence !== undefined &&
      getCurrentTools(context.messages).length === 0;
    let command: {
      id?: string;
      body?: string;
      replace?: string;
      reason?: string;
      cutoff?: 'text' | 'thinking';
      rounds?: number;
      write?: { path: string; content: string };
      call?: Omit<ToolCall, 'type' | 'id'>;
    } = {};
    if (input?.role === 'user') {
      const parsed = parseFixtureInput(inputText);
      command = (parsed?.command ?? {}) as typeof command;
      if (parsed?.source && command.call) {
        const rawArgs = command.call.arguments;
        if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
          const args = rawArgs as Record<string, unknown>;
          if (args.body === 0) args.body = parsed.source;
          if (args.append === 0) args.append = parsed.source;
          if (args.notes === 0) args.notes = parsed.source;
        }
      }
    }
    if (
      result?.toolName === 'tool_search' &&
      command.call?.name !== 'tool_search'
    )
      result = results.findLast((m) => m.toolName !== 'tool_search');
    const call = (name: string, args: ToolCall['arguments'], step: string) =>
      fauxToolCall(name, fixtureArgs(name, args), {
        id: `fixture_${step}_${stepBase}`,
      });
    let content: FauxContentBlock[] = [
      { type: 'text', text: 'No fixture action requested.' },
    ];
    if (sleep && input?.role === 'user') {
      const evidence = sleepEvidence ?? {};
      const turns = Array.isArray(evidence.turns) ? evidence.turns : [];
      const day = turns[0]?.day;
      const labels = turns
        .filter((turn) => turn.day === day)
        .map((turn) => turn.turn);
      content = [
        {
          type: 'text',
          text: JSON.stringify({
            facts: [],
            merges: [],
            lesson: null,
            journal:
              day && labels.length
                ? {
                    day,
                    turns: labels,
                    text: 'A quiet day of settled work.',
                  }
                : null,
          }),
        },
      ];
    } else if (typeof command.rounds === 'number' && command.rounds >= 0) {
      const roundResults = results.filter((m) => m.toolName !== 'tool_search');
      if (roundResults.length < command.rounds)
        content = [call('whats_left', {}, `round${roundResults.length}`)];
      else if (command.write && !results.some((m) => m.toolName === 'write'))
        content = [call('write', command.write, 'write')];
      else
        content = [
          {
            type: 'text',
            text: command.write
              ? `Finished after ${roundResults.length} tool rounds and wrote ${command.write.path}.`
              : `Finished after ${roundResults.length} tool rounds.`,
          },
        ];
    } else if (!result && command.call)
      content = [call(command.call.name, command.call.arguments, 'direct')];
    else if (!result && typeof command.id === 'string')
      content = [call('memory_inspect', { id: command.id }, 'inspect')];
    else if (result) {
      const text = result.content
        .filter((c) => c.type === 'text')
        .map((c) => c.text)
        .join('');
      if (
        !result.isError &&
        result.toolName === 'memory_inspect' &&
        typeof command.body === 'string'
      ) {
        let fact: { id: string; revision: string } | undefined;
        try {
          const parsedFact: unknown = JSON.parse(text);
          if (
            parsedFact &&
            typeof parsedFact === 'object' &&
            typeof (parsedFact as { id?: unknown }).id === 'string' &&
            typeof (parsedFact as { revision?: unknown }).revision === 'string'
          )
            fact = parsedFact as { id: string; revision: string };
        } catch {
          /* Malformed inspect payload: fall back to a plain text reply. */
        }
        content = fact
          ? [
              call(
                'memory_correct',
                {
                  id: fact.id,
                  revision: fact.revision,
                  body: command.body,
                  ...(typeof command.replace === 'string'
                    ? { replace: command.replace }
                    : {}),
                  ...(typeof command.reason === 'string'
                    ? { reason: command.reason }
                    : {}),
                },
                'correct',
              ),
            ]
          : [{ type: 'text', text }];
      } else
        content = [
          {
            type: 'text',
            text: result.isError ? `Memory action refused: ${text}` : text,
          },
        ];
    }
    const pending = content.find((part) => part.type === 'toolCall');
    const last = tail.findLast((m) => m.role === 'toolResult');
    const tools = getCurrentTools(context.messages);
    if (
      pending?.type === 'toolCall' &&
      tools.some((tool) => tool.name === 'tool_search') &&
      !tools.some((tool) => tool.name === pending.name) &&
      !(last?.role === 'toolResult' && last.toolName === 'tool_search')
    )
      content = [
        call('tool_search', { query: pending.name, limit: 1 }, 'search'),
      ];
    const cutOff =
      (command.cutoff === 'text' || command.cutoff === 'thinking') &&
      !content.some((c) => c.type === 'toolCall');
    if (cutOff)
      content =
        command.cutoff === 'thinking'
          ? [{ type: 'thinking', thinking: 'Fixture reasoning only.' }]
          : [{ type: 'text', text: 'A fixture answer that ran out of room' }];
    let stopReason: 'toolUse' | 'length' | 'stop' = 'stop';
    if (content.some((c) => c.type === 'toolCall')) stopReason = 'toolUse';
    else if (cutOff) stopReason = 'length';
    return fauxAssistantMessage(content, { stopReason });
  };
  const stream: ProviderStreams['stream'] = (model, context, options) => {
    faux.appendResponses([respond]);
    return faux.provider.stream(model, context, options);
  };
  return { ...faux.provider, stream, streamSimple: stream };
}
