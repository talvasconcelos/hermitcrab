import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

// Everyday commands print human text unless the fixture requests exact JSON.
const dataCommand = (args) =>
  [
    'list',
    'show',
    'revisions',
    'recall',
    'whats-left',
    'journal',
    'session',
    'store',
    'reminder',
    'save',
    'correct',
    'undo',
    'forget',
    'restore',
    'ingest',
    'tick',
  ].includes(args[0] ?? '') ||
  (args[0] === 'status' && args.length > 1);
export const scripting = (args) =>
  dataCommand(args) ? [...args, '--json'] : args;

export async function pauseChild(t, argv, env, step) {
  // child.mjs keeps the pipe open at the boundary until the parent kills it.
  const child = spawn(process.execPath, argv, {
    env: { ...env, HC_TEST_PAUSE: step },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  // 'close' fires after the stdio streams are drained, so a returned stderr
  // can never be truncated.
  const closed = once(child, 'close');
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    await closed;
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const lines = createInterface({ input: child.stdout });
  try {
    assert.equal(
      await Promise.race([
        once(lines, 'line').then(([line]) => line),
        closed.then(([code]) => `exit ${code}: ${stderr}`),
      ]),
      `BOUNDARY ${step}`,
    );
  } finally {
    lines.close();
  }
  return async () => {
    child.kill('SIGKILL');
    assert.deepEqual(await closed, [null, 'SIGKILL']);
    return stderr;
  };
}
