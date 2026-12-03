import { createHash, createSign } from "node:crypto";
import type { Deps } from "../env.ts";
import { centsToDisplay, displayToCents } from "../money.ts";
import { verifyWaffoSignature } from "./verify.ts";
import type { CheckoutInput, CheckoutResult, NormalizedEvent, PaymentProvider, RefundInput, RefundResult } from "./types.ts";

const API = "https://api.waffo.ai";

function signBody(method: string, path: string, body: string, privateKeyPem: string, timestamp: string): string {
  const bodyHash = createHash("sha256").update(body).digest("base64");
  const canonical = `${method}\n${path}\n${timestamp}\n${bodyHash}`;
  return createSign("RSA-SHA256").update(canonical).sign(privateKeyPem).toString("base64");
}

export async function waffoPost(path: string, payload: unknown, deps: Deps): Promise<{ status: number; json: unknown }> {
  const body = JSON.stringify(payload);
  const timestamp = Math.floor(deps.now() / 1000).toString();
  const signature = signBody("POST", path, body, deps.credentials.waffoPrivateKey, timestamp);
  const response = await deps.fetchImpl(`${API}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-merchant-id": deps.credentials.waffoMerchantId,
      "x-timestamp": timestamp,
      "x-signature": signature,
    },
    body,
  });
  let json: unknown = null;
  try {
    json = await response.json();
  } catch {
    json = null;
  }
  return { status: response.status, json };
}

function configured(deps: Deps): boolean {
  return Boolean(deps.credentials.waffoMerchantId && deps.credentials.waffoPrivateKey && deps.credentials.waffoProductId);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object") return null;
  return value as Record<string, unknown>;
}

function modeOf(value: unknown): "test" | "live" | "unknown" {
  if (value === "test") return "test";
  if (value === "prod" || value === "live") return "live";
  return "unknown";
}

export const waffoProvider: PaymentProvider = {
  id: "waffo",
  label: "Card (Waffo)",

  async createCheckout(input: CheckoutInput, deps: Deps): Promise<CheckoutResult> {
    if (!configured(deps)) {
      if (deps.paymentMode !== "test" || !deps.allowMockCheckout) {
        throw new Error("waffo_not_configured");
      }
      return {
        redirectUrl: `${input.origin}/pay/mock/${input.orderId}?provider=waffo`,
        providerRef: `mock_${input.orderId}`,
      };
    }
    const path = "/v1/actions/checkout/create-session";
    const payload = {
      productId: deps.credentials.waffoProductId,
      currency: input.currency,
      priceSnapshot: {
        amount: centsToDisplay(input.amountCents),
        taxIncluded: true,
        taxCategory: "digital_goods",
      },
      orderMerchantExternalId: input.orderId,
      metadata: { order_id: input.orderId },
      successUrl: input.successUrl,
    };
    const { status, json } = await waffoPost(path, payload, deps);
    const data = asRecord(asRecord(json)?.data);
    const checkoutUrl = typeof data?.checkoutUrl === "string" ? data.checkoutUrl : "";
    const sessionId = typeof data?.sessionId === "string" ? data.sessionId : "";
    if (status < 200 || status >= 300 || !checkoutUrl) {
      throw new Error("waffo_checkout_failed");
    }
    return { redirectUrl: checkoutUrl, providerRef: sessionId };
  },

  async parseWebhook(rawBody, headers, deps) {
    const signature = headers.get("x-waffo-signature") ?? "";
    const verified = await verifyWaffoSignature(rawBody, signature, deps.keys.waffoPublicKey, deps.now());
    if (!verified) return { ok: false as const, reason: "invalid_signature" };
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return { ok: false as const, reason: "invalid_json" };
    }
    const body = asRecord(parsed);
    const data = asRecord(body?.data);
    if (!body || !data) return { ok: false as const, reason: "invalid_payload" };
    const eventType = String(body.eventType ?? "");
    const eventId = String(body.eventId ?? "");
    if (!eventType || !eventId) return { ok: false as const, reason: "invalid_payload" };
    const metadata = asRecord(data.orderMetadata);
    const orderId = String(data.orderMerchantExternalId || metadata?.order_id || "");
    const amountSource = data.chargedAmount ?? asRecord(data.listPrice)?.total ?? data.refundedAmount ?? data.amount;
    const amountCents = displayToCents(amountSource);
    let kind: NormalizedEvent["kind"] = "ignored";
    if (eventType === "order.completed") kind = "paid";
    if (eventType === "refund.succeeded") kind = "refunded";
    const event: NormalizedEvent = {
      provider: "waffo",
      eventType,
      eventId,
      kind,
      orderId,
      amountCents,
      currency: String(data.currency ?? "").toUpperCase(),
      providerPaymentId: String(data.paymentId ?? ""),
      mode: modeOf(body.mode),
    };
    return { ok: true as const, event };
  },

  async refund(input: RefundInput, deps: Deps): Promise<RefundResult> {
    if (deps.paymentMode === "live" && !configured(deps)) {
      return { status: "refused", detail: "Live refund needs Waffo credentials in the environment, not in the repo." };
    }
    if (!configured(deps) || !input.providerPaymentId || input.providerPaymentId.startsWith("mock_")) {
      return {
        status: "manual_required",
        detail:
          "No Waffo API key is configured, or this order has no payment id. In the Waffo dashboard open the test payment and issue the refund there. Then run this command again after the refund.succeeded webhook, or mark the order yourself once the dashboard shows succeeded.",
      };
    }
    const path = "/v1/actions/refund-ticket/create-ticket";
    const { status } = await waffoPost(
      path,
      {
        paymentId: input.providerPaymentId,
        reason: input.reason.slice(0, 500),
        requestedAmount: { amount: centsToDisplay(input.amountCents), currency: input.currency },
        refundTicketMerchantExternalId: `refund-${input.orderId}`.slice(0, 128),
      },
      deps,
    );
    if (status < 200 || status >= 300) {
      return { status: "manual_required", detail: `Waffo refund ticket was not accepted (HTTP ${status}). Use the dashboard.` };
    }
    return { status: "submitted", detail: "Waffo accepted the refund ticket and moved it to processing. Wait for refund.succeeded." };
  },
};
