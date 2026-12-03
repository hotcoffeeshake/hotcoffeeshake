import type { Deps } from "../env.ts";

export type ProviderId = "waffo" | "paypal" | "stripe";

export interface CheckoutInput {
  orderId: string;
  amountCents: number;
  currency: "USD";
  description: string;
  successUrl: string;
  cancelUrl: string;
  origin: string;
}

export interface CheckoutResult {
  redirectUrl: string;
  providerRef: string;
}

export interface NormalizedEvent {
  provider: ProviderId;
  eventType: string;
  eventId: string;
  kind: "paid" | "refunded" | "ignored";
  orderId: string;
  amountCents: number | null;
  currency: string;
  providerPaymentId: string;
  mode: "test" | "live" | "unknown";
}

export interface RefundInput {
  orderId: string;
  providerRef: string;
  providerPaymentId: string;
  amountCents: number;
  currency: string;
  reason: string;
}

export interface RefundResult {
  status: "submitted" | "manual_required" | "refused";
  detail: string;
}

export interface PaymentProvider {
  id: ProviderId;
  label: string;
  createCheckout(input: CheckoutInput, deps: Deps): Promise<CheckoutResult>;
  parseWebhook(
    rawBody: string,
    headers: Headers,
    deps: Deps,
  ): Promise<{ ok: true; event: NormalizedEvent } | { ok: false; reason: string }>;
  refund(input: RefundInput, deps: Deps): Promise<RefundResult>;
}
