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
  defineDocFamily,
  defineExtension,
  defineTool,
  Harness,
  ROOT_CONVERSATION_ID,
  type Conversation,
  type ModelRef,
  type SubmissionId,
  type ToolRegistration,
  type SubmissionRecord,
} from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { arr, int, obj, oneOf, opt, str } from '@earendil-works/pi-schema';
import { join } from 'node:path';
import { Audit } from '../audit.js';
import { memoryCategory, type MemoryStore } from '../memory/store.js';
import { categories, stores, type Category } from '../records.js';
import { permitted } from '../policy.js';
import {
  addItems,
  checklistView,
  editItem,
  Journal,
  RecordStore,
  storeName,
} from '../stores.js';
import { Reminders, wallClock, type Clock } from '../reminders.js';
import { refuse, Refusal, sha, stat, uuid } from '../workspace.js';
import { scriptedProvider, scriptedRef } from './scripted.js';
import { instructions } from './guidance.js';
import { scopeOf } from './sessions.js';

export const prefixFor = (identity: string) =>
  `hc_${sha(identity).slice(0, 32)}_`;
const text = (value: string) => [{ type: 'text' as const, text: value }];

export type Proposal = {
  category: Category;
  title: string;
  body: string;
  source: string;
};
export type Maintenance = {
  kind: 'extraction' | 'reflection';
  instructions: string;
  authorize: () => void;
  validateRequest: (body: unknown) => void;
  propose: (draft: Omit<Proposal, 'source'>, entry: string) => Proposal;
};
const jobSessions = defineDocFamily({
  scope: 'session',
  family: true,
  kind: 'hermitcrab.maintenance-session',
  version: 1,
  initial: (_: null) => ({ conversation: 0 }),
  checkpointWhen: () => true,
});

const channelSessions = defineDocFamily({
  scope: 'session',
  family: true,
  kind: 'hermitcrab.channel-conversation',
  version: 1,
  initial: (_: null) => ({ conversation: 0 }),
  checkpointWhen: () => true,
});

export async function openRuntime(
  store: MemoryStore,
  selected?: ModelRef,
  clock: Clock = wallClock,
  maintenance?: Maintenance,
  channel?: { authorize(): void; destination: string },
) {
  const models = createModels();
  const registry = createRegistry();
  let toolsAll: string[] = [];
  let bound: Conversation['id'] | undefined;
  const authorizeModel = () => {
    const policy = store.ws.authorize();
    maintenance?.authorize();
    channel?.authorize();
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
        maintenance?.validateRequest(init?.body);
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
      channel?.authorize();
    };
    const audit = new Audit(join(store.ws.system, 'audit'));
    const call = async (
      tool: string,
      args: Record<string, unknown>,
      id: Conversation['id'],
      task: string,
      action: () => unknown,
    ) => {
      const row = {
        identity: store.ws.identity,
        tool,
        conversation: sha(String(id)).slice(0, 16),
        task,
        args: sha(JSON.stringify(args)).slice(0, 16),
        fact:
          typeof args.id === 'string' && uuid.test(args.id)
            ? args.id
            : undefined,
      };
      audit.record('tool.attempt', row);
      try {
        guard(id);
        const value = await action();
        const unresolved =
          typeof value === 'object' &&
          value !== null &&
          'status' in value &&
          value.status === 'unresolved';
        audit.record('tool.result', {
          ...row,
          status: unresolved ? 'unresolved' : 'ok',
        });
        return { output: text(JSON.stringify(value)), isError: unresolved };
      } catch (error) {
        audit.record('tool.result', {
          ...row,
          status: error instanceof Refusal ? 'denied' : 'failed',
        });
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
    // Deny by default: the model sees only the tools its identity's capabilities
    // permit. A capability the owner identity lacks is absent, not merely refused.
    const tools: ToolRegistration[] = [];
    const announced = () => {
      registry.install(defineExtension({ name: 'hermitcrab-memory', tools }));
      return tools.map((tool) => tool.name);
    };
    // The model chooses only among known values: an invented category is not a hook
    // for new behavior, and a small model should not have to guess the vocabulary.
    const categoryField = oneOf(categories, {
      description:
        'facts for standing truths and preferences, decisions, goals, tasks, or reflections',
    });
    const storeField = oneOf(stores, {
      description:
        'knowledge, people, lists, projects, reminders or scratchpads',
    });
    const save = (api: { conversationId: unknown; taskId: unknown }) =>
      `pi:${store.ws.binding.workspace}:${store.ws.identity}:${api.conversationId}:${String(api.taskId)}`;
    if (maintenance && permitted(store.ws, 'memory:write')) {
      tools.push(
        defineTool({
          name: 'memory_save',
          description:
            'Propose one durable record grounded in a supplied entry. Set entry to its exact label.',
          parameters: obj({
            category: categoryField,
            title: str(),
            body: str(),
            entry: str(),
          }),
          replay: 'safe',
          execute: ({ entry, ...draft }, api) =>
            call(
              'memory_save',
              { ...draft, entry },
              api.conversationId,
              String(api.taskId),
              () => {
                authorizeModel();
                return { proposal: maintenance.propose(draft, entry) };
              },
            ),
        }),
      );
    }
    if (!maintenance && permitted(store.ws, 'memory:read')) {
      tools.push(
        defineTool({
          name: 'memory_inspect',
          description:
            'Inspect a record by exact ID within this identity. Returns exact-byte revision and provenance.',
          parameters: obj({ id: str() }),
          replay: 'safe',
          execute: (args, api) =>
            call(
              'memory_inspect',
              args,
              api.conversationId,
              String(api.taskId),
              () => store.show(args.id),
            ),
        }),
        defineTool({
          name: 'memory_recall',
          description:
            'Recall stored records by query within this identity. Returns IDs, categories, revisions and a short excerpt. Forgotten content is never returned.',
          parameters: obj({ query: str(), category: opt(categoryField) }),
          replay: 'safe',
          execute: (args, api) =>
            call(
              'memory_recall',
              args,
              api.conversationId,
              String(api.taskId),
              () =>
                store.recall(
                  args.query,
                  args.category === undefined
                    ? undefined
                    : memoryCategory(args.category),
                ),
            ),
        }),
      );
    }
    if (!maintenance && permitted(store.ws, 'memory:write')) {
      tools.push(
        defineTool({
          name: 'record_status',
          description:
            'Change the status of a task, goal or decision by exact ID without editing its body. Tasks: open, in_progress, done, deferred. Goals: active, achieved, abandoned. Decisions: active, superseded.',
          parameters: obj({ id: str(), value: str() }),
          replay: 'safe',
          execute: (args, api) =>
            call(
              'record_status',
              args,
              api.conversationId,
              String(api.taskId),
              () => store.setStatus(args.id, args.value),
            ),
        }),
      );
    }
    if (!maintenance && permitted(store.ws, 'memory:write')) {
      tools.push(
        defineTool({
          name: 'memory_save',
          description:
            'Save one durable fact, decision, goal, task or reflection. An exact repeat returns the stored record; a shared title with different content is returned for review instead of being merged or overwritten.',
          parameters: obj({
            category: categoryField,
            title: str(),
            body: str(),
          }),
          replay: 'safe',
          execute: (args, api) =>
            call(
              'memory_save',
              args,
              api.conversationId,
              String(api.taskId),
              () =>
                store.create(
                  {
                    category: memoryCategory(args.category),
                    title: args.title,
                    body: args.body,
                    source: save(api),
                  },
                  String(api.taskId),
                ),
            ),
        }),
        defineTool({
          name: 'memory_correct',
          description:
            'Replace only the Markdown body of an explicitly requested record. Pass its inspected ID and revision. Do not retry unresolved corrections.',
          parameters: obj({ id: str(), revision: str(), body: str() }),
          replay: 'safe',
          execute: (args, api) =>
            call(
              'memory_correct',
              args,
              api.conversationId,
              String(api.taskId),
              () =>
                store.correct(
                  args.id,
                  args.revision,
                  args.body,
                  String(api.taskId),
                ),
            ),
        }),
      );
    }
    if (!maintenance && permitted(store.ws, 'store:read')) {
      tools.push(
        defineTool({
          name: 'store_list',
          description:
            'List records in one everyday store with their status and, for lists, remaining and completed counts: knowledge, people, lists, projects, reminders or scratchpads.',
          parameters: obj({ store: storeField }),
          replay: 'safe',
          execute: (args, api) =>
            call(
              'store_list',
              args,
              api.conversationId,
              String(api.taskId),
              () => new RecordStore(store.ws, storeName(args.store)).list(),
            ),
        }),
        defineTool({
          name: 'store_read',
          description:
            'Read one everyday-store record by exact ID, including its exact-byte revision and status. A lists record also returns its checklist items and remaining count.',
          parameters: obj({ store: storeField, id: str() }),
          replay: 'safe',
          execute: (args, api) =>
            call(
              'store_read',
              args,
              api.conversationId,
              String(api.taskId),
              () => {
                const records = new RecordStore(
                  store.ws,
                  storeName(args.store),
                );
                if (args.store !== 'lists') return records.show(args.id);
                const item = records.find(args.id);
                if (!item) refuse('record not found');
                return {
                  id: item.id,
                  store: 'lists',
                  title: item.title,
                  revision: item.revision,
                  frontmatter: item.frontmatter,
                  body: item.body,
                  ...checklistView(item.body),
                };
              },
            ),
        }),
        defineTool({
          name: 'list_items',
          description:
            'Read one checklist from the lists store by exact ID or unique title. Returns each item with its done state, plus remaining and completed counts.',
          parameters: obj({ list: str() }),
          replay: 'safe',
          execute: (args, api) =>
            call(
              'list_items',
              args,
              api.conversationId,
              String(api.taskId),
              () => {
                const item = new RecordStore(store.ws, 'lists').checklistRecord(
                  args.list,
                );
                if (!item) refuse('checklist not found');
                return {
                  id: item.id,
                  title: item.title,
                  revision: item.revision,
                  ...checklistView(item.body),
                };
              },
            ),
        }),
      );
    }
    if (!maintenance && permitted(store.ws, 'store:write')) {
      const lists = () => new RecordStore(store.ws, 'lists');
      const edit = (
        operation: 'check' | 'uncheck' | 'remove',
        args: { list: string; item: string },
      ) => {
        const store = lists();
        const item = store.checklistRecord(args.list);
        if (!item) refuse('checklist not found');
        return store.update(
          item.id,
          item.revision,
          editItem(item.body, operation, args.item),
        );
      };
      tools.push(
        defineTool({
          name: 'store_save',
          description:
            'Save one record to an everyday store. Removals and irreversible changes are owner-only and have no model tool.',
          parameters: obj({ store: storeField, title: str(), body: str() }),
          replay: 'safe',
          execute: (args, api) =>
            call(
              'store_save',
              args,
              api.conversationId,
              String(api.taskId),
              () =>
                new RecordStore(store.ws, storeName(args.store)).create({
                  title: args.title,
                  body: args.body,
                  source: save(api),
                }),
            ),
        }),
        defineTool({
          name: 'list_add',
          description:
            'Append unticked items to one existing checklist in the lists store, by exact ID or unique title. Items already on the list are skipped.',
          parameters: obj({ list: str(), items: arr(str(), { maxItems: 20 }) }),
          replay: 'safe',
          execute: (args, api) =>
            call(
              'list_add',
              args,
              api.conversationId,
              String(api.taskId),
              () => {
                const store = lists();
                const item = store.checklistRecord(args.list);
                if (!item) refuse('checklist not found');
                return store.update(
                  item.id,
                  item.revision,
                  addItems(item.body, args.items),
                );
              },
            ),
        }),
        ...(
          [
            ['check', 'Mark one checklist item done.'],
            ['uncheck', 'Mark one checklist item not done.'],
            [
              'remove',
              'Remove one item from a checklist. If interrupted, read the list before retrying.',
            ],
          ] as const
        ).map(([operation, description]) =>
          defineTool({
            name: `list_${operation}`,
            description: `${description} Pass the full unique item text.`,
            parameters: obj({ list: str(), item: str() }),
            // After a removal, matching the same text could select a different item.
            replay: operation === 'remove' ? 'unsafe' : 'safe',
            execute: (args, api) =>
              call(
                `list_${operation}`,
                args,
                api.conversationId,
                String(api.taskId),
                () => edit(operation, args),
              ),
          }),
        ),
      );
    }
    if (!maintenance && permitted(store.ws, 'journal:append')) {
      tools.push(
        defineTool({
          name: 'journal_append',
          description:
            'Append one narrative entry to this identity journal for the current UTC day. Existing entries are never rewritten.',
          parameters: obj({ text: str() }),
          replay: 'safe',
          execute: (args, api) =>
            call(
              'journal_append',
              args,
              api.conversationId,
              String(api.taskId),
              () => new Journal(store.ws).append(args.text),
            ),
        }),
      );
    }
    if (!maintenance && permitted(store.ws, 'store:write')) {
      tools.push(
        defineTool({
          name: 'reminder_create',
          description:
            'Create a reminder. For at, supply a UTC timestamp ending in Z; for every, supply a fixed interval in seconds. Do not supply both.',
          parameters: obj({
            title: str(),
            body: str(),
            kind: oneOf(['at', 'every']),
            at: opt(str()),
            seconds: opt(int()),
          }),
          replay: 'safe',
          execute: (args, api) =>
            call(
              'reminder_create',
              args,
              api.conversationId,
              String(api.taskId),
              () =>
                new Reminders(store.ws, clock).create({
                  ...args,
                  source: save(api),
                  destination: channel?.destination,
                }),
            ),
        }),
      );
    }
    toolsAll = announced();
  }
  store.ws.checkDatabase();
  const open = async (readOnly: boolean) => {
    const storage = await openNodeSqliteStorage(store.ws.database, {
      prefix:
        prefixFor(store.ws.identity) +
        (maintenance
          ? `${maintenance.kind}_${sha(store.ws.binding.workspace).slice(0, 16)}_`
          : ''),
    });
    try {
      return await Harness.open(
        storage,
        {
          models,
          registry,
          readOnly,
          now: clock,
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
  const newSession = async (key?: string) => {
    if (!selected) refuse('missing model selection');
    if (key) {
      if (!channel) refuse('not a channel runtime');
      authorizeModel();
      writer = await open(false);
      const id = await writer.commit(
        async (tx) => (await tx.doc(channelSessions, key, null)).conversation,
        ctx,
      );
      if (id) {
        const conv = await writer.conversation(id as Conversation['id'], ctx);
        const model = (await conv?.agent(ctx))?.model;
        if (
          model?.provider === selected.provider &&
          model.modelId === selected.modelId
        )
          return { ref: scopeOf(store.ws) + id };
      }
    }
    await inspectIdle();
    authorizeModel();
    writer ??= await open(false);
    const conv = await writer.createConversation(
      {
        ownership: { kind: 'ownerless' },
        agent: { model: selected, maxTurns: 6 },
        init: key
          ? async (tx, id) => {
              (await tx.doc(channelSessions, key, null)).conversation = id;
            }
          : undefined,
      },
      ctx,
    );
    return { ref: scopeOf(store.ws) + conv.id };
  };
  const jobSession = async (key: string, discard = false) => {
    if (!maintenance) refuse('not a maintenance runtime');
    writer = await open(false);
    const id = await writer.commit(
      async (tx) => (await tx.doc(jobSessions, key, null)).conversation,
      ctx,
    );
    if (discard) {
      if (id)
        await (
          await writer.conversation(id as Conversation['id'], ctx)
        )?.abort(ctx);
      return;
    }
    if (id) return id as Conversation['id'];
    await inspectIdle();
    authorizeModel();
    const conv = await writer.createConversation(
      {
        ownership: { kind: 'ownerless' },
        agent: {
          model: selected!,
          instructions: maintenance.instructions,
          maxTurns: 6,
        },
        init: async (tx, id) => {
          (await tx.doc(jobSessions, key, null)).conversation = id;
        },
      },
      ctx,
    );
    return conv.id;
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
        (maintenance ||
          channel ||
          duplicate.status === 'done' ||
          duplicate.status === 'unanswered')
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
    const guide = !previous
      ? (maintenance?.instructions ?? instructions(store.ws))
      : undefined;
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
    const proposals: Proposal[] = [];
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
            maintenance &&
            message.role === 'toolResult' &&
            message.toolName === 'memory_save' &&
            !message.isError
          ) {
            const output = message.content.find((part) => part.type === 'text');
            if (output)
              proposals.push(JSON.parse(output.text).proposal as Proposal);
          }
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
      ...(maintenance ? { proposals } : {}),
      usage: await active.usage(ctx),
    };
  };
  const abortChannelRequest = async (
    id: Conversation['id'],
    request: string,
  ) => {
    if (selected || maintenance)
      refuse('channel cancellation requires a model-free runtime');
    const conv = await harness?.conversation(id, ctx);
    const pending = await conv?.commit(
      (tx) => tx.submissionByRequest(id, request),
      ctx,
    );
    if (
      !pending ||
      pending.type !== 'input' ||
      pending.status === 'done' ||
      pending.status === 'unanswered'
    )
      return;
    store.ws.authorize();
    writer = await open(false);
    await (await writer.conversation(id, ctx))?.abort(ctx);
  };
  return {
    harness,
    close,
    turn,
    abortChannelRequest,
    newSession,
    reset,
    jobSession,
    tools: () => toolsAll,
  };
}
