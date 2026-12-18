import { randomUUID } from 'node:crypto';
import { readdirSync, renameSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Audit } from './audit.js';
import { allow } from './policy.js';
import {
  boundedBytes,
  digest,
  folder,
  object,
  publish,
  refuse,
  sha,
  uuid,
  Workspace,
} from './workspace.js';

export const approvalActions = ['purge', 'import', 'shell-effect'] as const;
export type ApprovalAction = (typeof approvalActions)[number];

export const approvalAction = (value: string): ApprovalAction => {
  if (!(approvalActions as readonly string[]).includes(value))
    refuse('invalid approval action');
  return value as ApprovalAction;
};
export const archiveLimit = 32 * 1024 * 1024;
const lifetime = 60 * 60 * 1000;

export const argsDigest = (args: readonly string[]) =>
  sha(JSON.stringify(args));

// An approval is one identity-bound, action-bound, single-use token for work that is
// irreversible or wider than the identity root. Only the owner identity can mint or
// spend one; a non-owner identity has no approval path at all. The token is consumed
// by renaming it before the action runs, so a restart cannot replay it.
export function approve(
  ws: Workspace,
  audit: Audit,
  action: ApprovalAction,
  args: readonly string[],
) {
  allow(ws, 'admin');
  approvalAction(action);
  if (!args.length || args.length > 4 || args.some((item) => item.length > 500))
    refuse('invalid approval arguments');
  if (
    action === 'shell-effect' &&
    (args.length !== 4 ||
      !args[1] ||
      !digest.test(args[2]) ||
      !(args[0] === 'delete'
        ? args[3] === '-'
        : args[0] === 'replace' && digest.test(args[3])))
  )
    refuse(
      'expected shell-effect replace PATH OLD_HASH NEW_HASH or delete PATH OLD_HASH -',
    );
  if (action === 'import' && args.length !== 1) refuse('expected import PATH');
  const value = {
    version: 1,
    id: randomUUID(),
    workspace: ws.binding.workspace,
    identity: ws.identity,
    action,
    args: argsDigest(
      action === 'import'
        ? [
            resolve(args[0]),
            sha(
              boundedBytes(args[0], archiveLimit) ??
                refuse('archive not found'),
            ),
          ]
        : args,
    ),
    expires: new Date(Date.now() + lifetime).toISOString(),
  };
  const dir = folder(join(ws.system, 'approvals'), true);
  // A consumed token is recorded in the audit ledger and an expired one can no
  // longer be spent, so neither has to stay on disk for the workspace lifetime.
  const validTokenName = (name: string) =>
    /^[a-f0-9-]{36}\.json(?:\.used)?$/u.test(name) &&
    uuid.test(name.slice(0, 36));
  for (const name of readdirSync(dir)) {
    if (!validTokenName(name)) continue;
    if (name.endsWith('.used')) {
      try {
        unlinkSync(join(dir, name));
      } catch {
        // Another process may already have removed the marker.
      }
      continue;
    }
    let row: unknown;
    try {
      row = JSON.parse(boundedBytes(join(dir, name), 8192)?.toString() ?? '');
    } catch {
      row = undefined;
    }
    if (
      !object(row) ||
      typeof row.expires !== 'string' ||
      !(Date.parse(row.expires) > Date.now())
    ) {
      try {
        unlinkSync(join(dir, name));
      } catch {
        // Another process may already have removed the expired token.
      }
    }
  }
  publish(join(dir, `${value.id}.json`), JSON.stringify(value, null, 2), true);
  audit.record('approval.issued', {
    identity: ws.identity,
    action,
    approval: value.id,
    args: value.args,
  });
  return value;
}

export function consume(
  ws: Workspace,
  audit: Audit,
  action: ApprovalAction,
  args: readonly string[],
  token: string,
) {
  allow(ws, 'admin');
  if (!uuid.test(token)) refuse('invalid approval token');
  const dir = folder(join(ws.system, 'approvals'), true);
  const path = join(dir, `${token}.json`);
  const raw = boundedBytes(path, 8192);
  if (!raw) refuse('approval not found or already used');
  let value: unknown;
  try {
    value = JSON.parse(raw.toString());
  } catch {
    refuse('invalid approval');
  }
  if (
    !object(value) ||
    value.version !== 1 ||
    value.id !== token ||
    value.workspace !== ws.binding.workspace ||
    value.identity !== ws.identity ||
    value.action !== action ||
    value.args !== argsDigest(args) ||
    typeof value.expires !== 'string' ||
    !(Date.parse(value.expires) > Date.now())
  )
    refuse('approval does not match this action');
  try {
    renameSync(path, `${path}.used`);
  } catch {
    refuse('approval not found or already used');
  }
  audit.record('approval.used', {
    identity: ws.identity,
    action,
    approval: token,
  });
}
