import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { MemoryEntrySchema, type MemoryBackend, type MemoryEntry } from 'agent-ai-execution';
import { AgentError } from '../types.js';

/** Development-only memory storage, next to the run records. Product storage belongs to Rust Core. */
export class SqliteMemoryBackend implements MemoryBackend {
  private db: DatabaseSync;
  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    try {
      this.db.exec(`PRAGMA busy_timeout = 5000; CREATE TABLE IF NOT EXISTS memory_entries (
        id TEXT PRIMARY KEY, updated_at TEXT NOT NULL, entry TEXT NOT NULL) STRICT;`);
    } catch (e) { this.db.close(); throw e; }
  }
  private parse(text: string): MemoryEntry {
    const parsed = MemoryEntrySchema.safeParse(JSON.parse(text));
    if (!parsed.success) throw new AgentError('메모리 DB에 형식이 맞지 않는 항목이 있습니다.');
    return parsed.data;
  }
  get(id: string) {
    const row = this.db.prepare('SELECT entry FROM memory_entries WHERE id = ?').get(id);
    return row ? this.parse(String(row.entry)) : undefined;
  }
  put(entry: MemoryEntry) {
    this.db.prepare(`INSERT INTO memory_entries (id, updated_at, entry) VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, entry = excluded.entry`)
      .run(entry.id, new Date().toISOString(), JSON.stringify(entry));
  }
  all() { return this.db.prepare('SELECT entry FROM memory_entries ORDER BY id').all().map(r => this.parse(String(r.entry))); }
  close() { this.db.close(); }
}
