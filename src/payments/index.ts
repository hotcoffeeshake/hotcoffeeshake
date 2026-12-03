import type { ProviderId, PaymentProvider } from "./types.ts";
import { cardProvider } from "./card.ts";
import { paypalProvider } from "./paypal.ts";
import { stripeProvider } from "./stripe.ts";

export function activeProviders(): PaymentProvider[] {
  return [cardProvider, paypalProvider];
}

export function providerById(id: string): PaymentProvider | null {
  if (id === cardProvider.id) return cardProvider;
  if (id === "paypal") return paypalProvider;
  if (id === "stripe") return stripeProvider;
  return null;
}

export function isProviderId(id: string): id is ProviderId {
  return id === "waffo" || id === "paypal" || id === "stripe";
}

export { cardProvider };
