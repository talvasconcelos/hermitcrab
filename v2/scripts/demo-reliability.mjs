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
  const expectedBody = before.body.replace(oldSentence, newSentence);
  const bodyCorrect = after.body === expectedBody;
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
  const reminderVisible =
    prompt.turn.includes('Scheduled reminders') &&
    prompt.turn.includes(reminderTitle);
  now = Date.parse('2026-12-20T15:15:05Z');
  await tickReminders(reminders);
  await tickReminders(reminders);
  const receipts = reminderReceipts(ws).filter((row) => row.id === reminder.id);
  const receipt = receipts.find((row) => row.status === 'delivered');
  const settled = reminders.list(reminder.id);
  const delivered =
    receipt?.status === 'delivered' &&
    receipts.filter((row) => row.status === 'delivered').length === 1 &&
    settled.status === 'completed';

  const localReminder = new Intl.DateTimeFormat('sv-SE', {
    timeZone: config.identities.owner.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(Date.parse(reminder.next_due_at));
  console.log('HermitCrab beta reliability demo');
  console.log('disposable offline workspace · no network');
  console.log('');
  const summary = bodyCorrect
    ? 'Summary: Piano moved from Monday to Wednesday at 4:15. Soccer and preschool stayed the same.'
    : 'Summary: correction check failed.';
  const checks = [
    unchanged ? 'unsafe edit refused without writing' : 'refusal check failed',
    recallComplete ? 'recall returned the full record' : 'recall check failed',
    !driverInBody && factsAfter === factsBefore
      ? 'missing detail stayed absent'
      : 'missing-detail check failed',
    reminderVisible ? 'reminder visible in prompt' : 'reminder prompt check failed',
    delivered ? 'reminder delivered once' : 'reminder delivery check failed',
  ].join('; ');
  console.log(summary);
  console.log(checks + '.');
  console.log('');
  console.log('1  correction kept every sibling fact');
  console.log(
    '   changed  "Mateo has piano with Ms. Kim Monday at 4:15." -> "' +
      newSentence +
      '"',
  );
  console.log(
    '   kept     exact record body matches the expected edit (siblings unchanged): ' +
      (bodyCorrect ? 'yes' : 'NO'),
  );
  console.log('   status   ' + fixed.status + ' · provenance ' + provenance.join(' -> '));
  console.log('');
  console.log('2  refused unsafe correction left the record unchanged');
  console.log('   result   unchanged: ' + (unchanged ? 'yes' : 'NO'));
  console.log(
    '   detail   Unsafe edit refused because the old sentence was not in the saved record; nothing was written.',
  );
  console.log('');
  console.log('3  memory_recall returned the full saved record');
  console.log(
    '   result   full body and revision returned: ' +
      (recallComplete ? 'yes' : 'NO'),
  );
  console.log('   excerpt  ' + recallBody.slice(0, 150) + '…');
  console.log('');
  console.log('4  missing detail check on the saved records');
  console.log(
    '   result   driver in recalled body: ' +
      (driverInBody ? 'YES' : 'no') +
      ' · no record added: ' +
      (factsAfter === factsBefore ? 'yes' : 'NO'),
  );
  console.log('');
  console.log('5  reminder visible in the prompt and delivered once');
  console.log(
    '   reminder ' + reminderTitle + ' · ' + reminder.status + ' · local ' + localReminder + ' ' + config.identities.owner.timezone,
  );
  console.log(
    '   receipt  ' + receipt?.status + ' · reminder now ' + settled.status,
  );
  console.log(
    '   visible  prompt has reminder: ' + (reminderVisible ? 'yes' : 'NO'),
  );
  console.log('   delivered ' + receipt?.body);
  console.log('');
  const pass =
    bodyCorrect &&
    refused.length > 0 &&
    unchanged &&
    recallComplete &&
    !driverInBody &&
    factsAfter === factsBefore &&
    reminderVisible &&
    delivered;
  if (!pass) process.exitCode = 1;
  console.log(
    'result: ' +
      (pass
        ? 'PASS. Correction, refusal, recall, missing-detail and reminder delivery checks hold'
        : 'FAIL'),
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
