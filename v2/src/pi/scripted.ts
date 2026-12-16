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
    const input = context.messages[start];
    const results = context.messages
      .slice(start + 1)
      .filter((m) => m.role === 'toolResult');
    let result = results.at(-1);
    const sleep = context.messages.some(
      (message) =>
        message.role === 'system' &&
        JSON.stringify(message).includes('Return only one compact JSON object'),
    );
    let command: {
      id?: string;
      body?: string;
      cutoff?: 'text' | 'thinking';
      rounds?: number;
      write?: { path: string; content: string };
      call?: Omit<ToolCall, 'type' | 'id'>;
    } = {};
    try {
      if (input?.role === 'user')
        command =
          JSON.parse(
            typeof input.content === 'string'
              ? input.content
              : input.content
                  .filter((c) => c.type === 'text')
                  .map((c) => c.text)
                  .join(''),
          ) ?? {};
    } catch {
      /* Non-fixture prose has no side effects. */
    }
    if (
      result?.toolName === 'tool_search' &&
      command.call?.name !== 'tool_search'
    )
      result = results.findLast((m) => m.toolName !== 'tool_search');
    const call = (name: string, args: ToolCall['arguments'], step: string) =>
      fauxToolCall(name, args, { id: `fixture_${step}_${start}` });
    let content: FauxContentBlock[] = [
      { type: 'text', text: 'No fixture action requested.' },
    ];
    if (sleep && input?.role === 'user') {
      const raw =
        typeof input.content === 'string'
          ? input.content
          : input.content
              .filter((c) => c.type === 'text')
              .map((c) => c.text)
              .join('');
      let evidence: { turns?: { turn: number; day: string }[] } = {};
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') evidence = parsed;
      } catch {
        /* Invalid evidence gets an empty envelope. */
      }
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
      if (results.length < command.rounds)
        content = [call('whats_left', {}, `round${results.length}`)];
      else if (command.write && !results.some((m) => m.toolName === 'write'))
        content = [call('write', command.write, 'write')];
      else
        content = [
          {
            type: 'text',
            text: command.write
              ? `Finished after ${results.length} tool rounds and wrote ${command.write.path}.`
              : `Finished after ${results.length} tool rounds.`,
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
        const fact = JSON.parse(text);
        content = [
          call(
            'memory_correct',
            { id: fact.id, revision: fact.revision, body: command.body },
            'correct',
          ),
        ];
      } else
        content = [
          {
            type: 'text',
            text: result.isError ? `Memory action refused: ${text}` : text,
          },
        ];
    }
    const pending = content.find((part) => part.type === 'toolCall');
    const last = context.messages
      .slice(start + 1)
      .findLast((m) => m.role === 'toolResult');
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
