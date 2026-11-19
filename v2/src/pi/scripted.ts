import type {
  AssistantMessage,
  Model,
  ProviderStreams,
  ToolCall,
} from '@earendil-works/pi-ai';
import { createProvider } from '@earendil-works/pi-ai/models';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';

export const scriptedRef = { provider: 'scripted', modelId: 'fixture' };
export function scriptedProvider() {
  const model: Model<'scripted'> = {
    api: 'scripted',
    id: scriptedRef.modelId,
    name: 'HermitCrab fixture',
    provider: scriptedRef.provider,
    type: 'chat',
    baseUrl: '',
    input: ['text'],
    reasoning: false,
    contextWindow: 32000,
    maxTokens: 2048,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const stream: ProviderStreams['stream'] = (model, context) => {
    const events = createAssistantMessageEventStream();
    const start = context.messages.findLastIndex((m) => m.role === 'user');
    const input = context.messages[start];
    const result = context.messages
      .slice(start + 1)
      .findLast((m) => m.role === 'toolResult');
    let command: {
      id?: string;
      body?: string;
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
    const call = (
      name: string,
      args: ToolCall['arguments'],
      step: string,
    ): ToolCall => ({
      type: 'toolCall',
      id: `fixture_${step}_${start}`,
      name,
      arguments: args,
    });
    let content: AssistantMessage['content'] = [
      { type: 'text', text: 'No fixture action requested.' },
    ];
    if (!result && command.call)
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
    const response: AssistantMessage = {
      role: 'assistant',
      api: model.api,
      provider: model.provider,
      model: model.id,
      content,
      stopReason: content.some((c) => c.type === 'toolCall')
        ? 'toolUse'
        : 'stop',
      timestamp: Date.now(),
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    };
    events.push({
      type: 'done',
      reason: response.stopReason as 'stop' | 'toolUse',
      message: response,
    });
    events.end();
    return events;
  };
  return createProvider({
    id: model.provider,
    models: [model],
    auth: {
      apiKey: { name: 'Local fixture', resolve: async () => ({ auth: {} }) },
    },
    api: { stream, streamSimple: stream },
  });
}
