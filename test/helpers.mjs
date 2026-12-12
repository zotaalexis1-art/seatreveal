import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

// Minimal D1-compatible wrapper over node:sqlite so ledger/entitlement logic is
// tested against a real SQLite database (real UNIQUE/CHECK/atomic semantics).
export function fakeD1() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../drizzle/0000_seatreveal_studio_guest_uses.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../drizzle/0001_monetization.sql', import.meta.url), 'utf8'));
  return {
    prepare(sql) {
      return {
        bind(...params) {
          return {
            async run() {
              const statement = sqlite.prepare(sql);
              const result = statement.run(...params);
              return { success: true, meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
            },
            async first() {
              const statement = sqlite.prepare(sql);
              return statement.get(...params) ?? null;
            },
            async all() {
              const statement = sqlite.prepare(sql);
              return { results: statement.all(...params) };
            }
          };
        }
      };
    }
  };
}

export const env = (db) => ({ DB: db, LEAD_RECIPIENT: '' });
