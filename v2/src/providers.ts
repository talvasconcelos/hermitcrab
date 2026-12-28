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

type StructuredProviderCause = {
  name?: string;
  code?: string | number;
  status?: number;
};

// Default model limits for loopback providers configured in models.json.
const localDefaultContextWindow = 128_000;
const localDefaultMaxTokens = 16_384;
const providerFailureDiagnosticType = 'hermitcrab.provider_failure';
const providerFailureMaxDepth = 4;
const providerFailureMaxCauses = 16;
const failureTimeout = 1;
const failureConnectivity = 2;
const failureRateLimit = 4;
const failureAuth = 8;

function failureNameFlags(value: string) {
  switch (value) {
    case 'TimeoutError':
      return failureTimeout;
    default:
      return 0;
  }
}

function failureCodeFlags(value: string) {
  switch (value) {
    case 'ETIMEDOUT':
    case 'UND_ERR_CONNECT_TIMEOUT':
    case 'UND_ERR_HEADERS_TIMEOUT':
    case 'UND_ERR_BODY_TIMEOUT':
      return failureTimeout;
    case 'ECONNREFUSED':
    case 'ENOTFOUND':
    case 'ECONNRESET':
    case 'EHOSTUNREACH':
    case 'EAI_AGAIN':
    case 'ENETUNREACH':
      return failureConnectivity;
    case '429':
    case 'rate_limit':
    case 'rate_limit_exceeded':
    case 'too_many_requests':
      return failureRateLimit;
    case '401':
    case '403':
    case 'invalid_api_key':
    case 'authentication_error':
    case 'unauthorized':
    case 'forbidden':
    case 'credentials':
      return failureAuth;
    default:
      return 0;
  }
}

function failureStatusFlags(value: number) {
  switch (value) {
    case 401:
    case 403:
      return failureAuth;
    case 429:
      return failureRateLimit;
    case 408:
      return failureTimeout;
    default:
      return 0;
  }
}

function structuredProviderCauses(error: unknown): StructuredProviderCause[] {
  const causes: StructuredProviderCause[] = [];
  const seen = new Set<object>();
  const walk = (value: unknown, depth: number) => {
    if (
      depth >= providerFailureMaxDepth ||
      causes.length >= providerFailureMaxCauses ||
      value === null ||
      typeof value !== 'object' ||
      seen.has(value)
    )
      return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) walk(item, depth + 1);
      return;
    }
    const record = value as Record<string, unknown>;
    const read = (key: string): unknown => {
      try {
        return record[key];
      } catch {
        return undefined;
      }
    };
    const cause: StructuredProviderCause = {};
    const name = read('name');
    const code = read('code');
    const status = read('status');
    if (typeof name === 'string') cause.name = name;
    if (typeof code === 'string' || typeof code === 'number') cause.code = code;
    if (typeof status === 'number') cause.status = status;
    if (
      causes.length < providerFailureMaxCauses &&
      (cause.name !== undefined ||
        cause.code !== undefined ||
        cause.status !== undefined)
    )
      causes.push(cause);
    walk(read('cause'), depth + 1);
    const nested = read('error');
    if (nested && typeof nested === 'object') walk(nested, depth + 1);
    const detail = read('details');
    if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
      const details = detail as Record<string, unknown>;
      try {
        if (Array.isArray(details.causes)) walk(details.causes, depth + 1);
        if (
          causes.length < providerFailureMaxCauses &&
          typeof details.status === 'number'
        )
          causes.push({ status: details.status });
        if (
          causes.length < providerFailureMaxCauses &&
          typeof details.errorCode === 'string'
        )
          causes.push({ code: details.errorCode });
      } catch {
        // Ignore hostile details objects.
      }
    }
  };
  walk(error, 0);
  return causes;
}

function boundedProviderCauses(error: unknown): StructuredProviderCause[] {
  const causes: StructuredProviderCause[] = [];
  for (const cause of structuredProviderCauses(error)) {
    const safe: StructuredProviderCause = {};
    if (cause.name !== undefined && failureNameFlags(cause.name) !== 0)
      safe.name = cause.name;
    if (typeof cause.code === 'string') {
      if (failureCodeFlags(cause.code) !== 0) safe.code = cause.code;
    } else if (typeof cause.code === 'number') {
      const value = String(cause.code);
      if (failureCodeFlags(value) !== 0) safe.code = value;
    }
    if (
      typeof cause.status === 'number' &&
      Number.isSafeInteger(cause.status) &&
      cause.status >= 100 &&
      cause.status <= 599
    )
      safe.status = cause.status;
    if (
      safe.name !== undefined ||
      safe.code !== undefined ||
      safe.status !== undefined
    )
      causes.push(safe);
  }
  return causes;
}

type ProviderFailureCapture = {
  begin(): void;
  response(status: number): void;
  error(value: unknown): void;
  causes(): StructuredProviderCause[];
};

function providerFailureCapture(): ProviderFailureCapture {
  let causes: StructuredProviderCause[] = [];
  const add = (cause: StructuredProviderCause) => {
    if (
      causes.length >= providerFailureMaxCauses ||
      causes.some(
        (existing) =>
          existing.name === cause.name &&
          existing.code === cause.code &&
          existing.status === cause.status,
      )
    )
      return;
    causes.push(cause);
  };
  return {
    begin() {
      // Retries within one stream accumulate their causes until the error event.
    },
    response(status) {
      if (Number.isSafeInteger(status) && status >= 400 && status <= 599)
        add({ status });
    },
    error(value) {
      for (const cause of boundedProviderCauses(value)) add(cause);
    },
    causes: () => causes.map((cause) => ({ ...cause })),
  };
}

function capturingFetch(
  fetchImpl: typeof globalThis.fetch,
  capture: ProviderFailureCapture,
): typeof globalThis.fetch {
  return async (input, init) => {
    capture.begin();
    try {
      const response = await fetchImpl(input, init);
      capture.response(response.status);
      return response;
    } catch (error) {
      capture.error(error);
      throw error;
    }
  };
}

function withProviderFailureDiagnostic<T extends object>(
  stream: T,
  capture: ProviderFailureCapture,
): T {
  const target = stream as unknown as { push: (event: unknown) => void };
  const push = target.push.bind(stream);
  const patched = (event: unknown) => {
    if (
      event &&
      typeof event === 'object' &&
      'type' in event &&
      event.type === 'error'
    ) {
      const failure = event as {
        error?: { diagnostics?: unknown[] };
      };
      const causes = capture.causes();
      if (causes.length && failure.error && typeof failure.error === 'object') {
        const diagnostics = Array.isArray(failure.error.diagnostics)
          ? failure.error.diagnostics
          : [];
        if (
          !diagnostics.some(
            (item) =>
              item &&
              typeof item === 'object' &&
              'type' in item &&
              item.type === providerFailureDiagnosticType,
          )
        ) {
          try {
            failure.error.diagnostics = [
              ...diagnostics,
              {
                type: providerFailureDiagnosticType,
                timestamp: Date.now(),
                details: { version: 1, causes },
              },
            ];
          } catch {
            // Frozen error objects still propagate the original failure event.
          }
        }
      }
    }
    push(event);
  };
  try {
    target.push = patched;
  } catch {
    // Frozen streams cannot be instrumented; keep the original stream.
  }
  return stream;
}

export const providerRequestTimeoutMs = 90_000;
export const sleepRequestTimeoutMs = 240_000;

export function classifyProviderFailure(error: unknown): {
  kind: ProviderFailureKind;
  message: string;
} {
  let flags = 0;
  for (const cause of structuredProviderCauses(error)) {
    if (cause.name !== undefined) flags |= failureNameFlags(cause.name);
    if (cause.code !== undefined) flags |= failureCodeFlags(String(cause.code));
    if (cause.status !== undefined) flags |= failureStatusFlags(cause.status);
  }
  let kind: ProviderFailureKind = 'unknown';
  if (flags & failureTimeout) kind = 'timeout';
  else if (flags & failureAuth) kind = 'auth';
  else if (flags & failureRateLimit) kind = 'rate_limit';
  else if (flags & failureConnectivity) kind = 'connectivity';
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
    if (deadline.aborted && error === deadline.reason) {
      const timeout = new Error('model request timed out', { cause: error });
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
  fetch?: typeof globalThis.fetch,
): Provider {
  if (!fetch) {
    const unavailable = (model: { api: string }) => {
      if (!supportsGuardedTransport(model.api))
        refuse(`Pi adapter ${model.api} does not support guarded transport`);
      refuse('guarded model transport was not configured');
    };
    return {
      ...provider,
      stream: (model) => unavailable(model),
      streamSimple: (model) => unavailable(model),
    };
  }
  const transport = (
    api: string,
    headers: Record<string, string | null | undefined> | undefined,
    activeFetch: typeof globalThis.fetch,
  ) => {
    if (!supportsGuardedTransport(api))
      refuse(`Pi adapter ${api} does not support guarded transport`);
    // Codex's default WebSocket transport does not use the fetch guard.
    return api === 'openai-codex-responses'
      ? {
          fetch: activeFetch,
          transport: 'sse' as const,
          headers: { originator: 'HermitCrab', ...headers },
        }
      : { fetch: activeFetch };
  };
  return {
    ...provider,
    stream: (model, context, options) => {
      const capture = providerFailureCapture();
      const activeFetch = capturingFetch(fetch, capture);
      return withProviderFailureDiagnostic(
        provider.stream(model, context, {
          ...options!,
          ...transport(
            model.api,
            { ...model.headers, ...options?.headers },
            activeFetch,
          ),
        }),
        capture,
      );
    },
    streamSimple: (model, context, options) => {
      const capture = providerFailureCapture();
      const activeFetch = capturingFetch(fetch, capture);
      return withProviderFailureDiagnostic(
        provider.streamSimple(model, context, {
          ...options,
          ...transport(
            model.api,
            { ...model.headers, ...options?.headers },
            activeFetch,
          ),
        }),
        capture,
      );
    },
  };
}

export function registerAll(
  models: MutableModels,
  ws: Workspace,
  fetch?: typeof globalThis.fetch,
) {
  const builtin = builtinProviders();
  const local = new Set<string>();
  const localProviders: { id: string; provider: Provider }[] = [];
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
        contextWindow: localDefaultContextWindow,
        maxTokens: localDefaultMaxTokens,
        ...model,
        api,
        provider: id,
        baseUrl,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        compat: { ...compat, ...model.compat },
      })),
      api: openAICompletionsApi(),
    });
    localProviders.push({ id, provider });
  }
  for (const { id, provider } of localProviders) {
    models.setProvider(guardProvider(provider, fetch));
    local.add(id);
  }
  for (const provider of builtin)
    if (provider.getModels().length || provider.refreshModels)
      models.setProvider(guardProvider(provider, fetch));
  return local;
}

export function sleepDisclosure(model: { provider: string; modelId: string }) {
  return {
    text: `${model.provider}/${model.modelId} runs online and may charge for usage.\nSleep would send combined settled chat, tool failures and relevant notes from this identity to that model.\nAllowing also adds this model to this identity's hosted chat consent.`,
    question: 'Allow this model to receive Sleep evidence?',
    refusal: 'Hosted Sleep access was not granted. Sleep was not changed.',
  };
}

export function hostedAllowed(
  policy: { hosted: { enabled: boolean; models: string[] } },
  selected: { provider: string; modelId: string },
) {
  if (!policy.hosted.enabled) return false;
  // Consent entries use the single canonical provider/model route. A second
  // spelling such as the bare `openrouter/<model>` would silently authorize a
  // distinct model id that happens to begin with `openrouter/`.
  return policy.hosted.models.includes(
    `${selected.provider}/${selected.modelId}`,
  );
}
