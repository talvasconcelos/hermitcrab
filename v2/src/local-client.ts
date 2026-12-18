import { spawn } from 'node:child_process';
import { createConnection, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { getPublicKey } from 'nostr-tools';
import { gatewayConfig, localSocket } from './channel.js';
import { nostrKey, nostrKeyPath } from './channel-transport.js';
import { refuse, type Workspace } from './workspace.js';

export interface LocalOptions {
  ref?: string;
  model?: string;
}

// The terminal is a local channel of the gateway. Start the owner-only gateway
// when it is not already listening; it keeps the workspace lock and scheduler.
export async function ensureGateway(ws: Workspace) {
  try {
    if ((await gatewayState(ws)).running) return;
  } catch {
    // A transient probe failure must not abort startup; continue to spawn/wait.
  }
  const account = gatewayConfig(ws, true).nostr?.pubkey;
  if (account) {
    const key = nostrKey(ws.root, nostrKeyPath(ws));
    try {
      if (getPublicKey(key) !== account)
        refuse('Nostr key does not match the configured account');
    } finally {
      key.fill(0);
    }
  }
  const cli = fileURLToPath(new URL('./cli.js', import.meta.url));
  const child = spawn(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      cli,
      '--workspace',
      ws.root,
      '--identity',
      ws.identity,
      'gateway',
    ],
    {
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, NODE_OPTIONS: '' },
    },
  );
  let spawnError: Error | undefined;
  child.once('error', (error) => {
    spawnError = error;
  });
  child.unref();
  const deadline = Date.now() + 20_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    if (spawnError) break;
    try {
      if ((await gatewayState(ws)).running) return;
    } catch (error) {
      lastError = error;
    }
    await sleep(100);
  }
  const detail =
    spawnError?.message ??
    (lastError instanceof Error ? lastError.message : undefined);
  refuse(
    'gateway did not start; run `gateway` in another terminal to see why' +
      (detail ? ` (${detail})` : ''),
  );
}

type Event = Record<string, unknown>;
export class LocalRequestError extends Error {
  readonly status?: string;
  readonly reason?: string;

  constructor(
    message: string,
    details: { status?: unknown; reason?: unknown } = {},
  ) {
    super(message);
    this.name = 'LocalRequestError';
    this.status =
      typeof details.status === 'string' ? details.status : undefined;
    this.reason =
      typeof details.reason === 'string' ? details.reason : undefined;
  }
}
interface Pending {
  done: (value: Event) => boolean;
  pass?: (value: Event) => void;
  fail: (message: string) => void;
}

export interface LocalConnection {
  turn(
    request: string,
    text: string,
    options?: LocalOptions,
    onEvent?: (event: Event) => void,
  ): Promise<Event>;
  command(
    kind: string,
    args: string[],
    onEvent?: (event: Event) => void,
  ): Promise<Event>;
  onReminder(listener: (event: Event) => void): void;
  cancel(): void;
  close(): void;
}

export async function connectGateway(ws: Workspace) {
  try {
    return await connectLocal(ws, 1_000, 2_000);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ECONNREFUSED') return;
    refuse('could not connect to local gateway');
  }
}

// A PID file or a socket inode is not proof of a live gateway. Probe the
// owner-authorized protocol, optionally on the connection used for shutdown.
export async function gatewayState(
  ws: Workspace,
  connection?: LocalConnection,
) {
  const socket = localSocket(ws);
  const client = connection ?? (await connectGateway(ws));
  if (!client) return { running: false, socket, pid: null };
  try {
    const value = await client
      .command('gateway-status', [])
      .catch((error) =>
        refuse(
          error instanceof Error
            ? error.message
            : 'local gateway status failed',
        ),
      );
    if (
      value.gateway !== 'hermitcrab' ||
      value.workspace !== ws.root ||
      value.identity !== ws.identity ||
      typeof value.pid !== 'number' ||
      !Number.isSafeInteger(value.pid) ||
      value.pid <= 0
    )
      refuse('invalid local gateway status');
    return {
      running: true,
      socket,
      pid: value.pid,
      transports: value.transports,
    };
  } finally {
    if (!connection) client.close();
  }
}

export async function connectLocal(
  ws: Workspace,
  timeoutMs = 10 * 60 * 1_000,
  requestTimeoutMs = timeoutMs,
): Promise<LocalConnection> {
  const socket: Socket = createConnection(localSocket(ws));
  socket.setEncoding('utf8');
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.destroy(new Error('local gateway unavailable'));
    }, timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  let pending: Pending | undefined;
  let reminder: ((event: Event) => void) | undefined;
  let buffer = '';
  const deliver = (event: Event) => {
    if (event.type === 'reminder') {
      if (reminder) {
        try {
          reminder(event);
        } catch {
          // Never let a listener failure crash the client or block acknowledgment.
        }
      }
      if (!socket.destroyed && typeof event.id === 'string')
        socket.write(
          JSON.stringify({ type: 'reminder-ack', id: event.id }) + '\n',
        );
      return;
    }
    if (!pending) return;
    if (pending.done(event)) pending = undefined;
    else {
      try {
        pending.pass?.(event);
      } catch {
        // Ignore progress listener failures.
      }
    }
  };
  socket.on('data', (chunk: string) => {
    buffer += chunk;
    for (;;) {
      const newline = buffer.indexOf('\n');
      if (newline === -1) break;
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (!line.trim()) continue;
      let event: unknown;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof event === 'object' && event !== null) deliver(event as Event);
    }
    if (buffer.length > 4 * 1024 * 1024) {
      pending?.fail('local gateway message too large');
      pending = undefined;
      socket.destroy();
    }
  });
  socket.on('close', () => {
    pending?.fail('gateway stopped; start a new chat');
    pending = undefined;
  });
  socket.on('error', () => {
    pending?.fail('local gateway unavailable');
    pending = undefined;
  });
  const call = (
    payload: Event,
    types: readonly string[],
    onEvent?: (event: Event) => void,
  ) =>
    new Promise<Event>((resolve, reject) => {
      if (socket.destroyed) {
        reject(new Error('local gateway unavailable'));
        return;
      }
      if (pending) {
        reject(new Error('another local request is still running'));
        return;
      }
      const timer = setTimeout(() => {
        pending = undefined;
        try {
          socket.write(JSON.stringify({ type: 'cancel' }) + '\n');
        } catch {
          /* Connection already gone. */
        }
        socket.destroy();
        reject(new Error('local gateway did not answer'));
      }, requestTimeoutMs);
      pending = {
        pass: onEvent,
        done: (event) => {
          if (typeof event.type === 'string' && types.includes(event.type)) {
            clearTimeout(timer);
            resolve(event);
            return true;
          }
          if (typeof event.type === 'string' && event.type === 'error') {
            clearTimeout(timer);
            reject(
              new LocalRequestError(
                String(event.message ?? 'local request failed'),
                { status: event.status, reason: event.reason },
              ),
            );
            return true;
          }
          return false;
        },
        fail: (message) => {
          clearTimeout(timer);
          reject(new Error(message));
        },
      };
      socket.write(JSON.stringify(payload) + '\n');
    });
  return {
    turn: (request, text, options = {}, onEvent) => {
      const payload: Event = { type: 'turn', request, text };
      if (options.ref) payload.ref = options.ref;
      if (options.model) payload.model = options.model;
      return call(payload, ['reply'], onEvent);
    },
    command: (kind, args, onEvent) => {
      const payload: Event = { type: 'command', kind, args };
      // A resume answers with the settled turn's reply, not a notice.
      return call(
        payload,
        ['notice', 'profile', 'status', 'reply', 'transcript'],
        onEvent,
      );
    },
    onReminder: (listener) => {
      reminder = listener;
      socket.write(JSON.stringify({ type: 'reminder-subscribe' }) + '\n');
    },
    cancel: () => {
      socket.write(JSON.stringify({ type: 'cancel' }) + '\n');
    },
    close: () => socket.destroy(),
  };
}
