import {
  fstatSync,
  openSync,
  closeSync,
  constants,
  readSync,
  realpathSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, dirname, join, relative, resolve, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  finalizeEvent,
  generateSecretKey,
  getEventHash,
  getPublicKey,
  verifyEvent,
  type Event,
} from 'nostr-tools';
import { AbstractSimplePool } from 'nostr-tools/abstract-pool';
import { unwrapEvent, wrapEvent } from 'nostr-tools/nip17';
import { decode } from 'nostr-tools/nip19';
import { encrypt, getConversationKey } from 'nostr-tools/nip44';
import { createRumor, createSeal } from 'nostr-tools/nip59';
import {
  folder,
  object,
  publish,
  refuse,
  Refusal,
  stat,
  type Workspace,
} from './workspace.js';
import type { Channel, ChannelIO, TransportStatus } from './channel.js';

export const gatewayCommands = [
  { command: 'start', description: 'Get started with HermitCrab' },
  { command: 'help', description: 'Show available chat commands' },
  { command: 'memory', description: 'Review saved facts and their sources' },
  {
    command: 'review',
    description:
      'Review pending suggestions: /review [N], decide /review N 1|2|3',
  },
  { command: 'forget', description: 'Choose a saved fact to forget by phrase' },
  {
    command: 'new',
    description: 'Start a fresh conversation and keep your history',
  },
  { command: 'model', description: 'List or switch approved chat models' },
];
export type TelegramConfig = { botId: string; replyToMessage?: boolean };
export type NostrConfig = { pubkey: string; relays: string[] };
export type InboundFile = {
  id: string;
  mime: 'image/png' | 'image/jpeg' | 'text/plain' | 'text/markdown';
  size?: number;
};
// Text documents are decoded strictly as UTF-8 and bounded; pictures are decoded
// as PNG/JPEG. Telegram labels a .md upload text/markdown, and Markdown is the
// workspace's native format, so both text types are accepted the same way.
const textMimes = new Set(['text/plain', 'text/markdown']);
export const isTextDocument = (mime: string) => textMimes.has(mime);
export const inboundFileLimit = (file: InboundFile) =>
  isTextDocument(file.mime) ? 32 * 1024 : 5 * 1024 * 1024;
export function inboundFile(value: unknown): value is InboundFile {
  return (
    object(value) &&
    typeof value.id === 'string' &&
    /^[A-Za-z0-9_-]{1,512}$/u.test(value.id) &&
    [...textMimes, 'image/png', 'image/jpeg'].includes(String(value.mime)) &&
    (value.size === undefined ||
      (Number.isSafeInteger(value.size) && (value.size as number) > 0))
  );
}
export const numericId = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[1-9][0-9]{0,15}$/.test(value) &&
  Number.isSafeInteger(Number(value));
export const pubkey = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export function relayURL(value: unknown) {
  if (typeof value !== 'string' || value.length > 512)
    refuse('invalid Nostr relay');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return refuse('invalid Nostr relay');
  }
  if (
    url.protocol !== 'wss:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    refuse(
      'Nostr relay must be a wss URL without credentials, query or fragment',
    );
  return url.href;
}

export async function telegram(
  config: TelegramConfig,
  token: string | undefined,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
  verifyAtStartup = true,
): Promise<Channel> {
  if (
    !token ||
    !/^[0-9]{1,16}:[A-Za-z0-9_-]{30,100}$/.test(token) ||
    token.split(':')[0] !== config.botId
  )
    refuse('set HERMITCRAB_TELEGRAM_TOKEN for the configured bot');
  async function call(
    method: string,
    payload: Record<string, unknown> | FormData,
    timeout = 35_000,
    stop = signal,
    authorize = () => true,
    report?: (
      reason: 'aborted' | 'timeout' | 'transport',
      httpStatus?: number,
    ) => void,
  ) {
    const deadline = AbortSignal.timeout(timeout);
    try {
      if (signal.aborted || stop.aborted || !authorize()) return;
      const res = await fetcher(
        `https://api.telegram.org/bot${token}/${method}`,
        {
          method: 'POST',
          ...(payload instanceof FormData
            ? {}
            : { headers: { 'content-type': 'application/json' } }),
          redirect: 'error',
          body: payload instanceof FormData ? payload : JSON.stringify(payload),
          signal: AbortSignal.any([signal, stop, deadline]),
        },
      );
      if (!res.ok || !res.body) {
        report?.('transport', res.status);
        return;
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of res.body) {
        size += chunk.byteLength;
        if (size > 4 * 1024 * 1024) return;
        chunks.push(chunk);
      }
      const value: unknown = JSON.parse(Buffer.concat(chunks).toString());
      if (object(value) && value.ok === true) return value.result;
    } catch {
      report?.(
        signal.aborted || stop.aborted
          ? 'aborted'
          : deadline.aborted
            ? 'timeout'
            : 'transport',
      );
      // Never expose a fetch error, response body or token-bearing URL.
    }
  }
  let verified = false;
  let unavailable =
    'Telegram unavailable: verifying bot identity; retrying automatically.';
  let unavailableState: TransportStatus['state'] = 'unavailable';
  let authDisabled = false;
  const authenticate = async () => {
    const bot = await call('getMe', {});
    verified =
      object(bot) && String(bot.id) === config.botId && bot.is_bot === true;
    if (verified) {
      unavailable = '';
      authDisabled = false;
    } else if (object(bot)) {
      unavailableState = 'disabled';
      authDisabled = true;
      unavailable =
        'Telegram disabled: bot identity mismatch; check credentials and restart the gateway.';
    } else {
      unavailableState = 'unavailable';
      authDisabled = false;
      unavailable =
        'Telegram unavailable: bot authentication could not reach the service; retrying automatically.';
    }
    return verified;
  };
  if (verifyAtStartup && !(await authenticate()) && authDisabled)
    refuse('Telegram bot authentication failed');
  return {
    name: 'telegram',
    account: config.botId,
    status: () =>
      unavailable
        ? {
            channel: 'telegram',
            state: unavailableState,
            detail: unavailable,
          }
        : { channel: 'telegram', state: 'connected' },
    async listen(io, stop) {
      let offset = io.cursor();
      let registered = false;
      while (!stop.aborted) {
        if (!verified && !(await authenticate())) {
          io.warn(unavailable);
          await sleep(3000, undefined, { signal: stop }).catch(() => {});
          continue;
        }
        if (!registered) {
          registered = true;
          void call(
            'setMyCommands',
            { commands: gatewayCommands },
            5_000,
            stop,
          ).then((ok) => {
            if (ok !== true && !stop.aborted)
              io.warn(
                'Telegram command menu could not be updated. /help still lists the commands.',
                'telegram_commands_failed',
              );
          });
        }
        const rows = await call(
          'getUpdates',
          {
            offset,
            timeout: 25,
            limit: 100,
            allowed_updates: ['message'],
          },
          35_000,
          stop,
        );
        if (!Array.isArray(rows)) {
          unavailableState = 'unavailable';
          unavailable =
            'Telegram polling unavailable (check network and competing webhook/poller); retrying automatically.';
          if (!stop.aborted) io.warn(unavailable, 'telegram_poll_failed');
          await sleep(3000, undefined, { signal: stop }).catch(() => {});
          continue;
        }
        unavailable = '';
        const updates = rows
          .filter(
            (row) =>
              object(row) &&
              Number.isSafeInteger(row.update_id) &&
              (row.update_id as number) >= 0 &&
              (row.update_id as number) < Number.MAX_SAFE_INTEGER,
          )
          .sort((a, b) => a.update_id - b.update_id);
        for (const row of updates) {
          if (stop.aborted) break;
          if (row.update_id < (offset ?? 0)) continue;
          const msg = row.message;
          if (
            object(msg) &&
            object(msg.from) &&
            object(msg.chat) &&
            msg.chat.type === 'private' &&
            msg.from.is_bot === false
          ) {
            const sender = String(msg.from.id);
            const chat = String(msg.chat.id);
            const message = String(msg.message_id);
            if (
              numericId(sender) &&
              numericId(chat) &&
              sender === chat &&
              numericId(message)
            ) {
              const isCaption = typeof msg.text !== 'string';
              const original = isCaption ? msg.caption : msg.text;
              const entities = isCaption ? msg.caption_entities : msg.entities;
              const quoted =
                Object.hasOwn(msg, 'forward_origin') ||
                Object.hasOwn(msg, 'forward_date') ||
                Object.hasOwn(msg, 'external_reply') ||
                Object.hasOwn(msg, 'quote') ||
                (Array.isArray(entities) &&
                  entities.some(
                    (entity) =>
                      object(entity) &&
                      ['blockquote', 'expandable_blockquote'].includes(
                        String(entity.type),
                      ),
                  ));
              const quoteText =
                object(msg.quote) && typeof msg.quote.text === 'string'
                  ? msg.quote.text
                  : undefined;
              const text = [
                typeof original === 'string' ? original : '',
                quoteText && 'Quoted reply:\n' + quoteText,
              ]
                .filter(Boolean)
                .join('\n\n');
              const attachment = [
                'photo',
                'voice',
                'audio',
                'video',
                'video_note',
                'document',
                'sticker',
                'animation',
                'contact',
                'location',
                'venue',
                'poll',
              ].filter((key) => Object.hasOwn(msg, key));
              const candidate = (() => {
                if (attachment.length !== 1 || msg.media_group_id)
                  return undefined;
                return Array.isArray(msg.photo)
                  ? msg.photo.at(-1)
                  : msg.document;
              })();
              const file = object(candidate)
                ? {
                    id: candidate.file_id,
                    mime: Array.isArray(msg.photo)
                      ? 'image/jpeg'
                      : candidate.mime_type,
                    ...(candidate.file_size === undefined
                      ? {}
                      : { size: candidate.file_size }),
                  }
                : undefined;
              try {
                await io.accept({
                  sender,
                  chat,
                  message,
                  text,
                  ...(quoted ? { quoted: true } : {}),
                  ...(attachment.length ? { attachment: true } : {}),
                  ...(inboundFile(file) ? { file } : {}),
                });
              } catch {
                if (!stop.aborted)
                  io.warn(
                    'Telegram update could not be handled; skipping it.',
                    'telegram_update_failed',
                  );
              }
            }
          }
          if (stop.aborted) break;
          const next = row.update_id + 1;
          io.advance(next);
          offset = next;
        }
      }
    },
    async download(file, authorize, stop) {
      const check = () => {
        if (!verified || signal.aborted || stop.aborted || !authorize())
          refuse('File download is no longer authorized.');
      };
      check();
      if (!inboundFile(file)) refuse('Unsupported file.');
      const limit = inboundFileLimit(file);
      const tooLarge = () =>
        refuse(
          isTextDocument(file.mime)
            ? 'Text documents must be at most 32 KiB.'
            : 'Pictures must be at most 5 MiB.',
        );
      if (file.size !== undefined && file.size > limit) tooLarge();
      const info = await call(
        'getFile',
        { file_id: file.id },
        12_000,
        stop,
        () => {
          check();
          return true;
        },
      );
      check();
      const unavailable =
        'The Telegram file could not be downloaded. Please send it again.';
      if (
        !object(info) ||
        info.file_id !== file.id ||
        typeof info.file_path !== 'string' ||
        info.file_path.length > 512 ||
        !info.file_path
          .split('/')
          .every((part) => /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/u.test(part))
      )
        refuse(unavailable);
      const pathname = `/file/bot${token}/${info.file_path}`;
      const url = new URL(pathname, 'https://api.telegram.org');
      if (url.pathname !== pathname) refuse(unavailable);
      if (typeof info.file_size === 'number' && info.file_size > limit)
        tooLarge();
      check();
      let response: Response;
      try {
        response = await fetcher(url.href, {
          redirect: 'error',
          signal: AbortSignal.any([signal, stop, AbortSignal.timeout(12_000)]),
        });
      } catch (error) {
        if (error instanceof Refusal) throw error;
        refuse(unavailable);
      }
      check();
      if (!response.ok || !response.body) refuse(unavailable);
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for await (const chunk of response.body) {
          check();
          size += chunk.byteLength;
          if (size > limit) tooLarge();
          chunks.push(chunk);
        }
      } catch (error) {
        if (error instanceof Refusal) throw error;
        // No token-bearing transport errors leave this adapter.
        refuse(unavailable);
      }
      check();
      if (!size || (file.size !== undefined && file.size !== size))
        refuse('The file is empty or incomplete. Please send it again.');
      return Buffer.concat(chunks);
    },
    async typing(chat, authorize, stop) {
      while (verified && !signal.aborted && !stop.aborted && authorize()) {
        await call(
          'sendChatAction',
          { chat_id: chat, action: 'typing' },
          4000,
          stop,
        );
        await sleep(4000, undefined, { signal: stop }).catch(() => {});
      }
    },
    async sendFile(chat, file, authorize, message, stop = signal, report) {
      if (
        !verified ||
        !numericId(chat) ||
        signal.aborted ||
        stop.aborted ||
        !authorize() ||
        !file.name.endsWith('.md') ||
        /[\x00-\x1f\x7f/\\]/u.test(file.name) ||
        !file.content ||
        file.content.includes('\0') ||
        Buffer.byteLength(file.content) > 256 * 1024
      )
        return 'failed';
      const body = new FormData();
      body.set('chat_id', chat);
      body.set(
        'document',
        new Blob([file.content], { type: 'text/markdown' }),
        file.name,
      );
      if (config.replyToMessage && message)
        body.set(
          'reply_parameters',
          JSON.stringify({
            message_id: Number(message),
            allow_sending_without_reply: true,
          }),
        );
      const result = await call(
        'sendDocument',
        body,
        12_000,
        stop,
        authorize,
        report,
      );
      return object(result) &&
        object(result.chat) &&
        String(result.chat.id) === chat &&
        numericId(String(result.message_id))
        ? 'delivered'
        : 'uncertain';
    },
    async send(chat, text, authorize, message, stop = signal, report) {
      if (!verified) return 'failed';
      let start = 0;
      let sent = false;
      while (start < text.length) {
        let end = Math.min(start + 4000, text.length);
        if (end < text.length && /[\uDC00-\uDFFF]/u.test(text[end])) end--;
        if (signal.aborted || stop.aborted || !authorize())
          return sent ? 'uncertain' : 'failed';
        let throttled = false;
        const result = await call(
          'sendMessage',
          {
            chat_id: chat,
            text: text.slice(start, end),
            ...(config.replyToMessage && message
              ? {
                  reply_parameters: {
                    message_id: Number(message),
                    allow_sending_without_reply: true,
                  },
                }
              : {}),
          },
          12_000,
          stop,
          authorize,
          (reason, status) => {
            throttled = status === 429;
            report?.(reason, status);
          },
        );
        if (
          !object(result) ||
          !object(result.chat) ||
          String(result.chat.id) !== chat ||
          !numericId(String(result.message_id))
        )
          return throttled && !sent ? 'failed' : 'uncertain';
        sent = true;
        start = end;
      }
      return sent ? 'delivered' : 'failed';
    },
  };
}

const keyGuidance =
  'Nostr key unavailable; run setup --nostr or set HERMITCRAB_NOSTR_KEY_FILE to an absolute private key file';

function keyPathOutside(root: string, path: string | undefined) {
  if (!path || !isAbsolute(path) || resolve(path) !== path) refuse(keyGuidance);
  const rel = relative(root, path);
  if (rel !== '..' && !rel.startsWith('..' + sep))
    refuse('Nostr key must be outside the workspace');
  return path;
}

export function nostrKeyPath(ws: Workspace) {
  const configured = process.env.HERMITCRAB_NOSTR_KEY_FILE;
  if (configured !== undefined) return configured;
  try {
    return join(
      realpathSync(homedir()),
      '.hermitcrab-nostr',
      ws.binding.workspace + '.key',
    );
  } catch {
    refuse(keyGuidance);
  }
}

export function provisionNostrKey(ws: Workspace, expected?: string) {
  const path = keyPathOutside(ws.root, nostrKeyPath(ws));
  if (!expected && process.env.HERMITCRAB_NOSTR_KEY_FILE === undefined) {
    const dir = folder(dirname(path), true);
    const info = stat(dir)!;
    if (info.uid !== process.getuid?.() || (info.mode & 0o777) !== 0o700)
      refuse('Nostr key directory must be owner-only (0700)');
    if (!stat(path)) {
      const key = generateSecretKey();
      try {
        publish(path, Buffer.from(key).toString('hex') + '\n', true);
      } finally {
        key.fill(0);
      }
    }
  }
  const key = nostrKey(ws.root, path);
  try {
    const account = getPublicKey(key);
    if (expected && account !== expected)
      refuse('Nostr key does not match the configured account');
    return account;
  } finally {
    key.fill(0);
  }
}

export function nostrKey(root: string, input: string | undefined) {
  const path = keyPathOutside(root, input);
  let fd;
  try {
    if (realpathSync(dirname(path)) !== dirname(path)) refuse(keyGuidance);
    fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch {
    return refuse(keyGuidance);
  }
  try {
    const file = fstatSync(fd);
    if (
      !file.isFile() ||
      file.nlink !== 1 ||
      (file.mode & 0o777) !== 0o600 ||
      file.uid !== process.getuid?.() ||
      file.size > 100
    )
      refuse('Nostr key must be an owner-only 0600 file');
    const raw = Buffer.alloc(101);
    const size = readSync(fd, raw);
    const text = raw.subarray(0, size).toString().trim();
    raw.fill(0);
    if (/^[a-f0-9]{64}$/.test(text))
      return new Uint8Array(Buffer.from(text, 'hex'));
    if (text.startsWith('nsec1')) {
      try {
        const decoded = decode(text as `nsec1${string}`);
        if (decoded.type === 'nsec') return decoded.data;
      } catch {
        refuse('invalid Nostr secret key');
      }
    }
    refuse('invalid Nostr secret key');
  } finally {
    closeSync(fd);
  }
}

const day = 86400;
const secondsNow = () => Math.floor(Date.now() / 1000);

class RelayWebSocket extends WebSocket {
  private closing = false;

  override close(code?: number, reason?: string) {
    // Node 22 can synchronously re-emit error when nostr-tools closes a failed connection.
    if (this.closing) return;
    this.closing = true;
    try {
      super.close(code, reason);
    } finally {
      this.closing = false;
    }
  }
}
export function nostr(
  config: NostrConfig,
  key: Uint8Array,
  pool = new AbstractSimplePool({
    verifyEvent,
    websocketImplementation: RelayWebSocket,
    maxWaitForConnection: 3000,
    enableReconnect: false,
  }),
): Channel {
  const account = getPublicKey(key);
  if (account !== config.pubkey)
    refuse('Nostr key does not match the configured account');
  const relays = config.relays;
  const accepted = new Set(relays);
  const list = (tags: string[][]) =>
    tags.flatMap(([kind, value]) => {
      if (kind !== 'relay') return [];
      try {
        const url = relayURL(value);
        return accepted.has(url) ? [url] : [];
      } catch {
        return [];
      }
    });
  const publish = async (
    urls: string[],
    event: Event,
    signal?: AbortSignal,
  ) => {
    // Drain all publishes before releasing the workspace lease.
    const results = await Promise.allSettled(
      pool.publish(urls, event, { maxWait: 5000, abort: signal }),
    );
    return results.some((result) => result.status === 'fulfilled');
  };
  const query = (filter: Parameters<AbstractSimplePool['querySync']>[1]) =>
    pool.querySync(relays, filter, { maxWait: 4000 });
  const discover = async (chat: string) => {
    const discovery = (
      await query({ kinds: [10050], authors: [chat], limit: 1 }).catch(() => [])
    )
      .filter(
        (event) =>
          event.kind === 10050 && event.pubkey === chat && verifyEvent(event),
      )
      .sort(
        (a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id),
      )[0];
    return discovery ? [...new Set(list(discovery.tags))] : [];
  };
  // There is one interactive gateway turn at a time. Share its discovery only
  // with the matching reply, and expire it promptly if a reply is not sent.
  let activity:
    | { chat: string; message: string; preferred?: string[]; expiresAt: number }
    | undefined;
  async function catchUp(
    io: ChannelIO,
    relay: string,
    start: number,
    stop: AbortSignal,
    admit: (rumor: ReturnType<typeof unwrapEvent>) => Promise<void>,
    checked: Set<string>,
  ) {
    const now = secondsNow();
    const floor = Math.max(now - 7 * day, start);
    const limit = 500;
    async function* pages(
      relay: string,
      since: number,
      until: number,
    ): AsyncGenerator<Event> {
      if (stop.aborted || since > until) return;
      const filter = { kinds: [1059], '#p': [account], since, until };
      const batch = await pool.querySync(
        [relay],
        { ...filter, limit },
        { maxWait: 4000 },
      );
      if (stop.aborted) return;
      if (batch.length < limit) {
        yield* batch;
      } else if (since < until) {
        // NIP-01 time bounds are inclusive; partition without skipping ties.
        const mid = Math.floor((since + until) / 2);
        yield* pages(relay, since, mid);
        yield* pages(relay, mid + 1, until);
      } else {
        // NIP-01 has no event-ID continuation within one second.
        const sameSecond = await pool.querySync([relay], filter, {
          maxWait: 4000,
        });
        if (stop.aborted) return;
        const hits = new Map(
          [...batch, ...sameSecond].map((wrap) => [wrap.id, wrap]),
        );
        if (sameSecond.length >= limit)
          io.warn('Nostr relay may have truncated catch-up within one second');
        yield* hits.values();
      }
    }
    const messages: ReturnType<typeof unwrapEvent>[] = [];
    // Relays filter the deliberately backdated envelope, not the rumor.
    for await (const wrap of pages(
      relay,
      Math.max(0, floor - 2 * day),
      now + 300,
    )) {
      if (stop.aborted) return;
      const rumor = readWrap(wrap, start, checked);
      if (rumor) messages.push(rumor);
    }
    for (const rumor of messages.sort(
      (a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id),
    )) {
      if (stop.aborted) return;
      await admit(rumor);
    }
  }

  function readWrap(wrap: Event, start: number, checked: Set<string>) {
    if (
      !object(wrap) ||
      typeof wrap.id !== 'string' ||
      typeof wrap.kind !== 'number' ||
      typeof wrap.pubkey !== 'string' ||
      typeof wrap.sig !== 'string' ||
      typeof wrap.created_at !== 'number' ||
      !Array.isArray(wrap.tags) ||
      typeof wrap.content !== 'string' ||
      checked.has(wrap.id) ||
      wrap.kind !== 1059 ||
      !wrap.tags.some(
        (tag) => Array.isArray(tag) && tag[0] === 'p' && tag[1] === account,
      ) ||
      wrap.content.length > 90_000 ||
      !verifyEvent(wrap)
    )
      return;
    try {
      const rumor = unwrapEvent(wrap, key);
      const now = secondsNow();
      const recipients = rumor.tags
        .filter(([kind]) => kind === 'p')
        .map(([, val]) => val);
      if (
        rumor.kind !== 14 ||
        !pubkey(rumor.pubkey) ||
        rumor.pubkey === account ||
        !recipients.includes(account) ||
        recipients.some((val) => val !== account && val !== rumor.pubkey) ||
        !Number.isSafeInteger(rumor.created_at) ||
        rumor.created_at < Math.max(start, now - 7 * day) ||
        rumor.created_at > now + 300 ||
        typeof rumor.content !== 'string' ||
        rumor.id !== getEventHash(rumor)
      )
        return;
      checked.add(wrap.id);
      if (checked.size > 8192) {
        const oldest = checked.values().next();
        if (!oldest.done) checked.delete(oldest.value);
      }
      return rumor;
    } catch {
      // Invalid encrypted payload. Nothing reaches admission.
    }
  }
  return {
    name: 'nostr',
    account,
    async listen(io, stop) {
      const start = io.cursor() ?? secondsNow();
      io.advance(start);
      const seen = new Set<string>();
      const checked = new Set<string>();
      const controller = new AbortController();
      const signal = AbortSignal.any([stop, controller.signal]);
      async function admit(rumor: ReturnType<typeof unwrapEvent>) {
        if (signal.aborted || seen.has(rumor.id)) return;
        seen.add(rumor.id);
        if (seen.size > 8192) {
          const oldest = seen.values().next();
          if (!oldest.done) seen.delete(oldest.value);
        }
        await io.accept({
          sender: rumor.pubkey,
          chat: rumor.pubkey,
          message: rumor.id,
          text: rumor.content,
        });
      }

      // Advertise the configured inbox for interoperable NIP-17 clients.
      let announcing: Promise<void> | undefined;
      let announced = false;
      async function announce() {
        const existing = (
          await query({ kinds: [10050], authors: [account], limit: 1 })
        )
          .filter(
            (event) =>
              event.kind === 10050 &&
              event.pubkey === account &&
              verifyEvent(event),
          )
          .sort(
            (a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id),
          )[0];
        if (signal.aborted) return;
        const existingRelays = existing?.tags.filter(
          ([name]) => name === 'relay',
        );
        announced =
          existingRelays?.length === relays.length &&
          new Set(list(existingRelays)).size === relays.length;
        if (!announced) {
          announced = await publish(
            relays,
            finalizeEvent(
              {
                kind: 10050,
                content: '',
                tags: relays.map((relay) => ['relay', relay]),
                created_at: secondsNow(),
              },
              key,
            ),
            signal,
          );
          if (!announced && !signal.aborted)
            io.warn('Nostr inbox announcement not acknowledged');
        }
      }

      async function listenRelay(url: string) {
        let backoff = 1000;
        while (!signal.aborted) {
          let relay;
          try {
            relay = await pool.ensureRelay(url, {
              connectionTimeout: 4000,
              abort: AbortSignal.any([signal]),
            });
          } catch {
            if (!signal.aborted)
              io.warn('Nostr relay unavailable; reconnecting');
            await sleep(backoff, undefined, { signal }).catch(() => {});
            backoff = Math.min(backoff * 2, 30_000);
            continue;
          }
          if (signal.aborted) return;
          const queue: Event[] = [];
          let closed = false;
          let overflow = false;
          let ready = false;
          let wake: (() => void) | undefined;
          const notify = () => wake?.();
          const wait = () =>
            new Promise<void>((resolve) => {
              wake = resolve;
            });
          // Attach live delivery before fetching history, so there is no gap.
          const sub = relay.subscribe(
            [{ kinds: [1059], '#p': [account], limit: 0 }],
            {
              eoseTimeout: 4000,
              alreadyHaveEvent: (id) => checked.has(id),
              onevent(wrap) {
                try {
                  if (
                    !object(wrap) ||
                    typeof wrap.content !== 'string' ||
                    !Array.isArray(wrap.tags) ||
                    overflow ||
                    signal.aborted ||
                    wrap.content.length > 90_000
                  )
                    return;
                  if (queue.length >= 256) overflow = true;
                  else queue.push(wrap);
                  notify();
                } catch {
                  // Ignore malformed relay payloads without aborting the channel.
                }
              },
              oneose() {
                ready = true;
                notify();
              },
              onclose() {
                closed = true;
                notify();
              },
            },
          );
          signal.addEventListener('abort', notify, { once: true });
          try {
            while (!ready && !closed && !overflow && !signal.aborted)
              await wait();
            if (!closed && !signal.aborted) {
              if (!announced) {
                announcing ??= announce().finally(() => {
                  announcing = undefined;
                });
                await announcing;
              }
              await catchUp(io, url, start, signal, admit, checked);
              backoff = 1000;
            }
            while (!signal.aborted) {
              const wrap = queue.shift();
              if (wrap) {
                const rumor = readWrap(wrap, start, checked);
                if (rumor) await admit(rumor);
              } else if (closed || overflow) break;
              else await wait();
            }
          } finally {
            signal.removeEventListener('abort', notify);
            if (!closed) sub.close();
          }
          if (!signal.aborted)
            io.warn(
              overflow
                ? 'Nostr inbox busy; reconnecting and catching up'
                : 'Nostr relay disconnected; reconnecting',
            );
          await sleep(backoff, undefined, { signal }).catch(() => {});
          backoff = Math.min(backoff * 2, 30_000);
        }
      }
      let fault: unknown;
      await Promise.all(
        relays.map((relay) =>
          listenRelay(relay).catch((error) => {
            fault ??= error;
            controller.abort();
          }),
        ),
      );
      if (fault) throw fault;
    },
    async typing(chat, authorize, stop, message) {
      if (stop.aborted || !pubkey(chat) || !authorize()) return;
      const ticket = {
        chat,
        message: message ?? '',
        preferred: undefined as string[] | undefined,
        expiresAt: Number.POSITIVE_INFINITY,
      };
      if (message) activity = ticket;
      const discovery = discover(chat).then(
        (preferred) => (ticket.preferred = preferred),
      );
      let aborted!: () => void;
      const stopped = new Promise<string[]>((resolve) => {
        aborted = () => resolve([]);
        stop.addEventListener('abort', aborted, { once: true });
      });
      try {
        const preferred = await Promise.race([discovery, stopped]);
        while (!stop.aborted && authorize()) {
          const now = secondsNow();
          const rumor = createRumor(
            {
              kind: 14,
              content: 'Working...',
              created_at: now,
              tags: [
                ['p', chat],
                ['expiration', String(now + 10)],
              ],
            },
            key,
          );
          const seal = createSeal(rumor, key, chat);
          const ephemeral = generateSecretKey();
          let wrap: Event;
          try {
            // nostr-tools' createWrap only supports 1059. NIP-59 section 4
            // uses the same NIP-44 envelope with the ephemeral kind 21059.
            wrap = finalizeEvent(
              {
                kind: 21059,
                content: encrypt(
                  JSON.stringify(seal),
                  getConversationKey(ephemeral, chat),
                ),
                // Relays can reject old ephemeral wraps. Keep this live envelope fresh.
                created_at: now - 1,
                tags: [['p', chat]],
              },
              ephemeral,
            );
          } finally {
            ephemeral.fill(0);
          }
          await publish(preferred.length ? preferred : relays, wrap, stop);
          await sleep(4000, undefined, { signal: stop }).catch(() => {});
        }
      } finally {
        stop.removeEventListener('abort', aborted);
        ticket.expiresAt = performance.now() + 1000;
      }
    },
    async send(chat, text, authorize, message, stop) {
      if (stop?.aborted || !pubkey(chat) || !authorize()) return 'failed';
      const shared =
        activity?.chat === chat &&
        activity.message === message &&
        activity.expiresAt >= performance.now()
          ? activity
          : undefined;
      if (shared) activity = undefined;
      // The configured relays already contain every acceptable preferred relay.
      // A reply can publish there immediately when discovery is still pending.
      const preferred = shared
        ? (shared.preferred ?? [])
        : await discover(chat);
      if (stop?.aborted || !authorize()) return 'failed';
      const wrap = wrapEvent(
        key,
        { publicKey: chat, relayUrl: preferred[0] },
        text,
        undefined,
        message ? { eventId: message } : undefined,
      );
      return (await publish(preferred.length ? preferred : relays, wrap, stop))
        ? 'delivered'
        : 'uncertain';
    },
    close() {
      pool.destroy();
      key.fill(0);
    },
  };
}
