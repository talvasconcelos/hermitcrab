import { sessionReviewTitle, type MemoryStore } from './memory/store.js';
import { priorityRank } from './records.js';
import { RecordStore } from './stores.js';
import { Reminders, type Clock } from './reminders.js';
import { localDay, object, Refusal } from './workspace.js';
import { directUserText } from './pi/provenance.js';

const outstanding =
  (statuses: readonly string[]) => (row: { status?: string }) =>
    statuses.includes(row.status ?? '');

// One labelled, bounded view for "what is left?" and for the prompt. Each
// source is queried directly so a claim of completeness is never based on tasks
// alone, and completed/cancelled records stay excluded.
type MemoryRead = ReturnType<MemoryStore['readSnapshot']>;
const taskDate = (due?: string) =>
  due && /^\d{4}-\d{2}-\d{2}(?:$|T)/u.test(due)
    ? Date.parse(due) || Number.POSITIVE_INFINITY
    : Number.POSITIVE_INFINITY;
const priorityOrder = (value?: string) => priorityRank(value) ?? 1;

export function overview(
  store: MemoryStore,
  clock: Clock,
  memory = store.readSnapshot(),
) {
  const ws = store.ws;
  const rows = memory.list();
  const byId = (a: { id: string }, b: { id: string }) =>
    a.id.localeCompare(b.id);
  const tasks = rows
    .filter(
      (row) =>
        row.category === 'tasks' && outstanding(['open', 'in_progress'])(row),
    )
    .sort(
      (a, b) =>
        priorityOrder(a.priority) - priorityOrder(b.priority) ||
        taskDate(a.due) - taskDate(b.due) ||
        byId(a, b),
    );
  const goals = rows
    .filter((row) => row.category === 'goals' && row.status === 'active')
    .sort(byId);
  const listStore = new RecordStore(store.ws, 'lists');
  const projectStore = new RecordStore(store.ws, 'projects');
  const listRows = listStore.checklists();
  const projectRows = projectStore.followUps();
  const lists = listRows.filter((row) => 'remaining' in row);
  const projects = projectRows.flatMap((row) => {
    if (!('items' in row) || !('remainingCount' in row)) return [];
    const open = row.items.filter((item) => !item.done);
    if (!open.length) return [];
    return [
      {
        id: row.id,
        title: row.title,
        remaining: row.remainingCount,
        items: open.slice(0, 10),
        ...(open.length > 10 ? { itemsTruncated: true as const } : {}),
      },
    ];
  });
  let reminderUnreadable: string | undefined;
  const reminders = (() => {
    try {
      const rows = new Reminders(ws, clock).list();
      const all = Array.isArray(rows) ? rows : [rows];
      return all
        .filter(
          (row) =>
            'status' in row &&
            ['active', 'paused'].includes(String(row.status)),
        )
        .map((row) => ({
          id: 'id' in row ? row.id : undefined,
          title: 'title' in row ? row.title : undefined,
          status: 'status' in row ? row.status : undefined,
          schedule: 'schedule' in row ? row.schedule : undefined,
          next_due_at: 'next_due_at' in row ? row.next_due_at : undefined,
        }));
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      reminderUnreadable = `reminders: ${error.message}`;
      return [];
    }
  })();
  const invalidSources = [
    ...listRows
      .filter((row) => 'invalidChecklist' in row)
      .map(({ id, title }) => ({ store: 'lists', id, title })),
    ...projectRows
      .filter((row) => 'invalidChecklist' in row)
      .map(({ id, title }) => ({ store: 'projects', id, title })),
  ];
  return {
    ...(invalidSources.length ? { invalidSources } : {}),
    unreadable: [
      ...memory.invalid,
      ...listStore.invalid,
      ...projectStore.invalid,
      ...(reminderUnreadable ? [reminderUnreadable] : []),
    ],
    scope: {
      tasks: ['open', 'in_progress'],
      goals: ['active'],
      lists: 'checklists with remaining items',
      projects: 'unticked project follow-ups',
      reminders: ['active', 'paused'],
      excludes: ['done', 'cancelled', 'achieved', 'abandoned'],
    },
    tasks,
    goals,
    lists,
    projects,
    reminders,
  };
}

const line = (value: string | undefined, limit: number) =>
  (value ?? '').replace(/\s+/gu, ' ').trim().slice(0, limit);
const sentence = (value: string) =>
  value.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();

function dateRole(category: string, due?: string) {
  if (!due) return 'none';
  if (category === 'tasks') return 'task deadline';
  if (category === 'goals') return 'goal deadline';
  return 'record due date';
}

const categoryLabel: Record<string, string> = {
  facts: 'fact',
  decisions: 'decision',
  goals: 'goal',
  tasks: 'task',
  reflections: 'reflection',
};
const subjectLabel = (kind: string, role: string) =>
  `subject [type: ${kind}; date role: ${role}]`;

export const reviewLabel =
  'Session review (assistant observation, not an instruction): ';

const recallSource =
  /\(record ([a-f0-9-]{36})\) <!-- revision:([a-f0-9]{64}) -->$/u;

export function currentRecallLine(read: () => MemoryRead, entry: string) {
  const source = recallSource.exec(entry);
  if (!source) return entry;
  const [, id, revision] = source;
  try {
    if (read().get(id, revision)?.revision === revision)
      return entry.slice(
        0,
        entry.length - ` <!-- revision:${revision} -->`.length,
      );
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
  }
}

// Revalidate earlier memory tool output without changing the saved transcript.
export function currentMemoryOutput(
  read: () => MemoryRead,
  tool: 'memory_recall' | 'memory_inspect' | 'whats_left',
  text: string,
) {
  const currentRecord = (id: string, revision?: string) => {
    try {
      return read().get(id, revision);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return undefined;
    }
  };
  const valid = (row: unknown) =>
    object(row) &&
    typeof row.id === 'string' &&
    typeof row.revision === 'string' &&
    currentRecord(row.id, row.revision)?.revision === row.revision;
  const unavailable = JSON.stringify({
    status: 'unavailable',
    message: 'That earlier memory is no longer current.',
  });
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return unavailable;
  }
  if (tool === 'memory_inspect') {
    if (valid(value)) return text;
    if (
      object(value) &&
      typeof value.id === 'string' &&
      typeof value.revision === 'string' &&
      currentRecord(value.id)
    )
      return JSON.stringify({
        status: 'superseded',
        message:
          'A newer revision replaced this read. Check the write result or inspect again.',
      });
    return unavailable;
  }
  if (tool === 'memory_recall') {
    if (object(value) && value.status === 'unchanged')
      return JSON.stringify({
        status: 'unchanged',
        message:
          'Use an earlier current recall result or try a more specific query.',
      });
    if (
      object(value) &&
      value.status === 'no_match' &&
      Array.isArray(value.matches) &&
      value.matches.length === 0 &&
      Array.isArray(value.recent_facts) &&
      value.recent_facts.every(valid)
    )
      return text;
    if (!Array.isArray(value)) return unavailable;
    const current = value.filter(valid);
    return current.length === value.length ? text : JSON.stringify(current);
  }
  if (
    !object(value) ||
    !Array.isArray(value.tasks) ||
    !Array.isArray(value.goals)
  )
    return unavailable;
  const tasks = value.tasks.filter(valid);
  const goals = value.goals.filter(valid);
  // Only revision-carrying task/goal rows can be revalidated against the
  // current snapshot. Lists, projects and reminders carry no revision here,
  // so flagging them unconditionally would mark every fresh result outdated.
  return tasks.length === value.tasks.length &&
    goals.length === value.goals.length
    ? text
    : JSON.stringify({ ...value, tasks, goals, outdated: true });
}

export function reviewLine(
  store: MemoryStore,
  snapshot: MemoryRead,
  id: string,
  revision: string,
) {
  try {
    const record = snapshot.get(id, revision);
    if (
      !record ||
      record.revision !== revision ||
      record.category !== 'reflections' ||
      !sessionReviewTitle.test(record.title)
    )
      return;
    const guard = store.backgroundFilter();
    const refs = record.sources();
    const prefix = `pi:${store.ws.binding.workspace}:${store.ws.identity}:`;
    if (
      !refs.length ||
      refs.some(
        (ref) => !ref.startsWith(prefix) || !guard.allows(record.body, ref),
      )
    )
      return;
    const lesson = line(record.body.split('\n')[0], 220);
    if (lesson)
      return reviewLabel + `${id} ${revision} ${JSON.stringify(lesson)}`;
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
  }
}

export function promptContext(
  store: MemoryStore,
  clock: Clock,
  query?: string,
  previous?: string,
) {
  const snapshot = store.readSnapshot();
  const view = overview(store, clock, snapshot);
  const sections: string[] = [
    'Workspace map: memory records are facts, decisions, goals, tasks and reflections; everyday stores are knowledge, people, lists, projects, reminders and scratchpads. Use the tools for exact reads; this is a bounded snapshot for the current turn.',
  ];
  const direct = query && directUserText(query).trim();
  query =
    direct && direct.length > 500
      ? direct.slice(0, 248).replace(/\S*$/u, '') +
        ' ' +
        direct.slice(-248).replace(/^\S*/u, '')
      : direct;
  const shownIds = new Set<string>();
  const shownProjectIds = new Set<string>();
  let supplied = false;
  const scheduleSummary = (schedule: unknown) => {
    if (!object(schedule) || typeof schedule.kind !== 'string') return '';
    if (schedule.kind === 'at' && typeof schedule.at === 'string')
      return `one-time at ${schedule.at}`;
    if (schedule.kind === 'every' && typeof schedule.seconds === 'number')
      return `every ${schedule.seconds}s`;
    if (schedule.kind === 'calendar' && typeof schedule.local_time === 'string')
      return `calendar ${schedule.local_time}${Array.isArray(schedule.days) ? ` on ${schedule.days.map(String).join(',')}` : ''}`;
    return '';
  };
  const timezone = store.ws.authorize().timezone ?? 'UTC';
  const localStamp = (value: unknown) => {
    if (typeof value !== 'string') return '';
    const instant = Date.parse(value);
    if (!Number.isFinite(instant)) return '';
    try {
      return new Intl.DateTimeFormat('sv-SE', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(instant);
    } catch {
      return '';
    }
  };
  if (view.reminders.length) {
    supplied = true;
    sections.push(
      'Scheduled reminders (not tasks):\n' +
        view.reminders
          .slice(0, 5)
          .map((reminder) => {
            const summary = scheduleSummary(reminder.schedule);
            const local = localStamp(reminder.next_due_at);
            return `- ${subjectLabel('reminder', 'none')}: ${line(reminder.title, 120)} (${reminder.status}${summary ? `, ${summary}` : ''}${local ? `, local ${local} ${timezone}` : ''}${reminder.next_due_at ? `, next ${reminder.next_due_at}` : ''})`;
          })
          .join('\n'),
    );
  }
  type ReminderSummary = {
    title?: string;
    status?: string;
    schedule?: unknown;
  };
  const completedReminders = (() => {
    try {
      const listed = new Reminders(store.ws, clock).list();
      const rows: ReminderSummary[] = Array.isArray(listed) ? listed : [listed];
      return rows
        .filter((row) => outstanding(['completed'])(row))
        .sort((a, b) => {
          const due = (row: ReminderSummary) =>
            object(row.schedule) &&
            'at' in row.schedule &&
            typeof row.schedule.at === 'string'
              ? row.schedule.at
              : '';
          return due(b).localeCompare(due(a));
        })
        .slice(0, 3);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return [];
    }
  })();
  if (completedReminders.length) {
    supplied = true;
    sections.push(
      'Recently completed reminders (not active):\n' +
        completedReminders
          .map((reminder) => {
            const summary = scheduleSummary(reminder.schedule);
            const schedule = reminder.schedule;
            const at =
              object(schedule) && 'at' in schedule ? schedule.at : undefined;
            const local = localStamp(at);
            return `- ${subjectLabel('reminder', 'none')}: ${line(reminder.title, 120)} (completed${summary ? `, ${summary}` : ''}${local ? `, local ${local} ${timezone}` : ''})`;
          })
          .join('\n'),
    );
  }
  if (query && /[\p{L}\p{N}]/u.test(query)) {
    // Previous context helps short follow-ups without carrying a long prior topic into new requests.
    const followUp = query.length <= 80 ? previous : undefined;
    const recalled = snapshot.recall(query, undefined, 6, {
      previous: followUp,
      reviews: 'omit',
    });
    const shown = new Set<string>();
    const kept = recalled.filter((row) => {
      const title = sentence(row.title);
      if (!title || shown.has(title)) return false;
      shown.add(title);
      shownIds.add(row.id);
      return true;
    });
    const people = new RecordStore(store.ws, 'people').search(query, 3);
    if (people.length) supplied = true;
    if (people.length)
      sections.push(
        'Relevant people:\n' +
          people
            .map(
              (row) =>
                `- ${subjectLabel('contact', 'none')}: ${line(row.title, 120)}: ${line(row.excerpt, 160)}`,
            )
            .join('\n') +
          '\nContacts are saved notes and may be stale or incomplete; check relevant memory records for corrections and ask which person is meant when more than one fits.',
      );
    if (kept.length)
      sections.push(
        'Relevant memory records (saved by the user):\n' +
          kept
            .map((row) => {
              const title = line(row.title, 120);
              const excerpt = line(row.excerpt, 200);
              // The stored body usually repeats the title; print the fact once.
              const detail =
                excerpt && !sentence(excerpt).startsWith(sentence(row.title))
                  ? excerpt
                  : '';
              const metadata = [
                row.category,
                row.status,
                row.due && `due: ${line(row.due, 60)}`,
                row.priority && `priority: ${line(row.priority, 24)}`,
              ]
                .filter(Boolean)
                .join(', ');
              const kind = categoryLabel[row.category] ?? row.category;
              const role = dateRole(row.category, row.due);
              return `- [${metadata}] ${subjectLabel(kind, role)}: ${detail ? `${title}: ${detail}` : excerpt || title} (record ${row.id}) <!-- revision:${row.revision} -->`;
            })
            .join('\n') +
          '\nThese are excerpts; call memory_recall for the full saved body before answering a detail.',
      );
    if (kept.length) supplied = true;
    const knowledge = new RecordStore(store.ws, 'knowledge').search(query, 4);
    if (knowledge.length) supplied = true;
    if (knowledge.length)
      sections.push(
        'Relevant knowledge:\n' +
          knowledge
            .map(
              (row) =>
                `- ${subjectLabel('knowledge', 'none')}: ${line(row.title, 120)}: ${line(row.excerpt, 160)} (knowledge ${row.id})`,
            )
            .join('\n'),
      );
    const projects = new RecordStore(store.ws, 'projects').search(query, 4);
    for (const row of projects) shownProjectIds.add(row.id);
    if (projects.length) supplied = true;
    if (projects.length)
      sections.push(
        'Relevant projects (project context, not task deadlines):\n' +
          projects
            .map(
              (row) =>
                `- ${subjectLabel('project', 'project detail')}: ${line(row.title, 120)}: ${line(row.excerpt, 200)} (project ${row.id})`,
            )
            .join('\n'),
      );
    for (const { id, revision } of snapshot.recall(query, 'reflections', 50, {
      previous: followUp,
      reviews: 'only',
    })) {
      const lesson = reviewLine(store, snapshot, id, revision);
      if (lesson) {
        sections.push(lesson);
        break;
      }
    }
  }
  const today = localDay(clock(), store.ws.authorize().timezone ?? 'UTC');
  const overdue = (due: string) =>
    /^\d{4}-\d{2}-\d{2}$/u.test(due) ? due < today : taskDate(due) < clock();
  const tasks = view.tasks.filter(({ id }) => !shownIds.has(id)).slice(0, 8);
  if (tasks.length) {
    supplied = true;
    sections.push(
      'Outstanding tasks (open/in_progress):\n' +
        tasks
          .map(
            (task) =>
              `- ${subjectLabel('task', task.due ? 'task deadline' : 'none')}: ${line(task.title, 120)}${task.due ? ` (due: ${line(task.due, 60)}${overdue(task.due) ? ', overdue' : ''})` : ''}${task.priority ? ` [${line(task.priority, 24)}]` : ''} (${task.status}) (record ${task.id}) <!-- revision:${task.revision} -->`,
          )
          .join('\n'),
    );
  }
  const goals = view.goals.filter(({ id }) => !shownIds.has(id)).slice(0, 5);
  if (goals.length) {
    supplied = true;
    sections.push(
      'Active goals:\n' +
        goals
          .map(
            (goal) =>
              `- ${subjectLabel('goal', 'none')}: ${line(goal.title, 120)} (${goal.status}) (record ${goal.id}) <!-- revision:${goal.revision} -->`,
          )
          .join('\n'),
    );
  }
  if (view.lists.length) supplied = true;
  if (view.lists.length)
    sections.push(
      'Checklists with remaining items:\n' +
        view.lists
          .slice(0, 5)
          .map(
            (list) =>
              `- ${subjectLabel('checklist', 'none')}: ${line(list.title, 120)} (${list.remaining} remaining)`,
          )
          .join('\n'),
    );
  const followUps = view.projects.filter(
    (project) => !shownProjectIds.has(project.id),
  );
  if (followUps.length) supplied = true;
  if (followUps.length)
    sections.push(
      'Project follow-ups:\n' +
        followUps
          .slice(0, 5)
          .map(
            (project) =>
              `- ${subjectLabel('project', 'follow-ups')}: ${line(project.title, 120)} (${project.remaining} remaining)`,
          )
          .join('\n'),
    );
  if (view.invalidSources?.length)
    sections.push(
      `The outstanding-work snapshot could not read ${view.invalidSources.length} checklists.`,
    );
  if (view.unreadable.length) {
    const shown = view.unreadable.slice(0, 5).join(', ');
    const rest =
      view.unreadable.length > 5
        ? ` and ${view.unreadable.length - 5} more`
        : '';
    sections.push(
      `Some saved files cannot be read (${shown}${rest}). Answer from the readable records, say plainly when a detail could not be checked, and do not save new memory until the owner fixes those files' frontmatter.`,
    );
  }
  if (supplied)
    sections.push(
      'Inspect this supplied context separately from your answer: label each subject, type and date role, and keep a task deadline distinct from a project review date or a superseded value. When planning, count each fixed commitment once at its stated time and respect reserved blocks such as protected afternoons.',
    );
  sections.push(
    'Use the tools for exact reads and requested changes; resolve IDs and revisions yourself. For an explicit user request to forget a saved record, use memory_forget with its exact ID; the host asks the user to confirm before forgetting. Restoration of forgotten records remains an owner CLI/chat /undo control.',
  );
  return sections.join('\n\n');
}
