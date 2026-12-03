export interface Db {
  exec(sql: string): Promise<void>;
  all<T>(sql: string, ...params: unknown[]): Promise<T[]>;
  get<T>(sql: string, ...params: unknown[]): Promise<T | null>;
  run(sql: string, ...params: unknown[]): Promise<{ changes: number }>;
  transaction<T>(fn: () => Promise<T>): Promise<T>;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  all<T>(): Promise<{ results: T[] }>;
  first<T>(): Promise<T | null>;
  run(): Promise<{ meta: { changes?: number } }>;
}

export interface D1Like {
  prepare(sql: string): D1PreparedStatement;
  exec(sql: string): Promise<unknown>;
  batch(statements: D1PreparedStatement[]): Promise<Array<{ meta?: { changes?: number } }>>;
}

export function adaptD1(d1: D1Like): Db {
  return {
    async exec(sql) {
      await d1.exec(sql);
    },
    async all(sql, ...params) {
      const result = await d1.prepare(sql).bind(...params).all<Record<string, unknown>>();
      return (result.results ?? []) as never;
    },
    async get(sql, ...params) {
      const row = await d1.prepare(sql).bind(...params).first<Record<string, unknown>>();
      return (row ?? null) as never;
    },
    async run(sql, ...params) {
      const result = await d1.prepare(sql).bind(...params).run();
      return { changes: result.meta?.changes ?? 0 };
    },
    async transaction(fn) {
      // D1 has no interactive transaction. Callers that must be atomic use
      // single statements with WHERE guards. This wrapper still runs the
      // function so local and remote paths share call sites.
      return fn();
    },
  };
}
