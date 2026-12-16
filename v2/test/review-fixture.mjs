import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha } from '../dist/workspace.js';

export async function reviewFixture(store) {
  const title = 'Breakfast drink';
  const original = await store.create({
    title,
    category: 'facts',
    body: 'I drink coffee with breakfast.',
    source: 'owner:breakfast',
  });
  const proposal = {
    category: 'facts',
    title,
    body: 'I drink cocoa with breakfast.',
    source: 'pi:fixture:alpha:conversation:breakfast',
  };
  const { ws } = store;
  const path = join(ws.state, 'memory-review.json');
  writeFileSync(
    path,
    JSON.stringify([
      {
        workspace: ws.binding.workspace,
        identity: ws.identity,
        kind: 'extraction',
        batch: sha('breakfast'),
        draft: sha(JSON.stringify(proposal)),
        ...proposal,
        candidates: [{ id: original.id, revision: original.revision }],
      },
    ]),
  );
  return original;
}
