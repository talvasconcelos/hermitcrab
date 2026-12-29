import type { ModelRef } from '@earendil-works/pi-durable';
import { join } from 'node:path';
import {
  bytes,
  lockWorkspace,
  modelSpec,
  object,
  publish,
  refuse,
  registryName,
  validateWorkspace,
  type RegistryModel,
  type Workspace,
} from './workspace.js';

export const modelRef = (spec: RegistryModel): ModelRef => ({
  provider: spec.provider,
  modelId: spec.modelId,
});

// A configured identity model may be a registry name or an inline ref. The
// workspace default applies when the identity does not choose.
export function identityModel(ws: Workspace): {
  ref?: ModelRef;
  source: 'identity' | 'workspace default' | 'none';
  name?: string;
} {
  const config = ws.config();
  const value = config.policy.model;
  if (value !== undefined) {
    if (typeof value === 'string') {
      const spec = config.models[value];
      if (!spec) refuse(`unknown model name ${value}; run model list`);
      return { ref: modelRef(spec), source: 'identity', name: value };
    }
    return { ref: modelRef(modelSpec(value)), source: 'identity' };
  }
  if (config.defaultModel) {
    const spec = config.models[config.defaultModel];
    if (!spec) refuse('invalid default model');
    return {
      ref: modelRef(spec),
      source: 'workspace default',
      name: config.defaultModel,
    };
  }
  return { source: 'none' };
}

export function namedModel(ws: Workspace, name: string): ModelRef {
  const config = ws.config();
  if (!Object.hasOwn(config.models, name))
    refuse(`unknown model name ${name}; run model list`);
  return modelRef(config.models[name]);
}

export function sleepModel(
  ws: Workspace,
  effectiveModel: () => ModelRef,
): ModelRef | undefined {
  const setting = ws.authorize().background?.sleep;
  if (!setting) return undefined;
  return typeof setting === 'string'
    ? namedModel(ws, setting)
    : effectiveModel();
}

export function configuredModel(ws: Workspace): ModelRef {
  const selected = identityModel(ws).ref;
  if (!selected)
    refuse(
      'no model configured; run model add NAME PROVIDER MODEL or model set-default NAME',
    );
  return selected;
}

function read(ws: Workspace): Record<string, unknown> {
  let value: unknown;
  const raw = bytes(join(ws.root, 'workspace.json'));
  try {
    value = JSON.parse(raw?.toString() ?? '');
  } catch {
    refuse('invalid workspace.json');
  }
  validateWorkspace(value);
  if (!object(value)) refuse('invalid workspace.json');
  return value;
}

// Mutate only a caller-owned copy and publish after full validation, so an
// invalid update leaves the previous settings untouched.
export function mutateWorkspace(
  ws: Workspace,
  change: (value: Record<string, unknown>) => void,
) {
  ws.authorize();
  // Settings have their own short lease; the gateway keeps the runtime lease.
  const lock = lockWorkspace(ws.system);
  try {
    ws.authorize();
    const value = read(ws);
    change(value);
    validateWorkspace(value);
    publish(
      join(ws.root, 'workspace.json'),
      JSON.stringify(value, null, 2) + '\n',
    );
  } finally {
    lock.close();
  }
}

export function listModels(ws: Workspace) {
  const config = ws.config();
  const selected = identityModel(ws);
  return Object.entries(config.models)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, spec]) => ({
      name,
      provider: spec.provider,
      modelId: spec.modelId,
      contextWindow: spec.contextWindow,
      maxTokens: spec.maxTokens,
      api: spec.api,
      default: config.defaultModel === name,
      selected:
        selected.name !== undefined
          ? selected.name === name
          : selected.ref?.provider === spec.provider &&
            selected.ref?.modelId === spec.modelId,
    }));
}

export function addModel(
  ws: Workspace,
  name: string,
  spec: unknown,
  makeDefault = false,
) {
  if (!registryName.test(name))
    refuse('invalid model name (lowercase letters, digits, hyphen)');
  const parsed = modelSpec(spec);
  mutateWorkspace(ws, (value) => {
    const models = (value.models ??= {});
    if (!object(models)) refuse('invalid models registry');
    if (Object.hasOwn(models, name)) refuse('model name already exists');
    models[name] = parsed;
    if (makeDefault) value.defaultModel = name;
  });
  return { name, ...parsed, default: makeDefault };
}

export function removeModel(ws: Workspace, name: string) {
  mutateWorkspace(ws, (value) => {
    const models = value.models;
    if (!object(models) || !Object.hasOwn(models, name))
      refuse('model not found');
    if (value.defaultModel === name) refuse('cannot remove the default model');
    for (const [slug, identity] of Object.entries(
      (value.identities ?? {}) as Record<string, unknown>,
    )) {
      if (
        object(identity) &&
        (identity.model === name ||
          (object(identity.background) &&
            Object.values(identity.background).includes(name)))
      )
        refuse(`model is selected by identity ${slug}`);
    }
    delete models[name];
  });
  return { name, status: 'removed' };
}

export function setDefaultModel(ws: Workspace, name: string | undefined) {
  mutateWorkspace(ws, (value) => {
    if (name === undefined) delete value.defaultModel;
    else {
      const models = value.models;
      if (!object(models) || !Object.hasOwn(models, name))
        refuse('model not found');
      value.defaultModel = name;
    }
  });
  return {
    default: name ?? null,
    affects: 'new sessions only; existing sessions keep their bound model',
  };
}

export function setIdentityModel(
  ws: Workspace,
  slug: string,
  name: string | undefined,
) {
  mutateWorkspace(ws, (value) => {
    const identities = (value.identities ?? {}) as Record<string, unknown>;
    const identity = Object.hasOwn(identities, slug)
      ? identities[slug]
      : undefined;
    if (!object(identity)) refuse('unknown identity');
    if (name === undefined) delete identity.model;
    else {
      const models = value.models;
      if (!object(models) || !Object.hasOwn(models, name))
        refuse('model not found');
      identity.model = name;
    }
  });
  return {
    identity: slug,
    model: name ?? null,
    affects: 'new sessions only; existing sessions keep their bound model',
  };
}
