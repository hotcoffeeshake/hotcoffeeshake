import type { Deps } from "../env.ts";
import { displayToCents } from "../money.ts";
import { verifyStripeSignature } from "./verify.ts";
import type { NormalizedEvent, PaymentProvider, RefundResult } from "./types.ts";

/**
 * Stripe Checkout, kept out of the default path.
 * To make Stripe the card provider, change the export in ./card.ts.
 * Amounts are set here on the server (price_data.unit_amount), never taken from the browser.
 */

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object") return null;
  return value as Record<string, unknown>;
}

function configured(deps: Deps): boolean {
  return Boolean(deps.credentials.stripeSecretKey);
}

function keyMatchesMode(secret: string, mode: "test" | "live"): boolean {
  if (mode === "test") return secret.startsWith("sk_test_") || secret.startsWith("rk_test_");
  return secret.startsWith("sk_live_") || secret.startsWith("rk_live_");
}

export const stripeProvider: PaymentProvider = {
  id: "stripe",
  label: "Card (Stripe)",

  async createCheckout(input, deps) {
    if (!configured(deps)) {
      if (deps.paymentMode !== "test" || !deps.allowMockCheckout) throw new Error("stripe_not_configured");
      return {
        redirectUrl: `${input.origin}/pay/mock/${input.orderId}?provider=stripe`,
        providerRef: `mock_${input.orderId}`,
      };
    }
    if (!keyMatchesMode(deps.credentials.stripeSecretKey, deps.paymentMode)) {
      throw new Error("stripe_key_mode_mismatch");
    }
    const body = new URLSearchParams();
    body.set("mode", "payment");
    body.set("success_url", input.successUrl);
    body.set("cancel_url", input.cancelUrl);
    body.set("client_reference_id", input.orderId);
    body.set("metadata[order_id]", input.orderId);
    body.set("line_items[0][quantity]", "1");
    body.set("line_items[0][price_data][currency]", "usd");
    body.set("line_items[0][price_data][unit_amount]", String(input.amountCents));
    body.set("line_items[0][price_data][product_data][name]", input.description.slice(0, 120));
    const response = await deps.fetchImpl("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        authorization: `Bearer ${deps.credentials.stripeSecretKey}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body,
    });
    const json = asRecord(await response.json());
    const url = json && typeof json.url === "string" ? json.url : "";
    const id = json && typeof json.id === "string" ? json.id : "";
    if (!response.ok || !url || !id) throw new Error("stripe_checkout_failed");
    return { redirectUrl: url, providerRef: id };
  },

  async parseWebhook(rawBody, headers, deps) {
    const signature = headers.get("stripe-signature") ?? "";
    const verified = await verifyStripeSignature(rawBody, signature, deps.keys.stripeWebhookSecret, deps.now());
    if (!verified) return { ok: false as const, reason: "invalid_signature" };
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return { ok: false as const, reason: "invalid_json" };
    }
    const body = asRecord(parsed);
    const data = asRecord(body?.data);
    const object = asRecord(data?.object);
    if (!body || !object) return { ok: false as const, reason: "invalid_payload" };
    const eventType = String(body.type ?? "");
    const eventId = String(body.id ?? "");
    const metadata = asRecord(object.metadata);
    const orderId = String(object.client_reference_id || metadata?.order_id || "");
    let kind: NormalizedEvent["kind"] = "ignored";
    let amountCents: number | null = null;
    if (eventType === "checkout.session.completed" && object.payment_status === "paid") {
      kind = "paid";
      amountCents = typeof object.amount_total === "number" ? object.amount_total : displayToCents(object.amount_total);
    }
    if (eventType === "charge.refunded") {
      kind = "refunded";
      amountCents = typeof object.amount_refunded === "number" ? object.amount_refunded : null;
    }
    const mode = object.livemode === true || body.livemode === true ? "live" : "test";
    const paymentIntent = typeof object.payment_intent === "string" ? object.payment_intent : "";
    return {
      ok: true as const,
      event: {
        provider: "stripe",
        eventType,
        eventId,
        kind,
        orderId,
        amountCents,
        currency: String(object.currency ?? "USD").toUpperCase(),
        providerPaymentId: paymentIntent,
        mode,
      },
    };
  },

  async refund(input, deps): Promise<RefundResult> {
    if (!configured(deps) || !input.providerPaymentId || input.providerPaymentId.startsWith("mock_")) {
      return {
        status: "manual_required",
        detail:
          "Stripe is not configured, or this order has no payment intent. Refund it from the Stripe dashboard in the same mode (test or live) as the charge.",
      };
    }
    if (!keyMatchesMode(deps.credentials.stripeSecretKey, deps.paymentMode)) {
      return { status: "refused", detail: "Stripe key does not match PAYMENT_MODE." };
    }
    const body = new URLSearchParams();
    body.set("payment_intent", input.providerPaymentId);
    body.set("amount", String(input.amountCents));
    const response = await deps.fetchImpl("https://api.stripe.com/v1/refunds", {
      method: "POST",
      headers: {
        authorization: `Bearer ${deps.credentials.stripeSecretKey}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body,
    });
    if (!response.ok) return { status: "manual_required", detail: `Stripe refund was not accepted (HTTP ${response.status}).` };
    return { status: "submitted", detail: "Stripe accepted the refund." };
  },
};
