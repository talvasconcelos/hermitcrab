import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { folder, refuse, stat } from './workspace.js';

export type AuditValue = string | number | boolean | null;
export const debugEnabled = () => process.env.HERMITCRAB_DEBUG === '1';

let build: string | undefined;
function debugBuild() {
  if (build === undefined) {
    try {
      const raw: unknown = JSON.parse(
        readFileSync(new URL('./build.json', import.meta.url), 'utf8'),
      );
      if (typeof raw === 'string' && raw.trim()) build = raw;
    } catch {
      // The audit trail must keep working when the build stamp is unavailable.
    }
  }
  return build;
}
const event = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/u;
const field = /^[a-z][a-z0-9_]{0,47}$/u;
const archive = /^audit-[0-9A-Za-z]+(?:-[0-9]+)?\.jsonl$/u;
const maxValue = 200;
const egressLimits: Record<string, number> = { query: 500, host: 253 };

// Append-only JSONL evidence for owner and model actions. Web egress records the
// authorized search phrase or URL host. Other rows carry metadata and digests,
// never fact bodies, prompts, raw tool arguments or credentials. A mutation is
// recorded before it runs, so an unavailable trail blocks it.
export class Audit {
  constructor(
    readonly dir: string,
    readonly maxBytes = 256 * 1024,
    readonly maxArchives = 5,
  ) {}

  private file(create = false) {
    return join(create ? folder(this.dir, true) : this.dir, 'audit.jsonl');
  }

  record(
    name: string,
    fields: Record<string, AuditValue | readonly string[] | undefined> = {},
  ) {
    if (!event.test(name)) refuse('invalid audit event');
    const row: Record<string, AuditValue | readonly string[]> = {
      ts: new Date().toISOString(),
      event: name,
      ...(debugEnabled() ? { build: debugBuild() } : {}),
    };
    for (const [key, item] of Object.entries(fields)) {
      if (item === undefined) continue;
      if (!field.test(key)) refuse('invalid audit field');
      if (key === 'keys' && Array.isArray(item)) {
        if (
          item.length > 64 ||
          item.some(
            (key) =>
              typeof key !== 'string' ||
              !/^[a-zA-Z_][a-zA-Z0-9_-]{0,47}$/u.test(key),
          )
        )
          refuse('invalid audit argument keys');
        row[key] = item;
      } else if (typeof item === 'string') {
        if (/[\u0000-\u001f\u007f]/u.test(item)) refuse('invalid audit value');
        const limit =
          name === 'tool.egress' && Object.hasOwn(egressLimits, key)
            ? egressLimits[key]
            : maxValue;
        row[key] = item.slice(0, limit);
      } else if (typeof item === 'number') {
        if (!Number.isFinite(item)) refuse('invalid audit value');
        row[key] = item;
      } else if (typeof item === 'boolean' || item === null) row[key] = item;
      else refuse('invalid audit value');
    }
    const line = `${JSON.stringify(row)}\n`;
    if (Buffer.byteLength(line) > this.maxBytes)
      refuse('audit row exceeds the trail size limit');
    try {
      const path = this.file(true);
      this.rotate(path, Buffer.byteLength(line));
      const fd = openSync(
        path,
        constants.O_WRONLY |
          constants.O_CREAT |
          constants.O_APPEND |
          constants.O_NOFOLLOW,
        0o600,
      );
      try {
        const info = fstatSync(fd);
        if (!info.isFile() || info.nlink !== 1) refuse('unsafe workspace path');
        fchmodSync(fd, 0o600);
        writeFileSync(fd, line);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    } catch {
      refuse('audit trail unavailable');
    }
  }

  diagnostic(name: string, fields: Record<string, AuditValue | undefined>) {
    if (!debugEnabled()) return;
    try {
      this.record(name, fields);
    } catch {
      // Additional diagnostics must never prevent a reply or recovery.
    }
  }

  private rotate(path: string, incoming: number) {
    const info = stat(path);
    if (!info || info.size + incoming <= this.maxBytes) return;
    const dir = folder(join(this.dir, 'archive'), true);
    const stamp = new Date().toISOString().replace(/[^0-9A-Za-z]/gu, '');
    let n = 0;
    let name = `audit-${stamp}-${String(n).padStart(4, '0')}.jsonl`;
    while (stat(join(dir, name)))
      name = `audit-${stamp}-${String(++n).padStart(4, '0')}.jsonl`;
    renameSync(path, join(dir, name));
    const names = readdirSync(dir)
      .filter((name) => archive.test(name))
      .sort();
    for (const name of names.slice(
      0,
      Math.max(0, names.length - this.maxArchives),
    ))
      unlinkSync(join(dir, name));
  }
}
