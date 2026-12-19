import { MODEL_THINKING_LEVELS } from '@earendil-works/pi-ai/providers/model-schema';
import type { ModelThinkingLevel } from '@earendil-works/pi-ai';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, basename } from 'node:path';

export class Refusal extends Error {
  readonly code: string;

  constructor(message: string, code: string | ErrorOptions = 'refused') {
    super(message, typeof code === 'string' ? undefined : code);
    this.code = typeof code === 'string' ? code : 'refused';
  }
}
export function refuse(message: string, code?: string): never {
  throw new Refusal(message, code);
}
export const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export const digest = /^[a-f0-9]{64}$/;
export const sha = (bytes: string | Buffer) =>
  createHash('sha256').update(bytes).digest('hex');
export const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function stat(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (
    info &&
    (info.isSymbolicLink() ||
      (!info.isDirectory() && (!info.isFile() || info.nlink !== 1)))
  ) {
    refuse('unsafe workspace path');
  }
  return info;
}
export function folder(path: string, create = false) {
  if (create && !stat(path)) mkdirSync(path, { mode: 0o700 });
  if (!stat(path)?.isDirectory()) refuse('invalid workspace directory');
  return path;
}
export function bytes(path: string): Buffer | undefined {
  const info = stat(path);
  if (!info) return undefined;
  if (!info.isFile()) refuse('expected workspace file');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.nlink !== 1) refuse('unsafe workspace path');
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}
export function boundedBytes(path: string, limit: number) {
  if (!stat(path)) return undefined;
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.size > limit)
      refuse('invalid file or file exceeds size limit');
    const raw = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < raw.length) {
      const count = readSync(fd, raw, offset, raw.length - offset, null);
      if (!count) break;
      offset += count;
    }
    if (offset !== info.size) refuse('file changed while reading');
    return raw.subarray(0, offset);
  } finally {
    closeSync(fd);
  }
}

export function publish(
  path: string,
  data: string | Buffer,
  exclusive = false,
) {
  const tmp = join(dirname(path), `.hc-${randomUUID()}.tmp`);
  try {
    writeFileSync(tmp, data, { flag: 'wx', mode: 0o600 });
    if (exclusive) linkSync(tmp, path);
    else {
      stat(path);
      renameSync(tmp, path);
    }
  } finally {
    if (lstatSync(tmp, { throwIfNoEntry: false })) unlinkSync(tmp);
  }
}

// Local providers stay on the machine: a configured base URL must be loopback.
export function loopback(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    (url.protocol === 'http:' || url.protocol === 'https:') &&
    !url.username &&
    !url.password &&
    ['/', '/v1', '/v1/'].includes(url.pathname) &&
    !url.search &&
    !url.hash &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  );
}
export const registryName = /^[a-z][a-z0-9-]{0,31}$/;
const registryModelId = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,255}$/;
const hostedModel = /^[a-z0-9._-]+(?:\/[a-z0-9._:-]+)+$/i;
const modelApis = ['openai-completions', 'anthropic-messages'] as const;
export const memoryJobs = ['sleep'] as const;
export type BackgroundJob = (typeof memoryJobs)[number];
export const legacyMemoryJobs = [
  'extraction',
  'reflection',
  'journal',
] as const;
const backgroundKeys = ['sleep', ...legacyMemoryJobs] as const;
export interface RegistryModel {
  provider: string;
  modelId: string;
  contextWindow?: number;
  maxTokens?: number;
  api?: (typeof modelApis)[number];
}
export interface ModelTuning {
  reasoningEffort?: ModelThinkingLevel;
  outputTokens?: number;
}
export interface Identity {
  active: boolean;
  archived?: boolean;
  hosted: { enabled: boolean; models: string[] };
  model?: unknown;
  timezone?: string;
  background?: Partial<
    Record<
      | BackgroundJob
      | (typeof legacyMemoryJobs)[number]
      // The retired heartbeat key stays valid in legacy workspaces.
      | 'heartbeat',
      boolean | string
    >
  >;
}
export interface Binding {
  workspace: string;
  identity: string;
  root: string;
}
export interface WorkspacePolicy {
  id: string;
  policy: Identity;
  owner?: string;
  models: Record<string, RegistryModel>;
  modelTuning?: Record<string, ModelTuning>;
  defaultModel?: string;
  interactiveMaxTurns?: number;
}

// One interactive budget for the workspace; existing workspaces resolve the
// same default without a migration.
export const defaultInteractiveMaxTurns = 20;
export const interactiveMaxTurns = (config: WorkspacePolicy) =>
  config.interactiveMaxTurns ?? defaultInteractiveMaxTurns;

// A model ref is valid in the registry or in an identity selection. Unknown
// fields are refused so a typo is never silently ignored.
export function modelSpec(value: unknown): RegistryModel {
  if (!object(value))
    refuse('invalid model ref: expected provider and modelId');
  if (
    !Object.keys(value).every((key) =>
      ['provider', 'modelId', 'contextWindow', 'maxTokens', 'api'].includes(
        key,
      ),
    ) ||
    typeof value.provider !== 'string' ||
    !registryName.test(value.provider) ||
    typeof value.modelId !== 'string' ||
    !registryModelId.test(value.modelId)
  )
    refuse('invalid model ref: expected provider and modelId');
  const spec: RegistryModel = {
    provider: value.provider,
    modelId: value.modelId,
  };
  for (const key of ['contextWindow', 'maxTokens'] as const) {
    if (value[key] === undefined) continue;
    const number = value[key];
    if (
      typeof number !== 'number' ||
      !Number.isSafeInteger(number) ||
      number < 256 ||
      number > 10_000_000
    )
      refuse(`invalid model ${key}`);
    spec[key] = number;
  }
  if (value.api !== undefined) {
    if (!modelApis.includes(value.api as never)) refuse('invalid model api');
    spec.api = value.api as RegistryModel['api'];
  }
  return spec;
}

// Validate the complete workspace document before any read or write. Writes
// publish only after this passes, so an invalid update leaves the old file.
export function validateWorkspace(
  value: unknown,
): Omit<WorkspacePolicy, 'policy'> {
  if (!object(value) || value.version !== 2 || value.disposable !== true)
    refuse('expected disposable workspace, version 2');
  if (typeof value.id !== 'string' || !uuid.test(value.id))
    refuse('invalid workspace.id');
  if (!object(value.identities)) refuse('invalid identities');
  const models: Record<string, RegistryModel> = {};
  if (value.models !== undefined) {
    if (!object(value.models) || Object.keys(value.models).length > 64)
      refuse('invalid models registry');
    for (const [name, spec] of Object.entries(value.models)) {
      if (!registryName.test(name)) refuse('invalid models registry key');
      models[name] = modelSpec(spec);
    }
  }
  let modelTuning: WorkspacePolicy['modelTuning'];
  if (value.modelTuning !== undefined) {
    if (
      !object(value.modelTuning) ||
      Object.keys(value.modelTuning).length > 64
    )
      refuse('invalid model tuning');
    modelTuning = {};
    for (const [key, tuning] of Object.entries(value.modelTuning)) {
      const slash = key.indexOf('/');
      if (
        slash < 1 ||
        !registryName.test(key.slice(0, slash)) ||
        !registryModelId.test(key.slice(slash + 1)) ||
        !object(tuning) ||
        Object.keys(tuning).some(
          (field) => field !== 'reasoningEffort' && field !== 'outputTokens',
        )
      )
        refuse('invalid model tuning');
      const { reasoningEffort, outputTokens } = tuning;
      if (
        reasoningEffort !== undefined &&
        !MODEL_THINKING_LEVELS.includes(reasoningEffort as ModelThinkingLevel)
      )
        refuse('invalid reasoning effort');
      if (
        outputTokens !== undefined &&
        (typeof outputTokens !== 'number' ||
          !Number.isSafeInteger(outputTokens) ||
          outputTokens < 1)
      )
        refuse('invalid output tokens (expected a positive integer)');
      modelTuning[key] = {
        ...(reasoningEffort === undefined
          ? {}
          : { reasoningEffort: reasoningEffort as ModelThinkingLevel }),
        ...(outputTokens === undefined ? {} : { outputTokens }),
      };
    }
  }
  if (value.defaultModel !== undefined) {
    if (
      typeof value.defaultModel !== 'string' ||
      !Object.hasOwn(models, value.defaultModel)
    )
      refuse('invalid defaultModel (expected a registry name)');
  }
  if (value.interactiveMaxTurns !== undefined) {
    if (
      typeof value.interactiveMaxTurns !== 'number' ||
      !Number.isSafeInteger(value.interactiveMaxTurns) ||
      value.interactiveMaxTurns < 1
    )
      refuse('invalid interactiveMaxTurns (expected a positive integer)');
  }
  for (const [slug, spec] of Object.entries(value.identities)) {
    if (!/^[a-z][a-z0-9_]{0,31}$/.test(slug)) refuse('invalid identities key');
    if (!object(spec) || typeof spec.active !== 'boolean')
      refuse('invalid identities.active');
    if ('root' in spec) refuse('invalid identities.root (roots are derived)');
    if (spec.archived !== undefined && typeof spec.archived !== 'boolean')
      refuse('invalid identities.archived');
    if (!object(spec.hosted) || typeof spec.hosted.enabled !== 'boolean')
      refuse('invalid identities.hosted.enabled');
    if (
      !Array.isArray(spec.hosted.models) ||
      spec.hosted.models.some(
        (m) => typeof m !== 'string' || !hostedModel.test(m),
      )
    )
      refuse('invalid identities.hosted.models');
    if (spec.model !== undefined) {
      if (typeof spec.model === 'string') {
        if (!Object.hasOwn(models, spec.model))
          refuse('invalid identities.model (unknown registry name)');
      } else modelSpec(spec.model);
    }
    if (spec.background !== undefined) {
      if (
        !object(spec.background) ||
        Object.entries(spec.background).some(([kind, setting]) => {
          // Accept the retired flag in existing workspaces.
          if (kind === 'heartbeat') return typeof setting !== 'boolean';
          return (
            !backgroundKeys.includes(kind as (typeof backgroundKeys)[number]) ||
            (typeof setting !== 'boolean' &&
              (typeof setting !== 'string' || !Object.hasOwn(models, setting)))
          );
        })
      )
        refuse(
          'invalid identities.background setting (expected a flag or a background model name)',
        );
    }
    if (spec.timezone !== undefined) {
      if (
        typeof spec.timezone !== 'string' ||
        !/^[A-Za-z_+0-9/-]{1,64}$/u.test(spec.timezone)
      )
        refuse('invalid identities.timezone');
      try {
        new Intl.DateTimeFormat('en-GB', { timeZone: spec.timezone });
      } catch {
        refuse('invalid identities.timezone');
      }
    }
  }
  if (
    'owner' in value &&
    (typeof value.owner !== 'string' ||
      !Object.hasOwn(value.identities, value.owner))
  )
    refuse('invalid workspace.owner (expected a configured identity slug)');
  return {
    id: value.id,
    owner: typeof value.owner === 'string' ? value.owner : undefined,
    models,
    ...(modelTuning ? { modelTuning } : {}),
    ...(typeof value.defaultModel === 'string'
      ? { defaultModel: value.defaultModel }
      : {}),
    ...(typeof value.interactiveMaxTurns === 'number'
      ? { interactiveMaxTurns: value.interactiveMaxTurns }
      : {}),
  };
}
export function lockWorkspace(input: string) {
  const root = resolve(input);
  let real: string;
  try {
    real = realpathSync(root);
  } catch {
    refuse(
      'workspace path does not exist; check the path or run hc setup for a new workspace',
    );
  }
  if (!stat(root)?.isDirectory() || real !== root)
    refuse('invalid workspace path');
  // Child locks the parent's open file description (fd 3); the parent retains it until exit.
  const fd = openSync(root, 'r');
  try {
    const lock = spawnSync('flock', ['-n', '-E', '73', '3'], {
      stdio: ['ignore', 'ignore', 'ignore', fd],
    });
    if (lock.status === 73)
      refuse('workspace already has a writer', 'writer_busy');
    if (lock.status !== 0)
      refuse('workspace writer lock unavailable (requires util-linux flock)');
    let open = true;
    return {
      root,
      // Release the advisory lease explicitly; repeated close calls are harmless.
      close: () => {
        if (!open) return;
        open = false;
        closeSync(fd);
      },
    };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

export class Workspace {
  readonly binding: Binding;
  readonly identityRoot: string;
  readonly system: string;
  readonly state: string;
  readonly database: string;

  constructor(
    readonly root: string,
    readonly identity: string,
  ) {
    const { id } = this.config();
    this.binding = { workspace: id, identity, root: `identities/${identity}` };
    // Roots are derived from slugs, not configurable aliases or paths.
    const identities = join(root, 'identities');
    const system = join(root, 'system', 'hermitcrab');
    const registry = join(system, 'workspace-id');
    const previous = bytes(registry);
    if (previous && previous.toString() !== id)
      refuse('workspace binding changed');
    if (!previous) {
      folder(join(root, 'system'), true);
      folder(system, true);
      try {
        publish(registry, id, true);
      } catch {
        const current = bytes(registry);
        if (current?.toString() !== id) refuse('workspace binding changed');
      }
    }
    this.identityRoot = folder(join(folder(identities), identity));
    this.system = folder(system, true);
    this.state = folder(join(this.system, identity), true);
    this.database = join(this.system, 'pi.sqlite');
  }

  config(): WorkspacePolicy {
    let value: unknown;
    const raw = bytes(join(this.root, 'workspace.json'));
    try {
      value = JSON.parse(raw?.toString() ?? '');
    } catch {
      refuse('invalid workspace.json');
    }
    const validated = validateWorkspace(value);
    if (
      !Object.hasOwn(
        (value as { identities: object }).identities,
        this.identity,
      )
    )
      refuse('unknown identity');
    const identities = (value as { identities: Record<string, Identity> })
      .identities;
    const policy = identities[this.identity];
    if (!policy.active || policy.archived) refuse('identity disabled');
    return { ...validated, policy };
  }

  owner() {
    return this.config().owner;
  }

  authorize() {
    const { id, policy } = this.config();
    if (id !== this.binding.workspace) refuse('workspace binding changed');
    folder(dirname(this.identityRoot));
    folder(this.identityRoot);
    return policy;
  }
  checkDatabase() {
    folder(dirname(this.system));
    folder(this.system);
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      const path = this.database + suffix;
      const info = stat(path);
      if (info && !info.isFile()) refuse('invalid SQLite path');
    }
  }
}

export function filename(name: string) {
  return (
    name.length > 3 &&
    basename(name) === name &&
    !name.startsWith('.') &&
    name.endsWith('.md')
  );
}

function timeMs(at: number | Date) {
  const ms = at instanceof Date ? at.getTime() : at;
  if (!Number.isSafeInteger(ms) || ms < 0 || ms >= 253402300800000)
    refuse('invalid time');
  return ms;
}

// Calendar dates and times follow the identity's configured time zone.
// Formatters are comparatively expensive, so one is cached per time zone.
const dayFormats = new Map<string, Intl.DateTimeFormat>();
const timeFormats = new Map<string, Intl.DateTimeFormat>();

export function localDay(at: number | Date, timeZone = 'UTC') {
  let format = dayFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('sv-SE', {
      dateStyle: 'short',
      timeZone,
    });
    dayFormats.set(timeZone, format);
  }
  return format.format(timeMs(at));
}

export function localTime(at: number | Date, timeZone = 'UTC') {
  let format = timeFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('sv-SE', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    timeFormats.set(timeZone, format);
  }
  return format.format(timeMs(at));
}
