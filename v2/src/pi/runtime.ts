import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import {
  createModels,
  createProvider,
  type Provider,
} from '@earendil-works/pi-ai/models';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { openrouterProvider } from '@earendil-works/pi-ai/providers/openrouter';
import {
  AssistantEntry,
  createRegistry,
  defineExtension,
  defineTool,
  Harness,
  ROOT_CONVERSATION_ID,
  type Conversation,
  type ModelRef,
  type SubmissionId,
  type SubmissionRecord,
} from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { obj, str } from '@earendil-works/pi-schema';
import type { MemoryStore } from '../memory/store.js';
import { refuse, Refusal, sha, stat } from '../workspace.js';
import { scriptedProvider, scriptedRef } from './scripted.js';
import { instructions } from './guidance.js';
import { scopeOf } from './sessions.js';

export const prefixFor = (identity: string) =>
  `hc_${sha(identity).slice(0, 32)}_`;
const text = (value: string) => [{ type: 'text' as const, text: value }];

export async function openRuntime(store: MemoryStore, selected?: ModelRef) {
  const models = createModels();
  const registry = createRegistry();
  let bound: Conversation['id'] | undefined;
  const authorizeModel = () => {
    const policy = store.ws.authorize();
    if (selected?.provider !== 'openrouter') return;
    if (!policy.hosted.enabled) refuse('OpenRouter consent required');
    if (!policy.hosted.models.includes(selected.modelId))
      refuse('OpenRouter model denied for identity');
    if (!process.env.OPENROUTER_API_KEY?.trim())
      refuse('OPENROUTER_API_KEY required');
  };
  if (selected) {
    authorizeModel();
    if (selected.provider === 'openrouter' || selected.provider === 'ollama') {
      const provider: Provider =
        selected.provider === 'openrouter'
          ? openrouterProvider()
          : createProvider({
              id: 'ollama',
              name: 'Ollama',
              baseUrl: 'http://localhost:11434/v1',
              // The OpenAI-compatible adapter needs a placeholder key; Ollama does not authenticate it.
              auth: {
                apiKey: {
                  name: 'Local Ollama',
                  resolve: async () => ({ auth: { apiKey: 'ollama' } }),
                },
              },
              models: [
                ['lfm3:1.7b', 'LFM3 1.7B (local)'],
                [
                  'hf.co/NotCherry/Qwen3.5-0.8B-weight-space-programming-GGUF:Q4_K_M',
                  'Qwen3.5 0.8B Q4_K_M (local)',
                ],
              ].map(([id, name]) => ({
                id,
                name,
                api: 'openai-completions',
                provider: 'ollama',
                baseUrl: 'http://localhost:11434/v1',
                input: ['text'],
                reasoning: true,
                thinkingLevelMap: { off: 'none' },
                contextWindow: 262144,
                maxTokens: 2048,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                compat: {
                  supportsStore: false,
                  supportsDeveloperRole: false,
                  maxTokensField: 'max_tokens',
                },
              })),
              api: openAICompletionsApi(),
            });
      // Catalog is local and static. Pi constructs and decodes all requests; recheck policy at transport.
      const guardedFetch: typeof fetch = (input, init) => {
        authorizeModel();
        return globalThis.fetch(input, { ...init, redirect: 'error' });
      };
      models.setProvider({
        ...provider,
        stream: (model, context, options) =>
          provider.stream(
            model,
            context,
            Object.assign({}, options!, { fetch: guardedFetch }),
          ),
        streamSimple: (model, context, options) =>
          provider.streamSimple(model, context, {
            ...options,
            fetch: guardedFetch,
          }),
      });
    } else if (
      selected.provider === scriptedRef.provider &&
      selected.modelId === scriptedRef.modelId
    )
      models.setProvider(scriptedProvider());
    else refuse('unknown provider or model');
    if (!models.getModel(selected.provider, selected.modelId))
      refuse('model not in pinned catalog');
    const guard = (id: Conversation['id']) => {
      if (id !== bound) refuse('wrong conversation binding');
      store.ws.authorize();
    };
    const call = async (id: Conversation['id'], action: () => unknown) => {
      try {
        guard(id);
        const value = await action();
        const unresolved =
          typeof value === 'object' &&
          value !== null &&
          'status' in value &&
          value.status === 'unresolved';
        return { output: text(JSON.stringify(value)), isError: unresolved };
      } catch (error) {
        return {
          output: text(
            error instanceof Refusal
              ? error.message
              : 'memory operation failed',
          ),
          isError: true,
        };
      }
    };
    registry.install(
      defineExtension({
        name: 'hermitcrab-memory',
        tools: [
          defineTool({
            name: 'memory_inspect',
            description:
              'Inspect a fact by exact ID within this identity. Returns exact-byte revision and provenance.',
            parameters: obj({ id: str() }),
            replay: 'safe',
            execute: (args, api) =>
              call(api.conversationId, () => store.show(args.id)),
          }),
          defineTool({
            name: 'memory_correct',
            description:
              'Replace only the Markdown body of an explicitly requested fact. Pass its inspected ID and revision. Do not retry unresolved corrections.',
            parameters: obj({ id: str(), revision: str(), body: str() }),
            replay: 'safe',
            execute: (args, api) =>
              call(api.conversationId, () =>
                store.correct(
                  args.id,
                  args.revision,
                  args.body,
                  String(api.taskId),
                ),
              ),
          }),
        ],
      }),
    );
  }
  store.ws.checkDatabase();
  const open = async (readOnly: boolean) => {
    const storage = await openNodeSqliteStorage(store.ws.database, {
      prefix: prefixFor(store.ws.identity),
    });
    try {
      return await Harness.open(
        storage,
        {
          models,
          registry,
          readOnly,
          settings: { toolExecution: 'sequential' },
        },
        ctx,
      );
    } catch (error) {
      await storage.close(ctx);
      throw error;
    }
  };
  const harness = stat(store.ws.database) ? await open(true) : undefined;
  let writer: Harness | undefined;
  const close = async () => {
    try {
      await harness?.close(ctx);
    } finally {
      await writer?.close(ctx);
    }
  };
  const inspectIdle = async () => {
    const pending = await harness?.inspect(ctx);
    if (pending?.submissions.length || pending?.tasks.length)
      refuse('pending turn; resume its original submission');
  };
  const newSession = async () => {
    if (!selected) refuse('missing model selection');
    await inspectIdle();
    authorizeModel();
    writer = await open(false);
    const conv = await writer.createConversation(
      {
        ownership: { kind: 'ownerless' },
        agent: { model: selected, maxTurns: 6 },
      },
      ctx,
    );
    return { ref: scopeOf(store.ws) + conv.id };
  };
  const reset = async (id: Conversation['id']) => {
    if (!(await harness?.conversation(id, ctx)))
      refuse('live session not found');
    await inspectIdle();
    store.ws.authorize();
    writer = await open(false);
    await (await writer.conversation(id, ctx))!.reset(undefined, ctx);
    return { ref: scopeOf(store.ws) + id, status: 'reset' };
  };
  const turn = async (
    input: { request: string; prompt: string } | { resume: string },
    admitted?: (token: string) => void,
    id = ROOT_CONVERSATION_ID,
    explicit = false,
  ) => {
    if (!selected) refuse('missing model selection');
    const scope = scopeOf(store.ws);
    let previous: SubmissionRecord | undefined;
    if ('resume' in input) {
      const raw = input.resume.slice(scope.length);
      const submissionId = Number(raw);
      if (
        !input.resume.startsWith(scope) ||
        !/^[1-9][0-9]*$/.test(raw) ||
        !Number.isSafeInteger(submissionId)
      )
        refuse('submission not found for identity');
      const handle = await harness?.submission(
        submissionId as SubmissionId,
        ctx,
      );
      if (!handle) refuse('submission not found for identity');
      previous = await handle.status(ctx);
      if (previous.conversationId !== id || previous.type !== 'input')
        refuse('wrong conversation binding');
    }
    const existing = await harness?.conversation(id, ctx);
    if ((explicit || previous) && !existing) refuse('live session not found');
    if (existing) {
      const agent = await existing.agent(ctx);
      if (
        agent.model?.provider !== selected.provider ||
        agent.model.modelId !== selected.modelId
      )
        refuse('conversation provider or model binding mismatch');
    }
    if ('request' in input && existing) {
      const duplicate = await existing.commit(
        (tx) => tx.submissionByRequest(id, input.request),
        ctx,
      );
      if (
        duplicate?.type === 'input' &&
        (duplicate.status === 'done' || duplicate.status === 'unanswered')
      )
        previous = duplicate;
    }
    const pending = await harness?.inspect(ctx);
    if (
      pending?.tasks.some((task) => task.record.conversationId !== id) ||
      pending?.submissions.some((item) => item.id !== previous?.id)
    )
      refuse('another submission is pending; resume its original submission');
    const settledBefore =
      previous?.status === 'done' || previous?.status === 'unanswered';
    if ((!previous || settledBefore) && pending?.tasks.length)
      refuse('pending turn; resume its original submission');
    // The Pi agent document holds the exact owner guidance for every generation of an admitted turn.
    // Never reload files on resume; edits apply only before a later admission.
    const guide = !previous ? instructions(store.ws) : undefined;
    authorizeModel();
    let conv = existing;
    if (!settledBefore) {
      writer = await open(false);
      if (existing) conv = await writer.conversation(id, ctx);
      else
        conv = await writer.root(ctx, {
          agent: { model: selected, maxTurns: 6, instructions: guide },
        });
    }
    if (!conv) refuse('wrong conversation binding');
    bound = conv.id;
    const active = writer ?? harness!;
    if (
      guide !== undefined &&
      existing &&
      (await conv.agent(ctx)).instructions !== guide
    ) {
      await conv.configure({ instructions: guide }, ctx);
    }
    const submission = previous
      ? await active.submission(previous.id, ctx)
      : 'request' in input
        ? await conv.submit(
            {
              type: 'input',
              requestId: input.request,
              content: input.prompt,
              whenBusy: 'reject',
            },
            ctx,
          )
        : undefined;
    if (!submission) refuse('submission not found for identity');
    admitted?.(scope + submission.id);
    const current = await submission.status(ctx);
    if (current.status !== 'done' && current.status !== 'unanswered')
      active.resume();
    const settled =
      current.status === 'done' || current.status === 'unanswered'
        ? current
        : await submission.wait(ctx);
    const answer =
      settled.status === 'done' && settled.type === 'input'
        ? await conv.commit(
            (tx) => tx.entry(AssistantEntry, settled.answer),
            ctx,
          )
        : undefined;
    const corrections = [];
    if (settled.type === 'input' && settled.entry !== undefined) {
      const entries = await conv.entries(
        {
          order: 'ascending',
          minEntryId: settled.entry,
          maxEntryId: settled.answer,
        },
        128,
        undefined,
        ctx,
      );
      for (const entry of entries.items)
        for (const message of entry.model ?? []) {
          if (
            message.role === 'toolResult' &&
            message.toolName === 'memory_correct'
          ) {
            corrections.push({
              isError: message.isError,
              output: message.content,
            });
          }
        }
    }
    return {
      submission: scope + settled.id,
      status: settled.status,
      reason: settled.status === 'unanswered' ? settled.reason : undefined,
      answer: answer?.model,
      corrections,
      usage: await active.usage(ctx),
    };
  };
  return { harness, close, turn, newSession, reset };
}
