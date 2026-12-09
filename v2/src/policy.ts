import { isAbsolute, relative, resolve, sep } from 'node:path';
import { refuse, type Workspace } from './workspace.js';

// Capability names are internal. They describe what a caller may attempt, never who
// asked: identity and workspace come from trusted bindings, never from arguments.
export type Capability =
  | 'memory:read'
  | 'memory:write'
  | 'store:read'
  | 'store:write'
  | 'journal:append'
  | 'web:read'
  | 'admin';

const identity: Capability[] = [
  'memory:read',
  'memory:write',
  'store:read',
  'store:write',
  'journal:append',
  'web:read',
];

// Paths no owner approval can reach. A child process may not touch these either.
export const critical = [
  '/bin',
  '/boot',
  '/dev',
  '/etc',
  '/lib',
  '/lib64',
  '/proc',
  '/root',
  '/sbin',
  '/sys',
  '/usr',
  '/var/lib',
];

export const isOwner = (ws: Workspace) => ws.owner() === ws.identity;

export function permitted(ws: Workspace, capability: Capability) {
  if (identity.includes(capability)) return true;
  return capability === 'admin' && isOwner(ws);
}

export function allow(ws: Workspace, capability: Capability) {
  if (permitted(ws, capability)) return;
  refuse(
    capability === 'admin'
      ? 'this operation requires the owner identity'
      : 'capability not granted to this identity',
  );
}

// Where a path sits relative to this identity. A non-owner identity has no wider
// scope: from that user's perspective the identity root is the whole computer. Only
// the owner identity may reach the rest of the workspace, and outside it only under
// an approval. Critical system paths are refused for everyone, approval or not.
export function zone(ws: Workspace, path: string) {
  const target = resolve(path);
  if (critical.some((root) => target === root || target.startsWith(root + sep)))
    refuse('path is outside every allowed root');
  const inner = relative(ws.identityRoot, target);
  if (inner !== '..' && !inner.startsWith('..' + sep) && !isAbsolute(inner))
    return 'identity';
  if (!isOwner(ws)) refuse('path is outside this identity workspace');
  const outer = relative(ws.root, target);
  if (outer !== '..' && !outer.startsWith('..' + sep) && !isAbsolute(outer))
    return 'workspace';
  return 'outside';
}
