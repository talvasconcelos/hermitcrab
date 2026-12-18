import { join } from 'node:path';
import { categories } from '../records.js';
import type { ProfileTarget } from '../onboarding.js';
import type { Proposal } from '../pi/runtime.js';
import {
  boundedBytes,
  object,
  publish,
  refuse,
  type Workspace,
} from '../workspace.js';
import type { MemoryStore } from './store.js';

export const reviewBytes = 2_000_000;

export type ReviewProposal = Proposal & { profile?: ProfileTarget };

export type ReviewRow = ReviewProposal & {
  workspace: string;
  identity: string;
  kind: string;
  batch: string;
  draft: string;
  candidates: { id: string; revision: string }[];
  sleep?: string[];
};

export function reviewQueue(ws: Workspace) {
  ws.authorize();
  const path = join(ws.state, 'memory-review.json');
  const raw = boundedBytes(path, reviewBytes);
  let rows: unknown = [];
  try {
    if (raw) rows = JSON.parse(raw.toString());
  } catch {
    refuse('invalid memory review queue');
  }
  if (
    !Array.isArray(rows) ||
    rows.length > 100 ||
    rows.some(
      (row) =>
        !object(row) ||
        row.identity !== ws.identity ||
        row.workspace !== ws.binding.workspace ||
        typeof row.body !== 'string' ||
        typeof row.title !== 'string' ||
        typeof row.source !== 'string' ||
        typeof row.category !== 'string' ||
        !(categories as readonly string[]).includes(row.category) ||
        !Array.isArray(row.candidates) ||
        !row.candidates.length ||
        row.candidates.some(
          (c: unknown) =>
            !object(c) ||
            typeof c.id !== 'string' ||
            typeof c.revision !== 'string',
        ) ||
        (row.sleep !== undefined &&
          (!Array.isArray(row.sleep) ||
            row.sleep.length < 1 ||
            row.sleep.length > 12 ||
            row.sleep.some(
              (key) =>
                typeof key !== 'string' ||
                !key ||
                key.length > 160 ||
                /[\u0000\r\n]/u.test(key),
            ))),
    )
  )
    refuse('invalid memory review queue');
  return { path, rows: rows as ReviewRow[] };
}

export function memoryReviews(store: MemoryStore) {
  const guard = store.backgroundFilter();
  return reviewQueue(store.ws).rows.filter(
    (row) => guard.allows(row.title) && guard.allows(row.body, row.source),
  );
}

export function enqueueReview(ws: Workspace, row: ReviewRow) {
  const { path, rows } = reviewQueue(ws);
  if (
    rows.some(
      (existing) =>
        existing.batch === row.batch && existing.draft === row.draft,
    )
  )
    return false;
  rows.push(row);
  const data = JSON.stringify(rows) + '\n';
  if (rows.length > 100 || Buffer.byteLength(data) > reviewBytes)
    refuse('memory review queue full', 'review_limit');
  publish(path, data);
  return true;
}
