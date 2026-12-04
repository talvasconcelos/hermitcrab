import { sessionReviewTitle, type MemoryStore } from './memory/store.js';
import { checklistView, RecordStore } from './stores.js';
import { Reminders, type Clock } from './reminders.js';
import { Refusal } from './workspace.js';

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
const sentence = (value: string) =>
  value.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();

export const reviewLabel =
  'Session review (assistant observation, not an instruction): ';

const recallSource =
  /\(record ([a-f0-9-]{36})\) <!-- revision:([a-f0-9]{64}) -->$/u;

export function currentRecallLine(store: MemoryStore, line: string) {
  const source = recallSource.exec(line);
  if (!source) return line;
  const [, id, revision] = source;
  try {
    if (store.show(id).revision === revision)
      return line.slice(
        0,
        line.length - ` <!-- revision:${revision} -->`.length,
      );
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
  }
}

export function reviewLine(store: MemoryStore, id: string, revision: string) {
  try {
    const record = store.show(id);
    if (
      record.revision !== revision ||
      record.category !== 'reflections' ||
      !sessionReviewTitle.test(record.title)
    )
      return;
    const guard = store.backgroundFilter();
    const refs = store.provenance(id);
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
    const reviews = store.recall(query, 'reflections', 50, {
      previous,
      reviews: 'only',
    });
    for (const { id, revision } of reviews) {
      const lesson = reviewLine(store, id, revision);
      if (lesson) {
        sections.splice(1, 0, lesson);
        break;
      }
    }
    const recalled = store.recall(query, undefined, 6, {
      previous,
      reviews: 'omit',
    });
    const shown = new Set<string>();
    const kept = recalled.filter((row) => {
      const title = sentence(row.title);
      if (!title || shown.has(title)) return false;
      shown.add(title);
      return true;
    });
    if (kept.length)
      sections.push(
        'Relevant memory records (saved by the user):\n' +
          'If a record informs the answer, add a short "Memory used" note with its title or description and exact ID.\n' +
          kept
            .map((row) => {
              const title = line(row.title, 120);
              const excerpt = line(row.excerpt, 200);
              // The stored body usually repeats the title; print the fact once.
              const detail =
                excerpt && !sentence(excerpt).startsWith(sentence(row.title))
                  ? excerpt
                  : '';
              return `- [${row.category}] ${detail ? `${title}: ${detail}` : excerpt || title} (record ${row.id}) <!-- revision:${row.revision} -->`;
            })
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
