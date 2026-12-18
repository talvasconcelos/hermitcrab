import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import {
  Container,
  Editor,
  Loader,
  Markdown,
  ProcessTerminal,
  ScrollView,
  Text,
  TuiAltScreen,
  VStack,
  matchesKey,
} from '@earendil-works/pi-tui';
import {
  AssistantMessageComponent,
  UserMessageComponent,
  getMarkdownTheme,
  getSelectListTheme,
  initTheme,
} from '@earendil-works/pi-coding-agent';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import type { LocalConversationStatus, TransportStatus } from './channel.js';
import {
  LocalRequestError,
  type LocalConnection,
  type LocalOptions,
} from './local-client.js';
import { refuse } from './workspace.js';

const help = [
  'Commands: /new [MODEL], /model MODEL, /resume, /name NAME [| STYLE],',
  '/profile show [TARGET] | correct TARGET ID REVISION BULLET | reject|forget|restore TARGET ID REVISION,',
  '/review [N] to check pending memories, /review N 1|2|3 to replace, keep both or dismiss, /confirm TOKEN to approve a pending proposal, /cancel to stop, /status, /exit. Enter sends. Alt+Enter, Ctrl+J or a trailing backslash before Enter adds a line.',
].join(' ');
const clean = (text: string) =>
  text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu, '');

async function stdinText() {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin)
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  return Buffer.concat(chunks).toString('utf8');
}

export function reminderLine(event: Record<string, unknown>) {
  return `Reminder: ${String(event.title ?? '')}\n${String(event.body ?? '')}`;
}

export const pipedProgressDelayMs = 2_000;

// Piped mode keeps stdout machine-readable: only the final reply goes to
// stdout, while reminders and slow-turn progress go to stderr.
export async function pipedTurn(
  conn: LocalConnection,
  text: string,
  options: LocalOptions = {},
  writeLine: (line: string) => void = (line) => console.log(line),
  writeError: (line: string) => void = (line) => console.error(line),
) {
  conn.onReminder((event) => writeError(clean(reminderLine(event))));
  const progress = setTimeout(
    () => writeError('Working…'),
    pipedProgressDelayMs,
  );
  try {
    const reply = await conn
      .turn(randomUUID(), text, options, (event) => {
        if (event.type === 'guidance-warning')
          writeError(clean(String(event.text ?? '')));
      })
      .catch((error) => {
        refuse(
          error instanceof Error
            ? clean(error.message)
            : 'local request failed',
        );
      });
    writeLine(clean(String(reply.text ?? 'No reply.')));
    return 0;
  } finally {
    clearTimeout(progress);
  }
}

export async function pipedChat(
  conn: LocalConnection,
  options: LocalOptions = {},
) {
  const text = (await stdinText()).trim();
  if (!text) return 0;
  return pipedTurn(conn, text, options);
}

export interface TerminalOptions extends LocalOptions {
  historyFile?: string;
}

const maxHistory = 2000;

let historyAppends = 0;

function loadHistory(path?: string) {
  if (!path) return [];
  try {
    historyAppends = 0;
    return readFileSync(path, 'utf8')
      .split('\n')
      .filter(Boolean)
      .slice(-maxHistory);
  } catch {
    return [];
  }
}

function saveHistory(path: string | undefined, text: string) {
  if (!path) return;
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    appendFileSync(path, text.replace(/[\r\n]+/gu, ' ') + '\n', {
      mode: 0o600,
    });
    // The file would otherwise grow without bound; compact it back to the
    // visible window once it passes that many appends. Best-effort only.
    if (++historyAppends > maxHistory) {
      historyAppends = 0;
      const rows = readFileSync(path, 'utf8')
        .split('\n')
        .filter(Boolean)
        .slice(-maxHistory);
      writeFileSync(path, rows.length ? rows.join('\n') + '\n' : '', {
        mode: 0o600,
      });
    }
  } catch {
    /* Input history is a convenience, never a reason to fail a turn. */
  }
}

export async function interactiveChat(
  conn: LocalConnection,
  options: TerminalOptions = {},
) {
  initTheme('dark', false);
  const markdownTheme = getMarkdownTheme();
  const theme = {
    borderColor: markdownTheme.codeBlockBorder,
    selectList: getSelectListTheme(),
  };
  const tui = new TuiAltScreen(new ProcessTerminal());
  const history = new Container();
  const status = new Container();
  const statusText = new Text('', 1, 0);
  const modelStatus = new Text('', 1, 0);
  const editor = new Editor(tui, theme, { paddingX: 1 });
  let target: LocalOptions = { ref: options.ref, model: options.model };
  let loader: Loader | undefined;
  let closed = false;
  let busy = false;
  let cancelling = false;
  const queued: string[] = [];
  const add = (line: string) => {
    if (closed) return;
    history.addChild(new Text(clean(line), 0, 0));
  };
  const addReply = (event: Record<string, unknown>) => {
    const text = String(event.text ?? 'No reply.');
    if (
      event.type !== 'reply' ||
      event.outcome === 'cancelled-before-admission'
    ) {
      if (event.outcome === 'cancelled-before-admission')
        statusText.setText('Not sent · Enter to send a message');
      add(text);
      return;
    }
    history.addChild(new Text(markdownTheme.heading('Assistant'), 1, 0));
    const messages = Array.isArray(event.messages)
      ? (event.messages as AssistantMessage[])
      : undefined;
    const answers = messages?.filter(
      (message) =>
        message.role === 'assistant' &&
        Array.isArray(message.content) &&
        message.content.some(
          (part) => part.type === 'text' && part.text.trim(),
        ),
    );
    if (answers?.length) {
      for (const message of answers)
        history.addChild(
          new AssistantMessageComponent(
            {
              ...message,
              content: message.content.flatMap((part) =>
                part.type === 'text'
                  ? [{ ...part, text: clean(part.text) }]
                  : [],
              ),
            },
            true,
            markdownTheme,
          ),
        );
      if (typeof event.receipt === 'string' && event.receipt)
        add(event.receipt);
    } else history.addChild(new Markdown(clean(text), 1, 1, markdownTheme));
  };
  const stateLines: Record<LocalConversationStatus['state'], string> = {
    ready: 'Ready · Enter to send · Alt+Enter adds a line · /help',
    working: 'Working · Esc to stop',
    interrupted: 'Interrupted · /resume to finish the pending turn',
    stopped: 'Stopped · Enter to send a new message · /help',
    incomplete: 'Answer incomplete · Ask me to continue · /help',
    failed: 'Turn failed · Check /status or start a new message',
  };
  let modelLine = '';
  const applyStatus = (value: LocalConversationStatus) => {
    if (closed) return;
    const model = value?.model;
    const tokens = value?.tokens;
    const state = value?.state;
    modelLine = clean(
      `${model && typeof model.modelId === 'string' && typeof model.provider === 'string' ? `Model: ${model.modelId} · ${model.provider}` : 'Model unavailable'}  |  ${typeof tokens === 'number' ? `${tokens.toLocaleString('en-US')} tokens used` : 'Usage not reported yet'}`,
    );
    modelStatus.setText(getSelectListTheme().description(modelLine));
    statusText.setText((state && stateLines[state]) || stateLines.failed);
    if (state === 'working' && !cancelling)
      loader?.setMessage(stateLines.working);
    tui.requestRender();
  };
  const onEvent = (event: Record<string, unknown>) => {
    if (closed) return;
    if (event.type === 'conversation')
      applyStatus(event.value as LocalConversationStatus);
    if (event.type === 'notice' || event.type === 'guidance-warning')
      add(String(event.text ?? ''));
  };
  const refreshStatus = async () => {
    const event = await conn.command('status', target.ref ? [target.ref] : []);
    applyStatus(event.value as LocalConversationStatus);
    const transports = Array.isArray(
      (event.value as { transports?: unknown })?.transports,
    )
      ? ((event.value as { transports: TransportStatus[] }).transports ?? [])
      : [];
    for (const transport of transports) {
      if (transport.state === 'connected' || transport.state === 'configured')
        continue;
      add(transport.detail ?? `${transport.channel} ${transport.state}`);
    }
  };
  const loadTranscript = async () => {
    if (!target.ref) return;
    const event = await conn.command('transcript', [target.ref]);
    const value = event.value as {
      entries?: { kind?: string; text?: string }[];
    };
    history.clear();
    for (const entry of Array.isArray(value?.entries) ? value.entries : []) {
      const text = String(entry?.text ?? '');
      if (entry.kind === 'user')
        history.addChild(new UserMessageComponent(clean(text), markdownTheme));
      else if (entry.kind === 'assistant') addReply({ type: 'reply', text });
      else add('Conversation reset.');
    }
  };
  status.addChild(statusText);
  const transcript = new ScrollView(history, { primary: true, follow: 'end' });
  tui.setLayoutRoot(
    new VStack([
      {
        component: new Text(markdownTheme.heading('HermitCrab'), 1, 0),
        minSize: 1,
      },
      { component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
      { component: status, shrink: 1, minSize: 1 },
      { component: editor, shrink: 1, minSize: 3 },
      { component: modelStatus, shrink: 1, minSize: 1 },
    ]),
  );
  try {
    await loadTranscript();
    await refreshStatus();
  } catch (error) {
    add(
      `Error: ${error instanceof Error ? error.message : 'local request failed'}`,
    );
  }
  tui.setFocus(editor);
  tui.start();
  for (const line of loadHistory(options.historyFile)) {
    if (!line.startsWith('/')) editor.addToHistory(line);
  }
  conn.onReminder((event) => {
    if (closed) return;
    add(`⏰ ${reminderLine(event)}`);
    tui.requestRender();
  });
  let finished: () => void = () => {};
  const finish = () => {
    if (closed) return;
    closed = true;
    loader?.stop();
    tui.setLayoutRoot(transcript);
    tui.stop();
    process.exitCode = 0;
    finished();
  };
  const setBusy = (value: boolean, message = 'Queued · Esc to cancel') => {
    busy = value;
    if (closed) return;
    if (value) {
      if (!loader) {
        loader = new Loader(
          tui,
          markdownTheme.link,
          getSelectListTheme().description,
          message,
        );
        status.removeChild(statusText);
        status.addChild(loader);
        loader.start();
      } else loader.setMessage(message);
    } else if (loader) {
      loader.stop();
      status.removeChild(loader);
      status.addChild(statusText);
      loader = undefined;
    }
    tui.setFocus(editor);
    tui.requestRender();
  };
  let ignoreInterruptUntil = 0;
  const cancel = () => {
    if (!busy) return;
    queued.length = 0;
    if (cancelling) return;
    cancelling = true;
    conn.cancel();
    loader?.setMessage('Cancelling…');
    tui.requestRender();
  };
  tui.addInputListener((data) => {
    if (matchesKey(data, 'ctrl+c') || matchesKey(data, 'escape')) {
      if (busy) {
        cancel();
        return { consume: true };
      }
      if (matchesKey(data, 'ctrl+c')) {
        // Held or repeated Ctrl-C must not exit just after the stop settles.
        if (performance.now() >= ignoreInterruptUntil) finish();
        return { consume: true };
      }
    }
    return undefined;
  });
  const run = async (rawText: string) => {
    const text = rawText.startsWith('/')
      ? rawText.replace(
          /^\/([A-Za-z]+)/u,
          (_match, name: string) => '/' + name.toLowerCase(),
        )
      : rawText;
    cancelling = false;
    setBusy(
      true,
      text.startsWith('/') && text !== '/resume'
        ? 'Waiting for gateway…'
        : 'Sending · Esc to stop',
    );
    try {
      if (
        text.startsWith('/') &&
        !/^\/(?:review|cancel|confirm)(?:\s|$)/u.test(text)
      ) {
        const [name, ...values] = text.slice(1).split(/\s+/u);
        if (name === 'exit' || name === 'quit') {
          finish();
          return;
        }
        if (name === 'help') {
          add(help);
          return;
        }
        if (name === 'new' || name === 'model') {
          if (name === 'model' && !values[0]) {
            add('Usage: /model MODEL_NAME (starts a new modeled session)');
            return;
          }
          const event = await conn.command('new', values);
          if (typeof event.session !== 'string')
            refuse('gateway did not create a conversation');
          target = { ref: event.session };
          history.clear();
          add(String(event.text ?? 'Started a new conversation.'));
          await refreshStatus();
          return;
        }
        if (name === 'name') {
          if (!values.length) {
            add('Usage: /name NAME [| STYLE]');
            return;
          }
          const sep = values.indexOf('|');
          const event = await conn.command(
            'name',
            sep === -1
              ? [values.join(' ')]
              : [
                  values.slice(0, sep).join(' '),
                  values.slice(sep + 1).join(' '),
                ],
          );
          add(String(event.text ?? 'Name updated.'));
          return;
        }
        if (name === 'profile') {
          const event = await conn.command('profile', values);
          add(JSON.stringify(event.value ?? event, null, 2));
          return;
        }
        if (name === 'status') {
          await refreshStatus();
          add(modelLine);
          return;
        }
        if (name === 'resume') {
          const event = await conn.command(
            'resume',
            target.ref ? [target.ref] : [],
            onEvent,
          );
          addReply(event);
          return;
        }
        add(`Unknown command /${name}. ${help}`);
        return;
      }
      history.addChild(new UserMessageComponent(clean(text), markdownTheme));
      saveHistory(options.historyFile, text);
      addReply(await conn.turn(randomUUID(), text, target, onEvent));
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'local request failed';
      if (
        error instanceof LocalRequestError &&
        error.status === 'unanswered' &&
        error.reason === 'aborted'
      ) {
        statusText.setText(stateLines.stopped);
        add('Stopped. Actions already completed were kept.');
      } else {
        statusText.setText(
          'Could not finish · Check the message above · /help',
        );
        add(`Error: ${message}`);
      }
    } finally {
      if (cancelling) ignoreInterruptUntil = performance.now() + 300;
      cancelling = false;
      setBusy(false);
      const next = queued.shift();
      if (next && !closed) {
        busy = true;
        void run(next);
      }
    }
  };
  editor.onSubmit = (value: string) => {
    const text = value.trim();
    if (!text) return;
    editor.addToHistory(text);
    if (text === '/help') {
      add(help);
      tui.requestRender();
      return;
    }
    if (busy) {
      queued.push(text);
      add('Message queued. Esc clears queued messages and stops the turn.');
      tui.requestRender();
      return;
    }
    void run(text);
  };
  await new Promise<void>((resolve) => {
    finished = resolve;
  });
  return process.exitCode ?? 0;
}
