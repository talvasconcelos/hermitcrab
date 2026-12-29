import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha } from '../dist/workspace.js';

export async function reviewFixture(store, options = {}) {
  const title = options.title ?? 'Breakfast drink';
  const source = options.source ?? 'owner:breakfast';
  const original = await store.create({
    title,
    category: 'facts',
    body: options.originalBody ?? 'I drink coffee with breakfast.',
    source,
  });
  const second = options.ambiguous
    ? await store.create({
        title: title + ' second',
        category: 'facts',
        body: options.secondOriginalBody ?? 'I drink tea with breakfast.',
        source: source + ':second',
      })
    : undefined;
  const proposal = {
    category: 'facts',
    title,
    body: options.proposalBody ?? 'I drink cocoa with breakfast.',
    source: options.proposalSource ?? `pi:fixture:alpha:conversation:${source}`,
  };
  const { ws } = store;
  const path = join(ws.state, 'memory-review.json');
  const existing = options.keep ? JSON.parse(readFileSync(path, 'utf8')) : [];
  const candidates = [{ id: original.id, revision: original.revision }];
  if (second) candidates.push({ id: second.id, revision: second.revision });
  writeFileSync(
    path,
    JSON.stringify([
      ...existing,
      {
        workspace: ws.binding.workspace,
        identity: ws.identity,
        kind: 'extraction',
        batch: sha(`review-fixture:${title}:${source}`),
        draft: sha(JSON.stringify(proposal)),
        ...proposal,
        candidates,
      },
    ]),
  );
  return original;
}
