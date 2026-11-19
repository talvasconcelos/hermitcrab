import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable';
import { MemoryStore, type Boundary } from './memory/store.js';
import { archive } from './archive.js';
import { openRuntime } from './pi/runtime.js';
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

async function chat(store: MemoryStore, ref?: string) {
  const { ws } = store;
  const id = ref === undefined ? ROOT_CONVERSATION_ID : liveRef(ws, ref);
  const reader = await openRuntime(store);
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
      const runtime = await openRuntime(store, model);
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

export async function main(argv = process.argv.slice(2), boundary?: Boundary) {
  try {
    const [workspaceFlag, path, identityFlag, identity, command, ...args] =
      argv;
    if (
      workspaceFlag !== '--workspace' ||
      !path ||
      identityFlag !== '--identity' ||
      !identity ||
      !command
    ) {
      refuse(
        'usage: --workspace PATH --identity ID init|chat|list|show|correct|undo|forget|restore|turn|resume|history|session|archive',
      );
    }
    const lock = lockWorkspace(path);
    try {
      if (command === 'init') {
        if (
          !/^[a-z][a-z0-9_]{0,31}$/.test(identity) ||
          args.length > 1 ||
          (args.length && args[0] !== '--empty')
        ) {
          refuse('usage: init [--empty] with a valid identity slug');
        }
        if (readdirSync(lock.root).length)
          refuse('init requires an empty directory');
        const root = folder(
          join(folder(join(lock.root, 'identities'), true), identity),
          true,
        );
        if (!args.length)
          folder(join(folder(join(root, 'memory'), true), 'facts'), true);
        const id = randomUUID();
        publish(
          join(lock.root, 'workspace.json'),
          JSON.stringify(
            {
              version: 2,
              disposable: true,
              id,
              identities: {
                [identity]: {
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
        console.log(JSON.stringify({ status: 'initialized', id, identity }));
        return 0;
      }
      const ws = new Workspace(lock.root, identity);
      const store = new MemoryStore(ws, boundary);
      if (command === 'chat' && args.length <= 1)
        return await chat(store, args[0]);
      const [a, b, c] = args;
      let result: unknown;
      if (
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
        const runtime = await openRuntime(store, { provider, modelId });
        try {
          result = await runtime.turn(
            operation === 'turn' ? { request, prompt } : { resume: request },
            (token) => console.error(`submission ${token}`),
            id,
            explicit,
          );
        } finally {
          await runtime.close();
        }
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
        const runtime = await openRuntime(store, selected);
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
        args.length === 2 &&
        b
      ) {
        const runtime = await openRuntime(store);
        try {
          result = await archive(store, runtime.harness, a, b, boundary);
        } finally {
          await runtime.close();
        }
      } else if (command === 'history' && args.length === 0) {
        if (!stat(ws.database)) result = [];
        else {
          const runtime = await openRuntime(store);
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
      } else if (command === 'list' && args.length === 0) result = store.list();
      else if (command === 'show' && args.length === 1) result = store.show(a);
      else if (
        (command === 'correct' && args.length === 3) ||
        (command === 'undo' &&
          (args.length === 1 ||
            (args.length === 2 && /^[1-9][0-9]*$/.test(b)))) ||
        ((command === 'forget' || command === 'restore') && args.length === 1)
      ) {
        if (stat(ws.database)) {
          const runtime = await openRuntime(store);
          try {
            const view = await runtime.harness!.inspect(ctx);
            if (view.tasks.length || view.submissions.length)
              refuse('pending turn; resume before owner mutations');
          } finally {
            await runtime.close();
          }
        }
        if (command === 'correct') result = await store.correct(a, b, c);
        else if (command === 'undo')
          result = await store.undo(a, b ? Number(b) : undefined);
        else if (command === 'forget') result = await store.forget(a);
        else result = await store.restore(a);
      } else refuse('invalid command or arguments');
      console.log(JSON.stringify(result));
      return typeof result === 'object' &&
        result !== null &&
        'status' in result &&
        (result.status === 'unanswered' || result.status === 'unresolved')
        ? 1
        : 0;
    } finally {
      lock.close();
    }
  } catch (error) {
    console.error(
      error instanceof Refusal ? error.message : 'workspace operation failed',
    );
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = await main();
