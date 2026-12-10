import {
  createProvider,
  type MutableModels,
  type Provider,
} from '@earendil-works/pi-ai/models';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { builtinProviders } from '@earendil-works/pi-ai/providers/all';
import { OpenAICompletionsCompatSchema } from '@earendil-works/pi-ai/providers/compat-schema';
import {
  ModelInputModalitySchema,
  ThinkingLevelMapSchema,
} from '@earendil-works/pi-ai/providers/model-schema';
import {
  arr,
  bool,
  compile,
  int,
  lit,
  map,
  obj,
  opt,
  str,
} from '@earendil-works/pi-schema';
import { join } from 'node:path';
import {
  boundedBytes,
  loopback,
  refuse,
  registryName,
  type Workspace,
} from './workspace.js';

// Durable takes a Models registry. Pi's full models.json loader belongs to the coding agent.
const localConfig = compile(
  obj({
    $schema: opt(str()),
    providers: map(
      obj({
        name: opt(str({ minLength: 1 })),
        api: lit('openai-completions'),
        baseUrl: str(),
        apiKey: str({ pattern: '^[!-~]+$', maxLength: 4096 }),
        compat: opt(OpenAICompletionsCompatSchema),
        models: arr(
          obj({
            id: str({ minLength: 1 }),
            name: opt(str({ minLength: 1 })),
            contextWindow: opt(int({ minimum: 1 })),
            maxTokens: opt(int({ minimum: 1 })),
            input: opt(arr(ModelInputModalitySchema)),
            reasoning: opt(bool()),
            thinkingLevelMap: opt(ThinkingLevelMapSchema),
            compat: opt(OpenAICompletionsCompatSchema),
          }),
          { minItems: 1 },
        ),
      }),
    ),
  }),
);

function configuredLocal(ws: Workspace) {
  const path = join(ws.root, 'models.json');
  const raw = boundedBytes(path, 256 * 1024);
  if (!raw) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw.toString('utf8'));
  } catch {
    refuse('invalid models.json');
  }
  if (!localConfig.check(value))
    refuse(
      'invalid models.json; expected Pi OpenAI-compatible loopback configuration',
    );
  return Object.entries(value.providers);
}

// The other Pi adapters need an upstream transport hook before they can send workspace data.
const guardedApis = new Set([
  'anthropic-messages',
  'azure-openai-responses',
  'mistral-conversations',
  'openai-codex-responses',
  'openai-completions',
  'openai-responses',
  'pi-messages',
]);

export function supportsGuardedTransport(api: string) {
  return guardedApis.has(api);
}

function guardProvider(
  provider: Provider,
  fetch: typeof globalThis.fetch,
): Provider {
  const transport = (
    api: string,
    headers?: Record<string, string | null | undefined>,
  ) => {
    if (!supportsGuardedTransport(api))
      refuse(`Pi adapter ${api} does not support guarded transport`);
    // Codex's default WebSocket transport does not use the fetch guard.
    return api === 'openai-codex-responses'
      ? {
          fetch,
          transport: 'sse' as const,
          headers: { originator: 'HermitCrab', ...headers },
        }
      : { fetch };
  };
  return {
    ...provider,
    stream: (model, context, options) =>
      provider.stream(model, context, {
        ...options!,
        ...transport(model.api, { ...model.headers, ...options?.headers }),
      }),
    streamSimple: (model, context, options) =>
      provider.streamSimple(model, context, {
        ...options,
        ...transport(model.api, { ...model.headers, ...options?.headers }),
      }),
  };
}

export function registerAll(
  models: MutableModels,
  ws: Workspace,
  fetch?: typeof globalThis.fetch,
) {
  const builtin = builtinProviders();
  const local = new Set<string>();
  for (const [id, config] of configuredLocal(ws)) {
    if (
      !registryName.test(id) ||
      id === 'scripted' ||
      builtin.some((p) => p.id === id)
    )
      refuse('models.json requires a distinct local provider ID');
    const { name, baseUrl, apiKey, api, compat } = config;
    if (!loopback(baseUrl))
      refuse('models.json baseUrl must be an http(s) loopback URL');
    if (apiKey.includes('$') || apiKey.startsWith('!'))
      refuse('models.json requires a literal local API key');
    if (
      new Set(config.models.map(({ id }) => id)).size !== config.models.length
    )
      refuse('models.json contains duplicate model IDs');
    const provider = createProvider({
      id,
      name,
      baseUrl,
      auth: {
        apiKey: {
          name: name ?? id,
          resolve: async () => ({ auth: { apiKey } }),
        },
      },
      models: config.models.map((model) => ({
        name: model.id,
        input: ['text'],
        reasoning: false,
        contextWindow: 128000,
        maxTokens: 16384,
        ...model,
        api,
        provider: id,
        baseUrl,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        compat: { ...compat, ...model.compat },
      })),
      api: openAICompletionsApi(),
    });
    models.setProvider(fetch ? guardProvider(provider, fetch) : provider);
    local.add(id);
  }
  for (const provider of builtin)
    if (provider.getModels().length || provider.refreshModels)
      models.setProvider(fetch ? guardProvider(provider, fetch) : provider);
  return local;
}

export function hostedAllowed(
  policy: { hosted: { enabled: boolean; models: string[] } },
  selected: { provider: string; modelId: string },
) {
  if (!policy.hosted.enabled) return false;
  if (policy.hosted.models.includes(`${selected.provider}/${selected.modelId}`))
    return true;
  // Some OpenRouter routes are written as `openrouter/<model>`, which is also
  // the stored short form for provider `openrouter`. Accept only that shape: a
  // direct-provider grant such as `anthropic/<model>` must never authorize the
  // same model id through OpenRouter.
  return (
    selected.provider === 'openrouter' &&
    selected.modelId.startsWith('openrouter/') &&
    policy.hosted.models.includes(selected.modelId)
  );
}
