import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Db } from "../src/db.ts";
import { SCHEMA } from "../src/schema.ts";

export function openSqlite(path: string): Db {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new DatabaseSync(path);
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL;");
  db.exec(SCHEMA);
  return {
    async exec(sql) {
      db.exec(sql);
    },
    async all(sql, ...params) {
      return db.prepare(sql).all(...(params as never[])) as never;
    },
    async get(sql, ...params) {
      const row = db.prepare(sql).get(...(params as never[]));
      return (row ?? null) as never;
    },
    async run(sql, ...params) {
      const result = db.prepare(sql).run(...(params as never[]));
      return { changes: Number(result.changes ?? 0) };
    },
    async transaction(fn) {
      db.exec("BEGIN");
      try {
        const value = await fn();
        db.exec("COMMIT");
        return value;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
