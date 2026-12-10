import { spawnSync } from 'node:child_process';

// Shared fixtures for the scripted OpenAI-compatible provider. Keep the SSE
// envelope in one place so a provider-format change lands everywhere at once.

/** One `chat.completion.chunk` SSE response for a text or tool-call delta. */
export const sse = (content, finish_reason = 'stop', model = 'lfm3:1.7b') =>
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
                          arguments: JSON.stringify(args),
                        },
                      })),
                  }),
            },
            finish_reason,
          },
        ],
      }) +
      '\n\ndata: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  );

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
      { encoding: 'utf8', timeout, env: { ...env, ...options.env } },
    );
