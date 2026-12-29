import { lstatSync, realpathSync } from 'node:fs';
import {
  basename,
  dirname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from 'node:path';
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
const systemPaths = [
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
export const critical = [
  ...new Set(
    systemPaths.flatMap((root) => {
      try {
        const canonical = realpathSync(root);
        return canonical === root ? [root] : [root, canonical];
      } catch {
        return [root];
      }
    }),
  ),
];

function canonicalPath(input: string, rejectSymlinkLeaf: boolean) {
  const info = lstatSync(input, { throwIfNoEntry: false });
  if (info?.isSymbolicLink()) {
    if (rejectSymlinkLeaf) refuse('path must not use symlinks');
    try {
      return realpathSync(input);
    } catch {
      refuse('path is outside every allowed root');
    }
  }
  if (info) return realpathSync(input);
  const tail: string[] = [basename(input)];
  let ancestor = dirname(input);
  for (;;) {
    const found = lstatSync(ancestor, { throwIfNoEntry: false });
    if (found) {
      let real: string;
      try {
        real = realpathSync(ancestor);
      } catch {
        refuse('path is outside every allowed root');
      }
      return resolve(real, ...tail);
    }
    const parent = dirname(ancestor);
    if (parent === ancestor) refuse('path is outside every allowed root');
    tail.unshift(basename(ancestor));
    ancestor = parent;
  }
}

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
  const target = resolve(ws.identityRoot, path);
  const canonical = canonicalPath(target, true);
  const root = canonicalPath(ws.root, false);
  const identityRoot = canonicalPath(ws.identityRoot, false);
  if (
    critical.some((criticalRoot) =>
      [target, canonical].some(
        (candidate) =>
          !(root === criticalRoot || root.startsWith(criticalRoot + sep)) &&
          (candidate === criticalRoot ||
            candidate.startsWith(criticalRoot + sep)),
      ),
    )
  )
    refuse('path is outside every allowed root');
  const inner = relative(identityRoot, canonical);
  if (inner !== '..' && !inner.startsWith('..' + sep) && !isAbsolute(inner))
    return 'identity';
  if (!isOwner(ws)) refuse('path is outside this identity workspace');
  const outer = relative(root, canonical);
  if (outer !== '..' && !outer.startsWith('..' + sep) && !isAbsolute(outer))
    return 'workspace';
  return 'outside';
}
