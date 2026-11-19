import { pathToFileURL } from 'node:url';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable';
import { MemoryStore, type Boundary } from './memory/store.js';
import { openRuntime } from './pi/runtime.js';
import { lockWorkspace, refuse, Refusal, stat, Workspace } from './workspace.js';

export async function main(argv = process.argv.slice(2), boundary?: Boundary) {
  try {
    const [workspaceFlag, path, identityFlag, identity, command, ...args] = argv;
    if (workspaceFlag !== '--workspace' || !path || identityFlag !== '--identity' || !identity || !command) {
      refuse('usage: --workspace PATH --identity ID list|show|correct|undo|forget|restore|turn|resume|history');
    }
    const lock = lockWorkspace(path);
    try {
      const ws = new Workspace(lock.root, identity);
      const store = new MemoryStore(ws, boundary);
      const [a, b, c, d] = args;
      let result: unknown;
      if (command === 'turn' || command === 'resume') {
        if (args.length !== (command === 'turn' ? 4 : 3) || !a || !b || !c || (command === 'turn' && !d)) {
          refuse('usage: turn PROVIDER MODEL REQUEST_ID PROMPT | resume PROVIDER MODEL SUBMISSION_ID');
        }
        const runtime = await openRuntime(store, { provider: a, modelId: b });
        try {
          result = await runtime.turn(command === 'turn' ? { request: c, prompt: d } : { resume: c },
            token => console.error(`submission ${token}`));
        }
        finally { await runtime.close(); }
      } else if (command === 'history' && args.length === 0) {
        if (!stat(ws.database)) result = [];
        else {
          const runtime = await openRuntime(store);
          try {
            const conv = await runtime.harness!.conversation(ROOT_CONVERSATION_ID, ctx);
            result = conv ? (await conv.entries({ order: 'ascending' }, 200, undefined, ctx)).items : [];
          } finally { await runtime.close(); }
        }
      } else if (command === 'list' && args.length === 0) result = store.list();
      else if (command === 'show' && args.length === 1) result = store.show(a);
      else if ((command === 'correct' && args.length === 3) ||
        (command === 'undo' && (args.length === 1 || (args.length === 2 && /^[1-9][0-9]*$/.test(b)))) ||
        ((command === 'forget' || command === 'restore') && args.length === 1)) {
        if (stat(ws.database)) {
          const runtime = await openRuntime(store);
          try {
            const view = await runtime.harness!.inspect(ctx);
            if (view.tasks.length || view.submissions.length) refuse('pending turn; resume before owner mutations');
          } finally { await runtime.close(); }
        }
        if (command === 'correct') result = await store.correct(a, b, c);
        else if (command === 'undo') result = await store.undo(a, b ? Number(b) : undefined);
        else if (command === 'forget') result = await store.forget(a);
        else result = await store.restore(a);
      } else refuse('invalid command or arguments');
      console.log(JSON.stringify(result));
      return typeof result === 'object' && result !== null && 'status' in result &&
        (result.status === 'unanswered' || result.status === 'unresolved') ? 1 : 0;
    } finally { lock.close(); }
  } catch (error) {
    console.error(error instanceof Refusal ? error.message : 'workspace operation failed');
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main();
