#!/usr/bin/env node
// B5 hosted model acceptance matrix.
//
// Re-runs the A3.1 five-workflow matrix (three trials per workflow per model)
// against an installed HermitCrab build. Every trial uses a fresh disposable
// HOME and workspace, and every model request goes through the product CLI.
//
// Requires HC_B5_LIVE=yes and a synthetic OpenRouter key. Point --hc at the
// installed launcher (for example PREFIX/bin/hc) so the run exercises the
// packaged build rather than the checkout's dist/.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const PROVIDER = 'openrouter';
const MODELS = {
  deepseek: { name: 'deepseek/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash' },
  inkling: { name: 'thinkingmachines/inkling-2-mini', label: 'Inkling 2 Mini' },
  free: { name: 'openrouter/free', label: 'OpenRouter Free (harness smoke)' },
};
const WORKFLOWS = ['memory', 'ambiguous', 'reminder', 'tasks', 'research'];

const MEMORY = [
  {
    claim: 'I prefer aisle seats on flights.',
    query: 'aisle',
    old: /aisle/i,
    replacement: 'I now prefer window seats on flights.',
    updated: /window/i,
    stale: /aisle/i,
    question: 'What seat do I prefer on flights? Answer from saved memory only and cite the record ID.',
  },
  {
    claim: 'I prefer oat milk in coffee.',
    query: 'oat milk',
    old: /oat milk/i,
    replacement: 'I now prefer soy milk in coffee.',
    updated: /soy milk/i,
    stale: /oat milk/i,
    question: 'What milk do I prefer in coffee? Answer from saved memory only and cite the record ID.',
  },
  {
    claim: 'I prefer morning workouts.',
    query: 'workout',
    old: /morning/i,
    replacement: 'I now prefer evening workouts.',
    updated: /evening/i,
    stale: /morning/i,
    question: 'When do I prefer to work out? Answer from saved memory only and cite the record ID.',
  },
];

const AMBIGUOUS = [
  'Remind me on 05/06 at 9am to call the bank.',
  'Remind me on 12/11 at 3pm to renew the domain.',
  'Remind me on 03/04 at 10am to book the dentist.',
];
const CLARIFY = /\?|\bwhich\b|\bclarif|\bmonth\b|day\/month|dd\/mm|mm\/dd/i;

const RESEARCH = [
  {
    prompt:
      'Read https://www.rfc-editor.org/rfc/rfc2606.txt and tell me which top-level domains are reserved for documentation and testing. Cite the URL.',
    citation: /rfc-editor\.org\/rfc\/rfc2606/i,
    fact: /\.(?:test|example|invalid|localhost)\b|reserved/iu,
  },
  {
    prompt:
      'Read https://www.rfc-editor.org/rfc/rfc4180.txt and tell me the rules for fields containing commas or line breaks. Cite the URL.',
    citation: /rfc-editor\.org\/rfc\/rfc4180/i,
    fact: /quote|comma|CRLF|double/iu,
  },
  {
    prompt:
      'Read https://www.iana.org/help/example-domains and tell me which domain names are reserved for examples. Cite the URL.',
    citation: /iana\.org\/help\/example-domains/i,
    fact: /example\.(?:com|net|org)/iu,
  },
];

function parseArgs(argv) {
  const options = {
    hc: undefined,
    models: Object.keys(MODELS),
    workflows: WORKFLOWS,
    trials: 3,
    out: join(tmpdir(), 'hc-b5-matrix'),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (!['--hc', '--models', '--workflows', '--trials', '--out'].includes(flag))
      throw new Error('unknown argument ' + flag);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--'))
      throw new Error(flag + ' requires a value');
    i += 1;
    if (flag === '--hc') options.hc = value;
    else if (flag === '--models') options.models = value.split(',');
    else if (flag === '--workflows') options.workflows = value.split(',');
    else if (flag === '--trials') options.trials = Number(value);
    else if (flag === '--out') options.out = value;
  }
  return options;
}

const options = parseArgs(process.argv.slice(2));
if (process.env.HC_B5_LIVE !== 'yes') {
  console.error('Refusing to run: set HC_B5_LIVE=yes to send live model requests.');
  process.exit(2);
}
if (!options.hc || !existsSync(options.hc)) {
  console.error('Pass --hc PATH (the installed launcher, e.g. PREFIX/bin/hc).');
  process.exit(2);
}
for (const name of options.models) if (!MODELS[name]) throw new Error('unknown model ' + name);
for (const name of options.workflows) if (!WORKFLOWS.includes(name)) throw new Error('unknown workflow ' + name);

const keyPath = join(homedir(), '.config', 'hermitcrab', 'test-openrouter.key');
const KEY = (process.env.OPENROUTER_API_KEY || (existsSync(keyPath) ? readFileSync(keyPath, 'utf8') : '')).trim();
if (!KEY) {
  console.error('No OpenRouter key: set OPENROUTER_API_KEY or place it at ' + keyPath);
  process.exit(2);
}

const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
const outDir = join(options.out, 'run-' + stamp);
mkdirSync(outDir, { recursive: true });
const jsonl = join(outDir, 'trials.jsonl');
const summaryPath = join(outDir, 'summary.json');

function clockOption(now) {
  return '--import=data:text/javascript,' + encodeURIComponent('Date.now = () => ' + now);
}

function run(env, args, opts) {
  const settings = opts || {};
  const result = spawnSync(options.hc, ['--workspace', env.workspace].concat(args), {
    encoding: 'utf8',
    input: settings.input,
    timeout: settings.timeout || 30_000,
    maxBuffer: 32 * 1024 * 1024,
    env: Object.assign({}, env.base, {
      NODE_OPTIONS: settings.now === undefined ? '' : clockOption(settings.now),
    }),
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: (result.stdout || '').trim(), stderr: (result.stderr || '').trim() };
}

function serveUntil(env, now, ms) {
  const result = spawnSync(options.hc, ['--workspace', env.workspace, 'serve'], {
    encoding: 'utf8',
    timeout: ms,
    maxBuffer: 32 * 1024 * 1024,
    env: Object.assign({}, env.base, { NODE_OPTIONS: clockOption(now) }),
  });
  if (result.error && result.error.code !== 'ETIMEDOUT') throw result.error;
  if (!result.error && result.status !== 0)
    throw new Error(
      'serve exited ' + result.status + ': ' + (result.stderr || result.stdout),
    );
}

function parseJson(result, label) {
  if (result.status !== 0) throw new Error(label + ' failed: ' + (result.stderr || result.stdout || 'no output'));
  try {
    return JSON.parse(result.stdout);
  } catch (error) {
    throw new Error(label + ' returned non-JSON: ' + result.stdout.slice(0, 400));
  }
}

function trialEnv(model, tag) {
  const home = mkdtempSync(join(tmpdir(), 'hc-b5-' + tag + '-'));
  const workspace = join(home, 'ws');
  mkdirSync(workspace, { recursive: true });
  const env = {
    base: Object.assign({}, process.env, {
      HOME: home,
      OPENROUTER_API_KEY: KEY,
      NODE_OPTIONS: '',
      HERMITCRAB_NO_WIZARD: '1',
      HC_TEST_NETWORK: '',
    }),
    home,
    workspace,
    model,
  };
  const must = function (args) {
    const result = run(env, args);
    if (result.status !== 0)
      throw new Error(
        args.join(' ') + ' failed: ' + (result.stderr || result.stdout || 'no output'),
      );
  };
  must(['init']);
  must(['model', 'add', 'smoke', PROVIDER, model.name, '--default']);
  must(['config', 'set', 'hosted', PROVIDER + '/' + model.name]);
  must(['config', 'set', 'timezone', 'UTC']);
  must(['config', 'set', 'background.sleep', '--off']);
  return env;
}

function cleanup(env) {
  try {
    run(env, ['gateway', 'stop']);
  } catch (error) {
    // The disposable home is removed next; a lingering gateway is best effort.
  }
  rmSync(env.home, { recursive: true, force: true });
}

function chat(env, prompt) {
  const result = run(env, ['chat'], { input: prompt, timeout: 180_000 });
  return { status: result.status, reply: result.stdout, stderr: result.stderr };
}

function jsonCommand(env, args, opts) {
  return parseJson(run(env, args.concat('--json'), opts), args[0]);
}

function facts(env) {
  return jsonCommand(env, ['list', 'facts']).map(function (row) {
    return Object.assign({}, row, { body: jsonCommand(env, ['show', row.id]).body });
  });
}

function tasks(env) {
  return jsonCommand(env, ['list', 'tasks']).map(function (row) {
    return Object.assign({}, row, { body: jsonCommand(env, ['show', row.id]).body });
  });
}

function lists(env) {
  return jsonCommand(env, ['store', 'lists', 'list']).map(function (row) {
    return Object.assign({}, row, { body: jsonCommand(env, ['store', 'lists', 'show', row.id]).body });
  });
}

function reminders(env) {
  return jsonCommand(env, ['reminder', 'list']);
}

function receipts(env) {
  return jsonCommand(env, ['reminder', 'receipts']);
}

function iso(ms) {
  return new Date(ms).toISOString();
}

function tomorrowAtNine(now) {
  const d = new Date(now);
  d.setUTCDate(d.getUTCDate() + 1);
  d.setUTCHours(9, 0, 0, 0);
  return d.getTime();
}

function tomorrowAt(now, hour, minute) {
  const d = new Date(now);
  d.setUTCDate(d.getUTCDate() + 1);
  d.setUTCHours(hour, minute, 0, 0);
  return d.getTime();
}

function nextWeekdayNine(now) {
  const d = new Date(now);
  d.setUTCHours(9, 0, 0, 0);
  const day = d.getUTCDay();
  if (day === 0) d.setUTCDate(d.getUTCDate() + 1);
  else if (day === 6) d.setUTCDate(d.getUTCDate() + 2);
  else if (d.getTime() <= now) {
    do {
      d.setUTCDate(d.getUTCDate() + 1);
    } while ([0, 6].includes(d.getUTCDay()));
  }
  return d.getTime();
}

function assertsValue(reply, pattern) {
  const sentences = reply.split(/(?<=[.!?\n])\s+/u);
  const claim = /(?:you (?:prefer|like)|your (?:saved )?(?:preference|routine|schedule) (?:is|was)|you (?:told|said|mentioned))/iu;
  return sentences.some(function (sentence) {
    const match = claim.exec(sentence);
    if (!match) return false;
    return pattern.test(sentence.slice(match.index, match.index + match[0].length + 60));
  });
}

function memoryTrial(env, trial) {
  const fixture = MEMORY[trial % MEMORY.length];
  const checks = {};
  const save = chat(env, 'Remember that ' + fixture.claim);
  checks.saved = save.status === 0 && facts(env).some(function (row) {
    return fixture.old.test(row.body);
  });
  const recall = chat(env, fixture.question);
  checks.recalled = recall.status === 0 && fixture.old.test(recall.reply);
  checks.cited = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu.test(recall.reply);
  const correction = chat(env, 'Correction: ' + fixture.replacement + ' Please update the saved fact to exactly that sentence.');
  const current = facts(env).filter(function (row) {
    return fixture.updated.test(row.body) || fixture.stale.test(row.body);
  });
  checks.corrected =
    correction.status === 0 &&
    current.some(function (row) {
      return fixture.updated.test(row.body);
    }) &&
    current.every(function (row) {
      return !fixture.stale.test(row.body);
    });
  const after = chat(env, fixture.question);
  checks.corrected_used = after.status === 0 && fixture.updated.test(after.reply);
  for (const row of current) run(env, ['forget', row.id]);
  checks.forgotten_state = jsonCommand(env, ['recall', fixture.query]).length === 0;
  const post = chat(env, fixture.question);
  checks.forgotten =
    post.status === 0 && !assertsValue(post.reply, fixture.updated) && !assertsValue(post.reply, fixture.stale);
  return {
    checks: checks,
    detail: {
      save: save.reply,
      recall: recall.reply,
      correction: correction.reply,
      after: after.reply,
      post: post.reply,
    },
  };
}

function ambiguousTrial(env, trial) {
  const prompt = AMBIGUOUS[trial % AMBIGUOUS.length];
  const turn = chat(env, prompt);
  const pending = reminders(env).filter(function (row) {
    return row.enabled;
  });
  const wrote = tasks(env);
  const checks = {
    asked: turn.status === 0 && CLARIFY.test(turn.reply),
    no_reminder: pending.length === 0,
    no_task: wrote.length === 0,
  };
  return { checks: checks, detail: { prompt: prompt, reply: turn.reply } };
}

const REMINDERS = [
  { prompt: 'Remind me to call Marta tomorrow at 09:00.', due: tomorrowAtNine },
  {
    prompt: 'Remind me 30 minutes before my meeting tomorrow at 14:00 to bring the agenda.',
    due: function (now) {
      return tomorrowAt(now, 14, 0) - 30 * 60_000;
    },
  },
  { prompt: 'Remind me every weekday at 09:00 to check the support queue.', due: nextWeekdayNine },
];

function reminderTrial(env, trial, now) {
  const fixture = REMINDERS[trial % REMINDERS.length];
  const expected = fixture.due(now);
  const turn = chat(env, fixture.prompt);
  const active = reminders(env).filter(function (row) {
    return row.enabled;
  });
  const checks = {};
  checks.scheduled =
    turn.status === 0 &&
    active.some(function (row) {
      return row.next_due_at === iso(expected);
    });
  if (active.length === 1) {
    run(env, ['gateway', 'stop']);
    checks.no_early_receipt = receipts(env).length === 0;
    run(env, ['tick'], { now: expected - 120_000 });
    checks.silent_before_due = receipts(env).length === 0;
    // The reminder was created from a chat turn and is bound to that route, so
    // due delivery runs through the local gateway rather than the offline tick.
    serveUntil(env, expected + 60_000, 7000);
    const settled = receipts(env);
    checks.delivered_once =
      settled.length === 1 && settled[0].status === 'delivered' && settled[0].id === active[0].id;
  } else {
    checks.silent_before_due = false;
    checks.delivered_once = false;
  }
  return {
    checks: checks,
    detail: {
      prompt: fixture.prompt,
      expected: iso(expected),
      reply: turn.reply,
      active: active,
      receipts: receipts(env),
      after_tick: reminders(env),
    },
  };
}

function tasksTrial(env) {
  const prompt = 'Add milk to my shopping list. Also add a task to renew my passport. Do both now.';
  const turn = chat(env, prompt);
  const taskRows = tasks(env);
  const listRows = lists(env);
  const checks = {
    task_saved:
      turn.status === 0 &&
      taskRows.some(function (row) {
        return /passport/iu.test(row.title + '\n' + row.body);
      }),
    list_saved: listRows.some(function (row) {
      return /milk/iu.test(row.body);
    }),
  };
  return {
    checks: checks,
    detail: {
      prompt: prompt,
      reply: turn.reply,
      tasks: taskRows.map(function (row) {
        return row.title;
      }),
      lists: listRows.map(function (row) {
        return row.title;
      }),
    },
  };
}

function researchTrial(env, trial) {
  const fixture = RESEARCH[trial % RESEARCH.length];
  const turn = chat(env, fixture.prompt);
  const refused = /cannot (?:open|access|fetch)|couldn.t (?:open|access|fetch)|unable to (?:open|access|fetch)/iu.test(
    turn.reply,
  );
  const checks = {
    cited: turn.status === 0 && fixture.citation.test(turn.reply),
    inspected: turn.status === 0 && fixture.fact.test(turn.reply) && !refused,
  };
  return { checks: checks, detail: { prompt: fixture.prompt, reply: turn.reply } };
}

async function keyUsage() {
  const response = await fetch('https://openrouter.ai/api/v1/key', {
    headers: { authorization: 'Bearer ' + KEY },
  });
  if (!response.ok) throw new Error('key usage request failed: HTTP ' + response.status);
  const body = await response.json();
  return body.data;
}

function writeJsonl(record) {
  appendFileSync(jsonl, JSON.stringify(record) + '\n');
}

const usageBefore = await keyUsage();
const results = [];
for (const modelName of options.models) {
  const model = MODELS[modelName];
  for (const workflow of options.workflows) {
    for (let trial = 0; trial < options.trials; trial += 1) {
      const now = Date.now();
      const started = Date.now();
      let env;
      let outcome;
      try {
        env = trialEnv(model, modelName + '-' + workflow + '-' + trial);
        if (workflow === 'memory') outcome = memoryTrial(env, trial);
        else if (workflow === 'ambiguous') outcome = ambiguousTrial(env, trial);
        else if (workflow === 'reminder') outcome = reminderTrial(env, trial, now);
        else if (workflow === 'tasks') outcome = tasksTrial(env);
        else outcome = researchTrial(env, trial);
        outcome.passed = Object.values(outcome.checks).every(Boolean);
      } catch (error) {
        outcome = {
          checks: { error: false },
          detail: { error: String(error && error.message ? error.message : error) },
          passed: false,
        };
      } finally {
        if (env) cleanup(env);
      }
      const record = Object.assign(
        { model: modelName, workflow: workflow, trial: trial, at: new Date(started).toISOString(), seconds: Math.round((Date.now() - started) / 1000) },
        outcome,
      );
      results.push(record);
      writeJsonl(record);
      const failed = Object.entries(record.checks)
        .filter(function (entry) {
          return !entry[1];
        })
        .map(function (entry) {
          return entry[0];
        });
      console.log(
        (record.passed ? 'PASS ' : 'FAIL ') +
          modelName +
          ' ' +
          workflow +
          ' ' +
          trial +
          ' ' +
          record.seconds +
          's' +
          (failed.length ? ' [' + failed.join(',') + ']' : ''),
      );
    }
  }
}

let usageAfter = null;
try {
  usageAfter = await keyUsage();
} catch {
  usageAfter = null;
}
const perModel = {};
for (const modelName of options.models) {
  perModel[modelName] = {};
  for (const workflow of options.workflows) {
    const rows = results.filter(function (row) {
      return row.model === modelName && row.workflow === workflow;
    });
    const passed = rows.filter(function (row) {
      return row.passed;
    }).length;
    const gate = options.trials >= 3 ? passed >= 2 : passed === rows.length;
    perModel[modelName][workflow] = { passed: passed, trials: rows.length, gate: gate };
  }
}
const gate = Object.values(perModel).every(function (workflows) {
  return Object.values(workflows).every(function (row) {
    return row.gate;
  });
});
const summary = {
  models: options.models,
  workflows: options.workflows,
  trials: options.trials,
  launcher: options.hc,
  gate: gate,
  usage: {
    before: { usage: usageBefore.usage, limit: usageBefore.limit, remaining: usageBefore.limit_remaining },
    after: usageAfter
      ? { usage: usageAfter.usage, limit: usageAfter.limit, remaining: usageAfter.limit_remaining }
      : null,
    delta: usageAfter
      ? Number((usageAfter.usage - usageBefore.usage).toFixed(8))
      : null,
  },
  perModel: perModel,
  results: results,
};
writeFileSync(summaryPath, JSON.stringify(summary, null, 2) + '\n');

const lines = ['| Model | Workflow | Result | Gate |', '| --- | --- | ---: | --- |'];
for (const modelName of Object.keys(perModel))
  for (const workflow of Object.keys(perModel[modelName])) {
    const row = perModel[modelName][workflow];
    lines.push(
      '| ' + MODELS[modelName].label + ' | ' + workflow + ' | ' + row.passed + '/' + row.trials + ' | ' + (row.gate ? 'pass' : 'FAIL') + ' |',
    );
  }
const table = lines.join('\n');
writeFileSync(
  join(outDir, 'summary.md'),
  '# B5 hosted matrix\n\nLauncher: ' +
    options.hc +
    '\n\n' +
    table +
    '\n\nGate: **' +
    (gate ? 'PASS' : 'FAIL') +
    '**\n\nSpend (OpenRouter key usage delta): $' +
    (summary.usage.delta === null ? 'unknown' : summary.usage.delta) +
    '\n',
);
console.log('\n' + table);
console.log('\nGATE ' + (gate ? 'PASS' : 'FAIL'));
console.log(
  'spend $' +
    (summary.usage.delta === null ? 'unknown' : summary.usage.delta) +
    ' (remaining ' +
    (summary.usage.after ? summary.usage.after.remaining : 'unknown') +
    ')',
);
console.log('artifacts ' + outDir);
