import { createModels } from '@earendil-works/pi-ai/models';
import { fuzzyFilter } from '@earendil-works/pi-tui';
import { existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { generateSecretKey, getPublicKey } from 'nostr-tools';
import { decode, npubEncode, nsecEncode } from 'nostr-tools/nip19';
import { gatewayConfig } from './channel.js';
import {
  nostrKeyPath,
  numericId,
  provisionNostrKey,
  pubkey,
  relayURL,
  telegram,
} from './channel-transport.js';
import { interaction } from './provider-auth.js';
import { FileCredentialStore } from './auth.js';
import { identityModel } from './models.js';
import { operator, type OperatorContext } from './operator.js';
import { allow } from './policy.js';
import {
  hostedAllowed,
  isSupportedHostedModel,
  registerAll,
  sleepDisclosure,
  supportsGuardedTransport,
} from './providers.js';
import {
  bytes,
  lockWorkspace,
  loopback,
  modelSpec,
  object,
  publish,
  refuse,
} from './workspace.js';

export const defaultNostrRelays = [
  'wss://relay.damus.io',
  'wss://nos.lol',
  'wss://relay.primal.net',
  'wss://relay.nostr.com',
];

async function discoverLocal(baseUrl: string) {
  const url = new URL(baseUrl);
  url.pathname = url.pathname.replace(/\/$/u, '') + '/models';
  let catalog: unknown;
  try {
    const response = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok || !response.body) throw new Error();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > 256 * 1024) throw new Error();
      chunks.push(chunk);
    }
    catalog = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    refuse(
      'Could not list models. Start your local server, then run setup again.',
    );
  }
  const ids = new Set<string>();
  if (object(catalog) && Array.isArray(catalog.data)) {
    for (const entry of catalog.data) {
      if (!object(entry) || typeof entry.id !== 'string') continue;
      try {
        ids.add(modelSpec({ provider: 'local', modelId: entry.id }).modelId);
      } catch {
        // Invalid server-supplied IDs must not reach the terminal or config.
      }
    }
  }
  if (!ids.size)
    refuse(
      'No usable models found. Install a model on your local server, then run setup again.',
    );
  return [...ids].sort().map((id) => ({ id, label: id }));
}

export async function setup(
  options: OperatorContext,
  enableNostr = false,
  editSettings = false,
  enableTelegram = false,
) {
  const { ws } = options;
  allow(ws, 'admin');
  const run = async (command: string, args: string[]) =>
    (await operator(command, args, options))!;
  let selected = identityModel(ws).ref;
  let nostrPubkey: string | undefined;
  let telegramBotId: string | undefined;
  if (!selected || enableNostr || enableTelegram || editSettings) {
    let input: ReturnType<typeof createInterface> | undefined;
    let lines: AsyncIterator<string> | undefined;
    const closeInput = () => {
      input?.close();
      input = undefined;
      lines = undefined;
    };
    const ask = async (prompt: string, fallback = '') => {
      if (!input) {
        input = createInterface({ input: process.stdin, crlfDelay: Infinity });
        lines = input[Symbol.asyncIterator]();
      }
      process.stderr.write(`${prompt}${fallback ? ` [${fallback}]` : ''}: `);
      const line = await lines!.next();
      if (line.done)
        refuse('Setup cancelled. Run the same setup command to continue.');
      return line.value.trim() || fallback;
    };
    const choose = async (
      title: string,
      choices: { id: string; label: string }[],
    ) => {
      if (!choices.length) refuse(`No options available: ${title}`);
      let matches = choices;
      while (true) {
        const visible = matches.slice(0, 8);
        process.stderr.write(`\n${title}\n`);
        for (const [i, { label }] of visible.entries())
          process.stderr.write(`  ${i + 1}. ${label}\n`);
        if (matches.length > visible.length)
          process.stderr.write(
            `  Showing ${visible.length} of ${matches.length}. Type to search the full list.\n`,
          );
        else if (!visible.length) process.stderr.write('  No matches.\n');
        const answer = await ask('Number or search (0 or Ctrl+C to cancel)');
        if (answer === '0')
          refuse('Setup cancelled. Run the same setup command to continue.');
        const row =
          visible[Number(answer) - 1] ??
          choices.find(({ id }) => id === answer);
        if (row) return row.id;
        matches = fuzzyFilter(choices, answer, ({ label }) => label);
      }
    };
    const confirm = async (question: string, defaultYes = false) => {
      process.stderr.write(`${question}\n  1. Yes\n  2. No\n`);
      const choice = await ask('Choose 1 or 2', defaultYes ? '1' : '2');
      if (choice === '1') return true;
      if (choice === '2') return false;
      refuse('choose 1 or 2');
    };
    const consent = async (
      model: { provider: string; modelId: string },
      purpose: 'chat' | 'sleep' = 'chat',
    ) => {
      const local = registerAll(createModels(), ws);
      const allowed = hostedAllowed(ws.authorize(), model);
      if (local.has(model.provider)) return;
      if (allowed && purpose !== 'sleep') return;
      const sleep = purpose === 'sleep' ? sleepDisclosure(model) : undefined;
      process.stderr.write(
        sleep
          ? `\n${sleep.text}\n`
          : `\n${model.provider}/${model.modelId} runs online and may charge for usage.\nConversation data and relevant workspace context would leave this computer. Learning during chat uses the chat model separately from Sleep.\n`,
      );
      if (
        !(await confirm(
          sleep ? sleep.question : 'Allow this model to receive that data?',
        ))
      )
        refuse(
          sleep
            ? `${sleep.refusal} Run setup again to continue.`
            : 'Hosted access was not granted. No model was selected; run setup again to continue.',
        );
      if (!allowed)
        await run('config', [
          'set',
          'hosted',
          `${model.provider}/${model.modelId}`,
        ]);
    };
    try {
      let configure = !selected;
      let makeDefault = true;
      if (editSettings && selected) {
        process.stderr.write((await run('status', [])).text + '\n');
        const action = await choose('Settings', [
          { id: 'chat', label: 'Choose a chat model' },
          { id: 'connection', label: 'Add a model connection' },
          { id: 'memory', label: 'Choose a model for Sleep' },
          { id: 'login', label: 'Sign in to a provider' },
          { id: 'timezone', label: 'Set the time zone for reminders' },
        ]);
        const configured = ws.config().models;
        const choices = Object.entries(configured).map(([id, model]) => ({
          id,
          label: `${id} — ${model.provider}/${model.modelId}`,
        }));
        if (action === 'timezone') {
          const suggested =
            ws.authorize().timezone ||
            Intl.DateTimeFormat().resolvedOptions().timeZone ||
            'UTC';
          const zone = await ask(
            'Time zone for reminders (for example Europe/Lisbon)',
            suggested,
          );
          await run('config', ['set', 'timezone', zone]);
        } else if (action === 'chat') {
          if (!choices.length)
            refuse('No named models. Add a connection in settings first.');
          const scope = await choose(
            'Apply to new conversations (existing conversations keep their model)',
            [
              {
                id: 'workspace',
                label: 'Workspace default — preserve identity overrides',
              },
              {
                id: 'identity',
                label: `This identity (${ws.identity}) — explicit override`,
              },
              {
                id: 'inherit',
                label: `This identity (${ws.identity}) — follow workspace default`,
              },
            ],
          );
          const name =
            scope === 'inherit'
              ? '--clear'
              : await choose('Chat model', choices);
          // Clearing an override only follows the workspace default, which
          // was consented to when it was set; egress re-checks consent at
          // every request, so this action must not re-prompt or rewrite it.
          if (scope !== 'inherit') {
            const model = configured[name];
            if (model) await consent(model);
          }
          if (scope === 'workspace') await run('model', ['set-default', name]);
          else await run('users', ['model', ws.identity, name]);
        } else if (action === 'connection') {
          configure = true;
          makeDefault = false;
        } else if (action === 'memory') {
          process.stderr.write(
            'Sleep combines settled chat, tool failures and relevant notes into facts, topic merges, one lesson and the local-day journal. It runs at most once per local day after 30 idle minutes. Sleep starts off on every fresh identity; already admitted work keeps its model. Learning during chat still uses the chat model.\n',
          );
          const name = await choose('Sleep', [
            { id: '--off', label: 'Off — do not run Sleep' },
            { id: '--default', label: 'Follow the effective chat model' },
            ...choices,
          ]);
          const model =
            name === '--default' ? identityModel(ws).ref : configured[name];
          if (model) await consent(model, 'sleep');
          await run('config', ['set', 'background.sleep', name, '--yes']);
        } else {
          const models = createModels({
            credentials: new FileCredentialStore(ws),
          });
          const local = registerAll(models, ws);
          const id = await choose(
            'Sign in to a provider (credentials do not grant data access)',
            models
              .getProviders()
              .filter(
                ({ id, auth }) =>
                  !local.has(id) && (auth.apiKey?.login || auth.oauth?.login),
              )
              .map(({ id, name }) => ({ id, label: `${name} (${id})` })),
          );
          const auth = models.getProvider(id)!.auth;
          const method = await choose('Sign-in method', [
            ...(auth.apiKey?.login
              ? [{ id: '--api-key', label: 'Enter a provider API key' }]
              : []),
            ...(auth.oauth?.login
              ? [{ id: '--oauth', label: 'Sign in with your provider account' }]
              : []),
          ]);
          closeInput();
          await run('provider', ['login', id, method]);
        }
      }
      if (configure) {
        const mode = await choose(
          'Where should your assistant run its model?',
          [
            {
              id: 'local',
              label: 'On this computer — use an existing local model server',
            },
            {
              id: 'hosted',
              label:
                'Online — connect to a model provider (may charge for usage)',
            },
          ],
        );
        let models = createModels({
          credentials: new FileCredentialStore(ws),
        });
        let local = registerAll(models, ws);
        const path = join(ws.root, 'models.json');
        // Only chat models: an image or classifier entry cannot run this
        // assistant's tool-using loop.
        const compatible = (provider: string) =>
          models
            .getModelsOfType('chat', provider)
            .filter(({ api }) => supportsGuardedTransport(api));
        if (mode === 'local') {
          const provider = local.size
            ? local.size === 1 && !editSettings
              ? [...local][0]
              : await choose('Local connection', [
                  ...[...local].map((id) => ({ id, label: id })),
                  { id: '--add', label: 'Connect another local server' },
                ])
            : '--add';
          if (provider !== '--add') {
            const modelId = await choose(
              'Choose a configured local model',
              compatible(provider).map(({ id }) => ({ id, label: id })),
            );
            selected = modelSpec({ provider, modelId });
          } else {
            const baseUrl = await ask(
              'Local server address (default is Ollama)',
              'http://127.0.0.1:11434/v1',
            );
            if (!loopback(baseUrl)) refuse('enter an HTTP(S) loopback URL');
            if (
              !(await confirm(
                'Does this server run models locally without forwarding to a cloud service?',
              ))
            )
              refuse(
                'No local model selected. Use an offline server or choose an online provider in setup.',
              );
            const choices = await discoverLocal(baseUrl);
            const modelId = await choose(
              'Choose an installed local model',
              choices,
            );
            const row = { identity: ws.identity, command: 'setup.local' };
            options.trail.record('owner.attempt', row);
            const lock = lockWorkspace(ws.system);
            try {
              const current = registerAll(createModels(), ws);
              let id = 'local';
              for (let i = 2; current.has(id); i++) id = `local-${i}`;
              selected = modelSpec({ provider: id, modelId });
              let parsed: unknown;
              try {
                parsed = JSON.parse(
                  bytes(path)?.toString() ?? '{"providers":{}}',
                );
              } catch {
                refuse(
                  'models.json is not valid JSON. Fix or remove it, then run setup again.',
                );
              }
              if (!object(parsed) || !object(parsed.providers))
                refuse(
                  'models.json is invalid. Fix or remove it, then run setup again.',
                );
              const saved = parsed as { providers: Record<string, unknown> };
              saved.providers[id] = {
                api: 'openai-completions',
                baseUrl,
                apiKey: 'local',
                models: [{ id: modelId }],
              };
              publish(path, JSON.stringify(saved, null, 2) + '\n');
            } finally {
              lock.close();
            }
            options.trail.record('owner.result', { ...row, status: 'created' });
          }
        } else {
          const provider = await choose(
            'Choose an online provider',
            models
              .getProviders()
              .filter(({ id }) => !local.has(id) && compatible(id).length)
              .map(({ id, name }) => ({ id, label: `${name} (${id})` })),
          );
          const auth = await models.checkAuth(provider);
          if (!auth) {
            if (!process.stdin.isTTY || options.json)
              refuse(
                'This provider needs sign-in. Run setup in a terminal without --json.',
              );
            const methods = models.getProvider(provider)!.auth;
            const choices = [
              ...(methods.oauth?.login
                ? [
                    {
                      id: '--oauth',
                      label: 'Sign in with your provider account',
                    },
                  ]
                : []),
              ...(methods.apiKey?.login
                ? [{ id: '--api-key', label: 'Enter a provider API key' }]
                : []),
            ];
            if (!choices.length)
              refuse(
                'This provider has no interactive sign-in. Choose another provider in setup.',
              );
            const method = await choose(
              'Sign in (this does not grant access to your conversations)',
              choices,
            );
            closeInput();
            await run('provider', ['login', provider, method]);
            // Rebuild the registry so credentials saved by the subprocess are visible.
            models = createModels({
              credentials: new FileCredentialStore(ws),
            });
            local = registerAll(models, ws);
            process.stderr.write(
              'Sign-in saved locally. If you cancel, setup can reuse it next time.\n',
            );
          }
          const available = (
            await models.getAvailableOfType('chat', provider)
          ).filter(({ api }) => supportsGuardedTransport(api));
          if (!available.length)
            refuse(
              'No supported models are available with this sign-in. Run setup again to pick another provider.',
            );
          const modelId = await choose(
            'Choose a chat model',
            available
              .sort(
                (a, b) =>
                  Number(isSupportedHostedModel(b.id)) -
                  Number(isSupportedHostedModel(a.id)),
              )
              .map(({ id, name }) => ({
                id,
                label: `${name === id ? id : `${name} (${id})`}${isSupportedHostedModel(id) ? ' [supported]' : ''}`,
              })),
          );
          selected = modelSpec({ provider, modelId });
          await consent(selected);
        }
        const registered = ws.config().models;
        let name = 'default';
        for (let i = 2; Object.hasOwn(registered, name); i++)
          name = `default-${i}`;
        await run('model', [
          'add',
          name,
          selected.provider,
          selected.modelId,
          ...(makeDefault ? ['--default'] : []),
        ]);
        if (!makeDefault)
          process.stderr.write(
            `Added ${name}. Choose it for chat or memory jobs in settings.\n`,
          );
      }
      if (editSettings) {
        selected = identityModel(ws).ref;
        process.stderr.write((await run('status', [])).text + '\n');
      }
      if (!editSettings && process.stdin.isTTY && !ws.authorize().timezone) {
        const suggested =
          Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
        const zone = await ask(
          'Time zone for reminders (for example Europe/Lisbon)',
          suggested,
        );
        await run('config', ['set', 'timezone', zone]);
      }
      if (enableTelegram) {
        const config = gatewayConfig(ws, true);
        const credentials = new FileCredentialStore(ws);
        const saved = await credentials.read('telegram');
        let token =
          process.env.HERMITCRAB_TELEGRAM_TOKEN ||
          (saved?.type === 'api_key' ? saved.key : undefined);
        let sender = config.bindings.find(
          (binding) => binding.channel === 'telegram',
        )?.sender;
        if (!config.telegram) {
          process.stderr.write(
            '\nCreate a dedicated bot with @BotFather in Telegram and keep its token private.\n' +
              'Stop any other poller and remove any webhook for this bot.\n' +
              'Only the numeric user ID you enter here can DM this assistant; usernames are not IDs.\n' +
              'Find your own numeric ID using a trusted Telegram ID lookup.\n',
          );
          sender = await ask('Your numeric Telegram user ID');
          if (!numericId(sender))
            refuse(
              'enter your own positive numeric Telegram user ID, not a username',
            );
        }
        if (!token) {
          closeInput();
          if (!process.stdin.isTTY)
            refuse(
              'Telegram token requires a terminal or HERMITCRAB_TELEGRAM_TOKEN',
            );
          const session = interaction(process.stderr);
          try {
            token = await session.run.prompt({
              type: 'secret',
              message: 'BotFather token (hidden):',
            });
          } catch {
            refuse(
              'Telegram setup cancelled. Run setup --telegram again to continue.',
            );
          } finally {
            session.close();
          }
        }
        const botId = token.split(':')[0];
        if (config.telegram && config.telegram.botId !== botId)
          refuse('Telegram token does not match the configured bot');
        // Reuse transport authentication; setup never polls or claims the first sender.
        await telegram({ botId }, token, new AbortController().signal);
        const row = { identity: ws.identity, command: 'setup.telegram' };
        options.trail.record('owner.attempt', row);
        const lock = lockWorkspace(ws.system);
        try {
          const locked = gatewayConfig(ws, true);
          if (locked.telegram && locked.telegram.botId !== botId)
            refuse('Telegram token does not match the configured bot');
          if (!locked.telegram) {
            locked.telegram = { botId };
            locked.bindings.push({
              channel: 'telegram',
              account: botId,
              sender: sender!,
              chat: sender!,
              identity: ws.identity,
            });
            publish(
              join(ws.root, 'gateway.json'),
              JSON.stringify(locked, null, 2) + '\n',
            );
          }
          await credentials.modify('telegram', async () => ({
            type: 'api_key',
            key: token,
          }));
        } finally {
          lock.close();
        }
        telegramBotId = botId;
        options.trail.record('owner.result', { ...row, status: 'configured' });
      }
      if (enableNostr) {
        const config = gatewayConfig(ws, true);
        if (config.nostr) {
          nostrPubkey = provisionNostrKey(ws, config.nostr.pubkey);
        } else {
          let sender = await ask(
            'Your Nostr public key (npub or hex, never nsec; Enter to create a new account)',
          );
          if (!sender) {
            if (options.json || !process.stdin.isTTY || !process.stderr.isTTY)
              refuse(
                'Creating a Nostr account requires a private interactive terminal without --json.',
              );
            if (
              !(await confirm(
                'Only continue on a private, unrecorded screen. Show your new secret now?',
              ))
            )
              refuse('Nostr setup cancelled.');
            const key = generateSecretKey();
            try {
              sender = getPublicKey(key);
              // `nsecEncode(key)` produces an immutable string that cannot be
              // zeroed by `key.fill(0)`; the secret stays in memory and terminal
              // scrollback by design until the user clears them.
              process.stderr.write(
                `Your public key: ${npubEncode(sender)}\nYour private key: ${nsecEncode(key)}\n` +
                  'Back up the private key securely and import it into your NIP-17 client. Never send it in chat. HermitCrab cannot recover it. Clear terminal scrollback when done.\n',
              );
            } finally {
              key.fill(0);
            }
            if (!(await confirm('Have you saved your private key?')))
              refuse(
                'Nostr setup cancelled. To resume with this account, enter its public key.',
              );
          }
          if (sender.startsWith('npub1')) {
            try {
              const decoded = decode(sender);
              if (decoded.type === 'npub') sender = decoded.data;
            } catch {
              // Report invalid input without printing it.
            }
          }
          if (!pubkey(sender))
            refuse(
              'enter your public key as npub or lowercase hex, not a secret key',
            );
          const custom = await ask(
            'Trusted NIP-17 inbox relay (wss://...; Enter for relay.damus.io, nos.lol, relay.primal.net and relay.nostr.com)',
          );
          const relay = custom ? relayURL(custom) : undefined;
          const defaults = relay
            ? await confirm(
                'Also use the default relays (relay.damus.io, nos.lol, relay.primal.net, relay.nostr.com)?',
                true,
              )
            : true;
          const row = { identity: ws.identity, command: 'setup.nostr' };
          options.trail.record('owner.attempt', row);
          const keyPath = nostrKeyPath(ws);
          const hadKey = existsSync(keyPath);
          nostrPubkey = provisionNostrKey(ws);
          try {
            if (sender === nostrPubkey)
              refuse('use your own public key, not the assistant key');
            const lock = lockWorkspace(ws.system);
            try {
              const locked = gatewayConfig(ws, true);
              if (locked.nostr)
                refuse('Nostr configuration changed; run setup again.');
              locked.nostr = {
                pubkey: nostrPubkey,
                relays: [
                  ...new Set([
                    ...(relay ? [relay] : []),
                    ...(defaults ? defaultNostrRelays.map(relayURL) : []),
                  ]),
                ],
              };
              locked.bindings.push({
                channel: 'nostr',
                account: nostrPubkey,
                sender,
                chat: sender,
                identity: ws.identity,
              });
              publish(
                join(ws.root, 'gateway.json'),
                JSON.stringify(locked, null, 2) + '\n',
              );
            } finally {
              lock.close();
            }
          } catch (error) {
            if (!hadKey) {
              try {
                unlinkSync(keyPath);
              } catch {
                // The assistant key was never bound to gateway configuration.
              }
            }
            throw error;
          }
          options.trail.record('owner.result', {
            ...row,
            status: 'configured',
          });
        }
      }
    } finally {
      closeInput();
    }
  }
  const doctor = await run('doctor', []);
  const ready = object(doctor.json) && doctor.json.ok === true;
  const timezone = ws.authorize().timezone;
  return {
    json: {
      identity: ws.identity,
      model: selected,
      doctor: doctor.json,
      timezone: timezone ?? 'UTC',
      timezoneConfigured: Boolean(timezone),
      ...(nostrPubkey ? { nostrPubkey } : {}),
      ...(telegramBotId ? { telegramBotId } : {}),
    },
    text: [
      selected
        ? `Workspace setup for ${ws.identity} uses ${selected.provider}/${selected.modelId}.`
        : 'No chat model configured. Choose one in settings.',
      timezone
        ? `Reminder time zone is ${timezone}.`
        : 'Reminders use UTC until you choose a time zone in hc settings.',
      ...(!ready ? [doctor.text] : []),
      ...(nostrPubkey
        ? [
            `Message this assistant on Nostr: ${npubEncode(nostrPubkey)}\nHex public key: ${nostrPubkey}`,
          ]
        : []),
      ...(telegramBotId
        ? [
            `Telegram bot ${telegramBotId} is configured. Start the gateway, then send a private message from your bound Telegram account. A reply confirms the connection. The token is saved privately for gateway restarts.`,
          ]
        : []),
      ...(ready
        ? [
            'Run `hc chat` to start the gateway and open your first conversation. Keep any --workspace and --identity options you used for setup.',
          ]
        : []),
    ].join('\n\n'),
  };
}
