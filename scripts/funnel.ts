import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FUNNEL } from "../src/analytics.ts";
import { openSqlite } from "./sqlite.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
const dateFlag = args.indexOf("--date");
const date = dateFlag >= 0 ? args[dateFlag + 1] : new Date().toISOString().slice(0, 10);
if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) {
  console.error("Use --date YYYY-MM-DD");
  process.exit(1);
}
const dbFlag = args.indexOf("--db");
const dbPath = dbFlag >= 0 ? args[dbFlag + 1] : process.env.DB_PATH ?? join(root, ".data", "app.sqlite");
const mode = process.env.PAYMENT_MODE === "live" ? "LIVE" : "TEST";

const db = openSqlite(dbPath);
const start = `${date}T00:00:00.000Z`;
const endDate = new Date(`${date}T00:00:00.000Z`);
endDate.setUTCDate(endDate.getUTCDate() + 1);
const end = endDate.toISOString();
const rows = await db.all<{ name: string; n: number }>(
  `SELECT name, COUNT(*) AS n FROM events WHERE created_at >= ? AND created_at < ? GROUP BY name`,
  start,
  end,
);
const counts = new Map(rows.map((row) => [row.name, Number(row.n)]));
const sources = await db.all<{ source: string; n: number }>(
  `SELECT source, COUNT(*) AS n FROM events WHERE created_at >= ? AND created_at < ? GROUP BY source ORDER BY n DESC`,
  start,
  end,
);

console.log(`Daily funnel  ${date} UTC`);
console.log(`Payment mode  ${mode}`);
for (const name of FUNNEL) {
  console.log(`${name.padEnd(18)} ${counts.get(name) ?? 0}`);
}
console.log("sources");
if (sources.length === 0) console.log("  (none)");
for (const row of sources) console.log(`  ${row.source.padEnd(16)} ${Number(row.n)}`);
