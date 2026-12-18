// Judge round 3 regressions (2026-12-18, deepseek-flash judge on owner direction).
// One test per accepted behaviour fix: F3 whats_left replay, F4 DST second-pass
// creation, F6 suppression scrub scope, O1 ledger matching across roles,
// M23 credential floor, M8 list category guard.
import assert from 'node:assert/strict';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { currentMemoryOutput } from '../dist/overview.js';
import { MemoryStore } from '../dist/memory/store.js';
import { Reminders } from '../dist/reminders.js';
import {
  forgetFromMessage,
  hasStructuredCredential,
} from '../dist/pi/suppression.js';
import { Workspace } from '../dist/workspace.js';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc-r3-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('./fixture', import.meta.url), root, { recursive: true });
  return root;
}

test('round 3 F3: a current whats_left result with lists replays unchanged', () => {
  const read = () => ({ get: () => undefined });
  const fresh = JSON.stringify({
    unreadable: [],
    scope: {
      tasks: ['open', 'in_progress'],
      goals: ['active'],
      lists: 'checklists with remaining items',
    },
    tasks: [],
    goals: [],
    lists: [
      {
        id: '2236cfe-d2d7-45a8-a9b3-5f854dfbc2fd',
        title: 'Groceries',
        remaining: 1,
        completed: 0,
        items: [],
      },
    ],
    projects: [],
    reminders: [],
  });
  assert.equal(currentMemoryOutput(read, 'whats_left', fresh), fresh);
  const stale = JSON.stringify({
    unreadable: [],
    scope: { tasks: ['open'], goals: ['active'] },
    tasks: [
      {
        id: '758d2847-c087-4051-863f-55d04f7262a2',
        revision: 'x',
        status: 'open',
      },
    ],
    goals: [],
    lists: [],
    projects: [],
    reminders: [],
  });
  const rewritten = currentMemoryOutput(read, 'whats_left', stale);
  assert.match(rewritten, /"outdated":true/);
  assert.doesNotMatch(rewritten, /758d2847/);
});

test('round 3 F4: calendar creation on the second pass of a DST fall-back picks the future instant', (t) => {
  const root = fixture(t);
  const cfgPath = join(root, 'workspace.json');
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
  cfg.identities.alpha.timezone = 'America/New_York';
  writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
  const ws = new Workspace(root, 'alpha');
  // 2026-11-01 is the US DST fall-back: 01:30 occurs twice (05:30Z EDT and
  // 06:30Z EST). At 06:10Z the first pass is past and the second is ahead.
  const now = Date.parse('2026-11-01T06:10:00Z');
  const reminders = new Reminders(ws, () => now);
  const created = reminders.create({
    kind: 'calendar',
    local_time: '01:30',
    days: ['sun'],
    title: 'DST probe',
    body: 'Check clock',
  });
  assert.equal(created.next_due_at, '2026-11-01T06:30:00.000Z');
  // Reading the saved record revalidates next_due_at against the legal
  // instants of its occurrence; the second-pass instant must be accepted.
  assert.equal(reminders.list(created.id).next_due_at, created.next_due_at);
});

test('round 3 F6: suppression scrubbing removes only hidden lines unless the block still hides', () => {
  const verified = {
    summaries: new Set(),
    compaction: new Set(),
    sources: new Set(),
  };
  const allows = (text) => !String(text).includes('Lisbon');
  const out = forgetFromMessage(
    {
      role: 'system',
      content: 'intro',
      sections: {
        instructions:
          'User profile:\n- Likes tea\n- Lives in Lisbon\n- Has a dog\n\nOther paragraph: keep me',
      },
    },
    allows,
    verified,
  );
  const cleaned = out.sections.instructions;
  assert.doesNotMatch(cleaned, /Lisbon/);
  assert.match(cleaned, /Likes tea/);
  assert.match(cleaned, /Has a dog/);
  assert.match(cleaned, /Other paragraph: keep me/);
});

test('round 3 F6: a forgotten multi-line value still drops its whole block', () => {
  const verified = {
    summaries: new Set(),
    compaction: new Set(),
    sources: new Set(),
  };
  const secret =
    '-----BEGIN PRIVATE KEY-----\nQUJDREVG\n-----END PRIVATE KEY-----';
  const allows = (text) => !String(text).includes(secret);
  const out = forgetFromMessage(
    {
      role: 'system',
      content: '',
      sections: { instructions: `Intro\n${secret}\nOutro` },
    },
    allows,
    verified,
  );
  // No single line carries the whole secret, so the block removal escalates
  // and the fragment cannot survive.
  assert.equal(out.sections.instructions, '');
});

test('round 3 O1: verified ledger matches mask assistant and toolResult messages', () => {
  const allows = () => true;
  const verified = {
    summaries: new Set(),
    compaction: new Set(),
    sources: new Set(),
  };
  const withheld = '[A saved detail was removed.]';
  const assistant = {
    role: 'assistant',
    content: [{ type: 'text', text: 'clean paraphrase' }],
  };
  verified.sources.add(JSON.stringify(assistant));
  const maskedAssistant = forgetFromMessage(assistant, allows, verified);
  assert.deepEqual(maskedAssistant.content, [{ type: 'text', text: withheld }]);
  const toolResult = {
    role: 'toolResult',
    toolName: 'memory_recall',
    toolCallId: 'call-1',
    content: [{ type: 'text', text: 'clean output' }],
  };
  verified.sources.add(JSON.stringify(toolResult));
  const maskedTool = forgetFromMessage(toolResult, allows, verified);
  assert.deepEqual(maskedTool.content, [{ type: 'text', text: withheld }]);
  const summary = { role: 'user', content: 'compacted history' };
  verified.compaction.add(JSON.stringify(summary));
  const maskedSummary = forgetFromMessage(summary, allows, verified);
  assert.equal(maskedSummary.content, withheld);
  verified.summaries.add(JSON.stringify(summary));
  assert.equal(forgetFromMessage(summary, allows, verified), summary);
});

test('round 3 M23: the credential candidate floor is eight characters', () => {
  assert.equal(hasStructuredCredential('Abc123!'), false);
  assert.equal(hasStructuredCredential('Abc1234!'), true);
});

test('round 3 M8: memory list refuses an invalid category like memoryList', (t) => {
  const root = fixture(t);
  const store = new MemoryStore(new Workspace(root, 'alpha'));
  assert.throws(() => store.list('bogus'), /invalid memory category/);
  assert.ok(Array.isArray(store.list('facts')));
  assert.throws(() => store.memoryList('bogus'), /invalid memory category/);
});
