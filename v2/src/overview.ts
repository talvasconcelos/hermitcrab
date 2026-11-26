import type { MemoryStore } from './memory/store.js';
import { checklistView, RecordStore } from './stores.js';
import { Reminders, type Clock } from './reminders.js';

const outstanding =
  (statuses: readonly string[]) => (row: { status?: string }) =>
    statuses.includes(row.status ?? '');

// One labelled, bounded view for "what is left?" and for the prompt. Each
// source is queried directly so a claim of completeness is never based on tasks
// alone, and completed/cancelled records stay excluded.
export function overview(store: MemoryStore, clock: Clock) {
  const ws = store.ws;
  const tasks = store
    .memoryList('tasks')
    .filter(outstanding(['open', 'in_progress']));
  const goals = store.memoryList('goals').filter(outstanding(['active']));
  const lists = new RecordStore(store.ws, 'lists').list().flatMap((row) => {
    if (!('remainingCount' in row) || !row.remainingCount) return [];
    const record = new RecordStore(store.ws, 'lists').checklistRecord(row.id);
    if (!record) return [];
    const view = checklistView(record.body);
    return [
      {
        id: row.id,
        title: row.title,
        remaining: view.remainingCount,
        completed: view.completedCount,
        items: view.items.filter((item) => !item.done).slice(0, 10),
      },
    ];
  });
  const projects = new RecordStore(store.ws, 'projects')
    .followUps()
    .flatMap((row) => {
      if (!('items' in row) || !('remainingCount' in row)) return [];
      const open = row.items.filter((item) => !item.done);
      if (!open.length) return [];
      return [
        {
          id: row.id,
          title: row.title,
          remaining: row.remainingCount,
          items: open.slice(0, 10),
        },
      ];
    });
  const reminders = (() => {
    const rows = new Reminders(ws, clock).list();
    const all = Array.isArray(rows) ? rows : [rows];
    return all
      .filter(
        (row) =>
          'status' in row && ['active', 'paused'].includes(String(row.status)),
      )
      .map((row) => ({
        id: 'id' in row ? row.id : undefined,
        title: 'title' in row ? row.title : undefined,
        status: 'status' in row ? row.status : undefined,
        next_due_at: 'next_due_at' in row ? row.next_due_at : undefined,
      }));
  })();
  return {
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

export function promptContext(
  store: MemoryStore,
  clock: Clock,
  query?: string,
  previous?: string,
) {
  const view = overview(store, clock);
  const sections: string[] = [
    'Workspace map: memory records are facts, decisions, goals, tasks and reflections; everyday stores are knowledge, people, lists, projects, reminders and scratchpads. Use the tools for exact reads; this is a bounded snapshot for the current turn.',
  ];
  if (view.tasks.length)
    sections.push(
      'Outstanding tasks (open/in_progress):\n' +
        view.tasks
          .slice(0, 8)
          .map(
            (task) =>
              `- ${line(task.title, 120)}${task.due ? ` (due: ${line(task.due, 60)})` : ''}${task.priority ? ` [${line(task.priority, 24)}]` : ''} (${task.status})`,
          )
          .join('\n'),
    );
  if (view.goals.length)
    sections.push(
      'Active goals:\n' +
        view.goals
          .slice(0, 5)
          .map((goal) => `- ${line(goal.title, 120)} (${goal.status})`)
          .join('\n'),
    );
  if (view.lists.length)
    sections.push(
      'Checklists with remaining items:\n' +
        view.lists
          .slice(0, 5)
          .map(
            (list) =>
              `- ${line(list.title, 120)} (${list.remaining} remaining): ${list.items.map((item) => line(item.text, 80)).join('; ')}`,
          )
          .join('\n'),
    );
  if (view.projects.length)
    sections.push(
      'Project follow-ups:\n' +
        view.projects
          .slice(0, 5)
          .map(
            (project) =>
              `- ${line(project.title, 120)} (${project.remaining} remaining): ${project.items.map((item) => line(item.text, 80)).join('; ')}`,
          )
          .join('\n'),
    );
  if (view.reminders.length)
    sections.push(
      'Scheduled reminders (not tasks):\n' +
        view.reminders
          .slice(0, 5)
          .map(
            (reminder) =>
              `- ${line(reminder.title, 120)} (${reminder.status}${reminder.next_due_at ? `, next ${reminder.next_due_at}` : ''})`,
          )
          .join('\n'),
    );
  const searchable =
    query !== undefined && query.length <= 500 && /[\p{L}\p{N}]/u.test(query);
  if (searchable) {
    const recalled = store.recall(query!, undefined, 6, { previous });
    if (recalled.length)
      sections.push(
        'Relevant memory records:\n' +
          recalled
            .map(
              (row) =>
                `- [${row.category}] ${line(row.title, 120)}: ${line(row.excerpt, 160)}`,
            )
            .join('\n'),
      );
    const knowledge = new RecordStore(store.ws, 'knowledge').search(query, 4);
    if (knowledge.length)
      sections.push(
        'Relevant knowledge:\n' +
          knowledge
            .map(
              (row) => `- ${line(row.title, 120)}: ${line(row.excerpt, 160)}`,
            )
            .join('\n'),
      );
    const people = new RecordStore(store.ws, 'people').search(query, 3);
    if (people.length)
      sections.push(
        'Relevant people:\n' +
          people
            .map(
              (row) => `- ${line(row.title, 120)}: ${line(row.excerpt, 160)}`,
            )
            .join('\n'),
      );
  }
  sections.push(
    'Use memory_recall or memory_inspect for detail. Commitments belong in tasks with due/priority when known; named checklists belong to the lists store. Use profile_manage for requested preference corrections, forgetting and restoration; resolve IDs and revisions yourself. Other record forgetting and restoration remain owner CLI controls.',
  );
  return sections.join('\n\n');
}
