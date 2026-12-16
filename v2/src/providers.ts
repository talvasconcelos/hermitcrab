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

export function configuredLocal(ws: Workspace) {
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

export const supportedHostedModelIds = [
  'deepseek/deepseek-v4.1-flash',
  'thinkingmachines/inkling-2-mini',
] as const;

export function isSupportedHostedModel(modelId: string) {
  return (supportedHostedModelIds as readonly string[]).includes(modelId);
}

export type ProviderFailureKind =
  'connectivity' | 'auth' | 'rate_limit' | 'timeout' | 'unknown';

export const providerRequestTimeoutMs = 90_000;

export function classifyProviderFailure(error: unknown): {
  kind: ProviderFailureKind;
  message: string;
} {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== undefined; depth++) {
    if (typeof current === 'string') {
      parts.push(current);
      break;
    }
    if (current instanceof Error) {
      parts.push(current.name, current.message);
      if ('code' in current && typeof current.code === 'string')
        parts.push(current.code);
      if ('status' in current && typeof current.status === 'number')
        parts.push(String(current.status));
      current = current.cause;
      continue;
    }
    if (typeof current === 'object' && current !== null) {
      if ('code' in current && typeof current.code === 'string')
        parts.push(current.code);
      if ('status' in current && typeof current.status === 'number')
        parts.push(String(current.status));
      current = 'cause' in current ? current.cause : undefined;
      continue;
    }
    break;
  }
  const text = parts.join(' ');
  const patterns: [ProviderFailureKind, RegExp][] = [
    [
      'timeout',
      /\b(?:timeout|timed out|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|operation was aborted due to timeout)\b|\bTimeoutError\b/iu,
    ],
    [
      'connectivity',
      /\b(?:ECONNREFUSED|ENOTFOUND|ECONNRESET|EHOSTUNREACH|EAI_AGAIN|ENETUNREACH)\b|fetch failed|network error/iu,
    ],
    ['rate_limit', /\b429\b|rate[ _-]?limit|too many requests/iu],
    [
      'auth',
      /\b(?:401|403)\b|unauthori[sz]ed|forbidden|invalid[_ ]?api[_ ]?key|authentication|credentials/iu,
    ],
  ];
  const kind =
    patterns.find(([, pattern]) => pattern.test(text))?.[0] ?? 'unknown';
  const messages: Record<ProviderFailureKind, string> = {
    connectivity:
      'Model endpoint unreachable (connectivity failure). Check the endpoint and network connection.',
    auth: 'Provider rejected the credentials (authentication failure). Check provider login or API key.',
    rate_limit: 'Provider rate limit reached (HTTP 429). Wait and retry later.',
    timeout: 'Model request timed out before an answer completed.',
    unknown: 'Model request failed before an answer completed.',
  };
  return { kind, message: messages[kind] };
}

export async function boundedProviderFetch(
  fetchImpl: typeof fetch,
  input: Parameters<typeof fetch>[0],
  init: RequestInit | undefined,
  extra: AbortSignal | undefined,
  timeoutMs = providerRequestTimeoutMs,
) {
  const deadline = AbortSignal.timeout(timeoutMs);
  const signals = [init?.signal, extra, deadline].filter(
    (value): value is AbortSignal => value != null,
  );
  const signal = signals.length === 1 ? signals[0] : AbortSignal.any(signals);
  try {
    return await fetchImpl(input, { ...init, signal });
  } catch (error) {
    if (deadline.aborted && !init?.signal?.aborted && !extra?.aborted) {
      const timeout = new Error('model request timed out');
      timeout.name = 'TimeoutError';
      throw timeout;
    }
    throw error;
  }
}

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

export function sleepDisclosure(model: { provider: string; modelId: string }) {
  return {
    text: `${model.provider}/${model.modelId} runs online and may charge for usage.\nSleep would send combined settled chat, tool failures and relevant notes from this identity to that model.\nAllowing also adds this model to this identity's hosted chat consent.`,
    question: 'Allow this model to receive Sleep evidence? (yes/no)',
    refusal: 'Hosted Sleep access was not granted. Sleep was not changed.',
  };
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
