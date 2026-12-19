#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryStore } from '../dist/memory/store.js';
import {
  Reminders,
  reminderReceipts,
  tickReminders,
} from '../dist/reminders.js';
import { instructions } from '../dist/pi/guidance.js';
import { Workspace } from '../dist/workspace.js';

const root = mkdtempSync(join(tmpdir(), 'hc-beta-demo-'));
try {
  const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
  execFileSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      cli,
      '--workspace',
      root,
      'init',
      '--empty',
    ],
    { stdio: 'ignore', timeout: 30_000 },
  );
  const configPath = join(root, 'workspace.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  config.identities.owner.timezone = 'America/Los_Angeles';
  writeFileSync(configPath, JSON.stringify(config, null, 2));
  const ws = new Workspace(root, 'owner');
  const store = new MemoryStore(ws);
  const created = await store.create({
    category: 'facts',
    title: "Kids' weekly schedule",
    body: "Sophie has soccer practice Tuesday at 5:30 at Cedar Park and games Saturday mornings. Mateo has piano with Ms. Kim Monday at 4:15. June is at preschool Monday, Wednesday, and Friday, with pickup at 3.",
    source: 'demo:family',
  });
  const before = store.show(created.id);
  const oldSentence = 'Mateo has piano with Ms. Kim Monday at 4:15.';
  const newSentence =
    "Mateo's piano with Ms. Kim is Wednesday at 4:15, not Monday.";
  const fixed = await store.correct(
    created.id,
    created.revision,
    newSentence,
    'demo-task',
    'pi:demo',
    { append: false, replace: oldSentence },
  );
  const after = store.show(created.id);
  const siblingsKept =
    after.body.includes('Sophie has soccer practice') &&
    after.body.includes('June is at preschool');
  const provenance = store.provenance(created.id);

  let refused = '';
  try {
    await store.correct(
      created.id,
      after.revision,
      'Unsafe rewrite.',
      'demo-task-refusal',
      'pi:demo-refusal',
      { append: false, replace: 'not in the record' },
    );
  } catch (error) {
    refused = error instanceof Error ? error.message : String(error);
  }
  const unchanged =
    store.show(created.id).revision === after.revision &&
    store.show(created.id).body === after.body;

  const recalled = store.recall('June preschool pickup Greenway grocery');
  const recallBody = recalled[0]?.body ?? '';
  const recallComplete =
    recalled[0]?.id === created.id &&
    recallBody === after.body &&
    recalled[0]?.revision === after.revision;
  const factsBefore = store.list('facts').length;
  const missing = store.recall('Sophie soccer driver');
  const driverInBody = missing.some((row) =>
    /\bdriver\b|\bdrives\b/iu.test(row.body ?? ''),
  );
  const factsAfter = store.list('facts').length;

  let now = Date.parse('2026-12-19T12:00:00Z');
  const reminders = new Reminders(ws, () => now);
  const reminderTitle = 'Field-trip form';
  const reminder = reminders.create({
    kind: 'at',
    at: '2026-12-20T15:15:00Z',
    title: reminderTitle,
    body: "Put Sophie's signed field-trip form in her backpack.",
    source: 'pi:demo',
    ordinaryMessage: true,
  });
  const prompt = instructions(
    ws,
    () => now,
    'demo',
    store,
    'reminders for the week',
  );
  const remindersLines = prompt.turn
    .split('\n')
    .filter(
      (line) =>
        line.includes('Scheduled reminders') || line.includes(reminderTitle),
    );
  now = Date.parse('2026-12-20T15:15:05Z');
  await tickReminders(reminders);
  const receipt = reminderReceipts(ws).find((row) => row.id === reminder.id);
  const settled = reminders.list(reminder.id);
  const delivered =
    receipt?.status === 'delivered' && settled.status === 'completed';

  console.log('HermitCrab beta reliability demo');
  console.log('disposable offline workspace · no network');
  console.log('');
  console.log('1  correct one sentence inside a multi-fact record');
  console.log('   before   ' + before.body);
  console.log('   after    ' + after.body);
  console.log(
    '   changed  "' + oldSentence + '" -> "' + newSentence + '"',
  );
  console.log(
    '   kept sibling facts: ' +
      (siblingsKept ? 'yes (Sophie soccer, June preschool)' : 'NO'),
  );
  console.log('   provenance: ' + provenance.join(' -> '));
  console.log('   record status: ' + fixed.status);
  console.log('');
  console.log('2  refused unsafe correction leaves the record unchanged');
  console.log('   refusal  ' + refused);
  console.log(
    '   unchanged: ' +
      (unchanged ? 'yes' : 'NO') +
      ' · revision still ' +
      after.revision.slice(0, 16) +
      '…',
  );
  console.log('');
  console.log('3  memory_recall returns the full saved record');
  console.log('   body     ' + recallBody);
  console.log(
    '   complete: ' +
      (recallComplete ? 'yes (full body and revision returned)' : 'NO'),
  );
  console.log('');
  console.log('4  missing detail check on the saved records');
  console.log('   query    Sophie soccer driver');
  console.log(
    '   driver in recalled body: ' +
      (driverInBody ? 'YES' : 'no') +
      ' · no record added: ' +
      (factsAfter === factsBefore ? 'yes' : 'NO'),
  );
  console.log('');
  console.log('5  active reminder in the prompt, then delivered once');
  console.log(
    '   reminder ' +
      reminderTitle +
      ' · ' +
      reminder.status +
      ' · next ' +
      reminder.next_due_at,
  );
  for (const line of remindersLines) console.log('   ' + line);
  console.log(
    '   receipt  ' +
      receipt?.status +
      ' · reminder now ' +
      settled.status +
      ' · delivered text: ' +
      receipt?.body,
  );
  console.log('');
  const pass =
    siblingsKept &&
    refused.length > 0 &&
    unchanged &&
    recallComplete &&
    !driverInBody &&
    factsAfter === factsBefore &&
    delivered;
  console.log(
    'result: ' +
      (pass
        ? 'PASS. Correction, refusal, recall, missing-detail and reminder delivery checks hold'
        : 'FAIL'),
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
