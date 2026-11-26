import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { join } from 'node:path';
import { createModels } from '@earendil-works/pi-ai/models';
import { FileCredentialStore } from './auth.js';
import { registerAll } from './providers.js';
import {
  boundedBytes,
  publish,
  refuse,
  stat,
  type Workspace,
} from './workspace.js';

export type LoginType = 'api_key' | 'oauth';

function deviceId(ws: Workspace) {
  const path = join(ws.state, 'device-id');
  const existing = boundedBytes(path, 64)?.toString().trim();
  if (existing && /^[a-f0-9-]{36}$/u.test(existing)) return existing;
  if (stat(path)) refuse('invalid device id');
  const id = randomUUID();
  publish(path, id + '\n', true);
  return id;
}

export function interaction(output: Writable = process.stdout) {
  process.stdin.setEncoding('utf8');
  let hidden = false;
  const rl = createInterface({
    input: process.stdin,
    output: new Writable({
      write(chunk, _encoding, done) {
        if (hidden) done();
        else output.write(chunk, done);
      },
    }),
    terminal: true,
    historySize: 0,
  });
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = () => controller.abort(new Error('input cancelled'));
  rl.once('SIGINT', cancel);
  rl.once('close', cancel);
  const ask = async (message: string) => {
    const answer = await rl.question(message + ' ', { signal });
    return answer.trim();
  };
  const secret = async (message: string) => {
    hidden = true;
    output.write(message + ' ');
    try {
      return await rl.question('', { signal });
    } finally {
      hidden = false;
      output.write('\n');
    }
  };
  return {
    close: () => rl.close(),
    run: {
      signal,
      prompt: async (prompt: {
        type: 'text' | 'secret' | 'select' | 'manual_code';
        message: string;
        options?: readonly {
          id: string;
          label: string;
          description?: string;
        }[];
      }) => {
        if (prompt.type === 'secret') return secret(prompt.message);
        if (prompt.type === 'select') {
          const options = prompt.options ?? [];
          for (const [index, option] of options.entries())
            process.stdout.write(
              `${index + 1}. ${option.label}${option.description ? ` — ${option.description}` : ''}\n`,
            );
          const answer = await ask(
            prompt.message + ` [1-${options.length}, default 1]`,
          );
          if (!answer) return options[0]?.id ?? '';
          const index = Number(answer);
          return options[index - 1]?.id ?? options[0]?.id ?? '';
        }
        return ask(prompt.message);
      },
      notify: (event: {
        type: string;
        message?: string;
        url?: string;
        instructions?: string;
        userCode?: string;
        verificationUri?: string;
        links?: readonly { url: string; label?: string }[];
      }) => {
        if (event.type === 'auth_url') {
          process.stdout.write(
            `${event.message ?? 'Open this URL to sign in'}\n${event.url}\n${event.instructions ?? ''}\n`,
          );
        } else if (event.type === 'device_code') {
          process.stdout.write(
            `Open ${event.verificationUri} and enter code ${event.userCode}\n`,
          );
        } else if (event.type === 'info') {
          process.stdout.write(`${event.message ?? ''}\n`);
          for (const link of event.links ?? [])
            process.stdout.write(`${link.label ?? link.url}: ${link.url}\n`);
        } else if (event.type === 'progress') {
          process.stdout.write(`${event.message ?? ''}\n`);
        }
      },
    },
  };
}

export async function loginProvider(
  ws: Workspace,
  id: string,
  type?: LoginType,
) {
  const models = createModels({
    credentials: new FileCredentialStore(ws),
  });
  if (registerAll(models, ws).has(id))
    refuse('local providers need no login; edit workspace models.json');
  const provider = models.getProvider(id);
  if (!provider) refuse('unknown provider; run provider list');
  if (!process.stdin.isTTY)
    refuse('provider login requires an interactive terminal');
  const oauth = provider.auth.oauth;
  const kind = type ?? (oauth ? 'oauth' : 'api_key');
  if (kind === 'oauth' && !oauth)
    refuse(`${provider.name} does not support OAuth; use --api-key`);
  const session = interaction();
  try {
    const credential = await models.login(id, kind, session.run, {
      agentName: 'HermitCrab',
      getDeviceId: () => deviceId(ws),
    });
    return {
      provider: id,
      type: credential.type,
      status: 'signed-in',
    };
  } catch (error) {
    if (session.run.signal.aborted)
      refuse(
        'Sign-in cancelled. Run setup or provider login again to continue.',
      );
    throw error;
  } finally {
    session.close();
  }
}

export async function logoutProvider(ws: Workspace, id: string) {
  const credentials = new FileCredentialStore(ws);
  const models = createModels({
    credentials,
  });
  registerAll(models, ws);
  if (
    !models.getProvider(id) &&
    !(await credentials.list()).some((item) => item.providerId === id)
  )
    refuse('unknown provider');
  await models.logout(id);
  return { provider: id, status: 'signed-out' };
}
