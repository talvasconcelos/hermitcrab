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
import { Audit } from './audit.js';
import { allocate, metaOf, scan, sources } from './records.js';
import {
  boundedBytes,
  digest,
  folder,
  modelSpec,
  object,
  publish,
  refuse,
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
// Try the offsets around a local wall time. Zero matching instants means a DST
// gap; two means a fold. Never guess which one.
//
// Sampling: a real instant is within 14h of the nominal one, so offsets are
// sampled every 12h across ±48h to catch the transitions that bracket it. Two
// offset changes inside one 12h window would hide an offset; no zone does that
// for a future wall time. If it ever happened, the round-trip filter finds no
// matching instant and the time is refused rather than scheduled at a guess.
function atTime(value: string | undefined, tz: string) {
  if (!value || value.endsWith('Z')) return time(value);
  const nominal = time(value + 'Z');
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
  const offsets = new Set(
    [
      -172_800_000, -129_600_000, -86_400_000, -43_200_000, 0, 43_200_000,
      86_400_000, 129_600_000, 172_800_000,
    ].map((delta) => local(nominal + delta) - (nominal + delta)),
  );
  const candidates = [...offsets]
    .map((offset) => nominal - offset)
    .filter((at) => local(at) === nominal);
  if (candidates.length !== 1)
    refuse(
      'ambiguous or nonexistent local reminder time; supply UTC ending in Z',
    );
  return candidates[0];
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
function scheduleOf(
  input: { kind: 'at' | 'every'; at?: string; seconds?: number },
  tz: string,
  now: number,
): Schedule {
  if (input.kind === 'at' && input.seconds === undefined)
    return { kind: 'at', at: iso(atTime(input.at, tz)) };
  if (input.kind === 'every' && input.at === undefined) {
    const interval = seconds(input.seconds);
    return {
      kind: 'every',
      seconds: interval,
      first: iso(now + interval * 1000),
    };
  }
  return refuse('invalid reminder schedule');
}

type Schedule =
  | { kind: 'at'; at: string }
  | { kind: 'every'; seconds: number; first: string };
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
  if (schedule.kind === 'every' && schedule.seconds < 300)
    refuse('schedule agent actions at least five minutes apart');
  return modelSpec(value);
}
function due(schedule: Schedule, occurrence: number) {
  return iso(
    schedule.kind === 'at'
      ? time(schedule.at)
      : time(schedule.first) + occurrence * schedule.seconds * 1000,
  );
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
  const schedule: Schedule =
    raw.kind === 'at' && Object.keys(raw).length === 2 && occurrence === 0
      ? { kind: 'at', at: iso(time(raw.at)) }
      : raw.kind === 'every' &&
          Object.keys(raw).length === 3 &&
          status !== 'completed'
        ? {
            kind: 'every',
            seconds: seconds(raw.seconds),
            first: iso(time(raw.first)),
          }
        : refuse('invalid reminder schedule');
  const expected =
    status === 'cancelled' || status === 'completed'
      ? null
      : due(schedule, occurrence);
  if (next_due_at !== expected) refuse('invalid reminder next_due_at');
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
    tz: timezone(meta.tz),
    ...(action ? { scheduled_action: action } : {}),
    ...(meta.delegated === true ? { delegated: true as const } : {}),
    ...(typeof meta.person_id === 'string'
      ? { person_id: meta.person_id }
      : {}),
  };
}
const render = (meta: Record<string, unknown>, body: string) =>
  `---\n${stringify(meta).trimEnd()}\n---\n${body}`;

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
  list(id?: string) {
    const rows = this.items().map(
      ({ record: { id, title, body, revision }, fields }) => ({
        id,
        title,
        body,
        revision,
        ...(fields ?? { status: 'inert' }),
      }),
    );
    if (!id) return rows;
    if (!uuid.test(id)) refuse('invalid reminder ID');
    return rows.find((row) => row.id === id) ?? refuse('reminder not found');
  }
  create(input: {
    title: string;
    body: string;
    kind: 'at' | 'every';
    at?: string;
    seconds?: number;
    source: string;
    operation?: string;
    destination?: string;
    actionModel?: ModelRef;
    delegated?: true;
    personId?: string;
  }) {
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
    const policy: { timezone?: unknown } = this.ws.authorize() as {
      timezone?: unknown;
    };
    const tz = timezone(
      policy.timezone === undefined ? 'UTC' : policy.timezone,
    );
    const items = this.items();
    const matching = items.filter(({ record, meta }) =>
      input.operation === undefined
        ? sources(record.raw).includes(input.source)
        : meta.creation_operation === input.operation,
    );
    if (
      !matching.length &&
      input.operation !== undefined &&
      !input.actionModel
    ) {
      // Older records have only provenance. Recognize an exact legacy request
      // without making a shared entry ref the key for newly created reminders.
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
          if (!refs.includes(input.source)) return false;
          const proposed = scheduleOf(input, tz, this.clock());
          const previous = fields.schedule;
          return previous.kind === 'at'
            ? proposed.kind === 'at' && proposed.at === previous.at
            : proposed.kind === 'every' &&
                proposed.seconds === previous.seconds;
        }),
      );
    }
    if (matching.length > 1) refuse('ambiguous reminder source');
    if (matching.length)
      return {
        status: 'unchanged',
        id: matching[0].record.id,
        ...matching[0].fields,
      };
    const now = this.clock();
    const schedule = input.delegated
      ? { kind: 'at' as const, at: iso(now) }
      : scheduleOf(input, tz, now);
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
    const next_due_at = due(schedule, 0);
    if (time(next_due_at) < now) refuse('reminder time is in the past');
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
    const id = randomUUID();
    publish(
      allocate(folder(this.root(), true), title),
      render(
        {
          id,
          title,
          type: 'reminders',
          provenance: [{ source: input.source }],
          ...(input.operation ? { creation_operation: input.operation } : {}),
          ...(input.destination ? { delivery_route: input.destination } : {}),
          ...fields,
        },
        input.body,
      ),
      true,
    );
    return { ...fields, id, status: 'active' };
  }
  change(id: string, action: 'pause' | 'resume' | 'cancel') {
    if (!uuid.test(id)) refuse('invalid reminder ID');
    const item = this.items().find(({ record }) => record.id === id);
    if (!item?.fields) refuse('scheduled reminder not found');
    const value = item.fields;
    const status =
      action === 'pause'
        ? 'paused'
        : action === 'resume'
          ? 'active'
          : 'cancelled';
    if (value.status === status) return { id, ...value };
    if (value.status === 'cancelled' || value.status === 'completed')
      refuse('reminder has ended');
    if (
      action === 'resume' &&
      value.next_due_at &&
      time(value.next_due_at) <= this.clock()
    ) {
      if (value.schedule.kind === 'at')
        refuse('one-time reminder elapsed while paused; add a new one');
      value.occurrence +=
        Math.floor(
          (this.clock() - time(value.next_due_at)) /
            (value.schedule.seconds * 1000),
        ) + 1;
      value.next_due_at = due(value.schedule, value.occurrence);
    }
    if (action === 'cancel') value.next_due_at = null;
    value.status = status;
    value.enabled = status === 'active';
    this.save(item, value);
    return { id, ...value };
  }
  // Move the next occurrence without guessing about a delivery in flight. A queued
  // or uncertain occurrence must be inspected first; a settled one is refused
  // because the record has already advanced past it.
  reschedule(
    id: string,
    input: { kind: 'at' | 'every'; at?: string; seconds?: number },
  ) {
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
    const policy: { timezone?: unknown } = this.ws.authorize() as {
      timezone?: unknown;
    };
    const tz = timezone(
      policy.timezone === undefined ? 'UTC' : policy.timezone,
    );
    const now = this.clock();
    const schedule = scheduleOf(input, tz, now);
    if (value.delegated && schedule.kind !== 'at')
      refuse('background delegation cannot recur');
    scheduledAction(value.scheduled_action, item.meta.delivery_route, schedule);
    const next_due_at = due(schedule, 0);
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
    } catch {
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
      .sort((a, b) => a!.due.localeCompare(b!.due));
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
) {
  const { ws, clock } = reminders;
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
      deliver: async ({ input }, runtime, context) => {
        let result = 'skipped';
        const row = {
          identity: ws.identity,
          id: input.id,
          occurrence: sha(occurrenceKey(input)),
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
            const skipped =
              value.schedule.kind === 'at'
                ? 0
                : Math.floor(
                    (now - time(input.due)) / (value.schedule.seconds * 1000),
                  );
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
            if (status === 'delivered') boundary?.('delivered');
          }
          if (receipt) {
            result = receipt.status;
            if (receipt.status === 'failed')
              audit.record('reminder.failed', row);
            if (receipt.status === 'uncertain')
              audit.record('reminder.uncertain', row);
            if (same) {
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
                  next_due_at: due(value.schedule, occurrence),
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
        const id = await conv.commit(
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
        if (
          state?.status === 'terminal' &&
          !deferred &&
          time(input.due) <= clock()
        )
          refuse(
            'reminder occurrence already settled without advancing; inspect receipts',
          );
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
