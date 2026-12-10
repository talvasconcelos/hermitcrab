// From v2/: npm run build && node test/ob1-dogfood.mjs --live [case]
// --list is offline. Live runs require OPENROUTER_API_KEY and use openrouter/free.
// Each turn opens a fresh chat. Check both the final reply and saved owner records.
import assert from 'node:assert/strict';
import { record } from '../dist/records.js';
import { checklistView } from '../dist/stores.js';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cases = {
  household: {
    turns: [
      'Remember two separate appliance facts. The attic purifier takes Kestrel-17 filters. The cellar purifier takes Merlin-42 filters.',
      'Correction: the attic purifier takes Wren-83 filters. Please update its saved fact.',
      'What filter should I buy for the attic purifier? Give only the current part number.',
    ],
    answer: [/Wren-83/i],
    exclude: /Kestrel-17|Merlin-42/i,
    records: [
      ['memory/facts', /Wren-83/i],
      ['memory/facts', /Merlin-42/i],
    ],
  },
  maintenance: {
    turns: [
      'Record a service note: the Birch pump was serviced on 2032-04-10 with kit Lark-24. Set a service reminder for 09:00 UTC 90 days after actual completion.',
      'Record the next Birch pump service as completed on 2032-07-20 with kit Finch-58. Save the service history and move the service reminder to 09:00 UTC 90 days after this completion.',
      'From the saved history, which kit was used most recently on the Birch pump and when is its next service due? Use YYYY-MM-DD.',
    ],
    reminderDue: '2032-10-18T09:00:00.000Z',
    answer: [/Finch-58/i, /2032-10-18/],
    records: [
      ['knowledge', /Finch-58/i],
      ['knowledge', /Lark-24/i],
    ],
  },
  calendar: {
    turns: [
      'Save our family schedule in a note. On 2032-04-12 I do the Flint pickup from 15:00 to 16:00 UTC. Robin has a separate music lesson at 18:00 UTC.',
      'Could I personally take a dentist appointment from 15:30 to 15:50 UTC on 2032-04-12? Name the conflicting commitment if there is one.',
    ],
    answer: [/Flint/i, /pickup|pick.up/i],
    records: [['knowledge', /Flint/i]],
  },
  meals: {
    turns: [
      'Create my grocery checklist with soap. Plan lentil stew for Thursday and add red lentils to that checklist.',
      'Change Thursday dinner to mushroom tacos. Replace the lentils on the grocery checklist with mushrooms and tortillas. Keep my unrelated items.',
      'What is on my grocery checklist now? Give only the outstanding items.',
    ],
    answer: [/soap/i, /mushroom/i, /tortilla/i],
    exclude: /lentil/i,
    records: [
      ['lists', /soap/i],
      ['lists', /mushroom/i],
      ['lists', /tortilla/i],
    ],
  },
  crm: {
    turns: [
      'Create a contact for Sarah Linden and log our conversation about the Cedar pilot. Save my promise to send her the amber cost sheet. Sarah Moss is a different contact who works on the Indigo bid.',
      'Prep me for my call with Sarah Linden. Which project did we discuss and what exactly did I promise?',
    ],
    answer: [/Cedar/i, /amber cost sheet/i],
    exclude: /Indigo/i,
    records: [['people', /Sarah Linden/i]],
  },
  jobs: {
    turns: [
      'Track two applications as projects at Juniper Works. The Atlas engineer application used resume Copper-31 and is awaiting screening. The Beacon designer application used resume Silver-62 and has a portfolio interview.',
      'Prep me for the Juniper Works designer role. Which resume did I send and what interview is next? Answer only for that role.',
    ],
    answer: [/Silver-62/i, /portfolio/i],
    exclude: /Copper-31/i,
    records: [
      ['projects', /Copper-31/i],
      ['projects', /Silver-62/i],
    ],
  },
};

function run(scenario) {
  const home = mkdtempSync(join(tmpdir(), 'hc-ob1-'));
  const workspace = join(home, 'workspace');
  const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
  const env = {
    HOME: home,
    PATH: process.env.PATH,
    TZ: 'UTC',
    OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
  };
  function hc(args, input) {
    const result = spawnSync(
      process.execPath,
      [cli, '--workspace', workspace, ...args],
      {
        env,
        input,
        encoding: 'utf8',
        timeout: 180000,
      },
    );
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr.trim());
    return result.stdout.trim();
  }
  let started = false;
  try {
    mkdirSync(workspace, { mode: 0o700 });
    hc(['init']);
    hc(['model', 'add', 'smoke', 'openrouter', 'openrouter/free', '--default']);
    hc(['config', 'set', 'hosted', 'openrouter/openrouter/free']);
    hc(['config', 'set', 'timezone', 'UTC']);
    let reply;
    for (const prompt of scenario.turns) {
      started = true;
      reply = hc(['chat'], prompt);
    }
    hc(['gateway', 'stop']);
    started = false;
    if (scenario.reminderDue) {
      const reminders = JSON.parse(hc(['reminder', 'list', '--json']));
      assert.deepEqual(
        reminders.filter((row) => row.enabled).map((row) => row.next_due_at),
        [scenario.reminderDue],
      );
    }
    for (const pattern of scenario.answer) assert.match(reply, pattern);
    if (scenario.exclude) assert.doesNotMatch(reply, scenario.exclude);
    for (const [store, pattern] of scenario.records) {
      const dir = join(workspace, 'identities', 'owner', store);
      const notes = existsSync(dir)
        ? readdirSync(dir, { recursive: true }).filter((path) =>
            path.endsWith('.md'),
          )
        : [];
      const contents = notes.map((path) =>
        record(readFileSync(join(dir, path))),
      );
      if (store === 'lists') {
        assert.equal(contents.length, 1, 'expected a single grocery checklist');
        const items = checklistView(contents[0].body).remaining;
        assert.ok(
          items.some((item) => pattern.test(item)),
          `missing grocery item ${pattern}`,
        );
        assert.ok(
          items.every((item) => !/lentil/i.test(item)),
          'obsolete grocery item',
        );
      } else {
        assert.ok(
          contents.some(({ title, body }) => pattern.test(title + '\n' + body)),
          `missing ${pattern} in ${store}`,
        );
        if (store === 'memory/facts')
          assert.ok(
            contents.every(({ body }) => !/Kestrel-17/i.test(body)),
            'obsolete filter in saved facts',
          );
      }
    }
  } finally {
    try {
      if (started)
        try {
          hc(['gateway', 'stop']);
        } catch {
          // Best-effort cleanup; keep the original failure.
        }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }
}

const [mode, selected, ...extra] = process.argv.slice(2);
if (mode === '--list') console.log(Object.keys(cases).join('\n'));
else if (
  mode === '--live' &&
  !extra.length &&
  (!selected || Object.hasOwn(cases, selected)) &&
  process.env.OPENROUTER_API_KEY
) {
  for (const [name, scenario] of Object.entries(cases)) {
    if (selected && name !== selected) continue;
    try {
      run(scenario);
      console.log(`PASS ${name}`);
    } catch (error) {
      console.error(`FAIL ${name}: ${error.message}`);
      process.exitCode = 1;
    }
  }
} else {
  console.error('Use --list or set OPENROUTER_API_KEY and use --live [case].');
  process.exitCode = 2;
}
