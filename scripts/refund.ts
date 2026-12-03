import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { depsFromEnv } from "../src/env.ts";
import { providerById } from "../src/payments/index.ts";
import { openSqlite } from "./sqlite.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
function flag(name: string): string {
  const index = args.indexOf(name);
  return index >= 0 ? (args[index + 1] ?? "") : "";
}

const orderId = flag("--order");
const reason = flag("--reason");
const dbPath = flag("--db") || process.env.DB_PATH || join(root, ".data", "app.sqlite");
const mode = process.env.PAYMENT_MODE === "live" ? "live" : "test";

console.log("=".repeat(56));
console.log(mode === "live" ? "PAYMENT MODE: LIVE" : "PAYMENT MODE: TEST (no live charges)");
console.log("=".repeat(56));

if (!orderId || !reason) {
  console.error("Usage: npm run refund -- --order <id> --reason \"why\"");
  process.exit(1);
}
if (mode === "live" && !args.includes("--confirm-live")) {
  console.error("Live refunds stay off until you pass --confirm-live. This does not print secrets.");
  process.exit(1);
}

const db = openSqlite(dbPath);
const deps = depsFromEnv(
  {
    PAYMENT_MODE: mode,
    WAFFO_MERCHANT_ID: process.env.WAFFO_MERCHANT_ID,
    WAFFO_PRIVATE_KEY: process.env.WAFFO_PRIVATE_KEY,
    WAFFO_PRODUCT_ID: process.env.WAFFO_PRODUCT_ID,
    PAYPAL_CLIENT_ID: process.env.PAYPAL_CLIENT_ID,
    PAYPAL_CLIENT_SECRET: process.env.PAYPAL_CLIENT_SECRET,
    STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
  },
  db,
);
const order = await db.get<{
  id: string;
  status: string;
  provider: string;
  amount_cents: number;
  currency: string;
  provider_ref: string | null;
  provider_payment_id: string | null;
}>(`SELECT id, status, provider, amount_cents, currency, provider_ref, provider_payment_id FROM orders WHERE id = ?`, orderId);

if (!order) {
  console.error("No order with that id in the local database.");
  process.exit(1);
}
if (order.status !== "paid" && order.status !== "refund_pending") {
  console.error(`Order status is ${order.status}. Refunds run against a paid order.`);
  process.exit(1);
}
const provider = providerById(order.provider);
if (!provider) {
  console.error("Unknown provider on the order.");
  process.exit(1);
}
const result = await provider.refund(
  {
    orderId: order.id,
    providerRef: order.provider_ref ?? "",
    providerPaymentId: order.provider_payment_id ?? "",
    amountCents: Number(order.amount_cents),
    currency: order.currency,
    reason,
  },
  deps,
);
if (result.status === "refused") {
  console.error(result.detail);
  process.exit(1);
}
await db.run(`UPDATE orders SET status = 'refund_pending' WHERE id = ? AND status = 'paid'`, order.id);
console.log(`Order ${order.id}`);
console.log(`Provider ${order.provider}`);
console.log(`Result ${result.status}`);
console.log(result.detail);
console.log("A signed refund webhook, when it arrives, marks the order refunded and clears unused credit.");
