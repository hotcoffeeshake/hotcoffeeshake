import type { Deps } from "./env.ts";
import { notify } from "./alerts.ts";
import { track } from "./analytics.ts";
import { iso } from "./config.ts";
import type { NormalizedEvent } from "./payments/types.ts";

export interface ApplyResult {
  httpStatus: number;
  body: Record<string, unknown>;
}

interface OrderRow {
  id: string;
  status: string;
  amount_cents: number;
  currency: string;
  credits: number;
  source: string;
  referrer: string;
}

/**
 * Idempotent fulfillment. The unique key is (provider, event_type, event_id).
 * A retried delivery returns 200 and does not grant a second credit.
 * Amount, currency, and mode are compared to the order this server created.
 */
export async function applyPaymentEvent(deps: Deps, event: NormalizedEvent): Promise<ApplyResult> {
  if (!event.eventId || !event.eventType) {
    return { httpStatus: 400, body: { ok: false, error: "invalid_payload" } };
  }
  const inserted = await deps.db.run(
    `INSERT INTO webhook_events (provider, event_type, event_id, outcome, created_at)
     VALUES (?, ?, ?, 'processing', ?)
     ON CONFLICT(provider, event_type, event_id) DO NOTHING`,
    event.provider,
    event.eventType,
    event.eventId,
    iso(deps.now()),
  );
  if (inserted.changes === 0) {
    const existing = await deps.db.get<{ outcome: string }>(
      `SELECT outcome FROM webhook_events WHERE provider = ? AND event_type = ? AND event_id = ?`,
      event.provider,
      event.eventType,
      event.eventId,
    );
    if (existing && existing.outcome !== "processing") {
      return { httpStatus: 200, body: { ok: true, duplicate: true } };
    }
  }

  if (event.kind === "ignored") {
    await mark(deps, event, "ignored");
    return { httpStatus: 200, body: { ok: true, ignored: true } };
  }

  if (event.mode !== deps.paymentMode) {
    await mark(deps, event, "rejected");
    return { httpStatus: 422, body: { ok: false, error: "mode_mismatch" } };
  }

  const order = event.orderId
    ? await deps.db.get<OrderRow>(`SELECT * FROM orders WHERE id = ?`, event.orderId)
    : null;
  if (!order) {
    await mark(deps, event, "rejected");
    return { httpStatus: 422, body: { ok: false, error: "unknown_order" } };
  }

  if (event.kind === "paid") {
    if (event.amountCents === null || event.amountCents !== order.amount_cents || event.currency !== order.currency) {
      await mark(deps, event, "rejected");
      return { httpStatus: 422, body: { ok: false, error: "amount_mismatch" } };
    }
    const granted = await deps.db.run(
      `UPDATE orders
       SET status = 'paid', credits = credits + 1, paid_at = ?, provider_payment_id = ?
       WHERE id = ? AND status = 'pending' AND amount_cents = ? AND currency = ?`,
      iso(deps.now()),
      event.providerPaymentId,
      order.id,
      order.amount_cents,
      order.currency,
    );
    if (granted.changes !== 1) {
      await mark(deps, event, "ignored");
      return { httpStatus: 200, body: { ok: true, duplicate: true } };
    }
    await mark(deps, event, "granted");
    await track(deps, "pay_success", {
      orderId: order.id,
      source: order.source,
      referrer: order.referrer,
      path: "/api/webhooks/" + event.provider,
    });
    await notify(deps, "paid_order", {
      orderId: order.id,
      provider: event.provider,
      amountCents: order.amount_cents,
      currency: order.currency,
    });
    return { httpStatus: 200, body: { ok: true, granted: true } };
  }

  if (event.kind === "refunded") {
    const full = event.amountCents !== null && event.amountCents >= order.amount_cents;
    await deps.db.run(
      `UPDATE orders SET status = ?, credits = CASE WHEN ? THEN 0 ELSE credits END WHERE id = ?`,
      full ? "refunded" : "refund_pending",
      full ? 1 : 0,
      order.id,
    );
    await mark(deps, event, "granted");
    return { httpStatus: 200, body: { ok: true, refunded: full } };
  }

  await mark(deps, event, "ignored");
  return { httpStatus: 200, body: { ok: true } };
}

async function mark(deps: Deps, event: NormalizedEvent, outcome: string): Promise<void> {
  await deps.db.run(
    `UPDATE webhook_events SET outcome = ? WHERE provider = ? AND event_type = ? AND event_id = ? AND outcome = 'processing'`,
    outcome,
    event.provider,
    event.eventType,
    event.eventId,
  );
}
