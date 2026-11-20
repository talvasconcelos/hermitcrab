import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable';
import { MemoryStore, memoryCategory, type Boundary } from './memory/store.js';
import { initOnboarding, Onboarding } from './onboarding.js';
import { allow } from './policy.js';
import { Audit } from './audit.js';
import { archive } from './archive.js';
import {
  channelReceipts,
  gatewayConfig,
  runGateway,
  type Channel,
} from './channel.js';
import { nostr, nostrKey, telegram } from './channel-transport.js';
import { tickBackground } from './background.js';
import { approvalAction, approve, consume } from './approvals.js';
import { categories } from './records.js';
import {
  addItems,
  checklistView,
  editItem,
  Journal,
  RecordStore,
  storeName,
} from './stores.js';
import { openRuntime } from './pi/runtime.js';
import {
  Reminders,
  reminderReceipts,
  tickReminders,
  wallClock,
  type Clock,
  type TickBoundary,
} from './reminders.js';
import { liveRef, scopeOf, sessionView } from './pi/sessions.js';
import {
  folder,
  lockWorkspace,
  object,
  publish,
  refuse,
  Refusal,
  stat,
  Workspace,
} from './workspace.js';

function configuredModel(ws: Workspace) {
  const { model } = ws.authorize();
  if (model === undefined)
    refuse(
      'set identities.<identity>.model in workspace.json before starting a new session',
    );
  if (
    !object(model) ||
    Object.keys(model).length !== 2 ||
    typeof model.provider !== 'string' ||
    !/^[a-z][a-z0-9-]{0,31}$/.test(model.provider) ||
    typeof model.modelId !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,255}$/.test(model.modelId)
  )
    refuse('invalid identities.model: expected provider and modelId');
  return { provider: model.provider, modelId: model.modelId };
}

async function chat(store: MemoryStore, ref: string | undefined, clock: Clock) {
  const { ws } = store;
  const id = ref === undefined ? ROOT_CONVERSATION_ID : liveRef(ws, ref);
  const reader = await openRuntime(store, undefined, clock);
  const { model, pending } = await (async () => {
    try {
      const conv = await reader.harness?.conversation(id, ctx);
      if (!conv && ref !== undefined) refuse('live session not found');
      const model = conv ? (await conv.agent(ctx)).model : configuredModel(ws);
      if (!model) refuse('live session has no model binding');
      const pending = (await reader.harness?.inspect(ctx))?.submissions.find(
        (row) => row.conversationId === id && row.type === 'input',
      );
      return { model, pending: pending && scopeOf(ws) + pending.id };
    } finally {
      await reader.close();
    }
  })();
  let resume = pending;
  const lines = createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
    terminal: false,
  });
  const prompt = () => {
    if (process.stdin.isTTY) process.stderr.write('You> ');
  };
  try {
    if (resume)
      console.error(
        'Interrupted turn in this session. Enter /resume to recover it.',
      );
    prompt();
    for await (const line of lines) {
      const message = line.trim();
      if (message === '/exit') break;
      if (
        !message ||
        (resume ? message !== '/resume' : message === '/resume')
      ) {
        if (message)
          console.error(
            resume
              ? 'Enter /resume before sending a new message.'
              : 'No interrupted turn to resume.',
          );
        prompt();
        continue;
      }
      const runtime = await openRuntime(store, model, clock);
      try {
        const result = await runtime.turn(
          resume ? { resume } : { request: randomUUID(), prompt: message },
          undefined,
          id,
          ref !== undefined,
        );
        resume = undefined;
        if (result.status === 'unanswered') {
          console.error(
            `Turn unanswered (${result.reason?.replace(/[^a-z0-9_]/g, '') || 'unknown'}).`,
          );
          return 1;
        }
        if (result.corrections.some((c) => c.isError))
          console.error(
            'A memory correction did not succeed; inspect the session before retrying.',
          );
        const answer = result.answer
          ?.flatMap((m) =>
            m.role === 'assistant'
              ? m.content.flatMap((block) =>
                  block.type === 'text' ? [block.text] : [],
                )
              : [],
          )
          .join('\n');
        if (answer)
          console.log(
            answer.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu, ''),
          );
        else
          console.error(
            'No text reply; inspect session history for tool results.',
          );
        await runtime.afterReply();
      } finally {
        await runtime.close();
      }
      prompt();
    }
    return 0;
  } finally {
    lines.close();
  }
}

export async function main(
  argv = process.argv.slice(2),
  boundary?: Boundary,
  clock: Clock = wallClock,
  tickBoundary?: TickBoundary,
) {
  let command: string | undefined;
  let identity: string | undefined;
  let audit: Audit | undefined;
  try {
    const [workspaceFlag, path, identityFlag, slug, selected, ...args] = argv;
    command = selected;
    identity = slug;
    if (
      workspaceFlag !== '--workspace' ||
      !path ||
      identityFlag !== '--identity' ||
      !slug ||
      !selected
    ) {
      refuse(
        'usage: --workspace PATH --identity ID init|chat|list|status|show|save|recall|whats-left|correct|undo|forget|restore|purge|approve|store|journal|turn|resume|history|session|archive|onboarding|reminder|tick|serve|gateway',
      );
    }
    const lock = lockWorkspace(path);
    let turnRuntime: Awaited<ReturnType<typeof openRuntime>> | undefined;
    try {
      if (command === 'init') {
        if (
          !/^[a-z][a-z0-9_]{0,31}$/.test(slug) ||
          args.length > 1 ||
          (args.length && args[0] !== '--empty')
        ) {
          refuse('usage: init [--empty] with a valid identity slug');
        }
        if (readdirSync(lock.root).length)
          refuse('init requires an empty directory');
        const root = folder(
          join(folder(join(lock.root, 'identities'), true), slug),
          true,
        );
        if (!args.length)
          folder(join(folder(join(root, 'memory'), true), 'facts'), true);
        initOnboarding(root, clock());
        const id = randomUUID();
        publish(
          join(lock.root, 'workspace.json'),
          JSON.stringify(
            {
              version: 2,
              disposable: true,
              id,
              owner: slug,
              identities: {
                [slug]: {
                  active: true,
                  hosted: { enabled: false, models: [] },
                },
              },
            },
            null,
            2,
          ) + '\n',
          true,
        );
        console.log(
          JSON.stringify({ status: 'initialized', id, identity: slug }),
        );
        return 0;
      }
      const ws = new Workspace(lock.root, slug);
      const trail = new Audit(join(ws.system, 'audit'));
      audit = trail;
      const store = new MemoryStore(ws, boundary);
      if ((command === 'serve' || command === 'gateway') && !args.length) {
        const config = gatewayConfig(ws);
        configuredModel(ws);
        const stop = new AbortController();
        const shutdown = () => {
          if (stop.signal.aborted) process.exit(1);
          console.error('HermitCrab gateway stopping');
          stop.abort();
        };
        process.on('SIGINT', shutdown);
        process.on('SIGTERM', shutdown);
        const channels: Channel[] = [];
        try {
          if (config.nostr)
            channels.push(
              nostr(
                config.nostr,
                nostrKey(ws.root, process.env.HERMITCRAB_NOSTR_KEY_FILE),
              ),
            );
          if (config.telegram) {
            try {
              channels.push(
                await telegram(
                  config.telegram,
                  process.env.HERMITCRAB_TELEGRAM_TOKEN,
                  stop.signal,
                ),
              );
            } catch (error) {
              if (stop.signal.aborted) return 0;
              throw error;
            }
          }
          if (!stop.signal.aborted) {
            console.error('HermitCrab gateway listening');
            await runGateway(
              store,
              channels,
              clock,
              () => configuredModel(ws),
              stop.signal,
            );
          }
          return 0;
        } finally {
          process.off('SIGINT', shutdown);
          process.off('SIGTERM', shutdown);
          for (const channel of channels) channel.close?.();
        }
      }
      if (
        command === 'gateway' &&
        args.length === 1 &&
        args[0] === 'receipts'
      ) {
        console.log(JSON.stringify(channelReceipts(ws)));
        return 0;
      }
      const idle = async () => {
        if (!stat(ws.database)) return;
        const runtime = await openRuntime(store, undefined, clock);
        try {
          const view = await runtime.harness!.inspect(ctx);
          if (view.tasks.length || view.submissions.length)
            refuse('pending turn; resume before owner mutations');
        } finally {
          await runtime.close();
        }
      };
      if (command === 'chat' && args.length <= 1)
        return await chat(store, args[0], clock);
      const [a, b, c] = args;
      let result: unknown;
      if (command === 'onboarding') {
        if (
          args.length !== 1 ||
          !['status', 'pause', 'resume', 'complete', 'reset'].includes(a)
        )
          refuse('usage: onboarding status|pause|resume|complete|reset');
        allow(ws, 'admin');
        const row = { identity: ws.identity, command, id: a };
        if (a !== 'status') {
          await idle();
          trail.record('owner.attempt', row);
        }
        const state = new Onboarding(ws, clock).control(a);
        if (a !== 'status')
          trail.record('owner.result', { ...row, status: state.status });
        result = state;
      } else if (
        command === 'turn' ||
        command === 'resume' ||
        (command === 'session' && (a === 'turn' || a === 'resume'))
      ) {
        const explicit = command === 'session';
        const operation = explicit ? a : command;
        const ref = explicit ? b : undefined;
        const parameters = explicit ? args.slice(2) : args;
        const [provider, modelId, request, prompt] = parameters;
        if (
          (explicit && !ref) ||
          parameters.length !== (operation === 'turn' ? 4 : 3) ||
          !provider ||
          !modelId ||
          !request ||
          (operation === 'turn' && !prompt)
        ) {
          refuse(
            'usage: turn PROVIDER MODEL REQUEST_ID PROMPT | resume PROVIDER MODEL SUBMISSION_ID | session turn REF PROVIDER MODEL REQUEST_ID PROMPT | session resume REF PROVIDER MODEL SUBMISSION_ID',
          );
        }
        const id = ref ? liveRef(ws, ref) : ROOT_CONVERSATION_ID;
        turnRuntime = await openRuntime(store, { provider, modelId }, clock);
        result = await turnRuntime.turn(
          operation === 'turn' ? { request, prompt } : { resume: request },
          (token) => console.error(`submission ${token}`),
          id,
          explicit,
        );
      } else if (command === 'session') {
        if (!(
          (a === 'list' && args.length === 1) ||
          (['show', 'search', 'export', 'reset'].includes(a) &&
            args.length === 2 &&
            b) ||
          (a === 'new' && (args.length === 1 || (args.length === 3 && b && c)))
        )) {
          refuse(
            'usage: session list|show REF|search TEXT|export REF|reset REF|new [PROVIDER MODEL]',
          );
        }
        const selected =
          a === 'new'
            ? b
              ? { provider: b, modelId: c }
              : configuredModel(ws)
            : undefined;
        const runtime = await openRuntime(store, selected, clock);
        try {
          if (a === 'reset') result = await runtime.reset(liveRef(ws, b));
          else if (a === 'new') result = await runtime.newSession();
          else if (
            a === 'list' ||
            a === 'show' ||
            a === 'search' ||
            a === 'export'
          )
            result = await sessionView(ws, runtime.harness, a, b);
        } finally {
          await runtime.close();
        }
      } else if (
        command === 'archive' &&
        (a === 'export' || a === 'import') &&
        (args.length === 2 || (a === 'import' && args.length === 3)) &&
        b
      ) {
        const runtime = await openRuntime(store, undefined, clock);
        try {
          result = await archive(store, runtime.harness, a, b, boundary, c);
        } finally {
          await runtime.close();
        }
      } else if (command === 'history' && args.length === 0) {
        if (!stat(ws.database)) result = [];
        else {
          const runtime = await openRuntime(store, undefined, clock);
          try {
            const conv = await runtime.harness!.conversation(
              ROOT_CONVERSATION_ID,
              ctx,
            );
            result = conv
              ? (
                  await conv.entries(
                    { order: 'ascending' },
                    200,
                    undefined,
                    ctx,
                  )
                ).items
              : [];
          } finally {
            await runtime.close();
          }
        }
      } else if (command === 'save' && args.length === 3) {
        await idle();
        result = await store.create({
          category: memoryCategory(a),
          title: b,
          body: c,
          source: 'owner:cli',
        });
      } else if (
        (command === 'recall' &&
          (args.length === 1 || (args.length === 2 && b))) ||
        (command === 'whats-left' && args.length === 0)
      ) {
        if (command === 'whats-left') {
          result = store.whatsLeft();
        } else result = store.recall(a, b ? memoryCategory(b) : undefined);
      } else if (command === 'approve' && args.length >= 2) {
        result = approve(ws, trail, approvalAction(a), args.slice(1));
      } else if (command === 'purge' && args.length === 3) {
        await idle();
        consume(ws, trail, 'purge', [a, b], c);
        result = (categories as readonly string[]).includes(a)
          ? store.purge(b, memoryCategory(a))
          : new RecordStore(ws, storeName(a)).purge(b);
      } else if (command === 'tick' && !args.length) {
        const reminders = await tickReminders(
          new Reminders(ws, clock),
          tickBoundary,
        );
        const background = await tickBackground(store, clock, () =>
          configuredModel(ws),
        );
        result = { ...reminders, background };
      } else if (command === 'reminder') {
        const reminders = new Reminders(ws, clock);
        if (a === 'list' && args.length === 1) result = reminders.list();
        else if (a === 'show' && args.length === 2) result = reminders.list(b);
        else if (a === 'receipts' && args.length === 1)
          result = reminderReceipts(ws);
        else if (
          a === 'add' &&
          args.length === 5 &&
          (b === 'at' || b === 'every')
        ) {
          trail.record('owner.attempt', {
            identity: ws.identity,
            command: 'reminder.add',
          });
          const value = reminders.create({
            kind: b,
            at: b === 'at' ? c : undefined,
            seconds: b === 'every' && /^\d+$/.test(c) ? Number(c) : undefined,
            title: args[3],
            body: args[4],
            source: `owner:${randomUUID()}`,
          });
          trail.record('owner.result', {
            identity: ws.identity,
            command: 'reminder.add',
            id: value.id,
            status: value.status,
          });
          result = value;
        } else if (
          (a === 'pause' || a === 'resume' || a === 'cancel') &&
          args.length === 2
        ) {
          const row = {
            identity: ws.identity,
            command: `reminder.${a}`,
            id: b,
          };
          trail.record('owner.attempt', row);
          const value = reminders.change(b, a);
          trail.record('owner.result', { ...row, status: value.status });
          result = value;
        } else
          refuse(
            'usage: reminder add at TIMESTAMP|every SECONDS TITLE BODY | list | show ID | pause ID | resume ID | cancel ID | receipts',
          );
      } else if (command === 'store' && args.length >= 2) {
        const records = new RecordStore(ws, storeName(a));
        if (b === 'list' && args.length === 2) result = records.list();
        else if (b === 'show' && args.length === 3) result = records.show(c);
        else if (b === 'save' && args.length === 4) {
          await idle();
          result = records.create({
            title: c,
            body: args[3],
            source: 'owner:cli',
          });
        } else if (b === 'remove' && args.length === 3) {
          await idle();
          result = records.remove(c);
        } else
          refuse('usage: store STORE list|show ID|save TITLE BODY|remove ID');
      } else if (command === 'journal' && args.length >= 1) {
        const journal = new Journal(ws);
        if (a === 'list' && args.length === 1) result = journal.dates();
        else if (a === 'show' && args.length <= 2) result = journal.show(b);
        else if (a === 'append' && args.length === 2) {
          await idle();
          result = journal.append(b);
        } else refuse('usage: journal list|show [YYYY-MM-DD]|append TEXT');
      } else if (
        command === 'list' &&
        (args.length === 0 || (args.length === 1 && a))
      ) {
        result = a ? store.memoryList(memoryCategory(a)) : store.list();
      } else if (
        command === 'list' &&
        ['add', 'show', 'check', 'uncheck', 'remove', 'undo'].includes(a) &&
        (args.length === 2 || args.length === 3) &&
        b
      ) {
        const operation = a;
        const lists = new RecordStore(ws, 'lists');
        const found = lists.checklistRecord(b);
        if (!found) refuse('checklist not found');
        const row = {
          identity: ws.identity,
          command: `list.${operation}`,
          id: found.id,
        };
        if (operation === 'show' && args.length === 2) {
          result = {
            id: found.id,
            title: found.title,
            revision: found.revision,
            ...checklistView(found.body),
          };
        } else if (
          operation === 'undo' &&
          (args.length === 2 || args.length === 3)
        ) {
          if (args.length === 3 && !/^[1-9][0-9]{0,11}$/u.test(c))
            refuse('invalid snapshot order');
          await idle();
          trail.record('owner.attempt', row);
          result = await lists.undo(found.id, c ? Number(c) : undefined);
          trail.record('owner.result', { ...row, status: 'restored' });
        } else if (operation !== 'show' && args.length === 3) {
          await idle();
          trail.record('owner.attempt', row);
          result = await lists.update(
            found.id,
            found.revision,
            operation === 'add'
              ? addItems(found.body, [c])
              : editItem(
                  found.body,
                  operation as 'check' | 'uncheck' | 'remove',
                  c,
                ),
          );
          trail.record('owner.result', { ...row, status: 'changed' });
        } else
          refuse(
            'usage: list add REF ITEM|show REF|check REF ITEM|uncheck REF ITEM|remove REF ITEM|undo REF [VERSION]',
          );
      } else if (command === 'status' && args.length === 2) {
        await idle();
        const row = { identity: ws.identity, command: 'status', id: a };
        trail.record('owner.attempt', row);
        result = await store.setStatus(a, b);
        trail.record('owner.result', { ...row, status: 'changed', value: b });
      } else if (command === 'show' && args.length === 1)
        result = store.show(a);
      else if (
        (command === 'correct' && args.length === 3) ||
        (command === 'undo' &&
          (args.length === 1 ||
            (args.length === 2 && /^[1-9][0-9]*$/.test(b)))) ||
        ((command === 'forget' || command === 'restore') && args.length === 1)
      ) {
        await idle();
        const owner = { identity: ws.identity, command, id: a };
        trail.record('owner.attempt', owner);
        if (command === 'correct') result = await store.correct(a, b, c);
        else if (command === 'undo')
          result = await store.undo(a, b ? Number(b) : undefined);
        else if (command === 'forget') result = await store.forget(a);
        else result = await store.restore(a);
        trail.record('owner.result', {
          ...owner,
          status:
            object(result) && typeof result.status === 'string'
              ? result.status
              : undefined,
          revision:
            object(result) && typeof result.revision === 'string'
              ? result.revision
              : undefined,
        });
      } else refuse('invalid command or arguments');
      console.log(JSON.stringify(result));
      await turnRuntime?.afterReply();
      return typeof result === 'object' &&
        result !== null &&
        'status' in result &&
        (result.status === 'unanswered' || result.status === 'unresolved')
        ? 1
        : 0;
    } finally {
      try {
        await turnRuntime?.close();
      } finally {
        lock.close();
      }
    }
  } catch (error) {
    const message =
      error instanceof Refusal ? error.message : 'workspace operation failed';
    try {
      audit?.record('owner.refused', { identity, command, reason: message });
    } catch {
      // The trail is unavailable; report the original failure instead.
    }
    console.error(message);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = await main();
