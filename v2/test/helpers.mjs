import { fixtureArgs } from '../dist-test/fixture-args.js';
import { spawnSync } from 'node:child_process';

// Shared fixtures for the scripted OpenAI-compatible provider. Keep the SSE
// envelope in one place so a provider-format change lands everywhere at once.

/** Original fixture text before the provider-only admission timestamp. */
export const fixturePrompt = (messages) =>
  messages
    .findLast(({ role }) => role === 'user')
    .content.split('\n\n[Host context — received ')[0];

// Replay only host sections when a fixture needs the currently active guidance.
export function activeGuidance(messages) {
  const sections = new Map();
  for (const { role, content } of messages) {
    if (typeof content !== 'string') continue;
    if (role === 'system' || role === 'developer')
      sections.set('policy', content);
    if (role !== 'user') continue;
    const context = content.split('\n\n[Host context — received ').at(1);
    if (!context) continue;
    for (const [, name, body] of context.matchAll(
      /<(workspace-guidance|instructions)>\n([\s\S]*?)\n<\/\1>/gu,
    ))
      sections.set(name, body);
  }
  return [...sections.values()].join('\n\n');
}

/** One `chat.completion.chunk` SSE response for a text or tool-call delta. */
export const sse = (
  content,
  finish_reason = 'stop',
  model = 'lfm3:1.7b',
  usage,
) =>
  new Response(
    'data: ' +
      JSON.stringify({
        id: 'fixture',
        object: 'chat.completion.chunk',
        created: 0,
        model,
        choices: [
          {
            index: 0,
            delta: {
              role: 'assistant',
              ...(typeof content === 'string'
                ? { content }
                : {
                    tool_calls: [content]
                      .flat()
                      .map(({ tool, args }, index) => ({
                        index,
                        id: 'call_fixture_' + index,
                        type: 'function',
                        function: {
                          name: tool,
                          arguments: JSON.stringify(fixtureArgs(tool, args)),
                        },
                      })),
                  }),
            },
            finish_reason,
          },
        ],
        ...(usage === undefined ? {} : { usage }),
      }) +
      '\n\ndata: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  );

/** Whether a provider request is the tool-free Sleep evidence pass. */
export const isSleepRequest = (request) => {
  if ((request.tools?.length ?? 0) > 0) return false;
  const last = request.messages.findLast((message) => message.role === 'user');
  if (!last) return false;
  const raw =
    typeof last.content === 'string'
      ? last.content
      : last.content
          .filter((part) => part.type === 'text')
          .map((part) => part.text)
          .join('');
  try {
    const value = JSON.parse(raw);
    return (
      value !== null &&
      typeof value === 'object' &&
      Array.isArray(value.turns) &&
      Array.isArray(value.notes) &&
      Array.isArray(value.pairs)
    );
  } catch {
    return false;
  }
};

/** One `hc` CLI invocation against a disposable workspace. */
export const cliRun =
  ({ cli, env, timeout = 30_000 }) =>
  (root, args, options = {}) =>
    spawnSync(
      process.execPath,
      [
        '--disable-warning=ExperimentalWarning',
        cli,
        '--workspace',
        root,
        '--identity',
        options.identity ?? 'alpha',
        ...args,
      ],
      {
        encoding: 'utf8',
        timeout,
        input: options.input,
        cwd: options.cwd,
        env: { ...env, ...options.env },
      },
    );
