import { join } from 'node:path';
import { categories } from '../records.js';
import type { ProfileTarget } from '../onboarding.js';
import type { Proposal } from '../pi/runtime.js';
import {
  boundedBytes,
  object,
  publish,
  refuse,
  uuid,
  type Workspace,
} from '../workspace.js';
import type { MemoryStore } from './store.js';

export const reviewBytes = 2_000_000;
// One shared limit: enqueue refuses with `review_limit`, while an existing
// file above the limit is treated as corrupt.
const reviewLimit = 100;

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

const shortText = (value: unknown, limit: number, allowEmpty = false) =>
  typeof value === 'string' &&
  (allowEmpty || value.trim().length > 0) &&
  value.length <= limit &&
  !/[\u0000-\u001f\u007f]/u.test(value);

function validReviewRow(ws: Workspace, row: unknown) {
  if (!object(row)) return false;
  if (
    row.identity !== ws.identity ||
    row.workspace !== ws.binding.workspace ||
    !shortText(row.kind, 64) ||
    !shortText(row.batch, 200) ||
    !shortText(row.draft, 200) ||
    typeof row.body !== 'string' ||
    !row.body.trim() ||
    row.body.length > 32_768 ||
    typeof row.title !== 'string' ||
    !row.title.trim() ||
    row.title.length > 200 ||
    !shortText(row.source, 500) ||
    typeof row.category !== 'string' ||
    !(categories as readonly string[]).includes(row.category) ||
    (row.profile !== undefined &&
      row.profile !== 'USER.md' &&
      row.profile !== 'IDENTITY.md') ||
    !Array.isArray(row.candidates) ||
    !row.candidates.length ||
    row.candidates.length > 50 ||
    row.candidates.some(
      (candidate: unknown) =>
        !object(candidate) ||
        typeof candidate.id !== 'string' ||
        !uuid.test(candidate.id) ||
        typeof candidate.revision !== 'string' ||
        !/^[a-f0-9]{64}$/u.test(candidate.revision),
    ) ||
    (row.sleep !== undefined &&
      (!Array.isArray(row.sleep) ||
        row.sleep.length < 1 ||
        row.sleep.length > 12 ||
        row.sleep.some(
          (key: unknown) =>
            typeof key !== 'string' ||
            !key ||
            key.length > 160 ||
            /[\u0000\r\n]/u.test(key),
        )))
  )
    return false;
  return true;
}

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
    rows.length > reviewLimit ||
    rows.some((row) => !validReviewRow(ws, row))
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
  if (!validReviewRow(ws, row)) refuse('invalid memory review row');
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
  if (rows.length > reviewLimit || Buffer.byteLength(data) > reviewBytes)
    refuse('memory review queue full', 'review_limit');
  publish(path, data);
  return true;
}
