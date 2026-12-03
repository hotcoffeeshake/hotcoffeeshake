import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { siteConfig } from "../site.config.ts";
import { handle } from "../src/app.ts";
import type { Db } from "../src/db.ts";
import { depsFromEnv, type Deps } from "../src/env.ts";
import { crc32 } from "../src/payments/verify.ts";
import { SCHEMA } from "../src/schema.ts";
import { makeKeys, signPaypal, signStripe, signWaffo, type TestKeys } from "../scripts/keys.ts";
import { openSqlite } from "../scripts/sqlite.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const NOW = Date.parse("2026-12-03T12:00:00.000Z");

function boot(): { deps: Deps; db: Db; keys: TestKeys } {
  const keys = makeKeys();
  const db = openSqlite(":memory:");
  const deps = depsFromEnv({ PAYMENT_MODE: "test" }, db, {
    allowMockCheckout: true,
    config: siteConfig,
    now: () => NOW,
    fetchImpl: async () => {
      throw new Error("network disabled");
    },
    keys: {
      waffoPublicKey: keys.waffoPublicKey,
      paypalWebhookId: keys.paypalWebhookId,
      paypalPublicKey: keys.paypalPublicKey,
      stripeWebhookSecret: keys.stripeSecret,
    },
    signMockWaffo: (body, timestamp) => signWaffo(keys.waffoPrivateKey, body, timestamp),
  });
  return { deps, db, keys };
}

async function send(deps: Deps, path: string, init: RequestInit = {}): Promise<Response> {
  return handle(new Request(`http://local.test${path}`, init), deps);
}

function form(body: Record<string, string>): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  };
}

async function createOrder(deps: Deps): Promise<{ id: string; amount_cents: number }> {
  const response = await send(
    deps,
    "/api/checkout",
    form({ provider: "waffo", prompt: "a pine branch on a table", amountCents: "1", source: "newsletter" }),
  );
  assert.equal(response.status, 303);
  const order = await deps.db.get<{ id: string; amount_cents: number; source: string }>(
    `SELECT id, amount_cents, source FROM orders ORDER BY created_at DESC LIMIT 1`,
  );
  assert.ok(order);
  assert.equal(Number(order.amount_cents), siteConfig.priceCents);
  assert.notEqual(Number(order.amount_cents), 1);
  assert.equal(order.source, "newsletter");
  return { id: order.id, amount_cents: Number(order.amount_cents) };
}

function waffoBody(orderId: string, eventId: string, amount: string): string {
  return JSON.stringify({
    id: eventId,
    timestamp: "2026-12-03T12:00:00.000Z",
    eventType: "order.completed",
    eventId,
    mode: "test",
    data: {
      orderMerchantExternalId: orderId,
      orderMetadata: { order_id: orderId },
      currency: "USD",
      chargedAmount: amount,
      amount,
      paymentId: eventId,
      paymentStatus: "succeeded",
    },
  });
}

async function postWaffo(deps: Deps, keys: TestKeys, raw: string): Promise<Response> {
  return send(deps, "/api/webhooks/waffo", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-waffo-signature": signWaffo(keys.waffoPrivateKey, raw, NOW),
    },
    body: raw,
  });
}

test("schema file matches the migration", () => {
  const migration = readFileSync(join(root, "migrations", "0001_init.sql"), "utf8").trim();
  assert.equal(migration, SCHEMA.trim());
});

test("crc32 matches the known vector PayPal uses", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
});

test("payment success grants one credit and ignores a client-supplied amount", async () => {
  const { deps, db, keys } = boot();
  const order = await createOrder(deps);
  const raw = waffoBody(order.id, "evt_paid", "1.00");
  const response = await postWaffo(deps, keys, raw);
  assert.equal(response.status, 200);
  const body = (await response.json()) as { granted?: boolean };
  assert.equal(body.granted, true);
  const paid = await db.get<{ status: string; credits: number }>(`SELECT status, credits FROM orders WHERE id = ?`, order.id);
  assert.equal(paid?.status, "paid");
  assert.equal(Number(paid?.credits), 1);
  const alerts = await db.all<{ kind: string; payload: string }>(`SELECT kind, payload FROM alerts`);
  assert.equal(alerts.filter((row) => row.kind === "paid_order").length, 1);
  assert.equal(alerts.some((row) => row.payload.includes("a pine branch")), false);
  const funnel = await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM events WHERE name = 'pay_success'`);
  assert.equal(Number(funnel?.n), 1);
});

test("duplicate webhook does not grant a second credit", async () => {
  const { deps, db, keys } = boot();
  const order = await createOrder(deps);
  const raw = waffoBody(order.id, "evt_once", "1.00");
  assert.equal((await postWaffo(deps, keys, raw)).status, 200);
  const again = await postWaffo(deps, keys, raw);
  assert.equal(again.status, 200);
  const body = (await again.json()) as { duplicate?: boolean };
  assert.equal(body.duplicate, true);
  const paid = await db.get<{ credits: number }>(`SELECT credits FROM orders WHERE id = ?`, order.id);
  assert.equal(Number(paid?.credits), 1);
  const alerts = await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM alerts WHERE kind = 'paid_order'`);
  assert.equal(Number(alerts?.n), 1);
});

test("forged signature is rejected and grants nothing", async () => {
  const { deps, db, keys } = boot();
  const order = await createOrder(deps);
  const raw = waffoBody(order.id, "evt_forged", "1.00");
  const response = await send(deps, "/api/webhooks/waffo", {
    method: "POST",
    headers: { "content-type": "application/json", "x-waffo-signature": `t=${NOW},v1=AAAA` },
    body: raw,
  });
  assert.equal(response.status, 401);
  const paid = await db.get<{ status: string; credits: number }>(`SELECT status, credits FROM orders WHERE id = ?`, order.id);
  assert.equal(paid?.status, "pending");
  assert.equal(Number(paid?.credits), 0);
  const alerts = await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM alerts WHERE kind = 'signature_failure'`);
  assert.equal(Number(alerts?.n), 1);
  assert.ok(keys.waffoPublicKey.includes("BEGIN PUBLIC KEY"));
});

test("tampered amount does not grant a credit", async () => {
  const { deps, db, keys } = boot();
  const order = await createOrder(deps);
  const raw = waffoBody(order.id, "evt_cheap", "0.01");
  const response = await postWaffo(deps, keys, raw);
  assert.equal(response.status, 422);
  const body = (await response.json()) as { error?: string };
  assert.equal(body.error, "amount_mismatch");
  const paid = await db.get<{ status: string; credits: number }>(`SELECT status, credits FROM orders WHERE id = ?`, order.id);
  assert.equal(paid?.status, "pending");
  assert.equal(Number(paid?.credits), 0);
});

test("credit is restored when generation fails", async () => {
  const { deps, db, keys } = boot();
  const order = await createOrder(deps);
  const raw = waffoBody(order.id, "evt_deliver", "1.00");
  assert.equal((await postWaffo(deps, keys, raw)).status, 200);
  const response = await send(
    deps,
    `/o/${order.id}/generate`,
    form({ prompt: "a red wool scarf", simulate: "failure" }),
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /credit was restored/);
  const paid = await db.get<{ credits: number }>(`SELECT credits FROM orders WHERE id = ?`, order.id);
  assert.equal(Number(paid?.credits), 1);
  const generation = await db.get<{ status: string; credit_restored: number }>(
    `SELECT status, credit_restored FROM generations WHERE order_id = ?`,
    order.id,
  );
  assert.equal(generation?.status, "failed");
  assert.equal(Number(generation?.credit_restored), 1);
  const alerts = await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM alerts WHERE kind = 'deliver_fail'`);
  assert.equal(Number(alerts?.n), 1);
});

test("timeout restores the credit the same way", async () => {
  const { deps, db, keys } = boot();
  const order = await createOrder(deps);
  assert.equal((await postWaffo(deps, keys, waffoBody(order.id, "evt_timeout", "1.00"))).status, 200);
  await send(deps, `/o/${order.id}/generate`, form({ prompt: "a paper star", simulate: "timeout" }));
  const paid = await db.get<{ credits: number }>(`SELECT credits FROM orders WHERE id = ?`, order.id);
  assert.equal(Number(paid?.credits), 1);
});

test("daily spend cap stops free runs and still serves a paid order", async () => {
  const { deps, db, keys } = boot();
  const first = await send(deps, "/api/start", form({ prompt: "a paper star", simulate: "success" }));
  assert.match(await first.text(), /Mock result/);
  const second = await send(deps, "/api/start", form({ prompt: "another paper star", simulate: "success" }));
  assert.match(await second.text(), /paused today/);
  const notices = await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM alerts WHERE kind = 'spend_cap'`);
  assert.equal(Number(notices?.n), 1);
  const order = await createOrder(deps);
  assert.equal((await postWaffo(deps, keys, waffoBody(order.id, "evt_paid_after_cap", "1.00"))).status, 200);
  const paidRun = await send(deps, `/o/${order.id}/generate`, form({ prompt: "a paid paper star", simulate: "success" }));
  assert.match(await paidRun.text(), /Mock result/);
  const credits = await db.get<{ credits: number }>(`SELECT credits FROM orders WHERE id = ?`, order.id);
  assert.equal(Number(credits?.credits), 0);
});

test("paypal and stripe webhooks verify before granting", async () => {
  const { deps, db, keys } = boot();
  const orderId = "paypalorderpaypalorderpaypalorder12";
  await db.run(
    `INSERT INTO orders (id, status, provider, amount_cents, currency, credits, prompt_draft, source, referrer, created_at)
     VALUES (?, 'pending', 'paypal', 100, 'USD', 0, '', 'direct', '', '2026-12-03T12:00:00.000Z')`,
    orderId,
  );
  const raw = JSON.stringify({
    id: "WH-1",
    event_type: "PAYMENT.CAPTURE.COMPLETED",
    resource: { id: "CAP-1", custom_id: orderId, amount: { currency_code: "USD", value: "1.00" } },
  });
  const forged = await send(deps, "/api/webhooks/paypal", {
    method: "POST",
    headers: {
      "paypal-transmission-id": "tx",
      "paypal-transmission-time": "2026-12-03T12:00:00.000Z",
      "paypal-transmission-sig": "AAAA",
      "paypal-cert-url": "https://api-m.sandbox.paypal.com/v1/notifications/certs/CERT",
    },
    body: raw,
  });
  assert.equal(forged.status, 401);
  const signature = signPaypal(keys.paypalPrivateKey, keys.paypalWebhookId, raw, "tx", "2026-12-03T12:00:00.000Z");
  const ok = await send(deps, "/api/webhooks/paypal", {
    method: "POST",
    headers: {
      "paypal-transmission-id": "tx",
      "paypal-transmission-time": "2026-12-03T12:00:00.000Z",
      "paypal-transmission-sig": signature,
      "paypal-cert-url": "https://api-m.sandbox.paypal.com/v1/notifications/certs/CERT",
    },
    body: raw,
  });
  assert.equal(ok.status, 200);
  const paypalOrder = await db.get<{ credits: number }>(`SELECT credits FROM orders WHERE id = ?`, orderId);
  assert.equal(Number(paypalOrder?.credits), 1);

  const stripeOrder = "stripeorderstripeorderstripeorder12";
  await db.run(
    `INSERT INTO orders (id, status, provider, amount_cents, currency, credits, prompt_draft, source, referrer, created_at)
     VALUES (?, 'pending', 'stripe', 100, 'USD', 0, '', 'direct', '', '2026-12-03T12:00:00.000Z')`,
    stripeOrder,
  );
  const stripeRaw = JSON.stringify({
    id: "evt_1",
    type: "checkout.session.completed",
    livemode: false,
    data: {
      object: {
        client_reference_id: stripeOrder,
        amount_total: 100,
        currency: "usd",
        payment_status: "paid",
        payment_intent: "pi_test",
        livemode: false,
      },
    },
  });
  const badStripe = await send(deps, "/api/webhooks/stripe", {
    method: "POST",
    headers: { "stripe-signature": `t=${Math.floor(NOW / 1000)},v1=${"ab".repeat(32)}` },
    body: stripeRaw,
  });
  assert.equal(badStripe.status, 401);
  const goodStripe = await send(deps, "/api/webhooks/stripe", {
    method: "POST",
    headers: { "stripe-signature": signStripe(keys.stripeSecret, stripeRaw, Math.floor(NOW / 1000)) },
    body: stripeRaw,
  });
  assert.equal(goodStripe.status, 200);
  const stripePaid = await db.get<{ credits: number }>(`SELECT credits FROM orders WHERE id = ?`, stripeOrder);
  assert.equal(Number(stripePaid?.credits), 1);
});
