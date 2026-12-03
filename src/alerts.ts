import type { Deps } from "./env.ts";
import { iso } from "./config.ts";

export type AlertKind = "paid_order" | "deliver_fail" | "signature_failure" | "spend_cap";

/** Operator webhook. Payloads carry ids and amounts only — never prompts, emails, or secrets. */
export async function notify(
  deps: Deps,
  kind: AlertKind,
  fields: Record<string, string | number | boolean>,
): Promise<void> {
  const payload = JSON.stringify({
    alert: kind,
    paymentMode: deps.paymentMode,
    ...fields,
    at: iso(deps.now()),
  });
  await deps.db.run(
    `INSERT INTO alerts (kind, payload, delivered, created_at) VALUES (?, ?, 0, ?)`,
    kind,
    payload,
    iso(deps.now()),
  );
  if (!deps.alertWebhookUrl) return;
  try {
    const response = await deps.fetchImpl(deps.alertWebhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: payload,
    });
    if (response.ok) {
      await deps.db.run(
        `UPDATE alerts SET delivered = 1 WHERE id = (SELECT MAX(id) FROM alerts WHERE kind = ? AND payload = ?)`,
        kind,
        payload,
      );
    }
  } catch {
    // The user-facing request still finishes. The alerts row stays undelivered.
  }
}
