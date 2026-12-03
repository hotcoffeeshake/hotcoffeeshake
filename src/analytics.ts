import type { Deps } from "./env.ts";
import { iso } from "./config.ts";

export const FUNNEL = [
  "visit",
  "start",
  "click_pay",
  "pay_success",
  "deliver_success",
  "deliver_fail",
] as const;

export type FunnelEvent = (typeof FUNNEL)[number];

export async function track(
  deps: Deps,
  name: FunnelEvent,
  input: { orderId?: string | null; source: string; referrer: string; path: string },
): Promise<void> {
  await deps.db.run(
    `INSERT INTO events (name, order_id, source, referrer, path, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    name,
    input.orderId ?? null,
    input.source,
    input.referrer,
    input.path,
    iso(deps.now()),
  );
}
