import { closeSync, fsyncSync, openSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { Audit } from './audit.js';
import { BackgroundUnavailable, tickBackground } from './background.js';
import {
  numericId,
  pubkey,
  relayURL,
  type TelegramConfig,
  type NostrConfig,
} from './channel-transport.js';
import { MemoryStore } from './memory/store.js';
import { openRuntime } from './pi/runtime.js';
import { liveRef } from './pi/sessions.js';
import { extractionTimeout } from './onboarding.js';
import { Reminders, tickReminders, type Clock } from './reminders.js';
import {
  type Workspace,
  boundedBytes,
  digest,
  folder,
  object,
  publish,
  refuse,
  Refusal,
  sha,
  stat,
} from './workspace.js';

export interface InboundEvent {
  sender: string;
  chat: string;
  message: string;
  text: string;
}
export interface ChannelIO {
  cursor(): number | undefined;
  advance(offset: number): void;
  accept(event: InboundEvent): Promise<void>;
  warn(text: string): void;
}
export type Delivery = 'delivered' | 'failed' | 'uncertain';
export interface Channel {
  name: 'telegram' | 'nostr';
  account: string;
  listen(io: ChannelIO, signal: AbortSignal): Promise<void>;
  send(
    chat: string,
    text: string,
    authorize: () => boolean,
    message?: string,
    signal?: AbortSignal,
  ): Promise<Delivery>;
  close?(): void;
}
interface Binding {
  channel: Channel['name'];
  account: string;
  sender: string;
  chat: string;
  identity: string;
}
interface Config {
  telegram?: TelegramConfig;
  nostr?: NostrConfig;
  bindings: Binding[];
}
interface Pending extends InboundEvent {
  event: string;
  binding: Binding;
  route: string;
}

const maxInboundText = 16_000;
// JSON can expand a UTF-16 code unit to a six-byte escape.
const maxPendingBytes = 6 * maxInboundText + 4096;

function json(path: string, limit = 64 * 1024): unknown {
  const raw = boundedBytes(path, limit);
  if (!raw) return undefined;
  try {
    return JSON.parse(raw.toString());
  } catch {
    return refuse('invalid gateway state or configuration');
  }
}
function checkpoint(path: string, value: unknown) {
  // A queued external send must be on disk before releasing any payload.
  publish(path, JSON.stringify(value) + '\n');
  for (const item of [path, dirname(path)]) {
    const fd = openSync(item, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
}
const warn = (message: string) => console.error(message);
const pair = (b: Binding) => `${b.channel}:${b.account}:${b.sender}:${b.chat}`;
const routeKey = (ws: Workspace, b: Binding) =>
  sha(`${ws.binding.workspace}:${b.identity}:${pair(b)}`);
const requestKey = (ch: Pick<Channel, 'name' | 'account'>, e: InboundEvent) =>
  `${ch.name}:${ch.account}:${e.chat}:${e.message}`;

export function gatewayConfig(ws: Workspace): Config {
  ws.authorize();
  const owner = ws.owner();
  if (!owner || owner !== ws.identity)
    refuse('gateway requires the configured workspace owner');
  const raw = json(join(ws.root, 'gateway.json'));
  if (
    !object(raw) ||
    Object.keys(raw).some(
      (k) => !['telegram', 'nostr', 'bindings'].includes(k),
    ) ||
    !Array.isArray(raw.bindings) ||
    !raw.bindings.length ||
    raw.bindings.length > 100
  )
    refuse('configure gateway.json with explicit owner DM bindings');
  const config: Config = { bindings: [] };
  if (raw.telegram !== undefined) {
    const t = raw.telegram;
    if (
      !object(t) ||
      Object.keys(t).some((k) => !['botId', 'replyToMessage'].includes(k)) ||
      !numericId(t.botId) ||
      (t.replyToMessage !== undefined && typeof t.replyToMessage !== 'boolean')
    )
      refuse('invalid Telegram gateway config');
    config.telegram = { botId: t.botId, replyToMessage: t.replyToMessage };
  }
  if (raw.nostr !== undefined) {
    const n = raw.nostr;
    if (
      !object(n) ||
      Object.keys(n).some((k) => !['pubkey', 'relays'].includes(k)) ||
      !pubkey(n.pubkey) ||
      !Array.isArray(n.relays)
    )
      refuse('invalid Nostr gateway config');
    const relays = [...new Set(n.relays.map(relayURL))];
    if (!relays.length || relays.length > 8)
      refuse('invalid Nostr gateway config');
    config.nostr = { pubkey: n.pubkey, relays };
  }
  const seen = new Set<string>();
  for (const b of raw.bindings) {
    if (
      !object(b) ||
      Object.keys(b).length !== 5 ||
      b.identity !== owner ||
      b.sender !== b.chat
    )
      refuse('invalid or non-owner gateway binding');
    if (b.channel === 'telegram') {
      if (
        !config.telegram ||
        config.telegram.botId !== b.account ||
        !numericId(b.sender)
      )
        refuse('invalid or non-owner gateway binding');
    } else if (b.channel === 'nostr') {
      if (
        !config.nostr ||
        config.nostr.pubkey !== b.account ||
        !pubkey(b.sender) ||
        b.sender === b.account
      )
        refuse('invalid or non-owner gateway binding');
    } else refuse('invalid or non-owner gateway binding');
    const binding = b as unknown as Binding;
    const key = pair(binding);
    if (seen.has(key)) refuse('ambiguous gateway binding');
    seen.add(key);
    config.bindings.push(binding);
  }
  for (const name of ['telegram', 'nostr'] as const)
    if (config[name] && !config.bindings.some((b) => b.channel === name))
      refuse('each enabled channel requires an explicit binding');
  return config;
}

export function channelReceipts(ws: Workspace) {
  ws.authorize();
  if (ws.identity !== ws.owner())
    refuse('gateway requires the configured workspace owner');
  const state = join(ws.state, 'gateway');
  if (!stat(state)) return [];
  const receipts = join(folder(state), 'receipts');
  if (!stat(receipts)) return [];
  return readdirSync(folder(receipts))
    .filter((file) => /^[a-f0-9]{64}\.json$/.test(file))
    .map((file) => {
      const row = json(join(receipts, file));
      if (!object(row)) refuse('invalid gateway receipt');
      return {
        ...row,
        status: row.status === 'queued' ? 'uncertain' : row.status,
      };
    });
}

// Caller owns the workspace lease. Serialize the Pi runtime and scheduled jobs.
export async function runGateway(
  store: MemoryStore,
  channels: readonly Channel[],
  clock: Clock,
  modelDefault: () => { provider: string; modelId: string },
  signal: AbortSignal,
  boundary?: (phase: 'pinned' | 'admitted' | 'queued') => void,
) {
  const { ws } = store;
  const initial = gatewayConfig(ws);
  const initialTransport = (name: Channel['name']) =>
    JSON.stringify(initial[name]);
  const controller = new AbortController();
  const stop = AbortSignal.any([signal, controller.signal]);
  const state = folder(join(ws.state, 'gateway'), true);
  const receipts = folder(join(state, 'receipts'), true);
  const pendingPath = join(state, 'pending.json');
  const sessions = folder(join(state, 'chats'), true);
  const audit = new Audit(join(ws.system, 'audit'));
  const lookup = (name: Channel['name'], account: string) =>
    channels.find((ch) => ch.name === name && ch.account === account);
  const bindings = (name: Channel['name']) => {
    const current = gatewayConfig(ws);
    if (JSON.stringify(current[name]) !== initialTransport(name)) return [];
    return current.bindings;
  };
  const allowed = (b: Binding, route: string) =>
    bindings(b.channel).some(
      (current) => routeKey(ws, current) === route && pair(current) === pair(b),
    );
  const authorize = (b: Binding, route: string) => {
    try {
      return allowed(b, route);
    } catch (error) {
      if (error instanceof Refusal) return false;
      throw error;
    }
  };
  async function send(
    ch: Channel,
    route: string,
    b: Binding,
    text: string,
    message?: string,
  ): Promise<Delivery> {
    const check = () => !stop.aborted && authorize(b, route);
    if (!check()) return 'failed';
    try {
      return await ch.send(b.chat, text, check, message, stop);
    } catch {
      return 'uncertain';
    }
  }
  const dueReminders = () =>
    tickReminders(
      new Reminders(ws, clock),
      undefined,
      async (route, title, body) => {
        let binding: Binding | undefined;
        try {
          binding = gatewayConfig(ws).bindings.find(
            (b) => routeKey(ws, b) === route,
          );
        } catch (error) {
          if (!(error instanceof Refusal)) throw error;
        }
        const ch = binding && lookup(binding.channel, binding.account);
        return ch && binding
          ? send(ch, route, binding, `Reminder: ${title}\n${body}`)
          : 'failed';
      },
    );
  async function process(p: Pending) {
    const b = p.binding;
    const ch = lookup(b.channel, b.account);
    const receiptPath = join(receipts, sha(p.event) + '.json');
    let submission: string | undefined;
    const record = (status: Delivery | 'queued') =>
      checkpoint(receiptPath, {
        event: p.event,
        route: p.route,
        status,
        submission,
        at: new Date(clock()).toISOString(),
      });
    const previous = json(receiptPath);
    if (previous !== undefined) {
      if (
        !object(previous) ||
        previous.event !== p.event ||
        previous.route !== p.route ||
        !['queued', 'delivered', 'failed', 'uncertain'].includes(
          String(previous.status),
        )
      )
        refuse('invalid gateway receipt');
      if (previous.status === 'queued') {
        submission =
          typeof previous.submission === 'string'
            ? previous.submission
            : undefined;
        record('uncertain');
        audit.record('channel.uncertain', { request: sha(p.event) });
      }
      checkpoint(pendingPath, null);
      return;
    }
    const sessionPath = join(sessions, p.route + '.json');
    let conversation: ReturnType<typeof liveRef> | undefined;
    async function fail(reason: string) {
      if (conversation !== undefined) {
        const runtime = await openRuntime(store, undefined, clock);
        try {
          await runtime.abortChannelRequest(conversation, p.event);
        } finally {
          await runtime.close();
        }
      }
      audit.record('channel.refused', {
        request: sha(p.event),
        channel: b.channel,
        reason,
      });
      record('failed');
      checkpoint(pendingPath, null);
    }
    let saved: unknown;
    try {
      saved = json(sessionPath);
      if (saved !== undefined) {
        if (typeof saved !== 'string') refuse('invalid gateway conversation');
        conversation = liveRef(ws, saved);
      }
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      await fail('invalid gateway conversation');
      return;
    }
    if (!ch || !authorize(b, p.route)) {
      await fail('binding unavailable on replay');
      return;
    }
    const guard = () => {
      if (!authorize(b, p.route)) refuse('channel binding revoked');
    };
    const text = p.text.trim();
    let turn: Awaited<ReturnType<typeof openRuntime>> | undefined;
    async function reply() {
      if (!text)
        return 'Please send text; this gateway does not download attachments.';
      if (text === '/start' || text === '/help')
        return 'Send a text message to chat. Use /new to start a fresh conversation without deleting previous history.';
      const runtime = await openRuntime(store, undefined, clock);
      let session: string | undefined;
      let key = p.route;
      let model;
      try {
        if (conversation !== undefined && typeof saved === 'string') {
          const conv = await runtime.harness?.conversation(conversation, ctx);
          if (conv) {
            session = saved;
            model = (await conv.agent(ctx)).model;
            if (!model) refuse('gateway conversation is missing its model');
          } else {
            // Repair without falling back to a conversation superseded by /new.
            key = sha('repair:' + p.route + ':' + saved);
          }
        }
      } finally {
        await runtime.close();
      }
      const access = { authorize: guard, destination: p.route };
      const selected =
        text === '/new' ? modelDefault() : (model ?? modelDefault());
      if (!session || text === '/new') {
        const active = await openRuntime(
          store,
          selected,
          clock,
          undefined,
          access,
        );
        try {
          const created = await active.newSession(
            text === '/new' ? sha('reset:' + p.event + ':' + p.route) : key,
          );
          checkpoint(sessionPath, created.ref);
          session = created.ref;
          conversation = liveRef(ws, session);
        } finally {
          await active.close();
        }
      }
      if (text === '/new') return 'Started a new conversation.';
      if (conversation === undefined) refuse('invalid gateway conversation');
      turn = await openRuntime(store, selected, clock, undefined, access);
      const result = await turn.turn(
        { request: p.event, prompt: text },
        (ref) => {
          submission = ref;
          boundary?.('admitted');
        },
        conversation,
        true,
      );
      return (
        result.answer
          ?.flatMap((m) =>
            m.role === 'assistant'
              ? m.content.flatMap((part) =>
                  part.type === 'text' ? [part.text] : [],
                )
              : [],
          )
          .join('\n')
          .trim() ||
        'I couldn’t produce a reply. Check the local session history before retrying.'
      );
    }
    try {
      let answer: string;
      try {
        answer = await reply();
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        await turn?.close();
        turn = undefined;
        await fail(error.message);
        warn(
          'Gateway turn refused; inspect the local audit and gateway receipts',
        );
        return;
      }
      record('queued');
      boundary?.('queued');
      const status = await send(
        ch,
        p.route,
        b,
        answer
          .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu, '')
          .slice(0, 12000),
        p.message,
      );
      record(status);
      audit.record('channel.' + status, {
        request: sha(p.event),
        channel: b.channel,
      });
      checkpoint(pendingPath, null);
      if (status === 'delivered')
        await turn?.afterReply(async () => {
          if (stop.aborted) return false;
          const reminders = await dueReminders();
          return (
            !stop.aborted &&
            (!reminders.next_wake_at ||
              Date.parse(reminders.next_wake_at) - clock() > extractionTimeout)
          );
        });
    } finally {
      await turn?.close();
    }
  }
  const replay = json(pendingPath, maxPendingBytes);
  if (replay !== null && replay !== undefined) {
    if (
      !object(replay) ||
      !object(replay.binding) ||
      typeof replay.event !== 'string' ||
      typeof replay.text !== 'string' ||
      typeof replay.message !== 'string' ||
      typeof replay.chat !== 'string' ||
      typeof replay.sender !== 'string' ||
      typeof replay.route !== 'string' ||
      !digest.test(replay.route)
    )
      refuse('invalid gateway inbox');
    const p = replay as unknown as Pending;
    if (
      p.route !== routeKey(ws, p.binding) ||
      p.event !==
        requestKey(
          { name: p.binding.channel, account: p.binding.account },
          p,
        ) ||
      p.chat !== p.binding.chat ||
      p.sender !== p.binding.sender
    )
      refuse('invalid gateway inbox binding');
    await process(p);
  }
  let serial: Promise<void> = Promise.resolve();
  let fault: unknown;
  const schedule = (job: () => Promise<void>) => {
    const result = serial.then(async () => {
      if (!stop.aborted) await job();
    });
    serial = result.catch((error) => {
      fault ??= error;
      controller.abort();
    });
    return result;
  };
  let timer: AbortController | undefined;
  const serve = (ch: Channel) => {
    const offset = join(state, sha(`${ch.name}:${ch.account}`) + '.cursor');
    return ch.listen(
      {
        cursor() {
          const value = json(offset);
          if (value === undefined) return;
          if (
            typeof value !== 'number' ||
            !Number.isSafeInteger(value) ||
            value < 0
          )
            refuse('invalid gateway cursor');
          return value;
        },
        advance: (next) => checkpoint(offset, next),
        warn,
        accept: (event) =>
          schedule(async () => {
            const ids = ch.name === 'telegram' ? numericId : pubkey;
            if (
              ![event.sender, event.chat, event.message].every(ids) ||
              typeof event.text !== 'string' ||
              event.text.length > maxInboundText
            ) {
              audit.record('channel.refused', {
                channel: ch.name,
                reason: 'invalid event',
              });
              return;
            }
            const id = requestKey(ch, event);
            let binding: Binding | undefined;
            try {
              binding = bindings(ch.name).find(
                (b) =>
                  b.account === ch.account &&
                  b.sender === event.sender &&
                  b.chat === event.chat &&
                  b.channel === ch.name,
              );
            } catch (error) {
              if (!(error instanceof Refusal)) throw error;
            }
            if (!binding) {
              audit.record('channel.refused', {
                channel: ch.name,
                request: sha(id),
                reason: 'unbound sender or chat',
              });
              return;
            }
            if (stat(join(receipts, sha(id) + '.json'))) return;
            const pending = {
              event: id,
              route: routeKey(ws, binding),
              binding,
              sender: event.sender,
              chat: event.chat,
              message: event.message,
              text: event.text,
            };
            checkpoint(pendingPath, pending);
            boundary?.('pinned');
            await process(pending);
            timer?.abort();
          }),
      },
      stop,
    );
  };
  const scheduler = async () => {
    while (!stop.aborted) {
      let delay = 30_000;
      await schedule(async () => {
        const reminders = await dueReminders();
        if (reminders.next_wake_at)
          delay = Math.min(
            delay,
            Math.max(100, Date.parse(reminders.next_wake_at) - clock()),
          );
        try {
          await tickBackground(store, clock, modelDefault);
        } catch (error) {
          // Only a known optional model failure is recoverable here.
          if (!(error instanceof BackgroundUnavailable)) throw error;
          audit.record('background.failed', { identity: ws.identity });
          warn('Background work failed; chat and reminders remain available.');
        }
      });
      timer = new AbortController();
      await sleep(delay, undefined, {
        signal: AbortSignal.any([stop, timer.signal]),
      }).catch(() => {});
      timer = undefined;
    }
  };
  const jobs = [scheduler(), ...channels.map(serve)].map((job) =>
    job.catch((error) => {
      fault ??= error;
      controller.abort();
    }),
  );
  await Promise.allSettled(jobs);
  await serial;
  if (fault) throw fault;
}
