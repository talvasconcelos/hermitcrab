import type {
  Credential,
  CredentialInfo,
  CredentialStore,
} from '@earendil-works/pi-ai';
import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { join } from 'node:path';
import {
  boundedBytes,
  object,
  publish,
  refuse,
  type Workspace,
} from './workspace.js';

const providerId = /^[a-z][a-z0-9-]{0,63}$/u;

function credential(value: unknown): Credential {
  if (!object(value)) refuse('invalid stored credential');
  if (value.type === 'api_key') {
    if (value.key !== undefined && typeof value.key !== 'string')
      refuse('invalid stored credential');
    if (
      value.env !== undefined &&
      (!object(value.env) ||
        !Object.values(value.env).every((item) => typeof item === 'string'))
    )
      refuse('invalid stored credential');
    if (value.key === undefined && value.env === undefined)
      refuse('invalid stored credential');
    if (
      value.key === '' ||
      (object(value.env) && !Object.keys(value.env).length)
    )
      refuse('invalid stored credential');
    return value as unknown as Credential;
  }
  if (value.type === 'oauth') {
    if (
      typeof value.access !== 'string' ||
      typeof value.refresh !== 'string' ||
      typeof value.expires !== 'number' ||
      !Number.isFinite(value.expires)
    )
      refuse('invalid stored credential');
    return value as unknown as Credential;
  }
  refuse('invalid stored credential');
}

// Per-identity provider credentials live beside the other private state. The
// file is owner-only and never contains workspace or session data.
export class FileCredentialStore implements CredentialStore {
  constructor(private readonly ws: Workspace) {}

  private path() {
    this.ws.authorize();
    return join(this.ws.state, 'auth.json');
  }
  private readAll(options?: { signal?: AbortSignal }) {
    options?.signal?.throwIfAborted();
    const raw = boundedBytes(this.path(), 256 * 1024);
    if (!raw) return new Map<string, Credential>();
    let value: unknown;
    try {
      value = JSON.parse(raw.toString());
    } catch {
      refuse('invalid auth store');
    }
    if (!object(value) || value.version !== 1 || !object(value.credentials))
      refuse('invalid auth store');
    const map = new Map<string, Credential>();
    for (const [id, item] of Object.entries(value.credentials)) {
      if (!providerId.test(id) || !object(item)) refuse('invalid auth store');
      map.set(id, credential(item));
    }
    return map;
  }
  private writeAll(map: Map<string, Credential>) {
    const credentials: Record<string, Credential> = {};
    for (const id of [...map.keys()].sort()) credentials[id] = map.get(id)!;
    publish(
      this.path(),
      JSON.stringify({ version: 1, credentials }, null, 2) + '\n',
    );
  }
  private async serial<T>(
    options: { signal?: AbortSignal } | undefined,
    work: () => Promise<T>,
  ) {
    this.path();
    // Lock the stable identity directory, not auth.json: publish replaces the
    // file. One lease covers every provider and every process using this store.
    const fd = openSync(this.ws.state, 'r');
    try {
      await new Promise<void>((resolve, reject) => {
        // A bounded wait: a hung credential writer must not block every later
        // mutation forever without a diagnostic.
        const child = spawn('flock', ['-x', '-w', '30', '3'], {
          stdio: ['ignore', 'ignore', 'ignore', fd],
          signal: options?.signal,
        });
        child.once('error', reject);
        child.once('exit', (code) => {
          if (code === 0) resolve();
          else reject(new Error('credential writer lock unavailable'));
        });
      }).catch(() => {
        options?.signal?.throwIfAborted();
        refuse(
          'credential writer lock unavailable (requires util-linux flock or another writer holding the lock)',
        );
      });
      options?.signal?.throwIfAborted();
      return await work();
    } finally {
      closeSync(fd);
    }
  }
  async read(
    id: string,
    options?: { signal?: AbortSignal },
  ): Promise<Credential | undefined> {
    if (!providerId.test(id)) refuse('invalid provider id');
    return this.readAll(options).get(id);
  }
  async list(options?: { signal?: AbortSignal }) {
    const map = this.readAll(options);
    return [...map.keys()].sort().map((providerId): CredentialInfo => ({
      providerId,
      type: map.get(providerId)!.type,
    }));
  }
  async modify(
    id: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>,
    options?: { signal?: AbortSignal },
  ) {
    if (!providerId.test(id)) refuse('invalid provider id');
    return this.serial(options, async () => {
      const map = this.readAll(options);
      const next = await fn(map.get(id));
      options?.signal?.throwIfAborted();
      if (next === undefined) return map.get(id);
      map.set(id, credential(next));
      this.writeAll(map);
      return next;
    });
  }
  async delete(id: string, options?: { signal?: AbortSignal }) {
    if (!providerId.test(id)) refuse('invalid provider id');
    await this.serial(options, async () => {
      const map = this.readAll(options);
      if (!map.delete(id)) return;
      this.writeAll(map);
    });
  }
}
