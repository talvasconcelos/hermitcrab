import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { MemoryStore } from '../dist/memory/store.js';
import { Reminders } from '../dist/reminders.js';
import { RecordStore } from '../dist/stores.js';
import { Workspace } from '../dist/workspace.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const env = { ...process.env, NODE_OPTIONS: '', OPENROUTER_API_KEY: '' };
const clock = () => Date.parse('2026-12-15T12:00:00Z');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-household-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('./fixture', import.meta.url), root, { recursive: true });
  for (const slug of ['alpha', 'beta']) {
    const ws = new Workspace(root, slug);
    mkdirSync(ws.identityRoot, { recursive: true });
    writeFileSync(join(ws.identityRoot, 'USER.md'), `# ${slug} profile\n`);
    writeFileSync(
      join(ws.identityRoot, 'IDENTITY.md'),
      `Name: ${slug}-helper\n`,
    );
  }
  return root;
}

function cliRun(root, identity, args) {
  return spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      cli,
      '--workspace',
      root,
      '--identity',
      identity,
      ...args,
      '--json',
    ],
    { encoding: 'utf8', timeout: 30_000, env },
  );
}

function cliJson(root, identity, args) {
  const result = cliRun(root, identity, args);
  assert.equal(result.status, 0, result.stderr || String(result.error));
  return JSON.parse(result.stdout);
}

function links(text) {
  return [...text.matchAll(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/gu)].map(
    (match) => match[1],
  );
}

test('scripted Nora and household personas with two principals, links, backup and recovery', async (t) => {
  const root = fixture(t);
  const alphaWs = new Workspace(root, 'alpha');
  const alpha = new MemoryStore(alphaWs);
  const fact = await alpha.create({
    category: 'facts',
    title: 'Reply style',
    body: 'Nora prefers concise replies in bullets.',
    source: 'owner:household',
  });
  const task = await alpha.create({
    category: 'tasks',
    title: 'Prepare Tide review deck',
    body: 'Prepare the Tide review deck.',
    due: '2027-01-07',
    source: 'owner:household',
  });
  assert.equal(
    (
      await alpha.correct(
        task.id,
        task.revision,
        'Prepare the Tide review deck including booking flow and accessibility notes.',
        undefined,
        'owner:household-correction',
        undefined,
        { due: '2027-01-07' },
      )
    ).status,
    'corrected',
  );
  const projects = new RecordStore(alphaWs, 'projects');
  const tide = projects.create({
    title: 'Tide',
    body: 'Tide is a mobile booking experience; first review 11 January 2027.',
    source: 'owner:household',
  });
  projects.update(
    tide.id,
    projects.show(tide.id).revision,
    'Tide is a mobile booking experience; first review 11 January 2027. Contact: Ines.',
    undefined,
    'owner:household-correction',
  );
  const lists = new RecordStore(alphaWs, 'lists');
  const list = lists.create({
    title: 'Tide review',
    body: '- [ ] Booking flow\n- [ ] Pricing questions\n',
    source: 'owner:household',
  });
  lists.update(
    list.id,
    lists.show(list.id).revision,
    '- [x] Booking flow\n- [ ] Pricing questions\n',
  );
  lists.undo(list.id);
  assert.deepEqual(
    lists
      .show(list.id)
      .body.match(/- \[ \] ([^\n]+)/gu)
      ?.map((line) => line.trim()),
    ['- [ ] Booking flow', '- [ ] Pricing questions'],
  );
  const people = new RecordStore(alphaWs, 'people');
  const person = people.create({
    title: 'Ines Carvalho',
    body: 'Tide client contact.',
    contact: { role: 'owner' },
    source: 'owner:household',
  });
  people.update(
    person.id,
    people.show(person.id).revision,
    'Tide client contact.',
    { role: 'operations lead' },
    'owner:household-correction',
  );
  new Reminders(alphaWs, clock).create({
    title: 'Call Marta',
    body: 'Call Marta.',
    kind: 'at',
    at: '2026-12-16T09:00:00.000Z',
    source: 'owner:household',
  });

  const betaWs = new Workspace(root, 'beta');
  const beta = new MemoryStore(betaWs);
  const household = await beta.create({
    category: 'facts',
    title: 'Household bins',
    body: 'Household bins go out on Tuesday evening.',
    source: 'owner:household',
  });
  const betaLists = new RecordStore(betaWs, 'lists');
  betaLists.create({
    title: 'Household shopping',
    body: '- [ ] kitchen roll\n',
    source: 'owner:household',
  });
  assert.deepEqual(alpha.recall('Household bins'), []);
  assert.deepEqual(beta.recall('Tide'), []);
  assert.equal(new RecordStore(betaWs, 'projects').find(tide.id), undefined);
  assert.throws(
    () => new RecordStore(betaWs, 'projects').show(tide.id),
    /record not found/,
  );
  const missing = cliRun(root, 'beta', ['store', 'projects', 'show', tide.id]);
  assert.equal(missing.status, 1);
  assert.match(String(missing.stderr), /record not found/);

  await alpha.forget(fact.id);
  assert.deepEqual(alpha.recall('concise replies'), []);
  await alpha.restore(fact.id);
  assert.ok(alpha.recall('concise replies').some((row) => row.id === fact.id));
  assert.equal(alpha.revisions(fact.id).revisions.length, 0);
  assert.equal(lists.revisions(list.id).revisions.length, 2);
  await alpha.undo(task.id);
  assert.equal(alpha.show(task.id).body, 'Prepare the Tide review deck.');
  await alpha.correct(
    task.id,
    alpha.show(task.id).revision,
    'Prepare the Tide review deck including booking flow and accessibility notes.',
    undefined,
    'owner:household-again',
    undefined,
    { due: '2027-01-07' },
  );

  assert.equal(cliJson(root, 'alpha', ['index', 'rebuild']).records > 0, true);
  const index = readFileSync(join(alphaWs.identityRoot, 'Index.md'), 'utf8');
  assert.match(index, /tide/i);
  for (const target of links(index)) {
    assert.ok(
      existsSync(
        join(
          alphaWs.identityRoot,
          target.endsWith('.md') ? target : `${target}.md`,
        ),
      ),
      `unresolved Obsidian link ${target}`,
    );
  }
  assert.ok(!links(index).some((target) => target.includes('household')));

  const bundle = mkdtempSync(join(tmpdir(), 'hc-household-backup-'));
  t.after(() => rmSync(bundle, { recursive: true, force: true }));
  assert.equal(
    cliJson(root, 'alpha', ['backup', 'create', bundle]).status,
    'created',
  );
  const target = mkdtempSync(join(tmpdir(), 'hc-household-target-'));
  t.after(() => rmSync(target, { recursive: true, force: true }));
  assert.equal(
    cliJson(target, 'alpha', ['backup', 'restore', bundle]).verified,
    true,
  );
  const restoredAlpha = new MemoryStore(new Workspace(target, 'alpha'));
  const restoredBeta = new MemoryStore(new Workspace(target, 'beta'));
  assert.ok(
    restoredAlpha
      .recall('Tide accessibility')
      .some((row) => row.id === task.id),
  );
  assert.equal(restoredAlpha.show(task.id).due, '2027-01-07');
  assert.equal(
    restoredBeta
      .recall('Household bins')
      .some((row) => row.id === household.id),
    true,
  );
  assert.equal(
    new RecordStore(new Workspace(target, 'alpha'), 'people').show(person.id)
      .role,
    'operations lead',
  );
  assert.equal(
    new RecordStore(new Workspace(target, 'alpha'), 'projects')
      .show(tide.id)
      .body.includes('Ines'),
    true,
  );
  const restoredIndex = readFileSync(
    join(new Workspace(target, 'alpha').identityRoot, 'Index.md'),
    'utf8',
  );
  assert.match(restoredIndex, /tide/i);
  assert.equal(
    new Reminders(new Workspace(target, 'alpha'), clock).list().length,
    1,
  );
  assert.deepEqual(
    restoredBeta.recall('Tide accessibility').map((row) => row.id),
    [],
  );
  assert.match(
    String(
      cliRun(target, 'alpha', ['store', 'projects', 'show', tide.id]).stdout,
    ),
    /Ines/,
  );
});
