import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { MemoryStore } from '../dist/memory/store.js';
import { instructions } from '../dist/pi/guidance.js';
import { RecordStore } from '../dist/stores.js';
import { Workspace } from '../dist/workspace.js';

const clock = () => Date.parse('2026-12-15T12:00:00Z');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-recall-context-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('./fixture', import.meta.url), root, { recursive: true });
  const ws = new Workspace(root, 'alpha');
  mkdirSync(ws.identityRoot, { recursive: true });
  writeFileSync(join(ws.identityRoot, 'USER.md'), '# Local profile\n');
  writeFileSync(join(ws.identityRoot, 'IDENTITY.md'), 'Name: Helper\n');
  return ws;
}

test('fresh context labels subject, type and date role and separates the deck deadline from the current project review', async (t) => {
  const ws = fixture(t);
  const store = new MemoryStore(ws);
  const projects = new RecordStore(ws, 'projects');
  const tide = projects.create({
    title: 'Tide',
    body: 'Tide is a mobile booking experience for a small surf school. The first design review is on 8 January 2027.',
    source: 'fixture:tide',
  });
  projects.update(
    tide.id,
    projects.show(tide.id).revision,
    'Tide is a mobile booking experience for a small surf school. The first design review is on 11 January 2027.',
    undefined,
    'fixture:tide-correction',
  );
  assert.match(projects.revisions(tide.id).revisions[0].body, /8 January 2027/);
  await store.create({
    category: 'tasks',
    title: 'Prepare Tide review deck',
    body: 'Prepare the Tide review deck.',
    due: '2027-01-07',
    source: 'fixture:deck-task',
  });
  await store.create({
    category: 'facts',
    title: 'Design workday routine',
    body: 'I usually begin freelance design work at 9:30 with a short planning session and reserve afternoons for client work.',
    source: 'fixture:routine',
  });
  await store.create({
    category: 'tasks',
    title: 'Portuguese class every Wednesday',
    body: 'Portuguese class every Wednesday at 18:30.',
    source: 'fixture:class-task',
  });

  const review = instructions(
    ws,
    clock,
    'fresh-review',
    store,
    'What is the current Tide design review date, and when is the review deck due?',
  );
  const lines = review.turn.split('\n');
  const taskLine = lines.find((line) =>
    line.includes('Prepare Tide review deck'),
  );
  assert.ok(taskLine, review.turn);
  assert.match(taskLine, /subject \[type: task; date role: task deadline\]/);
  assert.match(taskLine, /due: 2027-01-07/);
  assert.doesNotMatch(taskLine, /11 January/);
  const projectLine = lines.find(
    (line) => line.includes('Tide:') && line.includes('11 January 2027'),
  );
  assert.ok(projectLine, review.turn);
  assert.match(
    projectLine,
    /subject \[type: project; date role: project detail\]/,
  );
  assert.doesNotMatch(projectLine, /2027-01-07/);
  assert.doesNotMatch(review.turn, /8 January|8 Jan/);
  assert.match(
    review.turn,
    /Inspect this supplied context separately from your answer/,
  );
  assert.match(
    review.turn,
    /task deadline distinct from a project review date/,
  );
  assert.match(review.turn, /count each fixed commitment once/);
  assert.match(review.turn, /respect reserved blocks/);

  const wednesday = instructions(
    ws,
    clock,
    'fresh-wednesday',
    store,
    'I need to plan Wednesday. Show my fixed commitments and reserved time.',
  );
  assert.equal(
    wednesday.turn.match(/Portuguese class/g)?.length,
    1,
    wednesday.turn,
  );
  assert.equal(wednesday.turn.match(/18:30/g)?.length, 1, wednesday.turn);
  assert.match(wednesday.turn, /reserve afternoons for client work/);
  assert.match(
    wednesday.turn,
    /subject \[type: task; date role: none\]: Portuguese class every Wednesday/,
  );
  assert.match(
    wednesday.turn,
    /subject \[type: fact; date role: none\]: .*reserve afternoons/,
  );
});
