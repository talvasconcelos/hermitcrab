import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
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
  const path = localSocket(ws);
  if (existsSync(path)) return;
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
  child.unref();
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (existsSync(path)) return;
    await sleep(100);
  }
  refuse('gateway did not start; run `gateway` in another terminal to see why');
}

type Event = Record<string, unknown>;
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

export async function connectLocal(ws: Workspace): Promise<LocalConnection> {
  const socket: Socket = createConnection(localSocket(ws));
  socket.setEncoding('utf8');
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });
  let pending: Pending | undefined;
  let reminder: ((event: Event) => void) | undefined;
  let buffer = '';
  const deliver = (event: Event) => {
    if (event.type === 'reminder') {
      if (reminder) {
        reminder(event);
        if (!socket.destroyed && typeof event.id === 'string')
          socket.write(
            JSON.stringify({ type: 'reminder-ack', id: event.id }) + '\n',
          );
      }
      return;
    }
    if (!pending) return;
    if (pending.done(event)) pending = undefined;
    else pending.pass?.(event);
  };
  socket.on('data', (chunk: string) => {
    buffer += chunk;
    if (buffer.length > 4 * 1024 * 1024) {
      socket.destroy();
      return;
    }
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
      if (pending) {
        reject(new Error('another local request is still running'));
        return;
      }
      const timer = setTimeout(
        () => {
          pending = undefined;
          reject(new Error('local gateway did not answer'));
        },
        10 * 60 * 1000,
      );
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
            reject(new Error(String(event.message ?? 'local request failed')));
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
      return call(payload, ['notice', 'profile', 'status', 'reply'], onEvent);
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
