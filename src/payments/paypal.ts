import type { Deps } from "../env.ts";
import { centsToDisplay, displayToCents } from "../money.ts";
import { paypalCertUrlAllowed, verifyPaypalSignature } from "./verify.ts";
import type { CheckoutInput, NormalizedEvent, PaymentProvider, RefundResult } from "./types.ts";

function baseUrl(deps: Deps): string {
  return deps.paymentMode === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object") return null;
  return value as Record<string, unknown>;
}

async function accessToken(deps: Deps): Promise<string> {
  const basic = btoa(`${deps.credentials.paypalClientId}:${deps.credentials.paypalClientSecret}`);
  const response = await deps.fetchImpl(`${baseUrl(deps)}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      authorization: `Basic ${basic}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  const json = asRecord(await response.json());
  const token = json && typeof json.access_token === "string" ? json.access_token : "";
  if (!token) throw new Error("paypal_auth_failed");
  return token;
}

function configured(deps: Deps): boolean {
  return Boolean(deps.credentials.paypalClientId && deps.credentials.paypalClientSecret);
}

export const paypalProvider: PaymentProvider = {
  id: "paypal",
  label: "PayPal",

  async createCheckout(input: CheckoutInput, deps: Deps) {
    if (!configured(deps)) {
      if (deps.paymentMode !== "test" || !deps.allowMockCheckout) throw new Error("paypal_not_configured");
      return {
        redirectUrl: `${input.origin}/pay/mock/${input.orderId}?provider=paypal`,
        providerRef: `mock_${input.orderId}`,
      };
    }
    const token = await accessToken(deps);
    const response = await deps.fetchImpl(`${baseUrl(deps)}/v2/checkout/orders`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        intent: "CAPTURE",
        purchase_units: [
          {
            custom_id: input.orderId,
            invoice_id: input.orderId.slice(0, 127),
            description: input.description.slice(0, 127),
            amount: { currency_code: input.currency, value: centsToDisplay(input.amountCents) },
          },
        ],
        payment_source: {
          paypal: {
            experience_context: {
              shipping_preference: "NO_SHIPPING",
              user_action: "PAY_NOW",
              return_url: input.successUrl,
              cancel_url: input.cancelUrl,
            },
          },
        },
      }),
    });
    const json = asRecord(await response.json());
    const links = Array.isArray(json?.links) ? json.links : [];
    const approve = links
      .map((link) => asRecord(link))
      .find((link) => link && (link.rel === "payer-action" || link.rel === "approve"));
    const href = approve && typeof approve.href === "string" ? approve.href : "";
    const id = json && typeof json.id === "string" ? json.id : "";
    if (!response.ok || !href || !id) throw new Error("paypal_checkout_failed");
    return { redirectUrl: href, providerRef: id };
  },

  async parseWebhook(rawBody, headers, deps) {
    const transmissionId = headers.get("paypal-transmission-id") ?? "";
    const transmissionTime = headers.get("paypal-transmission-time") ?? "";
    const signature = headers.get("paypal-transmission-sig") ?? "";
    const certUrl = headers.get("paypal-cert-url") ?? "";
    const webhookId = deps.keys.paypalWebhookId;
    let publicKey = deps.keys.paypalPublicKey;
    if (!publicKey && certUrl) {
      if (!paypalCertUrlAllowed(certUrl, deps.paymentMode)) {
        return { ok: false as const, reason: "invalid_signature" };
      }
      publicKey = await downloadPaypalPublicKey(certUrl, deps);
    }
    const verified = await verifyPaypalSignature({
      rawBody,
      transmissionId,
      transmissionTime,
      signature,
      webhookId,
      publicKeyPem: publicKey,
    });
    if (!verified) return { ok: false as const, reason: "invalid_signature" };
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return { ok: false as const, reason: "invalid_json" };
    }
    const body = asRecord(parsed);
    const resource = asRecord(body?.resource);
    if (!body || !resource) return { ok: false as const, reason: "invalid_payload" };
    const eventType = String(body.event_type ?? "");
    const eventId = String(body.id ?? "");
    const amount = asRecord(resource.amount);
    const orderId = String(resource.custom_id || resource.invoice_id || "");
    let kind: NormalizedEvent["kind"] = "ignored";
    if (eventType === "PAYMENT.CAPTURE.COMPLETED") kind = "paid";
    if (eventType === "PAYMENT.CAPTURE.REFUNDED") kind = "refunded";
    const sandboxCert = certUrl.includes("sandbox");
    const mode = certUrl ? (sandboxCert ? "test" : "live") : deps.paymentMode;
    return {
      ok: true as const,
      event: {
        provider: "paypal",
        eventType,
        eventId,
        kind,
        orderId,
        amountCents: displayToCents(amount?.value),
        currency: String(amount?.currency_code ?? "").toUpperCase(),
        providerPaymentId: String(resource.id ?? ""),
        mode,
      },
    };
  },

  async refund(input, deps): Promise<RefundResult> {
    if (!configured(deps) || !input.providerPaymentId || input.providerPaymentId.startsWith("mock_")) {
      return {
        status: "manual_required",
        detail:
          "No PayPal sandbox credentials are configured, or this order has no capture id. Refund the capture from the PayPal developer dashboard, in the same sandbox app that took the payment.",
      };
    }
    if (deps.paymentMode === "test" && deps.credentials.paypalClientId.startsWith("live")) {
      return { status: "refused", detail: "Refusing a PayPal call that does not look like sandbox while mode is test." };
    }
    const token = await accessToken(deps);
    const response = await deps.fetchImpl(`${baseUrl(deps)}/v2/payments/captures/${encodeURIComponent(input.providerPaymentId)}/refund`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        amount: { value: centsToDisplay(input.amountCents), currency_code: input.currency },
        note_to_payer: input.reason.slice(0, 255),
      }),
    });
    if (!response.ok) {
      return { status: "manual_required", detail: `PayPal refund was not accepted (HTTP ${response.status}).` };
    }
    return { status: "submitted", detail: "PayPal accepted the refund. Wait for PAYMENT.CAPTURE.REFUNDED." };
  },
};

async function downloadPaypalPublicKey(certUrl: string, deps: Deps): Promise<string> {
  const response = await deps.fetchImpl(certUrl, { method: "GET" });
  if (!response.ok) return "";
  const pem = await response.text();
  if (!pem.includes("BEGIN CERTIFICATE")) return "";
  try {
    const { X509Certificate } = await import("node:crypto");
    const cert = new X509Certificate(pem);
    return cert.publicKey.export({ type: "spki", format: "pem" }).toString();
  } catch {
    return "";
  }
}
