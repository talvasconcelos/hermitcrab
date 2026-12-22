import { basename, dirname, join } from 'node:path';
import { bytes, object, publish, refuse, stat } from './workspace.js';

export type RevisionModel = { provider: string; modelId: string };
export type RevisionDetail = {
  reason?: string;
  source?: string;
  model?: RevisionModel;
  action?: string;
  at?: string;
};

const reasons = (value: unknown): string | undefined => {
  if (value === undefined) return undefined;
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 500 ||
    /[\u0000-\u001f\u007f]/u.test(value)
  )
    refuse('invalid revision reason');
  return value.trim();
};

const sources = (value: unknown): string | undefined => {
  if (value === undefined) return undefined;
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 500 ||
    /[\u0000\r\n]/u.test(value)
  )
    refuse('invalid revision source');
  return value.trim();
};

const actions = (value: unknown): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^[a-z][a-z-]{0,31}$/u.test(value))
    refuse('invalid revision action');
  return value;
};

const models = (value: unknown): RevisionModel | undefined => {
  if (value === undefined) return undefined;
  if (
    !object(value) ||
    Object.keys(value).some((key) => !['provider', 'modelId'].includes(key)) ||
    typeof value.provider !== 'string' ||
    !value.provider.trim() ||
    typeof value.modelId !== 'string' ||
    !value.modelId.trim()
  )
    refuse('invalid revision model');
  return { provider: value.provider, modelId: value.modelId };
};

const timestamps = (value: unknown): string | undefined => {
  if (value === undefined) return undefined;
  if (
    typeof value !== 'string' ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString() !== value
  )
    refuse('invalid revision time');
  return value;
};

export function normalizeRevisionDetail(
  value: RevisionDetail | undefined,
): RevisionDetail | undefined {
  if (value === undefined) return undefined;
  if (!object(value)) refuse('invalid revision detail');
  const detail: RevisionDetail = {};
  const reason = reasons(value.reason);
  const source = sources(value.source);
  const model = models(value.model);
  const action = actions(value.action);
  const at = timestamps(value.at);
  if (reason !== undefined) detail.reason = reason;
  if (source !== undefined) detail.source = source;
  if (model !== undefined) detail.model = model;
  if (action !== undefined) detail.action = action;
  if (at !== undefined) detail.at = at;
  return Object.keys(detail).length ? detail : undefined;
}

function metaPath(dir: string) {
  return join(dirname(dir), `${basename(dir)}.json`);
}

function readMetaFile(dir: string) {
  const raw = bytes(metaPath(dir));
  if (!raw) return {};
  let value: unknown;
  try {
    value = JSON.parse(raw.toString());
  } catch {
    refuse('invalid revision metadata');
  }
  if (
    !object(value) ||
    value.version !== 1 ||
    Object.keys(value).some((key) => !['version', 'revisions'].includes(key)) ||
    !object(value.revisions)
  )
    refuse('invalid revision metadata');
  const revisions: Record<string, RevisionDetail> = {};
  for (const [order, detail] of Object.entries(value.revisions)) {
    if (!/^[0-9]{12}$/u.test(order)) refuse('invalid revision metadata');
    const normalized = normalizeRevisionDetail(detail as RevisionDetail);
    if (!normalized) refuse('invalid revision metadata');
    revisions[order] = normalized;
  }
  return revisions;
}

export function writeRevisionDetail(
  dir: string,
  order: number,
  value: RevisionDetail | undefined,
) {
  const detail = normalizeRevisionDetail(value);
  if (!detail) return;
  const revisions = readMetaFile(dir);
  const key = String(order).padStart(12, '0');
  if (revisions[key]) {
    if (JSON.stringify(revisions[key]) !== JSON.stringify(detail))
      refuse('invalid revision metadata');
    return;
  }
  revisions[key] = detail;
  publish(metaPath(dir), JSON.stringify({ version: 1, revisions }));
}

export function readRevisionDetail(
  dir: string,
  order: number,
): RevisionDetail | undefined {
  const revisions = readMetaFile(dir);
  return revisions[String(order).padStart(12, '0')];
}

export function revisionMetaPath(dir: string) {
  return metaPath(dir);
}

export function revisionMetaExists(dir: string) {
  return Boolean(stat(metaPath(dir)));
}
