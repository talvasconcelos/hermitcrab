import { appendFileSync, readdirSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { folder, refuse, stat } from './workspace.js';

export type AuditValue = string | number | boolean | null;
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

  record(name: string, fields: Record<string, AuditValue | undefined> = {}) {
    if (!event.test(name)) refuse('invalid audit event');
    const row: Record<string, AuditValue> = {
      ts: new Date().toISOString(),
      event: name,
    };
    for (const [key, item] of Object.entries(fields)) {
      if (item === undefined) continue;
      if (!field.test(key)) refuse('invalid audit field');
      if (typeof item === 'string') {
        if (/[\u0000-\u001f\u007f]/u.test(item)) refuse('invalid audit value');
        const limit =
          name === 'tool.egress' ? (egressLimits[key] ?? maxValue) : maxValue;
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
      stat(path);
      this.rotate(path, Buffer.byteLength(line));
      appendFileSync(path, line, { mode: 0o600 });
    } catch {
      refuse('audit trail unavailable');
    }
  }

  private rotate(path: string, incoming: number) {
    const info = stat(path);
    if (!info || info.size + incoming <= this.maxBytes) return;
    const dir = folder(join(this.dir, 'archive'), true);
    const stamp = new Date().toISOString().replace(/[^0-9A-Za-z]/gu, '');
    let name = `audit-${stamp}.jsonl`;
    for (let n = 1; stat(join(dir, name)); n++)
      name = `audit-${stamp}-${n}.jsonl`;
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
