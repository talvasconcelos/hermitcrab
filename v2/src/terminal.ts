import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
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
import type { LocalConnection, LocalOptions } from './local-client.js';
import { refuse } from './workspace.js';

const help = [
  'Commands: /new [MODEL], /model MODEL, /resume, /name NAME [| STYLE],',
  '/profile show [TARGET] | correct TARGET ID REVISION BULLET | reject|forget|restore TARGET ID REVISION,',
  '/status, /exit. Enter sends; Shift+Enter, Alt+Enter or a trailing backslash adds a line.',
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

export async function pipedChat(
  conn: LocalConnection,
  options: LocalOptions = {},
) {
  const text = (await stdinText()).trim();
  if (!text) return 0;
  conn.onReminder((event) => console.log(reminderLine(event)));
  const reply = await conn.turn(randomUUID(), text, options).catch((error) => {
    refuse(
      error instanceof Error ? clean(error.message) : 'local request failed',
    );
  });
  console.log(clean(String(reply.text ?? 'No reply.')));
  return 0;
}

export interface TerminalOptions extends LocalOptions {
  modelLabel?: string;
  historyFile?: string;
}

const maxHistory = 2000;

function loadHistory(path?: string) {
  if (!path) return [];
  try {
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
  const editor = new Editor(tui, theme, { paddingX: 1 });
  let target: LocalOptions = { ref: options.ref, model: options.model };
  let loader: Loader | undefined;
  let closed = false;
  let busy = false;
  let submitted = false;
  let cancelling = false;
  const queued: string[] = [];
  const add = (line: string) => history.addChild(new Text(clean(line), 0, 0));
  const addReply = (text: string, messages?: AssistantMessage[]) => {
    const answers = messages?.filter(
      (message) =>
        message.role === 'assistant' &&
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
    } else history.addChild(new Markdown(clean(text), 1, 1, markdownTheme));
  };
  const modelStatus = new Text(
    clean(
      options.modelLabel
        ? options.modelLabel.replace(/^([^/]+)\/(.+)$/u, 'Model: $2 · $1')
        : (options.model ?? 'Resumed conversation'),
    ),
    0,
    0,
  );
  history.addChild(
    new Markdown(
      '**HermitCrab**\n\nWhat would you like to work on?',
      1,
      1,
      markdownTheme,
    ),
  );
  const transcript = new ScrollView(history, { primary: true, follow: 'end' });
  tui.setLayoutRoot(
    new VStack([
      { component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
      { component: status, shrink: 1, minSize: 0 },
      { component: modelStatus, shrink: 1, minSize: 1 },
      { component: editor, shrink: 1, minSize: 3 },
      {
        component: new Text(
          getSelectListTheme().description(
            'Ask me something…  Enter to send · Alt+Enter for a new line · /help',
          ),
          1,
          0,
        ),
        shrink: 1,
        minSize: 1,
      },
    ]),
  );
  tui.setFocus(editor);
  tui.start();
  for (const line of loadHistory(options.historyFile)) {
    if (!line.startsWith('/')) editor.addToHistory(line);
  }
  conn.onReminder((event) => {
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
  const setBusy = (value: boolean, message = 'Waiting for gateway…') => {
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
        status.addChild(loader);
        loader.start();
      } else loader.setMessage(message);
    } else if (loader) {
      loader.stop();
      status.removeChild(loader);
      loader = undefined;
    }
    tui.setFocus(editor);
    tui.requestRender();
  };
  const cancel = () => {
    if (!busy || cancelling) return;
    cancelling = true;
    queued.length = 0;
    if (submitted) conn.cancel();
    loader?.setMessage(submitted ? 'Cancelling…' : 'Waiting to cancel…');
    tui.requestRender();
  };
  tui.addInputListener((data) => {
    if (matchesKey(data, 'ctrl+c') || matchesKey(data, 'escape')) {
      if (busy) {
        cancel();
        return { consume: true };
      }
      if (matchesKey(data, 'ctrl+c')) {
        finish();
        return { consume: true };
      }
    }
    return undefined;
  });
  const run = async (text: string) => {
    submitted = false;
    cancelling = false;
    setBusy(true);
    try {
      if (text.startsWith('/')) {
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
          target = {
            ref: typeof event.session === 'string' ? event.session : undefined,
          };
          modelStatus.setText(
            clean(String(event.text ?? 'Started a new conversation.')),
          );
          add(String(event.text ?? 'Started a new conversation.'));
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
          const event = await conn.command('status', []);
          add(JSON.stringify(event.value ?? event, null, 2));
          return;
        }
        if (name === 'resume') {
          const event = await conn.command('resume', []);
          add(
            String(
              event.text ??
                event.session ??
                'Interrupted turn resumed; inspect the session for details.',
            ),
          );
          return;
        }
        add(`Unknown command /${name}. ${help}`);
        return;
      }
      history.addChild(new UserMessageComponent(clean(text), markdownTheme));
      saveHistory(options.historyFile, text);
      const reply = await conn.turn(randomUUID(), text, target, (event) => {
        if (event.type === 'submission') {
          submitted = true;
          loader?.setMessage(cancelling ? 'Cancelling…' : 'Working…');
          if (cancelling) conn.cancel();
        }
        if (event.type === 'notice') add(String(event.text ?? ''));
      });
      addReply(
        String(reply.text ?? 'No reply.'),
        reply.messages as AssistantMessage[] | undefined,
      );
    } catch (error) {
      add(
        `Error: ${error instanceof Error ? error.message : 'local request failed'}`,
      );
    } finally {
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
      add('Message queued. Esc cancels the turn and clears queued messages.');
      return;
    }
    void run(text);
  };
  await new Promise<void>((resolve) => {
    finished = resolve;
  });
  return process.exitCode ?? 0;
}
