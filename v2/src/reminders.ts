import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fsyncSync,
  openSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import {
  createRegistry,
  defineDocFamily,
  defineExtension,
  defineTask,
  Harness,
  type ModelRef,
  type TaskId,
} from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { stringify } from 'yaml';
import { Audit, debugEnabled } from './audit.js';
import { MemoryStore } from './memory/store.js';
import { metaOf, publishAllocated, scan, sources } from './records.js';
import {
  boundedBytes,
  digest,
  folder,
  modelSpec,
  object,
  publish,
  refuse,
  Refusal,
  sha,
  stat,
  uuid,
  type Workspace,
} from './workspace.js';

export type Clock = () => number;
export const wallClock: Clock = () => Date.now();
export type TickBoundary = (
  phase: 'before-claim' | 'queued' | 'delivered' | 'advanced',
) => void;
const iso = (ms: number) => {
  if (!Number.isSafeInteger(ms) || ms < 0 || ms >= 253402300800000)
    refuse('invalid reminder time');
  return new Date(ms).toISOString();
};
const time = (value: unknown) => {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)
  )
    refuse('use a UTC timestamp such as 2026-12-01T09:00:00Z');
  const canonical = value.includes('.') ? value : value.replace('Z', '.000Z');
  const ms = Date.parse(canonical);
  if (iso(ms) !== canonical) refuse('invalid reminder time');
  return ms;
};
function timezone(value: unknown) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_+/-]{1,100}$/.test(value))
    refuse('invalid identity timezone');
  try {
    return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions()
      .timeZone;
  } catch {
    refuse('invalid identity timezone');
  }
}
// Numeric date expressions are validated structurally, without language or
// locale assumptions. Two components that can both be a month and a day with
// different values have more than one plausible reading.
function decimalDigits(value: string) {
  return [...value.normalize('NFKC')]
    .map((character) => {
      if (!/^\p{Nd}$/u.test(character)) return character;
      let start = character.codePointAt(0)!;
      while (/^\p{Nd}$/u.test(String.fromCodePoint(start - 1))) start -= 1;
      return String(character.codePointAt(0)! - start);
    })
    .join('');
}
export function ambiguousNumericDates(text: string) {
  const rows: { first: number; second: number }[] = [];
  const normalized = decimalDigits(text);
  for (const match of normalized.matchAll(
    /(?<![\p{Nd}])(\d{1,4})([\/.-])(\d{1,2})(?:\2(\d{1,4}))?(?![\p{Nd}])/gu,
  )) {
    const first = Number(match[1]);
    const second = Number(match[3]);
    if (match[1].length >= 3) continue;
    if (first < 1 || first > 12 || second < 1 || second > 12) continue;
    if (first === second) continue;
    rows.push({ first, second });
  }
  return rows;
}
export function hasAmbiguousNumericDate(
  text: string,
  dates: readonly { month: number; day: number }[],
) {
  const rows = ambiguousNumericDates(text);
  return dates.some(({ month, day }) =>
    rows.some(
      ({ first, second }) =>
        (first === month && second === day) ||
        (first === day && second === month),
    ),
  );
}
const clocks = new Map<string, (at: number) => number>();
function localClock(tz: string) {
  const cached = clocks.get(tz);
  if (cached) return cached;
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    calendar: 'iso8601',
    numberingSystem: 'latn',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    fractionalSecondDigits: 3,
  });
  const local = (at: number) => {
    const p = Object.fromEntries(
      format.formatToParts(at).map(({ type, value }) => [type, value]),
    );
    return Date.parse(
      `${p.year.padStart(4, '0')}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}.${p.fractionalSecond}Z`,
    );
  };
  clocks.set(tz, local);
  return local;
}
// Sample both sides of any nearby offset transition, then round-trip the
// possible instants. One-off reminders require an unambiguous wall time.
function wallTime(
  nominal: number,
  local: ReturnType<typeof localClock>,
  recurring = false,
) {
  const offsets = new Set(
    [
      -172_800_000, -129_600_000, -86_400_000, -43_200_000, 0, 43_200_000,
      86_400_000, 129_600_000, 172_800_000,
    ].map((delta) => local(nominal + delta) - (nominal + delta)),
  );
  const instants = [...offsets]
    .map((offset) => nominal - offset)
    .sort((a, b) => a - b);
  const candidates = instants.filter((at) => local(at) === nominal);
  if (candidates.length === 1 || (recurring && candidates.length > 0))
    return candidates[0];
  if (recurring && instants.length > 1) {
    // At a gap, fire at the first valid instant after the jump.
    let before = instants[0];
    let after = instants.at(-1)!;
    while (after - before > 1) {
      const middle = Math.floor((before + after) / 2);
      if (local(middle) < nominal) before = middle;
      else after = middle;
    }
    return after;
  }
  return refuse(
    'ambiguous or nonexistent local reminder time; supply UTC ending in Z',
  );
}
function atTime(value: string | undefined, tz: string) {
  if (!value || value.endsWith('Z')) return time(value);
  return wallTime(time(value + 'Z'), localClock(tz));
}
// Stable schedule identity for correlation of a retried reminder call, with
// timestamps normalized to one instant even when a retry changes the format.
export function reminderScheduleIdentity(
  input: {
    kind?: unknown;
    at?: unknown;
    event_at?: unknown;
    remind_before?: unknown;
    seconds?: unknown;
    local_time?: unknown;
    days?: unknown;
  },
  tz: string,
) {
  const instant = (value: unknown) => {
    if (typeof value !== 'string' || !value.trim()) return value ?? null;
    const text = value.trim();
    if (/(?:[zZ]|[+-]\d\d:\d\d)$/u.test(text)) {
      const parsed = Date.parse(text);
      return Number.isFinite(parsed) ? parsed : text;
    }
    try {
      return atTime(text, tz);
    } catch {
      return text;
    }
  };
  if (input.kind === 'at') {
    const event = instant(input.event_at);
    if (
      typeof event === 'number' &&
      typeof input.remind_before === 'number' &&
      Number.isSafeInteger(input.remind_before) &&
      input.remind_before > 0
    )
      return JSON.stringify(['at', event - input.remind_before * 60_000]);
    const at = instant(input.at);
    return JSON.stringify(['at', typeof at === 'number' ? at : (at ?? null)]);
  }
  return JSON.stringify([
    input.kind,
    input.seconds,
    input.local_time,
    Array.isArray(input.days) ? [...input.days].sort() : null,
  ]);
}
function seconds(value: unknown) {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > 31_536_000
  )
    refuse('every requires an integer interval of 1 to 31536000 seconds');
  return value;
}
export const calendarWeekdays = [
  'sun',
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
] as const;
const dayMs = 86_400_000;
type Calendar = {
  kind: 'calendar';
  local_time: string;
  days: string[];
  first_day: string;
};
type ScheduleInput = {
  kind: 'at' | 'every' | 'calendar';
  at?: string;
  event_at?: unknown;
  remind_before?: unknown;
  seconds?: number;
  local_time?: string;
  days?: string[];
};
function calendarFields(local_time: unknown, days: unknown) {
  if (
    typeof local_time !== 'string' ||
    !/^([01]\d|2[0-3]):[0-5]\d$/u.test(local_time)
  )
    refuse('calendar local_time must be HH:MM such as 09:00');
  if (!Array.isArray(days) || !days.length || days.length > 7)
    refuse(
      'calendar days must list one or more distinct weekdays from sun, mon, tue, wed, thu, fri, sat',
    );
  const ordered = calendarWeekdays.filter((day) => days.includes(day));
  if (ordered.length !== days.length)
    refuse(
      'calendar days must contain only distinct weekdays from sun, mon, tue, wed, thu, fri, sat',
    );
  return { local_time, days: ordered };
}
const weekday = (day: number) => calendarWeekdays[new Date(day).getUTCDay()];
function calendarInstants(
  day: number,
  localTime: string,
  local: ReturnType<typeof localClock>,
) {
  const [hours, minutes] = localTime.split(':').map(Number);
  const nominal = day + (hours * 60 + minutes) * 60_000;
  const offsets = new Set(
    [
      -172_800_000, -129_600_000, -86_400_000, -43_200_000, 0, 43_200_000,
      86_400_000, 129_600_000, 172_800_000,
    ].map((delta) => local(nominal + delta) - (nominal + delta)),
  );
  const instants = [...offsets]
    .map((offset) => nominal - offset)
    .sort((a, b) => a - b);
  const candidates = instants.filter((at) => local(at) === nominal);
  return candidates.length ? candidates : [wallTime(nominal, local, true)];
}
function scheduleOf(input: ScheduleInput, tz: string, now: number): Schedule {
  const calendar = input.local_time !== undefined || input.days !== undefined;
  if (input.event_at !== undefined || input.remind_before !== undefined) {
    if (
      input.kind !== 'at' ||
      input.at !== undefined ||
      input.seconds !== undefined ||
      calendar ||
      typeof input.event_at !== 'string' ||
      typeof input.remind_before !== 'number' ||
      !Number.isSafeInteger(input.remind_before) ||
      input.remind_before < 1
    )
      refuse(
        'use kind at with event_at and positive whole minutes in remind_before, without at or recurrence fields',
      );
    return {
      kind: 'at',
      at: iso(atTime(input.event_at, tz) - input.remind_before * 60_000),
    };
  }
  if (input.kind === 'at') {
    if (calendar)
      refuse(
        'invalid reminder schedule: kind "at" takes at or event_at/remind_before, not local_time or days; use kind "calendar" for a daily or weekday time',
      );
    if (input.seconds !== undefined)
      refuse(
        'invalid reminder schedule: kind "at" takes at, not seconds; use kind "every" for a fixed interval',
      );
    return { kind: 'at', at: iso(atTime(input.at, tz)) };
  }
  if (input.kind === 'every') {
    if (calendar)
      refuse(
        'invalid reminder schedule: kind "every" takes seconds and cannot take local_time or days; use kind "calendar" with local_time and optional days for a daily or weekday pattern',
      );
    if (input.at !== undefined)
      refuse(
        'invalid reminder schedule: kind "every" takes seconds, not at; use kind "at" for one timestamp',
      );
    const interval = seconds(input.seconds);
    return {
      kind: 'every',
      seconds: interval,
      first: iso(now + interval * 1000),
    };
  }
  if (input.kind === 'calendar') {
    if (input.at !== undefined || input.seconds !== undefined)
      refuse(
        'invalid reminder schedule: kind "calendar" takes local_time and optional days, not at or seconds',
      );
    const fields = calendarFields(
      input.local_time,
      input.days ?? [...calendarWeekdays],
    );
    const local = localClock(tz);
    let day = Math.floor(local(now) / dayMs) * dayMs;
    for (;;) {
      if (fields.days.includes(weekday(day))) {
        const slots = calendarInstants(day, fields.local_time, local);
        if (slots.some((at) => at >= now)) break;
      }
      day += dayMs;
    }
    return { kind: 'calendar', ...fields, first_day: iso(day).slice(0, 10) };
  }
  return refuse(
    'invalid reminder schedule: use kind "at" with at (UTC ISO timestamp), kind "every" with seconds, or kind "calendar" with local_time and optional days',
  );
}

type Schedule =
  | { kind: 'at'; at: string }
  | { kind: 'every'; seconds: number; first: string }
  | Calendar;
type Status = 'active' | 'paused' | 'cancelled' | 'completed';
type Fields = {
  schedule: Schedule;
  tz: string;
  enabled: boolean;
  next_due_at: string | null;
  status: Status;
  occurrence: number;
  scheduled_action?: ModelRef;
  delegated?: true;
  person_id?: string;
};
const fields = [
  'schedule',
  'tz',
  'enabled',
  'next_due_at',
  'status',
  'occurrence',
  'scheduled_action',
];
function scheduledAction(value: unknown, route: unknown, schedule: Schedule) {
  if (value === undefined) return;
  if (typeof route !== 'string' || !digest.test(route))
    refuse('scheduled action requires an authorized destination');
  if (schedule.kind === 'calendar')
    refuse('calendar schedules apply to reminder messages');
  if (schedule.kind === 'every' && schedule.seconds < 300)
    refuse('schedule agent actions at least five minutes apart');
  return modelSpec(value);
}
// Every instant a calendar occurrence can legally take: one per UTC offset
// for an ambiguous fall-back local time, one normally, and the post-jump
// instant for a gap.
function dueCandidates(
  schedule: Schedule,
  occurrence: number,
  tz: string,
): number[] {
  if (schedule.kind === 'at') return [time(schedule.at)];
  if (schedule.kind === 'every')
    return [time(schedule.first) + occurrence * schedule.seconds * 1000];
  const first = time(`${schedule.first_day}T00:00:00Z`);
  const offsets = calendarWeekdays
    .map((_, offset) => offset)
    .filter((offset) =>
      schedule.days.includes(weekday(first + offset * dayMs)),
    );
  const days =
    Math.floor(occurrence / offsets.length) * 7 +
    offsets[occurrence % offsets.length];
  return calendarInstants(
    first + days * dayMs,
    schedule.local_time,
    localClock(tz),
  );
}
function due(
  schedule: Schedule,
  occurrence: number,
  tz: string,
  notBefore = 0,
) {
  if (schedule.kind === 'at') return schedule.at;
  // An ambiguous fall-back local time has one instant per offset; pick the
  // first still ahead of notBefore so creation on the second pass resolves
  // to the occurrence that has not happened yet.
  const instants = dueCandidates(schedule, occurrence, tz);
  return iso(instants.find((at) => at >= notBefore) ?? instants[0]);
}
function skippedOccurrences(value: Fields, now: number) {
  const { schedule, occurrence, tz } = value;
  if (schedule.kind === 'at') return 0;
  const elapsed = now - time(value.next_due_at);
  if (schedule.kind === 'every')
    return Math.floor(elapsed / (schedule.seconds * 1000));
  // There is at most one slot per local day. Allow for offset changes at
  // both endpoints when bounding the search after a long downtime.
  let low = occurrence;
  let high = occurrence + Math.floor(elapsed / dayMs) + 3;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (time(due(schedule, middle, tz)) <= now) low = middle;
    else high = middle;
  }
  return low - occurrence;
}
function readFields(meta: Record<string, unknown>): Fields | undefined {
  if (!fields.some((field) => Object.hasOwn(meta, field))) return;
  const { schedule: raw, status, enabled, next_due_at, occurrence } = meta;
  if (
    !object(raw) ||
    typeof occurrence !== 'number' ||
    !Number.isSafeInteger(occurrence) ||
    occurrence < 0 ||
    (status !== 'active' &&
      status !== 'paused' &&
      status !== 'cancelled' &&
      status !== 'completed') ||
    enabled !== (status === 'active')
  )
    refuse('invalid scheduled reminder');
  const tz = timezone(meta.tz);
  let schedule: Schedule;
  if (raw.kind === 'at' && Object.keys(raw).length === 2 && occurrence === 0)
    schedule = { kind: 'at', at: iso(time(raw.at)) };
  else if (
    raw.kind === 'every' &&
    Object.keys(raw).length === 3 &&
    status !== 'completed'
  )
    schedule = {
      kind: 'every',
      seconds: seconds(raw.seconds),
      first: iso(time(raw.first)),
    };
  else if (
    raw.kind === 'calendar' &&
    Object.keys(raw).length === 4 &&
    status !== 'completed'
  ) {
    const fields = calendarFields(raw.local_time, raw.days);
    const first = time(`${raw.first_day}T00:00:00Z`);
    if (!fields.days.includes(weekday(first)))
      refuse('invalid first calendar day');
    schedule = {
      kind: 'calendar',
      ...fields,
      first_day: iso(first).slice(0, 10),
    };
  } else refuse('invalid reminder schedule');
  let expected: string | null;
  if (status === 'cancelled' || status === 'completed') {
    if (next_due_at !== null) refuse('invalid reminder next_due_at');
    expected = null;
  } else {
    if (
      typeof next_due_at !== 'string' ||
      !dueCandidates(schedule, occurrence, tz).map(iso).includes(next_due_at)
    )
      // A saved next_due_at may be any legal instant of its occurrence; an
      // ambiguous fall-back creation stores the second-pass instant.
      refuse('invalid reminder next_due_at');
    expected = next_due_at;
  }
  const action = scheduledAction(
    meta.scheduled_action,
    meta.delivery_route,
    schedule,
  );
  if (
    meta.delegated !== undefined &&
    (meta.delegated !== true || !action || schedule.kind !== 'at')
  )
    refuse('invalid background delegation');
  if (
    meta.person_id !== undefined &&
    (typeof meta.person_id !== 'string' || !uuid.test(meta.person_id))
  )
    refuse('invalid follow-up contact');
  return {
    schedule,
    status,
    enabled,
    next_due_at: expected,
    occurrence,
    tz,
    ...(action ? { scheduled_action: action } : {}),
    ...(meta.delegated === true ? { delegated: true as const } : {}),
    ...(typeof meta.person_id === 'string'
      ? { person_id: meta.person_id }
      : {}),
  };
}
const render = (meta: Record<string, unknown>, body: string) =>
  `---\n${stringify(meta).trimEnd()}\n---\n${body}`;

export type ReminderInput = ScheduleInput & {
  title: string;
  body: string;
  source?: string;
  operation?: string;
  destination?: string;
  actionModel?: ModelRef;
  delegated?: true;
  personId?: string;
  taskToClose?: string;
  taskToComplete?: string;
  ordinaryMessage?: boolean;
};
export class Reminders {
  constructor(
    readonly ws: Workspace,
    readonly clock: Clock,
  ) {}
  private root() {
    this.ws.authorize();
    return join(this.ws.identityRoot, 'reminders');
  }
  items() {
    const seen = new Set<string>();
    return scan(this.root()).map(({ record, path }) => {
      if (seen.has(record.id)) refuse('ambiguous reminder ID');
      seen.add(record.id);
      const meta = metaOf(record.frontmatter);
      return { record, path, meta, fields: readFields(meta) };
    });
  }
  list(id?: string, options?: { delivery: boolean; route?: string }) {
    const lastDelivery = new Map<
      string,
      Pick<Receipt, 'status' | 'due' | 'skipped'>
    >();
    if (options?.delivery)
      for (const { id, status, due, skipped } of new Receipts(this.ws).list())
        lastDelivery.set(id, { status, due, skipped });
    const rows = this.items().map(
      ({ record: { id, title, body, revision }, fields, meta }) => ({
        id,
        title,
        body,
        revision,
        ...(fields ?? { status: 'inert' }),
        ...(fields &&
        lastDelivery.has(id) &&
        (options?.route === undefined || meta.delivery_route === options.route)
          ? { last_delivery: lastDelivery.get(id) }
          : {}),
      }),
    );
    if (!id) return rows;
    if (!uuid.test(id)) refuse('invalid reminder ID');
    return rows.find((row) => row.id === id) ?? refuse('reminder not found');
  }
  deliveryNotices(route: string) {
    const titles = new Map(
      this.items()
        .filter(({ meta, fields }) => fields && meta.delivery_route === route)
        .map(({ record }) => [record.id, record.title]),
    );
    if (!titles.size) return [];
    return new Receipts(this.ws)
      .list()
      .reverse()
      .flatMap((receipt) => {
        const title = titles.get(receipt.id);
        if (
          !title ||
          (receipt.status !== 'failed' && receipt.status !== 'uncertain')
        )
          return [];
        return [{ key: sha(receipt.key), title, status: receipt.status }];
      });
  }

  private prepare(input: ReminderInput) {
    const title = input.title.trim();
    if (!title || title.length > 200 || /[\u0000\r\n]/u.test(title))
      refuse('invalid reminder title');
    if (
      !input.body.trim() ||
      input.body.length > 4000 ||
      input.body.includes('\0')
    )
      refuse('invalid reminder body');
    if (
      input.destination !== undefined &&
      (typeof input.destination !== 'string' || !digest.test(input.destination))
    )
      refuse('invalid reminder destination');
    if (
      input.personId !== undefined &&
      (typeof input.personId !== 'string' || !uuid.test(input.personId))
    )
      refuse('invalid follow-up contact');
    if (input.delegated && (!input.actionModel || !input.destination))
      refuse(
        'background delegation requires a scheduled action and destination',
      );
    if (input.taskToClose !== undefined) {
      const task = new MemoryStore(this.ws).show(input.taskToClose);
      if (
        task.category !== 'tasks' ||
        task.status === 'done' ||
        task.status === 'cancelled'
      )
        refuse('link requires a visible, unfinished task');
    }
    const tz = timezone(this.ws.authorize().timezone ?? 'UTC');
    const items = this.items();
    const matching = items.filter(({ record, meta }) =>
      input.operation === undefined
        ? input.source !== undefined &&
          sources(record.raw).includes(input.source)
        : meta.creation_operation === input.operation,
    );
    if (
      !matching.length &&
      input.operation !== undefined &&
      !input.actionModel
    ) {
      // Older records have only provenance. Recognize an exact legacy request
      // without making a shared entry ref the key for newly created reminders.
      // Resolve the proposed schedule once per scan: a fresh clock reading
      // per candidate could compare candidates against different instants.
      let proposed: Schedule | undefined;
      matching.push(
        ...items.filter(({ record, meta, fields }) => {
          const refs = sources(record.raw);
          if (
            meta.creation_operation !== undefined ||
            !fields ||
            fields.scheduled_action ||
            record.title !== title ||
            record.body.trimEnd() !== input.body.trimEnd() ||
            meta.delivery_route !== input.destination
          )
            return false;
          if (refs.includes(input.operation!)) return true;
          if (input.source === undefined || !refs.includes(input.source))
            return false;
          proposed ??= scheduleOf(input, tz, this.clock());
          const previous = fields.schedule;
          return previous.kind === 'at'
            ? proposed.kind === 'at' && proposed.at === previous.at
            : previous.kind === 'every' &&
                proposed.kind === 'every' &&
                proposed.seconds === previous.seconds;
        }),
      );
    }
    if (matching.length > 1) refuse('ambiguous reminder source');
    if (matching.length)
      return {
        existing: {
          status: 'unchanged' as const,
          id: matching[0].record.id,
          ...matching[0].fields,
        },
      };
    const now = this.clock();
    const schedule = input.delegated
      ? { kind: 'at' as const, at: iso(now) }
      : scheduleOf(input, tz, now);
    let taskOnDelivery: { id: string; state: string } | undefined;
    if (input.taskToComplete !== undefined) {
      if (
        !input.destination ||
        schedule.kind !== 'at' ||
        input.actionModel ||
        input.delegated
      )
        refuse(
          'a delivery link requires a one-off message reminder with a destination',
        );
      taskOnDelivery = {
        id: input.taskToComplete,
        state: new MemoryStore(this.ws).taskSettlementState(
          input.taskToComplete,
        ),
      };
    }
    const action = scheduledAction(
      input.actionModel,
      input.destination,
      schedule,
    );
    if (
      action &&
      items.filter(
        ({ fields }) =>
          fields?.scheduled_action &&
          ['active', 'paused'].includes(fields.status),
      ).length >= 16
    )
      refuse('finish or cancel a scheduled action before adding another');
    const next_due_at = due(schedule, 0, tz, now);
    if (time(next_due_at) < now) refuse('reminder time is in the past');
    if (input.ordinaryMessage && input.event_at === undefined) {
      // A schedule can move independently of the message. Compare numeric
      // 24-hour clocks only, in UTC and workspace time; prose hours are not parsed.
      const instant = time(next_due_at);
      const clocks = [instant, localClock(tz)(instant)].map((ms) =>
        iso(ms).slice(11, 16),
      );
      for (const match of `${title}\n${input.body}`.matchAll(
        /\b([0-2]?\d):([0-5]\d)\b/gu,
      )) {
        if (Number(match[1]) > 23) continue;
        if (clocks.includes(match[0].padStart(5, '0')))
          refuse(
            'Keep the delivery time only in the schedule. Retry with the activity alone in title and body. Preserve an event time via event_at and remind_before.',
            'bad_argument',
          );
      }
    }
    const fields: Fields = {
      schedule,
      tz,
      enabled: true,
      next_due_at,
      status: 'active',
      occurrence: 0,
      ...(action ? { scheduled_action: action } : {}),
      ...(input.delegated ? { delegated: true } : {}),
      ...(input.personId ? { person_id: input.personId } : {}),
    };
    return {
      existing: undefined,
      title,
      body: input.body,
      fields,
      taskOnDelivery,
      taskToClose: input.taskToClose,
    };
  }
  preview(input: ReminderInput): {
    existing: boolean;
    title: string;
    body: string;
    destination: string | undefined;
    schedule: Schedule;
    tz: string;
    next_due_at: string | null;
    taskToClose: string | undefined;
    taskToComplete: string | undefined;
  } {
    const prepared = this.prepare(input);
    if (prepared.existing) {
      const tz =
        prepared.existing.tz ?? timezone(this.ws.authorize().timezone ?? 'UTC');
      const schedule =
        prepared.existing.schedule ?? scheduleOf(input, tz, this.clock());
      return {
        existing: true,
        title: input.title.trim(),
        body: input.body,
        destination: input.destination,
        schedule,
        tz,
        next_due_at:
          prepared.existing.next_due_at ?? due(schedule, 0, tz, this.clock()),
        taskToClose: input.taskToClose,
        taskToComplete: input.taskToComplete,
      };
    }
    return {
      existing: false,
      title: prepared.title,
      body: prepared.body,
      destination: input.destination,
      schedule: prepared.fields.schedule,
      tz: prepared.fields.tz,
      next_due_at: prepared.fields.next_due_at,
      taskToClose: prepared.taskToClose,
      taskToComplete: prepared.taskOnDelivery?.id,
    };
  }
  create(input: ReminderInput) {
    const prepared = this.prepare(input);
    if (prepared.existing) return prepared.existing;
    const { title, body, fields, taskOnDelivery, taskToClose } = prepared;
    const id = randomUUID();
    publishAllocated(
      folder(this.root(), true),
      title,
      render(
        {
          id,
          title,
          type: 'reminders',
          ...(input.source ? { provenance: [{ source: input.source }] } : {}),
          ...(input.operation ? { creation_operation: input.operation } : {}),
          ...(input.destination ? { delivery_route: input.destination } : {}),
          ...(taskToClose ? { task_to_close: taskToClose } : {}),
          ...(taskOnDelivery ? { task_on_delivery: taskOnDelivery } : {}),
          ...fields,
        },
        body,
      ),
    );
    return {
      ...fields,
      id,
      status: 'active',
      ...(taskOnDelivery ? { task_to_complete: taskOnDelivery.id } : {}),
    };
  }
  async change(id: string, action: 'pause' | 'resume' | 'cancel') {
    if (!uuid.test(id)) refuse('invalid reminder ID');
    const item = this.items().find(({ record }) => record.id === id);
    if (!item?.fields) refuse('scheduled reminder not found');
    const value = item.fields;
    const status = (
      { pause: 'paused', resume: 'active', cancel: 'cancelled' } as const
    )[action];
    const closeTask = async () => {
      const linked = item.meta.task_to_close;
      if (
        action !== 'cancel' ||
        typeof linked !== 'string' ||
        item.meta.task_close_settled === true
      )
        return;
      const store = new MemoryStore(this.ws);
      let task;
      try {
        task = store.show(linked);
      } catch (error) {
        if (!(error instanceof Refusal) || error.code !== 'fact_not_found')
          throw error;
      }
      if (
        task?.category === 'tasks' &&
        task.status !== 'done' &&
        task.status !== 'cancelled'
      )
        await store.setStatus(task.id, 'cancelled');
      const current = this.items().find(({ record }) => record.id === id);
      if (
        !current?.fields ||
        current.fields.status !== 'cancelled' ||
        current.meta.task_to_close !== linked
      )
        refuse('reminder changed while closing its linked task');
      this.save(
        { ...current, meta: { ...current.meta, task_close_settled: true } },
        current.fields,
      );
    };
    if (value.status === status) {
      await closeTask();
      return { id, ...value };
    }
    if (value.status === 'cancelled' || value.status === 'completed')
      refuse('reminder has ended');
    const now = this.clock();
    if (
      action === 'resume' &&
      value.next_due_at &&
      time(value.next_due_at) <= now
    ) {
      if (value.schedule.kind === 'at')
        refuse('one-time reminder elapsed while paused; add a new one');
      value.occurrence += skippedOccurrences(value, now) + 1;
      value.next_due_at = due(value.schedule, value.occurrence, value.tz);
    }
    if (action === 'cancel') value.next_due_at = null;
    value.status = status;
    value.enabled = status === 'active';
    this.save(item, value);
    await closeTask();
    return { id, ...value };
  }
  // Move the next occurrence without guessing about a delivery in flight. A queued
  // or uncertain occurrence must be inspected first; a settled one (delivered or
  // failed) has a confirmed outcome, so the reminder moves to the new time.
  reschedule(id: string, input: ScheduleInput) {
    if (!uuid.test(id)) refuse('invalid reminder ID');
    const item = this.items().find(({ record }) => record.id === id);
    if (!item?.fields) refuse('scheduled reminder not found');
    const value = item.fields;
    if (value.status === 'cancelled' || value.status === 'completed')
      refuse('reminder has ended');
    const receipt = new Receipts(this.ws).get({
      workspace: this.ws.binding.workspace,
      identity: this.ws.identity,
      id,
      due: value.next_due_at!,
      index: value.occurrence,
    });
    if (receipt?.status === 'queued')
      refuse('reminder delivery in progress; inspect receipts');
    if (receipt?.status === 'uncertain')
      refuse('reminder delivery uncertain; inspect receipts');
    const tz = timezone(this.ws.authorize().timezone ?? 'UTC');
    const now = this.clock();
    const schedule = scheduleOf(input, tz, now);
    if (value.delegated && schedule.kind !== 'at')
      refuse('background delegation cannot recur');
    if (item.meta.task_on_delivery !== undefined && schedule.kind !== 'at')
      refuse('a task-linked reminder must remain a one-off reminder');
    scheduledAction(value.scheduled_action, item.meta.delivery_route, schedule);
    const next_due_at = due(schedule, 0, tz, now);
    if (time(next_due_at) < now) refuse('reminder time is in the past');
    const fields: Fields = {
      ...value,
      schedule,
      tz,
      occurrence: 0,
      next_due_at,
    };
    this.save(item, fields);
    return { id, ...fields };
  }
  save(item: ReturnType<Reminders['items']>[number], fields: Fields) {
    this.recheck(item);
    publish(item.path, render({ ...item.meta, ...fields }, item.record.body));
  }
  recheck(item: ReturnType<Reminders['items']>[number]) {
    this.ws.authorize();
    if (sha(boundedBytes(item.path, 64 * 1024) ?? '') !== item.record.revision)
      refuse('schedule changed during tick');
  }
}

type Occurrence = {
  workspace: string;
  identity: string;
  id: string;
  due: string;
  index: number;
};
const occurrenceKey = (input: Occurrence) =>
  `reminder:${input.id}:${input.due}`;
type Queued = Occurrence & {
  key: string;
  status: 'queued';
  skipped: number;
  at: string;
};
type Receipt =
  | Queued
  | (Omit<Queued, 'status'> & {
      status: 'delivered' | 'uncertain' | 'failed';
      title?: string;
      body?: string;
    });

class Receipts {
  constructor(readonly ws: Workspace) {}
  private dir(create = false) {
    this.ws.authorize();
    const dir = join(this.ws.state, 'receipts');
    return create || stat(dir) ? folder(dir, create) : dir;
  }
  private name(input: Occurrence) {
    return sha(`${input.workspace}:${occurrenceKey(input)}`) + '.jsonl';
  }
  private read(name: string) {
    const raw = boundedBytes(join(this.dir(), name), 64 * 1024);
    if (!raw) return;
    let rows: Receipt[];
    try {
      const text = raw.toString();
      if (!text.endsWith('\n'))
        refuse('incomplete receipt; owner review required');
      rows = text
        .trimEnd()
        .split('\n')
        .map((line) => JSON.parse(line));
    } catch (error) {
      // Keep the specific truncated-file refusal distinguishable from corrupt
      // JSON; only parse failures map to the generic invalid-receipt refusal.
      if (error instanceof Refusal) throw error;
      refuse('invalid receipt; owner review required');
    }
    const [first, terminal] = rows;
    if (
      !first ||
      rows.length > 2 ||
      first.status !== 'queued' ||
      first.workspace !== this.ws.binding.workspace ||
      first.identity !== this.ws.identity ||
      !uuid.test(first.id) ||
      this.name(first) !== name ||
      first.key !== occurrenceKey(first) ||
      !Number.isSafeInteger(first.index) ||
      first.index < 0 ||
      !Number.isSafeInteger(first.skipped) ||
      first.skipped < 0 ||
      (terminal &&
        (!['delivered', 'failed', 'uncertain'].includes(terminal.status) ||
          terminal.workspace !== first.workspace ||
          terminal.identity !== first.identity ||
          terminal.id !== first.id ||
          terminal.due !== first.due ||
          terminal.key !== first.key ||
          terminal.index !== first.index ||
          terminal.skipped !== first.skipped))
    )
      refuse('invalid receipt binding');
    time(first.due);
    time(first.at);
    return terminal ?? first;
  }
  get(input: Occurrence) {
    return this.read(this.name(input));
  }
  append(row: Receipt) {
    const previous = this.get(row);
    if (row.status === 'queued' ? !!previous : previous?.status !== 'queued')
      refuse('receipt transition refused');
    const dir = this.dir(true);
    const path = join(dir, this.name(row));
    const fd = openSync(
      path,
      constants.O_WRONLY |
        constants.O_NOFOLLOW |
        (previous ? constants.O_APPEND : constants.O_CREAT | constants.O_EXCL),
      0o600,
    );
    try {
      writeFileSync(fd, JSON.stringify(row) + '\n');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (!previous) {
      const parent = openSync(
        dir,
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      try {
        fsyncSync(parent);
      } finally {
        closeSync(parent);
      }
    }
  }
  list() {
    const dir = this.dir();
    if (!stat(dir)) return [];
    return readdirSync(dir)
      .filter((name) => /^[a-f0-9]{64}\.jsonl$/.test(name))
      .map((name) => this.read(name))
      .filter((row): row is Receipt => row !== undefined)
      .sort((a, b) => a.due.localeCompare(b.due));
  }
}
export const reminderReceipts = (ws: Workspace) => new Receipts(ws).list();

const jobs = defineDocFamily({
  scope: 'session',
  family: true,
  kind: 'hermitcrab.reminder-occurrence',
  version: 1,
  initial: (_: null) => ({ id: 0 }),
  checkpointWhen: () => true,
});

export async function tickReminders(
  reminders: Reminders,
  boundary?: TickBoundary,
  deliver?: (
    route: string,
    title: string,
    body: string,
    action?: {
      model: ModelRef;
      delegated?: true;
      authorize: () => void;
    },
  ) => Promise<'delivered' | 'failed' | 'uncertain'>,
  authorizeDestination?: (route: string) => boolean,
) {
  const { ws, clock } = reminders;
  const debug = debugEnabled();
  const audit = new Audit(join(ws.system, 'audit'));
  const receipts = new Receipts(ws);
  const task = defineTask<
    Occurrence,
    { phase: 'wait' } | { phase: 'deliver' },
    string
  >({
    name: 'hermitcrab.reminder',
    version: 1,
    initial: () => ({ phase: 'wait' }),
    abort: (_task, runtime, context) =>
      runtime.commit(
        () => ({ status: 'terminal', outcome: { status: 'aborted' } }),
        context,
      ),
    phases: {
      wait: async (task, runtime, context) => {
        const at = time(task.input.due);
        if (at > runtime.now())
          return runtime.sleepUntil(at, { phase: 'deliver' }, context);
        await runtime.commit(
          () => ({ status: 'running', checkpoint: { phase: 'deliver' } }),
          context,
        );
      },
      deliver: async ({ input, id: task }, runtime, context) => {
        let result = 'skipped';
        const row = {
          identity: ws.identity,
          id: input.id,
          occurrence: sha(occurrenceKey(input)),
          task: debug ? String(task) : undefined,
        };
        if (
          input.workspace !== ws.binding.workspace ||
          input.identity !== ws.identity
        ) {
          audit.record('reminder.refused', {
            ...row,
            reason: 'binding mismatch',
          });
          result = 'denied';
        } else {
          try {
            ws.authorize();
          } catch (error) {
            audit.record('reminder.refused', {
              ...row,
              reason: 'binding unavailable',
            });
            throw error;
          }
          let receipt = receipts.get(input);
          if (receipt?.status === 'queued') {
            receipt = { ...receipt, status: 'uncertain' };
            receipts.append(receipt);
            audit.record('reminder.delivered', {
              ...row,
              status: receipt.status,
            });
          }
          const item = reminders
            .items()
            .find(({ record }) => record.id === input.id);
          const value = item?.fields;
          const same =
            value &&
            value.next_due_at === input.due &&
            value.occurrence === input.index;
          if (
            !receipt &&
            same &&
            value.enabled &&
            runtime.now() >= time(input.due)
          ) {
            const route = item.meta.delivery_route;
            if (route !== undefined && !deliver) {
              await runtime.commit(
                () => ({
                  status: 'terminal',
                  outcome: {
                    status: 'completed',
                    result: 'deferred_to_gateway',
                  },
                }),
                context,
              );
              return;
            }
            const now = runtime.now();
            const skipped = skippedOccurrences(value, now);
            audit.record('reminder.claim', { ...row, skipped });
            boundary?.('before-claim');
            ws.authorize();
            const queued: Queued = {
              ...input,
              key: occurrenceKey(input),
              at: iso(now),
              skipped,
              status: 'queued',
            };
            receipts.append(queued);
            boundary?.('queued');
            ws.authorize();
            let status: 'delivered' | 'failed' | 'uncertain' = 'delivered';
            if (route !== undefined) {
              status = 'failed';
              if (typeof route === 'string' && digest.test(route) && deliver) {
                try {
                  status = await deliver(
                    route,
                    item.record.title,
                    item.record.body,
                    value.scheduled_action
                      ? {
                          model: value.scheduled_action,
                          delegated: value.delegated,
                          authorize: () => reminders.recheck(item),
                        }
                      : undefined,
                  );
                } catch {
                  status = 'uncertain';
                }
              }
            }
            receipt = {
              ...queued,
              status,
              ...(route === undefined
                ? { title: item.record.title, body: item.record.body }
                : {}),
            };
            receipts.append(receipt);
            audit.record('reminder.delivered', { ...row, status });
            if (status === 'delivered') boundary?.('delivered');
          }
          if (receipt) {
            result = receipt.status;
            if (same) {
              const linked = item.meta.task_on_delivery;
              const route = item.meta.delivery_route;
              if (
                receipt.status === 'delivered' &&
                typeof route === 'string' &&
                authorizeDestination?.(route) &&
                value.schedule.kind === 'at' &&
                linked !== undefined
              ) {
                if (
                  !object(linked) ||
                  typeof linked.id !== 'string' ||
                  !uuid.test(linked.id) ||
                  typeof linked.state !== 'string' ||
                  !digest.test(linked.state)
                )
                  refuse('invalid reminder task binding');
                let closed: string;
                try {
                  const changed = await new MemoryStore(ws).setStatus(
                    linked.id,
                    'done',
                    linked.state,
                  );
                  closed = changed.status;
                } catch (error) {
                  if (
                    !(error instanceof Refusal) ||
                    error.code !== 'fact_not_found'
                  )
                    throw error;
                  closed = 'missing';
                }
                audit.record('reminder.task_settlement', {
                  ...row,
                  status: closed,
                });
              }
              if (value.schedule.kind === 'at')
                reminders.save(item, {
                  ...value,
                  status: 'completed',
                  enabled: false,
                  next_due_at: null,
                });
              else {
                const occurrence = value.occurrence + receipt.skipped + 1;
                reminders.save(item, {
                  ...value,
                  occurrence,
                  next_due_at: due(value.schedule, occurrence, value.tz),
                });
              }
              boundary?.('advanced');
            }
          }
        }
        await runtime.commit(
          () => ({
            status: 'terminal',
            outcome: { status: 'completed', result },
          }),
          context,
        );
      },
    },
  });
  const enabled = reminders.items().filter(({ fields }) => fields?.enabled);
  const items = deliver
    ? enabled
    : enabled.filter(({ meta }) => meta.delivery_route === undefined);
  const channel_reminders = deliver
    ? []
    : enabled
        .filter(({ meta }) => meta.delivery_route !== undefined)
        .map(({ record }) => record.id);
  const result = (next_wake_at: string | null) => ({
    next_wake_at,
    ...(channel_reminders.length
      ? {
          channel_reminders,
          channel_hint: 'Use serve to deliver channel reminders',
        }
      : {}),
  });
  // This Pi namespace contains timers only, so a tick cannot start an interactive turn
  // and chat cannot wake a pending reminder as an incidental side effect.
  ws.checkDatabase();
  if (!items.length && !stat(ws.database)) return result(null);
  const registry = createRegistry();
  registry.install(
    defineExtension({ name: 'hermitcrab-reminders', tasks: [task] }),
  );
  const storage = await openNodeSqliteStorage(ws.database, {
    prefix: `hc_${sha(ws.identity).slice(0, 32)}_reminders_`,
  });
  let harness: Harness | undefined;
  let notify: (() => void) | undefined;
  let fault = false;
  try {
    const active = (harness = await Harness.open(
      storage,
      {
        registry,
        models: createModels(),
        now: clock,
        onWake: () => notify?.(),
        onReport: ({ kind }) => {
          if (kind === 'task_faulted' || kind === 'storage_failed') {
            fault = true;
            notify?.();
          }
        },
      },
      ctx,
    ));
    let settledPast = false;
    if (items.length) {
      const conv = await active.root(ctx);
      for (const { record, fields, meta } of items) {
        const input = {
          workspace: ws.binding.workspace,
          identity: ws.identity,
          id: record.id,
          due: fields!.next_due_at!,
          index: fields!.occurrence,
        };
        const key = `${input.workspace}:${occurrenceKey(input)}`;
        let id: number | undefined = await conv.commit(
          async (tx) => (await tx.doc(jobs, key, null)).id,
          ctx,
        );
        const state = id
          ? (await active.getTask(id as TaskId<string>, ctx))?.state
          : undefined;
        const deferred =
          state?.status === 'terminal' &&
          state.outcome.result === 'deferred_to_gateway' &&
          meta.delivery_route !== undefined &&
          !!deliver;
        if (state?.status === 'terminal' && !deferred) {
          if (time(input.due) <= clock()) {
            settledPast = true;
            continue;
          }
          id = undefined;
        }
        if (!id || deferred) {
          await conv.commit(async (tx) => {
            (await tx.doc(jobs, key, null)).id = await tx.createTask(
              task,
              input,
              {
                ownership: { kind: 'conversation' },
                background: true,
              },
            );
          }, ctx);
        }
      }
    }
    active.resume();
    while (active.wake().active && !fault)
      await new Promise<void>((resolve) => {
        notify = resolve;
      });
    if (fault) refuse('reminder task failed; inspect receipts before retrying');
    if (settledPast)
      refuse(
        'reminder occurrence already settled without advancing; inspect receipts',
      );
    const dates = reminders
      .items()
      .flatMap(({ fields, meta }) =>
        fields?.enabled &&
        fields.next_due_at &&
        (deliver || meta.delivery_route === undefined)
          ? [fields.next_due_at]
          : [],
      )
      .sort();
    return result(dates[0] ?? null);
  } finally {
    if (harness) await harness.close(ctx);
    else await storage.close(ctx);
  }
}
