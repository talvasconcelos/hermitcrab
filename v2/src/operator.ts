import { existsSync, readdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import {
  createModels,
  getSupportedThinkingLevels,
} from '@earendil-works/pi-ai/models';
import { builtinProviders } from '@earendil-works/pi-ai/providers/all';
import type { ModelThinkingLevel } from '@earendil-works/pi-ai';
import { join, relative } from 'node:path';
import { Audit, type AuditValue } from './audit.js';
import { sleepDiagnosis } from './background.js';
import { channelReceipts, gatewayConfig, localSocket } from './channel.js';
import type { MemoryStore } from './memory/store.js';
import {
  addModel,
  identityModel,
  listModels,
  mutateWorkspace,
  namedModel,
  removeModel,
  setDefaultModel,
  setIdentityModel,
} from './models.js';
import {
  Onboarding,
  initOnboarding,
  initProfiles,
  profileFiles,
} from './onboarding.js';
import { FileCredentialStore } from './auth.js';
import {
  hostedAllowed,
  isSupportedHostedModel,
  registerAll,
  sleepDisclosure,
  supportsGuardedTransport,
} from './providers.js';
import { loginProvider, logoutProvider } from './provider-auth.js';
import { isOptionalTestProvider } from './pi/optional-provider.js';
import { createBackup, createEncryptedBackup } from './backup.js';
import { Reminders, type Clock } from './reminders.js';
import { categories, record, stores } from './records.js';
import {
  bytes,
  filename,
  folder,
  interactiveMaxTurns,
  object,
  refuse,
  stat,
  validateWorkspace,
  type Identity,
  type Workspace,
} from './workspace.js';

function fail(message: string): never {
  refuse(message);
}

// Canonical hosted-consent routes: the exact provider/modelId strings
// hostedAllowed matches. Configured registry models plus the built-in
// catalog, because setup consents to a catalog model before it enters the
// registry. Anything else would report enabled while every request stayed
// denied.
function hostedConsentRoutes(ws: Workspace): Set<string> {
  const routes = new Set(
    Object.values(ws.config().models).map(
      (spec) => `${spec.provider}/${spec.modelId}`,
    ),
  );
  for (const provider of builtinProviders())
    for (const model of provider.getModels() ?? [])
      routes.add(`${provider.id}/${model.id}`);
  return routes;
}

export interface OperatorContext {
  ws: Workspace;
  store: MemoryStore;
  trail: Audit;
  clock: Clock;
  json: boolean;
}
export interface Rendered {
  json: unknown;
  text: string;
}

const table = (headers: string[], rows: string[][]) => {
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...rows.map((row) => row[index]?.length ?? 0)),
  );
  const line = (row: string[]) =>
    row
      .map((cell, index) => cell.padEnd(widths[index]))
      .join('  ')
      .trimEnd();
  return [line(headers), ...rows.map(line)].join('\n');
};
const yes = (value: boolean) => (value ? 'yes' : 'no');

// Human CLI output for the everyday records, lists, recall, journal, sessions
// and reminders commands. `--json` keeps the exact data for scripting.
const field = (row: unknown, key: string) => {
  const value = object(row) ? (row as Record<string, unknown>)[key] : undefined;
  return typeof value === 'string' && value ? value : undefined;
};
const count = (row: unknown, key: string) => {
  const value = object(row) ? (row as Record<string, unknown>)[key] : undefined;
  return typeof value === 'number' ? value : undefined;
};
const rowsOf = (value: unknown) => (Array.isArray(value) ? value : []);
const facts = (...values: (string | undefined)[]) =>
  values.filter((value): value is string => Boolean(value)).join(' · ');
const when = (value: string | undefined) =>
  value ? value.replace(/T/u, ' ').replace(/\.000Z$/u, ' UTC') : undefined;

function recordView(row: unknown) {
  const lines = [field(row, 'title') ?? 'Untitled'];
  const meta = facts(
    field(row, 'category') ?? field(row, 'store'),
    field(row, 'status'),
    field(row, 'due') && `due ${when(field(row, 'due'))}`,
    field(row, 'priority') && `priority ${field(row, 'priority')}`,
    count(row, 'remainingCount') !== undefined
      ? `${count(row, 'remainingCount')} remaining`
      : undefined,
  );
  if (meta) lines.push(`  ${meta}`);
  const id = field(row, 'id');
  if (id) lines.push(`  ${id}`);
  return lines.join('\n');
}

function recordsView(value: unknown, label: string) {
  const rows = rowsOf(value);
  if (!rows.length) return `No ${label} yet.`;
  const noun = rows.length === 1 ? label : `${label}s`;
  return [`${rows.length} ${noun}`, ...rows.map(recordView)].join('\n\n');
}

function recordDetail(value: unknown) {
  const body = field(value, 'body');
  const lines = [
    field(value, 'title') ?? 'Record',
    `  ${facts(
      field(value, 'category') ?? field(value, 'store'),
      field(value, 'status'),
      field(value, 'due') && `due ${when(field(value, 'due'))}`,
      field(value, 'priority') && `priority ${field(value, 'priority')}`,
      field(value, 'id'),
    )}`,
  ];
  if (body) lines.push('', body.trimEnd());
  const items = rowsOf(
    object(value) ? (value as Record<string, unknown>).items : undefined,
  );
  if (items.length) lines.push('');
  for (const item of items)
    lines.push(
      `${object(item) && item.done === true ? '[x]' : '[ ]'} ${field(item, 'text') ?? ''}`,
    );
  return lines.join('\n');
}

function matchesView(query: string, value: unknown) {
  const rows = rowsOf(value);
  if (!rows.length)
    return `No records match "${query}". Recall searches memory records only; use hc store STORE list for knowledge, people, lists, projects, reminders and scratchpads.`;
  return [
    `${rows.length} ${rows.length === 1 ? 'match' : 'matches'} for "${query}"`,
    ...rows.map((row) =>
      [
        `[${field(row, 'category') ?? 'record'}] ${field(row, 'title') ?? 'Untitled'}`,
        field(row, 'excerpt') ? `  ${field(row, 'excerpt')}` : undefined,
        field(row, 'id') ? `  ${field(row, 'id')}` : undefined,
      ]
        .filter((line): line is string => Boolean(line))
        .join('\n'),
    ),
  ].join('\n\n');
}

function outstandingView(value: unknown) {
  const get = (key: string) =>
    object(value) ? rowsOf((value as Record<string, unknown>)[key]) : [];
  const items = (row: unknown) =>
    rowsOf(object(row) ? (row as Record<string, unknown>).items : undefined)
      .map((item) => field(item, 'text') ?? '')
      .join('; ');
  const section = (
    heading: string,
    rows: unknown[],
    line: (row: unknown) => string,
  ) =>
    rows.length
      ? `${heading} (${rows.length})\n${rows.map((row) => `- ${line(row)}`).join('\n')}`
      : undefined;
  const parts = [
    section(
      'Outstanding tasks',
      get('tasks'),
      (row) =>
        `${field(row, 'title') ?? 'Untitled'} (${facts(field(row, 'status') ?? 'open', field(row, 'due') && `due ${when(field(row, 'due'))}`)})`,
    ),
    section(
      'Active goals',
      get('goals'),
      (row) =>
        `${field(row, 'title') ?? 'Untitled'} (${field(row, 'status') ?? 'active'})`,
    ),
    section(
      'Checklists with remaining items',
      get('lists'),
      (row) =>
        `${field(row, 'title') ?? 'Untitled'} (${count(row, 'remaining') ?? 0} remaining): ${items(row)}`,
    ),
    section(
      'Project follow-ups',
      get('projects'),
      (row) =>
        `${field(row, 'title') ?? 'Untitled'} (${count(row, 'remaining') ?? 0} remaining): ${items(row)}`,
    ),
    section(
      'Scheduled reminders',
      get('reminders'),
      (row) =>
        `${field(row, 'title') ?? 'Untitled'} (${facts(field(row, 'status') ?? 'active', field(row, 'next_due_at') && `next ${when(field(row, 'next_due_at'))}`)})`,
    ),
  ].filter((part): part is string => Boolean(part));
  return parts.length ? parts.join('\n\n') : 'Nothing outstanding.';
}

function reminderBlock(row: unknown) {
  const schedule = object(row) && object(row.schedule) ? row.schedule : {};
  let timing: string | undefined;
  if (schedule.kind === 'at') timing = `at ${when(field(schedule, 'at'))}`;
  if (schedule.kind === 'every')
    timing = `every ${count(schedule, 'seconds') ?? '?'}s`;
  if (schedule.kind === 'calendar' && Array.isArray(schedule.days)) {
    const days =
      schedule.days.length === 7 ? 'daily' : schedule.days.join(', ');
    timing = `${days} at ${field(schedule, 'local_time')} (${field(row, 'tz')})`;
  }
  const delivery = object(row) && row.last_delivery;
  const deliveryStatus = field(delivery, 'status');
  const deliveryDue = field(delivery, 'due');
  const lines = [field(row, 'title') ?? 'Reminder'];
  lines.push(
    `  ${facts(
      timing,
      field(row, 'status'),
      field(row, 'next_due_at') && `next ${when(field(row, 'next_due_at'))}`,
      deliveryStatus &&
        `last send ${deliveryStatus}${deliveryDue ? ` (${when(deliveryDue)})` : ''}`,
    )}`,
  );
  const id = field(row, 'id');
  if (id) lines.push(`  ${id}`);
  return lines.join('\n');
}

function remindersView(value: unknown) {
  const rows = rowsOf(value);
  if (!rows.length)
    return 'No reminders yet. Add one with: hc reminder add at TIMESTAMP TITLE BODY';
  return [
    `${rows.length} ${rows.length === 1 ? 'reminder' : 'reminders'}`,
    ...rows.map(reminderBlock),
  ].join('\n\n');
}

function journalDates(value: unknown) {
  const days = rowsOf(value).filter(
    (day): day is string => typeof day === 'string',
  );
  if (!days.length) return 'No journal entries yet.';
  return [
    `${days.length} ${days.length === 1 ? 'entry' : 'entries'}`,
    ...days,
  ].join('\n');
}

function sessionEntries(value: unknown) {
  // A conversation view carries its entries; search and a single entry do not.
  const container = object(value) ? value : {};
  const listed = (container as { entries?: unknown }).entries;
  let entries: unknown[];
  if (Array.isArray(listed)) entries = rowsOf(listed);
  else if (Array.isArray(value)) entries = rowsOf(value);
  else entries = [value];
  const shared = field(value, 'ref');
  const live = object(value) && (value as { live?: boolean }).live === true;
  return entries
    .map((row) => {
      const body = (field(row, 'text') ?? '').trim();
      const heading = facts(
        field(row, 'ref') ?? shared,
        field(row, 'id') !== undefined ? `#${field(row, 'id')}` : undefined,
        field(row, 'role'),
        live || field(row, 'live') === 'live' ? 'live' : undefined,
      );
      return heading ? `${heading}\n  ${body}` : body;
    })
    .join('\n\n');
}

function sessionsView(value: unknown) {
  const rows = rowsOf(value);
  if (!rows.length) return 'No sessions yet. Start one with: hc chat';
  return rows
    .map((row) =>
      facts(
        field(row, 'ref'),
        object(row) && (row as { live?: boolean }).live ? 'live' : 'archived',
        `${count(row, 'entries') ?? 0} entries`,
      ),
    )
    .join('\n');
}

function changeView(command: string, args: string[], result: unknown) {
  const id = field(result, 'id') ?? args[0];
  const status = field(result, 'status');
  const title = field(result, 'title');
  const label = title ? `"${title}"` : id;
  if (command === 'forget')
    return `Forgot ${label}. It stays recoverable with: hc restore ${id}`;
  if (command === 'restore') return `Restored ${label}.`;
  if (command === 'undo') return `Restored ${label} to an earlier version.`;
  if (command === 'correct')
    return `Corrected ${label}${status === 'corrected' ? '' : ` (${status ?? 'done'})`}.`;
  return `${label}: status ${args[1] ?? status ?? 'changed'}.`;
}

function listAction(operation: string, args: string[], result: unknown) {
  const rest = args.slice(1);
  const item =
    operation === 'show' || operation === 'undo' ? undefined : rest.at(-1);
  const named = item ? ` "${item}"` : '';
  const title = field(result, 'title') ?? rest.join(' ');
  const what =
    operation === 'undo'
      ? `Restored ${title} to an earlier version`
      : operation === 'add'
        ? `Added${named} to ${title}`
        : operation === 'remove'
          ? `Removed${named} from ${title}`
          : `${operation === 'check' ? 'Checked' : 'Unchecked'}${named} on ${title}`;
  return `${what}. Read it with: hc list show ${title}`;
}

// One place that turns an everyday command's data into terminal text. Unknown
// shapes keep the JSON form, so nothing is lost while a command is unported.
export function human(
  command: string,
  args: string[],
  result: unknown,
): string {
  const [a, b] = args;
  if (command === 'whats-left') return outstandingView(result);
  if (command === 'recall') return matchesView(a ?? '', result);
  if (
    command === 'list' &&
    ['add', 'show', 'check', 'uncheck', 'remove', 'undo'].includes(a ?? '')
  )
    return a === 'show' ? recordDetail(result) : listAction(a!, args, result);
  if (command === 'list') return recordsView(result, 'record');
  if (command === 'show') return recordDetail(result);
  if (command === 'revisions') {
    const rows = rowsOf(
      object(result)
        ? (result as Record<string, unknown>).revisions
        : undefined,
    );
    const lines = [
      `${field(result, 'title') ?? args[0]} (current ${field(result, 'revision') ?? 'unknown'})`,
    ];
    for (const row of rows) {
      const version = count(row, 'version');
      const revision = field(row, 'revision');
      const created = field(row, 'createdAt');
      const sources = rowsOf(
        object(row) ? (row as Record<string, unknown>).sources : undefined,
      ).filter((source): source is string => typeof source === 'string');
      lines.push(
        `  ${version ?? '?'}. ${revision ?? '?'}${created ? ` ${created}` : ''}`,
      );
      lines.push(
        `    sources: ${sources.length ? sources.join(', ') : 'none'}`,
      );
      const reason = field(row, 'reason');
      if (reason) lines.push(`    reason: ${reason}`);
      const source = field(row, 'source');
      if (source) lines.push(`    source: ${source}`);
      const actor =
        object(row) &&
        object((row as Record<string, unknown>).model) &&
        typeof (row as { model: { provider?: unknown; modelId?: unknown } })
          .model.provider === 'string' &&
        typeof (row as { model: { provider?: unknown; modelId?: unknown } })
          .model.modelId === 'string'
          ? `${(row as { model: { provider: string; modelId: string } }).model.provider}/${(row as { model: { provider: string; modelId: string } }).model.modelId}`
          : undefined;
      if (actor) lines.push(`    model: ${actor}`);
      const action = field(row, 'action');
      if (action) lines.push(`    action: ${action}`);
      const body = field(row, 'body');
      if (body)
        for (const line of body.trimEnd().split('\n'))
          lines.push(`    ${line}`);
    }
    return lines.join('\n');
  }
  if (command === 'save') {
    const id = field(result, 'id');
    const category = field(result, 'category') ?? args[0];
    const title = args[1];
    return `Saved ${category}${title ? ` "${title}"` : ''}.${id ? `\n  ${id}` : ''}`;
  }
  if (['status', 'correct', 'undo', 'forget', 'restore'].includes(command))
    return changeView(command, args, result);
  if (command === 'ingest') {
    const kept = `Kept ${field(result, 'title') ?? a} as knowledge.`;
    const id = field(result, 'id');
    return id ? `${kept}\n  ${id}` : kept;
  }
  if (command === 'store' && b === 'list')
    return recordsView(result, `${a} record`);
  if (command === 'store' && b === 'show') return recordDetail(result);
  if (command === 'store' && b === 'save') {
    const id = field(result, 'id');
    const title = args[2];
    return `Saved ${a} record${title ? ` "${title}"` : ''}.${id ? `\n  ${id}` : ''}`;
  }
  if (command === 'store' && b === 'remove')
    return `Removed ${args[2]} from ${a} to the trash.`;
  if (command === 'journal' && a === 'list') return journalDates(result);
  if (command === 'journal' && a === 'show') {
    const body = field(result, 'body');
    return body ? body.trimEnd() : `No journal entry for ${b ?? 'today'}.`;
  }
  if (command === 'journal' && a === 'append')
    return `Journal updated for ${field(result, 'date') ?? 'today'}.`;
  if (command === 'memory' && a === 'archive') {
    const archived = count(result, 'archived') ?? 0;
    return archived
      ? `Archived ${archived} stale record${archived === 1 ? '' : 's'}.`
      : 'No stale records to archive.';
  }
  if (command === 'memory' && a === 'recover') {
    const recovered = count(result, 'recovered') ?? 0;
    return recovered
      ? `Recovered ${recovered} pending memory merge${recovered === 1 ? '' : 's'}.`
      : 'No pending memory merges.';
  }
  if (command === 'session' && a === 'list') return sessionsView(result);
  if (command === 'session' && (a === 'show' || a === 'search'))
    return sessionEntries(result);
  if (command === 'reminder' && a === 'list') return remindersView(result);
  if (
    command === 'reminder' &&
    ['show', 'add', 'pause', 'resume', 'cancel'].includes(a ?? '')
  ) {
    const body = field(result, 'body');
    return [reminderBlock(result), ...(body ? ['', body.trimEnd()] : [])].join(
      '\n',
    );
  }
  return JSON.stringify(result, null, 2);
}

function modelRows(ws: Workspace) {
  return listModels(ws).map((row) => ({
    ...row,
    supported: row.api
      ? supportsGuardedTransport(row.api)
      : isSupportedHostedModel(row.modelId),
  }));
}

async function providerRows(ws: Workspace) {
  const models = createModels({
    credentials: new FileCredentialStore(ws),
  });
  const localProviders = registerAll(models, ws);
  return Promise.all(
    models.getProviders().map(async (provider) => {
      const { id, name, baseUrl } = provider;
      const local = localProviders.has(id);
      const catalog = models.getModels(id);
      const usable = catalog.some((model) =>
        supportsGuardedTransport(model.api),
      );
      const auth = local
        ? undefined
        : await models.checkAuth(id).catch(() => undefined);
      const oauth = Boolean(provider.auth.oauth);
      return {
        provider: id,
        label: name,
        kind: local ? 'local' : 'cloud',
        ready: local || (Boolean(auth) && usable),
        auth: auth?.source ?? (local ? 'local' : null),
        oauth,
        endpoint: baseUrl,
        models: catalog.length,
        note: local
          ? 'local, loopback only'
          : catalog.length === 0
            ? 'no models in the offline Pi catalog'
            : !usable
              ? 'Pi adapter does not support guarded transport'
              : auth
                ? 'credentials present'
                : oauth
                  ? 'run provider login ' + id + ' (OAuth or API key)'
                  : 'run provider login ' + id,
      };
    }),
  );
}

async function statusReport(ws: Workspace, store: MemoryStore, clock: Clock) {
  const config = ws.config();
  const selected = identityModel(ws);
  const listed = new Reminders(ws, clock).list();
  const reminders = Array.isArray(listed) ? listed : [listed];
  const active = reminders.filter(
    (row) =>
      'next_due_at' in row &&
      row.status === 'active' &&
      typeof row.next_due_at === 'string',
  );
  let gateway: { configured: boolean; bindings: number; note?: string } = {
    configured: false,
    bindings: 0,
  };
  try {
    const remote = gatewayConfig(ws, true);
    gateway = {
      configured: Boolean(remote.telegram || remote.nostr),
      bindings: remote.bindings.length,
      note: remote.telegram || remote.nostr ? undefined : 'local terminal only',
    };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    gateway = {
      configured: false,
      bindings: 0,
      note: error.message,
    };
  }
  const receipts = (() => {
    try {
      return channelReceipts(ws, true);
    } catch {
      return 'unavailable';
    }
  })();
  const setting = config.policy.background?.sleep;
  let sleepRef: ReturnType<typeof identityModel>['ref'];
  const sleepDestination = (() => {
    if (!setting) return 'off' as const;
    const local = registerAll(createModels(), ws);
    const model =
      typeof setting === 'string' ? namedModel(ws, setting) : selected.ref;
    sleepRef = model;
    return model
      ? {
          provider: model.provider,
          modelId: model.modelId,
          local: local.has(model.provider),
        }
      : ('no default model' as const);
  })();
  const background =
    sleepDestination === 'off'
      ? 'off'
      : sleepDestination === 'no default model'
        ? 'sleep: no default model'
        : `sleep: ${sleepDestination.provider}/${sleepDestination.modelId} (${sleepDestination.local ? 'local' : 'online'})`;
  const sleep = await sleepDiagnosis(store, clock, sleepRef);
  const memory = {
    chat: config.policy.active && !config.policy.archived ? 'on' : 'off',
  };
  return {
    workspace: {
      id: config.id,
      root: ws.root,
      identity: ws.identity,
      owner: config.owner ?? null,
      active: config.policy.active,
    },
    model: {
      ...(selected.ref ?? {}),
      source: selected.source,
      name: selected.name ?? null,
    },
    sessions: stat(ws.database) ? 'present' : 'none',
    reminders: {
      active: active.length,
      next: active
        .map((row) => ('next_due_at' in row ? row.next_due_at : null))
        .filter((value): value is string => Boolean(value))
        .sort()[0],
    },
    gateway: {
      ...gateway,
      socket: existsSync(localSocket(ws)) ? 'present' : 'absent',
      receipts,
    },
    background,
    sleepDestination,
    memory,
    sleep,
  };
}

const sleepUsageText = (usage: unknown) => {
  if (!object(usage)) return 'none';
  if (!object(usage.models)) return 'recorded';
  const rows = Object.entries(usage.models).flatMap(([name, row]) => {
    if (!object(row)) return [];
    const input = count(row, 'input');
    const output = count(row, 'output');
    const total = count(row, 'totalTokens') ?? count(row, 'total');
    if (input === undefined && output === undefined && total === undefined)
      return [];
    return [
      `${name} ${input ?? 0} in/${output ?? 0} out${total === undefined ? '' : `/${total} total`}`,
    ];
  });
  return rows.length ? rows.join(', ') : 'recorded';
};

export function humanStatus(report: Awaited<ReturnType<typeof statusReport>>) {
  const sleepDestination =
    typeof report.sleepDestination === 'string'
      ? report.sleepDestination
      : `${report.sleepDestination.provider}/${report.sleepDestination.modelId} (${report.sleepDestination.local ? 'local' : 'online'})`;
  const sleepParts = [sleepDestination];
  if (report.sleep.last) {
    const last = report.sleep.last;
    sleepParts.push(
      `last ${last.day} ${last.status}${last.reason ? ` (${last.reason})` : ''}`,
      `model ${last.model.provider}/${last.model.modelId}`,
      `usage ${sleepUsageText(last.usage)}`,
      `applied ${last.applied.length ? last.applied.join(', ') : 'none'}`,
    );
  } else sleepParts.push('no attempts yet');
  sleepParts.push(
    `pending evidence ${report.sleep.pendingEvidence.turns} turns/${report.sleep.pendingEvidence.notes} notes/${report.sleep.pendingEvidence.pairs} pairs`,
    `next eligible ${report.sleep.nextEligibility.at ?? 'never'} (${report.sleep.nextEligibility.reason})`,
  );
  const lines = [
    `Workspace  ${report.workspace.id} (${report.workspace.active ? 'active' : 'disabled'})`,
    `Identity   ${report.workspace.identity}${report.workspace.owner === report.workspace.identity ? ' (owner)' : ''}`,
    `Root       ${report.workspace.root}`,
    `Model      ${report.model.provider ?? '-'} ${report.model.modelId ?? ''} ${report.model.name ? `(${report.model.name}) ` : ''}[${report.model.source}]`.trimEnd(),
    `Memory     chat: ${report.memory.chat} (facts, profiles, recall)`,
    `Sleep      ${sleepParts.join('; ')}`,
    `Sessions   ${report.sessions}`,
    `Reminders  ${report.reminders.active} active${report.reminders.next ? `, next ${report.reminders.next}` : ''}`,
    `Gateway    ${report.gateway.configured ? `${report.gateway.bindings} binding(s)` : (report.gateway.note ?? 'not configured')}; socket ${report.gateway.socket}`,
    `Channel receipts ${report.gateway.receipts}`,
  ];
  return lines.join('\n');
}

type Check = {
  id: string;
  status: 'ok' | 'warn' | 'fail';
  detail: string;
  action?: string;
};

async function doctor(ws: Workspace): Promise<Check[]> {
  const checks: Check[] = [];
  let config: ReturnType<Workspace['config']> | undefined;
  try {
    config = ws.config();
    checks.push({
      id: 'workspace',
      status: 'ok',
      detail: 'workspace.json valid',
    });
  } catch (error) {
    checks.push({
      id: 'workspace',
      status: 'fail',
      detail: error instanceof Error ? error.message : 'invalid workspace',
      action: 'repair workspace.json or restore a backup',
    });
    return checks;
  }
  const owner = config.owner;
  checks.push({
    id: 'owner',
    status: owner ? 'ok' : 'fail',
    detail: owner ? `owner ${owner}` : 'no owner configured',
    action: owner ? undefined : 'set workspace.owner to the primary identity',
  });
  const selected = identityModel(ws);
  checks.push({
    id: 'model',
    status: selected.ref ? 'ok' : 'fail',
    detail: selected.ref
      ? `${selected.ref.provider}/${selected.ref.modelId} from ${selected.source}`
      : 'no model selected',
    action: selected.ref ? undefined : 'run model add NAME PROVIDER MODEL',
  });
  if (selected.ref && !isOptionalTestProvider(selected.ref.provider)) {
    const models = createModels({
      credentials: new FileCredentialStore(ws),
    });
    const local = registerAll(models, ws).has(selected.ref.provider);
    const provider = models.getProvider(selected.ref.provider);
    const model = models.getModel(selected.ref.provider, selected.ref.modelId);
    const auth = await models
      .checkAuth(selected.ref.provider)
      .catch(() => undefined);
    const problem = !provider
      ? 'provider is not in the Pi registry'
      : !model
        ? 'model is not in the Pi catalog'
        : !supportsGuardedTransport(model.api)
          ? `Pi adapter ${model.api} does not support guarded transport`
          : undefined;
    checks.push({
      id: 'provider-auth',
      status: (local || auth) && !problem ? 'ok' : 'fail',
      detail:
        problem ??
        (local
          ? 'model configured for loopback'
          : auth
            ? `${selected.ref.provider} auth present (${auth.source ?? auth.type})`
            : `${selected.ref.provider} credentials missing`),
      action: problem
        ? 'run provider list and select a supported model'
        : local || auth
          ? undefined
          : `provider login ${selected.ref.provider}`,
    });
    if (local && model) {
      let allocated: number | undefined;
      try {
        // Read allocation only: do not load a model or change the daemon.
        const response = await fetch(new URL('/api/ps', model.baseUrl), {
          signal: AbortSignal.timeout(3000),
          redirect: 'error',
        });
        if (response.ok) {
          const data: unknown = await response.json();
          const loaded =
            object(data) && Array.isArray(data.models)
              ? data.models.find(
                  (row: unknown) =>
                    object(row) &&
                    [model.id, `${model.id}:latest`].includes(
                      String(row.name ?? row.model),
                    ),
                )
              : undefined;
          if (
            object(loaded) &&
            typeof loaded.context_length === 'number' &&
            Number.isSafeInteger(loaded.context_length) &&
            loaded.context_length > 0
          )
            allocated = loaded.context_length;
        }
      } catch {
        // Unloaded, unavailable and non-Ollama endpoints are not allocations.
      }
      checks.push({
        id: 'local-context',
        status: allocated === model.contextWindow ? 'ok' : 'warn',
        detail: `Pi declares ${model.contextWindow} context tokens; Ollama loaded allocation ${allocated === undefined ? 'unknown (model unloaded, metadata unavailable, or server is not Ollama)' : `${allocated} tokens`}. Reply budget ${model.maxTokens} tokens.`,
        action:
          allocated === model.contextWindow
            ? undefined
            : 'Match Pi contextWindow to the server allocation. OpenAI-compatible requests do not set Ollama num_ctx; native Ollama provider integration is not yet available in HermitCrab.',
      });
    }
    if (!local) {
      const allowed = hostedAllowed(config.policy, selected.ref);
      checks.push({
        id: 'hosted-consent',
        status: allowed ? 'ok' : 'fail',
        detail: allowed
          ? 'hosted consent includes the selected model'
          : `selected hosted model ${selected.ref.provider}/${selected.ref.modelId} is not allowed`,
        action: allowed
          ? undefined
          : `config set hosted ${selected.ref.provider}/${selected.ref.modelId}`,
      });
    }
  }
  checks.push({
    id: 'identity',
    status: config.policy.active && !config.policy.archived ? 'ok' : 'fail',
    detail:
      config.policy.active && !config.policy.archived
        ? 'identity active'
        : 'identity is suspended or archived',
  });
  try {
    const remote = gatewayConfig(ws, true);
    const remoteOn = Boolean(remote.telegram || remote.nostr);
    checks.push({
      id: 'gateway',
      status: 'ok',
      detail: remoteOn
        ? `${remote.bindings.length} owner binding(s) configured`
        : 'local terminal only; no remote channels configured',
    });
  } catch (error) {
    checks.push({
      id: 'gateway',
      status: 'fail',
      detail:
        error instanceof Error
          ? error.message
          : 'gateway configuration unavailable',
      action: 'repair gateway.json or remove it for a local-only gateway',
    });
  }
  checks.push({
    id: 'local-channel',
    status: existsSync(localSocket(ws)) ? 'ok' : 'warn',
    detail: existsSync(localSocket(ws))
      ? 'local gateway socket present'
      : 'local gateway not running (chat will start it)',
  });
  let pending = 'none';
  try {
    const raw = bytes(join(ws.state, 'gateway', 'pending.json'));
    if (raw && raw.toString().trim() !== 'null')
      pending = 'a queued channel send';
  } catch {
    pending = 'unreadable';
  }
  checks.push({
    id: 'pending',
    status:
      pending === 'unreadable' ? 'fail' : pending === 'none' ? 'ok' : 'warn',
    detail:
      pending === 'none'
        ? 'no queued channel send'
        : `${pending}${pending === 'unreadable' ? '' : ' is waiting for replay'}`,
    action:
      pending === 'none'
        ? undefined
        : 'start the gateway so the checkpointed send is replayed or settled',
  });
  checks.push({
    id: 'database',
    status: stat(ws.database) ? 'ok' : 'warn',
    detail: stat(ws.database)
      ? 'session database present'
      : 'no session database yet',
  });
  checks.push({
    id: 'audit',
    status: stat(join(ws.system, 'audit')) ? 'ok' : 'warn',
    detail: stat(join(ws.system, 'audit'))
      ? 'audit trail present'
      : 'no audit rows yet',
  });
  checks.push(tidy(ws));
  return checks;
}

// The vault is meant to stay human-navigable. Nothing here changes a file: the
// owner sees every stray, unreadable or buried record and decides what to do.
function tidy(ws: Workspace): Check {
  const stray: string[] = [];
  const unreadable: string[] = [];
  const buried: string[] = [];
  const unsafe: string[] = [];
  const roots: [string, number][] = [
    ...stores.map((name): [string, number] => [
      join(ws.identityRoot, name),
      name === 'knowledge' ? 1 : 0,
    ]),
    ...categories.map((category): [string, number] => [
      join(ws.identityRoot, 'memory', category),
      0,
    ]),
  ];
  const walk = (at: string, left: number) => {
    if (!stat(at)) return;
    for (const name of readdirSync(folder(at)).sort()) {
      if (name.startsWith('.')) continue;
      const path = join(at, name);
      let info;
      try {
        info = stat(path);
      } catch {
        unsafe.push(path);
        continue;
      }
      if (info?.isDirectory()) {
        if (left > 0) walk(path, left - 1);
        else buried.push(path);
        continue;
      }
      if (!info || !filename(name)) {
        stray.push(path);
        continue;
      }
      try {
        record(bytes(path)!);
      } catch {
        unreadable.push(path);
      }
    }
  };
  for (const [root, depth] of roots) walk(root, depth);
  const problems =
    stray.length + unreadable.length + buried.length + unsafe.length;
  const sample = [
    ...unreadable.slice(0, 1),
    ...stray.slice(0, 1),
    ...buried.slice(0, 1),
    ...unsafe.slice(0, 1),
  ];
  return {
    id: 'workspace-tidy',
    status: problems ? 'warn' : 'ok',
    detail: problems
      ? `${unreadable.length} unreadable, ${stray.length} non-record, ${buried.length} too-deep and ${unsafe.length} unsafe entr${problems === 1 ? 'y' : 'ies'} under the identity vault: ${sample.join(', ')}`
      : 'identity vault is tidy: every record is readable and in place',
    action: problems
      ? 'move or rename the listed files; knowledge records live in articles/, books/, docs/ or notes/'
      : undefined,
  };
}

function humanChecks(checks: Check[]) {
  return checks
    .map(
      (check) =>
        `${check.status === 'ok' ? 'ok  ' : check.status === 'warn' ? 'warn' : 'FAIL'} ${check.id}: ${check.detail}${check.action ? `\n     ${check.action}` : ''}`,
    )
    .join('\n');
}

function auditRows(ws: Workspace, limit: number) {
  const audit = join(ws.system, 'audit');
  if (!stat(audit)) return [];
  const archive = join(audit, 'archive');
  const files = (stat(archive) ? readdirSync(folder(archive)) : [])
    .filter((name) => /^audit-[0-9A-Za-z]+(?:-[0-9]+)?\.jsonl$/.test(name))
    .sort()
    .map((name) => join(archive, name));
  if (stat(join(audit, 'audit.jsonl'))) files.push(join(audit, 'audit.jsonl'));
  const rows: Record<string, AuditValue>[] = [];
  for (const file of files) {
    const raw = bytes(file);
    if (!raw) continue;
    const lines = raw.toString().split('\n');
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (!line.trim()) continue;
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        refuse(
          `invalid audit trail at ${relative(ws.root, file)}:${index + 1}`,
        );
      }
      if (!object(value))
        refuse(
          `invalid audit trail at ${relative(ws.root, file)}:${index + 1}`,
        );
      rows.push(value as Record<string, AuditValue>);
    }
  }
  return rows.slice(-limit);
}

function users(ws: Workspace) {
  const config = ws.config();
  let value: unknown;
  try {
    value = JSON.parse(
      bytes(join(ws.root, 'workspace.json'))?.toString() ?? '',
    );
  } catch {
    refuse('invalid workspace.json');
  }
  validateWorkspace(value);
  const { identities } = value as { identities: Record<string, Identity> };
  return Object.entries(identities).map(([slug, identity]) => {
    const selected =
      typeof identity.model === 'string'
        ? identity.model
        : identity.model && object(identity.model)
          ? `${identity.model.provider}/${identity.model.modelId}`
          : null;
    return {
      identity: slug,
      active: identity.active,
      archived: Boolean(identity.archived),
      owner: config.owner === slug,
      model: selected,
      hosted: identity.hosted.enabled,
    };
  });
}

function requireOwner(ws: Workspace) {
  if (ws.identity !== ws.owner()) refuse('owner administration required');
}

function initIdentity(ws: Workspace, slug: string, clock: Clock) {
  if (!/^[a-z][a-z0-9_]{0,31}$/.test(slug)) refuse('invalid identity slug');
  const root = join(folder(join(ws.root, 'identities')), slug);
  if (stat(root))
    refuse('identity directory already exists without a workspace binding');
  const memory = folder(join(folder(root, true), 'memory'), true);
  folder(join(memory, 'facts'), true);
  initProfiles(root);
  initOnboarding(folder(join(ws.system, slug), true), clock());
  return root;
}

export async function operator(
  command: string,
  args: string[],
  options: OperatorContext,
): Promise<Rendered | undefined> {
  const { ws, trail, clock, json } = options;

  if (command === 'model') {
    const [action, name, provider, modelId, ...rest] = args;
    if (action === 'list' && args.length === 1) {
      const rows = modelRows(ws);
      if (json) return { json: rows, text: '' };
      return {
        json: rows,
        text: rows.length
          ? table(
              ['name', 'provider', 'model', 'default', 'selected', 'supported'],
              rows.map((row) => [
                row.name,
                row.provider,
                row.modelId,
                yes(row.default),
                yes(row.selected),
                row.supported ? 'supported' : '',
              ]),
            )
          : 'No named models. Run model add NAME PROVIDER MODEL.',
      };
    }
    if (action === 'show' && args.length === 2) {
      const row = modelRows(ws).find((item) => item.name === name);
      if (!row) fail('model not found');
      const tuning =
        ws.config().modelTuning?.[`${row.provider}/${row.modelId}`];
      return {
        json: { ...row, ...(tuning ? { tuning } : {}) },
        text: [
          `${row.name} ${row.provider}/${row.modelId}`,
          `Reasoning effort: ${tuning?.reasoningEffort ?? 'default'}`,
          `Output tokens: ${tuning?.outputTokens ?? 'default'}`,
        ].join('\n'),
      };
    }
    if (action === 'tune' && name && args.length === 4) {
      requireOwner(ws);
      const [, , setting, raw] = args;
      const field =
        setting === 'reasoning-effort'
          ? 'reasoningEffort'
          : setting === 'output-tokens'
            ? 'outputTokens'
            : undefined;
      if (!field) fail('expected reasoning-effort or output-tokens');
      const ref = namedModel(ws, name);
      const key = `${ref.provider}/${ref.modelId}`;
      const next = field === 'outputTokens' ? Number(raw) : raw;
      if (raw !== '--clear') {
        const catalog = createModels();
        registerAll(catalog, ws);
        const model = catalog.getModel(ref.provider, ref.modelId);
        if (!model) fail('model is missing from the Pi catalog');
        if (field === 'reasoningEffort') {
          const supported = getSupportedThinkingLevels(model);
          if (!supported.includes(next as ModelThinkingLevel))
            fail(`supported reasoning levels: ${supported.join(', ')}`);
        } else if (typeof next === 'number' && next > model.maxTokens)
          fail(`output tokens exceed the model limit of ${model.maxTokens}`);
      }
      trail.record('owner.attempt', {
        identity: ws.identity,
        command: 'model.tune',
        name,
        setting,
      });
      mutateWorkspace(ws, (value) => {
        const all = (value.modelTuning ??= {}) as Record<
          string,
          Record<string, unknown>
        >;
        const tuned = (all[key] ??= {});
        if (raw === '--clear') {
          delete tuned[field];
          if (!Object.keys(tuned).length) delete all[key];
          if (!Object.keys(all).length) delete value.modelTuning;
        } else tuned[field] = next;
      });
      trail.record('owner.result', {
        identity: ws.identity,
        command: 'model.tune',
        name,
        setting,
        status: 'changed',
      });
      return {
        json: { name, tuning: ws.config().modelTuning?.[key] ?? {} },
        text: `${name} ${setting} set to ${raw === '--clear' ? 'default' : raw}. Applies on the next interactive turn.`,
      };
    }
    if (
      action === 'add' &&
      (args.length === 4 || (args.length === 5 && rest[0] === '--default')) &&
      name &&
      provider &&
      modelId
    ) {
      const catalog = createModels();
      const local = registerAll(catalog, ws).has(provider);
      if (!catalog.getProvider(provider))
        fail(`unsupported provider ${provider}; run provider list`);
      const model = catalog.getModel(provider, modelId);
      if (!model)
        fail(
          `model not in the ${provider} catalog; run provider models ${provider}`,
        );
      if (!supportsGuardedTransport(model.api))
        fail(`Pi adapter ${model.api} does not support guarded transport`);
      requireOwner(ws);
      trail.record('owner.attempt', {
        identity: ws.identity,
        command: 'model.add',
        name,
      });
      const value = addModel(
        ws,
        name,
        { provider, modelId },
        args.length === 5,
      );
      trail.record('owner.result', {
        identity: ws.identity,
        command: 'model.add',
        name,
        status: 'added',
      });
      return {
        json: value,
        text: [
          `Added model ${name} (${provider}/${modelId})${value.default ? ' as default' : ''}.`,
          ...(!local && !hostedAllowed(ws.authorize(), { provider, modelId })
            ? [
                `To allow this hosted model to receive conversation data: config set hosted ${provider}/${modelId}`,
              ]
            : []),
          `In an existing chat, use /new ${name} to switch without deleting history.`,
        ].join('\n'),
      };
    }
    if ((action === 'remove' || action === 'rm') && args.length === 2) {
      requireOwner(ws);
      const value = removeModel(ws, name!);
      return { json: value, text: `Removed model ${name}.` };
    }
    if (
      (action === 'set-default' || action === 'default') &&
      args.length === 2
    ) {
      requireOwner(ws);
      const value =
        name === '--clear'
          ? setDefaultModel(ws, undefined)
          : setDefaultModel(ws, name!);
      return {
        json: value,
        text: `${value.default ? `Default model set to ${value.default}. ` : 'Default model cleared. '}${value.affects}.`,
      };
    }
    if (action === 'test' && args.length === 2) {
      const spec = (() => {
        for (const row of modelRows(ws)) if (row.name === name) return row;
        return undefined;
      })();
      if (!spec) fail('model not found');
      const models = createModels({
        credentials: new FileCredentialStore(ws),
      });
      const local = registerAll(models, ws).has(spec!.provider);
      const auth = await models
        .checkAuth(spec!.provider)
        .catch(() => undefined);
      const model = models.getModel(spec!.provider, spec!.modelId);
      const ready = Boolean(
        model && supportsGuardedTransport(model.api) && (local || auth),
      );
      const value = {
        name,
        provider: spec!.provider,
        modelId: spec!.modelId,
        configured: true,
        providerReady: ready,
        auth: auth?.source ?? (ready ? 'local' : null),
        live: 'not-run',
        note: local
          ? 'local loopback model'
          : 'hosted use sends conversation text off the machine',
      };
      return {
        json: value,
        text: `${name}: configuration valid; ${value.providerReady ? 'provider ready' : 'provider not ready'}; live request not run. ${value.note}`,
      };
    }
    return fail(
      'usage: model list|show NAME|add NAME PROVIDER MODEL [--default]|tune NAME reasoning-effort|output-tokens VALUE|--clear|remove NAME|set-default NAME|--clear|test NAME',
    );
  }

  if (command === 'provider') {
    const action = args[0];
    if ((action === 'list' || action === 'status') && args.length === 1) {
      const rows = await providerRows(ws);
      return {
        json: rows,
        text:
          table(
            ['provider', 'kind', 'ready', 'oauth', 'models', 'endpoint'],
            rows.map((row) => [
              row.provider,
              row.kind,
              yes(row.ready),
              yes(row.oauth),
              String(row.models),
              row.endpoint ?? '',
            ]),
          ) +
          '\n' +
          rows.map((row) => `${row.provider}: ${row.note}`).join('\n'),
      };
    }
    if (action === 'models' && args.length === 2 && args[1]) {
      const models = createModels();
      registerAll(models, ws);
      if (!models.getProvider(args[1]))
        fail('unknown provider; run provider list');
      const rows = models
        .getModels(args[1])
        .map((model) => ({
          id: model.id,
          name: model.name,
          api: model.api,
          contextWindow: model.contextWindow,
          maxTokens: model.maxTokens,
          supported: isSupportedHostedModel(model.id),
        }))
        .sort((a, b) => a.id.localeCompare(b.id));
      return {
        json: rows,
        text: rows.length
          ? table(
              ['model', 'name', 'context', 'maxTokens', 'supported'],
              rows.map((row) => [
                row.id,
                row.name,
                String(row.contextWindow),
                String(row.maxTokens),
                row.supported ? 'supported' : '',
              ]),
            )
          : `No catalog models for ${args[1]}.`,
      };
    }
    if (action === 'login' && (args.length === 2 || args.length === 3)) {
      requireOwner(ws);
      const id = args[1];
      const type =
        args[2] === '--oauth'
          ? 'oauth'
          : args[2] === '--api-key'
            ? 'api_key'
            : undefined;
      if (args[2] && type === undefined)
        fail('usage: provider login PROVIDER [--oauth|--api-key]');
      trail.record('owner.attempt', {
        identity: ws.identity,
        command: 'provider.login',
        provider: id,
      });
      const value = await loginProvider(ws, id, type);
      trail.record('owner.result', {
        identity: ws.identity,
        command: 'provider.login',
        provider: id,
        status: value.type,
      });
      return {
        json: value,
        text: `${id}: signed in with ${value.type}. Credentials are stored locally for this identity.`,
      };
    }
    if (action === 'logout' && args.length === 2) {
      requireOwner(ws);
      trail.record('owner.attempt', {
        identity: ws.identity,
        command: 'provider.logout',
        provider: args[1],
      });
      const value = await logoutProvider(ws, args[1]);
      trail.record('owner.result', {
        identity: ws.identity,
        command: 'provider.logout',
        provider: args[1],
        status: 'signed-out',
      });
      return { json: value, text: `${args[1]}: signed out.` };
    }
    return fail(
      'usage: provider list|models PROVIDER|login PROVIDER [--oauth|--api-key]|logout PROVIDER',
    );
  }

  if (command === 'config') {
    const action = args[0];
    if (action === 'show' && args.length === 1) {
      const config = ws.config();
      const value = {
        id: config.id,
        owner: config.owner ?? null,
        identity: ws.identity,
        active: config.policy.active,
        archived: Boolean(config.policy.archived),
        timezone: config.policy.timezone ?? 'UTC',
        model: config.policy.model ?? null,
        defaultModel: config.defaultModel ?? null,
        interactiveMaxTurns: interactiveMaxTurns(config),
        models: config.models,
        ...(config.modelTuning ? { modelTuning: config.modelTuning } : {}),
        hosted: config.policy.hosted,
        background: { sleep: config.policy.background?.sleep ?? false },
        paths: {
          root: ws.root,
          identity: ws.identityRoot,
          system: ws.system,
          database: ws.database,
        },
      };
      if (options.json) return { json: value, text: '' };
      return { json: value, text: JSON.stringify(value, null, 2) };
    }
    if (
      action === 'set' &&
      (args.length === 3 ||
        (args.length === 4 &&
          args[1]?.startsWith('background.') &&
          args[3] === '--yes'))
    ) {
      requireOwner(ws);
      const [, key, raw] = args;
      const confirmed = args[3] === '--yes';
      trail.record('owner.attempt', {
        identity: ws.identity,
        command: 'config.set',
        key,
        value: raw,
      });
      const done = <T>(value: T) => {
        trail.record('owner.result', {
          identity: ws.identity,
          command: 'config.set',
          key,
          value: raw,
          status: 'set',
        });
        return value;
      };
      if (key?.startsWith('background.')) {
        const kind = key.slice('background.'.length);
        if (kind !== 'sleep') fail('unknown background job');
        const named =
          raw !== '--default' && raw !== '--off'
            ? namedModel(ws, raw!)
            : undefined;
        const target =
          raw === '--off'
            ? undefined
            : raw === '--default'
              ? identityModel(ws).ref
              : named;
        const local = target ? registerAll(createModels(), ws) : undefined;
        const hosted =
          target &&
          !isOptionalTestProvider(target.provider) &&
          !local?.has(target.provider)
            ? target
            : undefined;
        let disclosure: string | undefined;
        if (hosted) {
          const notice = sleepDisclosure(hosted);
          if (confirmed) disclosure = notice.text;
          else if (process.stdin.isTTY && process.stderr.isTTY) {
            process.stderr.write(
              `\n${notice.text}\n${notice.question}\n  1. Yes\n  2. No\nChoose 1 or 2: `,
            );
            const input = createInterface({
              input: process.stdin,
              crlfDelay: Infinity,
            });
            const lines = input[Symbol.asyncIterator]();
            try {
              const line = await lines.next();
              const choice = line.done ? undefined : line.value.trim();
              if (choice !== '1') refuse(notice.refusal);
            } finally {
              input.close();
            }
            disclosure = notice.text;
          } else
            refuse(
              `${notice.text}\nHosted Sleep disclosure requires a terminal confirmation, or pass --yes.`,
            );
        }
        mutateWorkspace(ws, (value) => {
          const identities = value.identities as Record<string, Identity>;
          const identity = identities[ws.identity];
          const background = (identity.background ??= {});
          background.sleep =
            raw === '--default' ? true : raw === '--off' ? false : raw!;
          if (hosted) {
            identity.hosted = {
              enabled: true,
              models: [
                ...new Set([
                  ...identity.hosted.models,
                  `${hosted.provider}/${hosted.modelId}`,
                ]),
              ],
            };
          }
        });
        return done({
          json: {
            job: 'sleep',
            model: raw,
            ...(disclosure ? { disclosure, consent: true } : {}),
          },
          text: `${disclosure ? disclosure + '\n' : ''}sleep: ${raw}. Already admitted work keeps its model.`,
        });
      }
      if (key === 'timezone') {
        if (raw === '--clear') {
          mutateWorkspace(ws, (value) => {
            const identities = value.identities as Record<string, Identity>;
            delete identities[ws.identity].timezone;
          });
        } else {
          mutateWorkspace(ws, (value) => {
            const identities = value.identities as Record<string, Identity>;
            identities[ws.identity].timezone = raw;
          });
        }
        return done({
          json: { timezone: raw === '--clear' ? 'UTC' : raw },
          text: `Timezone set to ${raw === '--clear' ? 'UTC' : raw}.`,
        });
      }
      if (key === 'hosted') {
        if (raw !== 'off' && !hostedConsentRoutes(ws).has(raw))
          refuse(
            'unknown model for hosted consent; run model list and use the shown provider/modelId',
          );
        mutateWorkspace(ws, (value) => {
          const identities = value.identities as Record<string, Identity>;
          const identity = identities[ws.identity];
          if (raw === 'off') identity.hosted = { enabled: false, models: [] };
          else
            identity.hosted = {
              enabled: true,
              models: [...new Set([...identity.hosted.models, raw])],
            };
        });
        return done({
          json: { hosted: raw === 'off' ? 'off' : raw },
          text:
            raw === 'off'
              ? 'Hosted access disabled.'
              : `Hosted access enabled for ${raw}. Conversation text may leave this machine.`,
        });
      }
      if (key === 'default-model') {
        const value = setDefaultModel(ws, raw === '--clear' ? undefined : raw);
        return done({
          json: value,
          text: `${value.default ? `Default model set to ${value.default}. ` : 'Default model cleared. '}${value.affects}.`,
        });
      }
      if (key === 'interactive-max-turns') {
        mutateWorkspace(ws, (value) => {
          if (raw === '--clear') delete value.interactiveMaxTurns;
          else value.interactiveMaxTurns = Number(raw);
        });
        const turns = interactiveMaxTurns(ws.config());
        return done({
          json: { interactiveMaxTurns: turns },
          text: `Interactive tool rounds set to ${turns}. This applies to the next user-initiated request; scheduled and maintenance work keeps its own budget.`,
        });
      }
      return fail(
        'usage: config set timezone TZ|--clear | default-model NAME|--clear | hosted PROVIDER/MODEL|off | background.sleep NAME|--default|--off | interactive-max-turns N|--clear',
      );
    }
    return fail('usage: config show | config set KEY VALUE [--yes]');
  }

  if (command === 'backup') {
    if (!(
      args[0] === 'create' &&
      (args.length === 2 || (args.length === 3 && args[2] === '--encrypt'))
    ))
      return fail('usage: backup create PATH [--encrypt]');
    requireOwner(ws);
    trail.record('owner.attempt', {
      identity: ws.identity,
      command: 'backup.create',
    });
    const value =
      args[2] === '--encrypt'
        ? await createEncryptedBackup(ws, args[1])
        : createBackup(ws, args[1]);
    trail.record('owner.result', {
      identity: ws.identity,
      command: 'backup.create',
      status: value.status,
    });
    return {
      json: value,
      text: `${value.encrypted ? 'Encrypted backup' : 'Backup'} created at ${value.destination}. Run only one copy against the same channels.`,
    };
  }

  if (command === 'status') {
    if (args.length) return undefined;
    const report = await statusReport(ws, options.store, clock);
    return { json: report, text: humanStatus(report) };
  }

  if (command === 'doctor') {
    if (args.length) return fail('usage: doctor');
    const checks = await doctor(ws);
    const ok = checks.every((check) => check.status !== 'fail');
    return {
      json: { ok, checks },
      text:
        (ok
          ? 'Doctor found no blocking problems.\n\n'
          : 'Doctor found problems.\n\n') + humanChecks(checks),
    };
  }

  if (command === 'audit') {
    requireOwner(ws);
    if (!(
      args[0] === 'list' &&
      (args.length === 1 || (args.length === 3 && args[1] === '--limit'))
    ))
      return fail('usage: audit list [--limit N]');
    const limit = args.length === 3 ? Number(args[2]) : 50;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000)
      fail('invalid audit limit');
    const rows = auditRows(ws, limit);
    return {
      json: rows,
      text: rows.length
        ? table(
            ['ts', 'event', 'identity', 'tool', 'status', 'id'],
            rows.map((row) => [
              String(row.ts ?? ''),
              String(row.event ?? ''),
              String(row.identity ?? ''),
              String(row.tool ?? ''),
              String(row.status ?? ''),
              String(row.id ?? ''),
            ]),
          )
        : 'No audit rows.',
    };
  }

  if (command === 'channels') {
    if (!(args[0] === 'status' && args.length === 1))
      return fail('usage: channels status');
    const rows = await providerRows(ws);
    let remote: ReturnType<typeof gatewayConfig> | undefined;
    let note: string | undefined;
    try {
      remote = gatewayConfig(ws);
    } catch (error) {
      note = error instanceof Error ? error.message : 'gateway unavailable';
    }
    const value = {
      local: {
        socket: existsSync(localSocket(ws)) ? 'present' : 'absent',
        path: localSocket(ws),
      },
      remote: remote
        ? {
            telegram: Boolean(remote.telegram),
            nostr: Boolean(remote.nostr),
            ...(remote.nostr ? { nostrPubkey: remote.nostr.pubkey } : {}),
            bindings: remote.bindings.map((binding) => ({
              channel: binding.channel,
              chat: binding.chat,
            })),
          }
        : { configured: false, note },
      providers: rows,
      receipts: (() => {
        try {
          return channelReceipts(ws, true);
        } catch {
          return 'unavailable';
        }
      })(),
    };
    if (options.json) return { json: value, text: '' };
    return {
      json: value,
      text:
        `Local gateway  ${value.local.socket} (${value.local.path})\n` +
        (remote
          ? `Remote        ${remote.telegram ? 'telegram ' : ''}${remote.nostr ? 'nostr ' : ''}${remote.bindings.length} binding(s)\n`
          : `Remote        not configured (${note})\n`) +
        (remote?.nostr
          ? `Nostr assistant public key: ${remote.nostr.pubkey}\n`
          : '') +
        `Receipts      ${value.receipts}`,
    };
  }

  if (command === 'users') {
    const [action, slug, value] = args;
    requireOwner(ws);
    if (action === 'list' && args.length === 1) {
      const rows = users(ws);
      return {
        json: rows,
        text: table(
          ['identity', 'active', 'archived', 'owner', 'model', 'hosted'],
          rows.map((row) => [
            row.identity,
            yes(row.active),
            yes(row.archived),
            yes(row.owner),
            row.model ?? '-',
            yes(row.hosted),
          ]),
        ),
      };
    }
    if (action === 'status' && args.length === 2) {
      const row = users(ws).find((item) => item.identity === slug);
      if (!row) fail('unknown identity');
      return {
        json: row,
        text: `${row.identity}: ${row.active ? 'active' : 'suspended'}${row.archived ? ', archived' : ''}`,
      };
    }
    if (action === 'add' && args.length === 2) {
      const document: unknown = JSON.parse(
        bytes(join(ws.root, 'workspace.json'))?.toString() ?? '',
      );
      if (
        !object(document) ||
        !object(document.identities) ||
        Object.hasOwn(document.identities, slug)
      )
        fail('identity already exists');
      trail.record('owner.attempt', {
        identity: ws.identity,
        command: 'users.add',
        id: slug,
      });
      initIdentity(ws, slug, clock);
      mutateWorkspace(ws, (document) => {
        const identities = document.identities as Record<string, Identity>;
        if (Object.hasOwn(identities, slug)) fail('identity already exists');
        identities[slug] = {
          active: true,
          hosted: { enabled: false, models: [] },
        };
      });
      trail.record('owner.result', {
        identity: ws.identity,
        command: 'users.add',
        id: slug,
        status: 'added',
      });
      return {
        json: { identity: slug, status: 'added' },
        text: `Added identity ${slug}. Private workspace: identities/${slug}. Hosted access remains disabled.`,
      };
    }
    if (
      ['suspend', 'resume', 'archive', 'restore'].includes(action) &&
      args.length === 2
    ) {
      if (slug === ws.owner())
        fail('the owner identity cannot be suspended or archived');
      trail.record('owner.attempt', {
        identity: ws.identity,
        command: `users.${action}`,
        id: slug,
      });
      mutateWorkspace(ws, (document) => {
        const identities = document.identities as Record<string, Identity>;
        const identity = identities[slug!];
        if (!identity) fail('unknown identity');
        if (action === 'suspend') identity.active = false;
        if (action === 'resume' && !identity.archived) identity.active = true;
        if (action === 'archive') {
          identity.active = false;
          identity.archived = true;
        }
        if (action === 'restore') {
          identity.active = true;
          delete identity.archived;
        }
      });
      trail.record('owner.result', {
        identity: ws.identity,
        command: `users.${action}`,
        id: slug,
        status: 'changed',
      });
      return {
        json: {
          identity: slug,
          status: action === 'restore' ? 'active' : action,
        },
        text: `Identity ${slug}: ${action} complete. No user data was deleted.`,
      };
    }
    if (action === 'hosted' && args.length === 3) {
      const model = value;
      // Same canonical-route rule as config set hosted.
      if (model !== 'off' && !hostedConsentRoutes(ws).has(model))
        fail(
          'unknown model for hosted consent; run model list and use the shown provider/modelId',
        );
      trail.record('owner.attempt', {
        identity: ws.identity,
        command: 'users.hosted',
        id: slug,
      });
      mutateWorkspace(ws, (document) => {
        const identities = document.identities as Record<string, Identity>;
        const identity = identities[slug!];
        if (!identity) fail('unknown identity');
        if (model === 'off') identity.hosted = { enabled: false, models: [] };
        else
          identity.hosted = {
            enabled: true,
            models: [...new Set([...identity.hosted.models, model!])],
          };
      });
      trail.record('owner.result', {
        identity: ws.identity,
        command: 'users.hosted',
        id: slug,
        status: 'changed',
      });
      return {
        json: { identity: slug, hosted: model === 'off' ? 'off' : model },
        text:
          model === 'off'
            ? `${slug}: hosted access disabled.`
            : `${slug}: hosted access enabled for ${model}. Conversation text may leave this machine.`,
      };
    }
    if (action === 'model' && args.length === 3) {
      const name = value === '--clear' ? undefined : value;
      trail.record('owner.attempt', {
        identity: ws.identity,
        command: 'users.model',
        id: slug,
      });
      const result = setIdentityModel(ws, slug!, name);
      trail.record('owner.result', {
        identity: ws.identity,
        command: 'users.model',
        id: slug,
        status: 'changed',
      });
      return {
        json: result,
        text: `${slug}: ${result.model ?? 'workspace default'} (${result.affects})`,
      };
    }
    return fail(
      'usage: users list|status SLUG|add SLUG|suspend SLUG|resume SLUG|archive SLUG|restore SLUG|model SLUG NAME|--clear|hosted SLUG MODEL|off',
    );
  }

  if (command === 'profile') {
    const [action, target, id, revision, bullet] = args;
    const onboarding = new Onboarding(ws, clock);
    if (action === 'review' && args.length <= 2) {
      const results = await Promise.all(
        (target ? [target] : profileFiles).map((file) =>
          onboarding.profile({
            target: file,
            action: 'review',
            readOnly: true,
          }),
        ),
      );
      const reviews = results.filter((result) => 'items' in result);
      return {
        json: target ? reviews[0] : reviews,
        text: reviews
          .map(({ target, revision, items, forgotten }) =>
            [
              `${target} (revision ${revision})`,
              ...items.flatMap(({ id, bullet, source }) => [
                `${bullet} [${id}]`,
                ...(source
                  ? [
                      `  Learned from memory ${source.id} — ${source.refs.join(', ')}`,
                    ]
                  : []),
              ]),
              ...forgotten.map((id) => `- Forgotten item [${id}]`),
              ...(!items.length && !forgotten.length
                ? ['No profile items.']
                : []),
            ].join('\n'),
          )
          .join('\n\n'),
      };
    }
    if (action === 'show' && args.length <= 2) {
      const value = await onboarding.profile({
        target: target ?? 'USER.md',
        action: 'inspect',
        readOnly: true,
      });
      return {
        json: value,
        text: JSON.stringify(value, null, 2),
      };
    }
    if (action === 'name' && (args.length === 2 || args.length === 3)) {
      trail.record('owner.attempt', {
        identity: ws.identity,
        command: 'profile.name',
      });
      const value = onboarding.name(target, args[2]);
      trail.record('owner.result', {
        identity: ws.identity,
        command: 'profile.name',
        status: 'changed',
      });
      return {
        json: value,
        text: `Assistant name: ${value.name}${value.style ? `; style: ${value.style}` : ''}.`,
      };
    }
    if (
      ['correct', 'reject', 'forget', 'restore'].includes(action) &&
      (args.length === 4 || (action === 'correct' && args.length === 5))
    ) {
      trail.record('owner.attempt', {
        identity: ws.identity,
        command: `profile.${action}`,
        id,
      });
      const value = await onboarding.profile({
        target: target!,
        action,
        id,
        revision,
        ...(action === 'correct' ? { bullet } : {}),
      });
      trail.record('owner.result', {
        identity: ws.identity,
        command: `profile.${action}`,
        id,
        status: 'changed',
      });
      return { json: value, text: `Profile ${action} complete for ${target}.` };
    }
    return fail(
      'usage: profile show [TARGET]|review [TARGET]|name NAME [STYLE]|correct TARGET ID REVISION BULLET|reject|forget|restore TARGET ID REVISION',
    );
  }

  return undefined;
}
