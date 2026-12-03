import { siteConfig, type SiteConfig } from "../site.config.ts";
import type { Db } from "./db.ts";
import { parsePaymentMode, type PaymentMode } from "./config.ts";

export interface Credentials {
  waffoMerchantId: string;
  waffoPrivateKey: string;
  waffoProductId: string;
  waffoStoreId: string;
  paypalClientId: string;
  paypalClientSecret: string;
  stripeSecretKey: string;
}

export interface VerifyKeys {
  waffoPublicKey: string;
  paypalWebhookId: string;
  /** SPKI or X.509 PEM. When set, PayPal signatures are checked locally. */
  paypalPublicKey: string;
  stripeWebhookSecret: string;
}

export interface Deps {
  db: Db;
  config: SiteConfig;
  paymentMode: PaymentMode;
  allowMockCheckout: boolean;
  credentials: Credentials;
  keys: VerifyKeys;
  alertWebhookUrl: string;
  fetchImpl: typeof fetch;
  now: () => number;
  assets?: { fetch(request: Request): Promise<Response> };
  readPublic?: (path: string) => Promise<Response | null>;
  /** Present only for the local mock checkout. Signs a Waffo test webhook header. */
  signMockWaffo?: (rawBody: string, timestampMs: number) => string;
  signMockPaypal?: (rawBody: string, transmissionId: string, transmissionTime: string) => PaypalSig;
  signMockStripe?: (rawBody: string, timestampSec: number) => string;
}

export interface PaypalSig {
  transmissionId: string;
  transmissionTime: string;
  signature: string;
  certUrl: string;
  authAlgo: string;
}

export interface EnvBag {
  PAYMENT_MODE?: string;
  ALLOW_MOCK_CHECKOUT?: string;
  ALERT_WEBHOOK_URL?: string;
  WAFFO_MERCHANT_ID?: string;
  WAFFO_PRIVATE_KEY?: string;
  WAFFO_PRODUCT_ID?: string;
  WAFFO_STORE_ID?: string;
  WAFFO_WEBHOOK_PUBLIC_KEY?: string;
  PAYPAL_CLIENT_ID?: string;
  PAYPAL_CLIENT_SECRET?: string;
  PAYPAL_WEBHOOK_ID?: string;
  PAYPAL_WEBHOOK_PUBLIC_KEY?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
}

export function depsFromEnv(env: EnvBag, db: Db, extras: Partial<Deps> = {}): Deps {
  const paymentMode = parsePaymentMode(env.PAYMENT_MODE);
  const keysPresent = Boolean(
    env.WAFFO_WEBHOOK_PUBLIC_KEY || env.PAYPAL_CLIENT_ID || env.STRIPE_SECRET_KEY,
  );
  const allowMockCheckout =
    extras.allowMockCheckout ??
    (paymentMode === "test" && env.ALLOW_MOCK_CHECKOUT === "true" && !keysPresent);
  return {
    db,
    config: extras.config ?? siteConfig,
    paymentMode,
    allowMockCheckout,
    credentials: {
      waffoMerchantId: env.WAFFO_MERCHANT_ID ?? "",
      waffoPrivateKey: env.WAFFO_PRIVATE_KEY ?? "",
      waffoProductId: env.WAFFO_PRODUCT_ID ?? "",
      waffoStoreId: env.WAFFO_STORE_ID ?? "",
      paypalClientId: env.PAYPAL_CLIENT_ID ?? "",
      paypalClientSecret: env.PAYPAL_CLIENT_SECRET ?? "",
      stripeSecretKey: env.STRIPE_SECRET_KEY ?? "",
    },
    keys: extras.keys ?? {
      waffoPublicKey: env.WAFFO_WEBHOOK_PUBLIC_KEY ?? "",
      paypalWebhookId: env.PAYPAL_WEBHOOK_ID ?? "",
      paypalPublicKey: env.PAYPAL_WEBHOOK_PUBLIC_KEY ?? "",
      stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET ?? "",
    },
    alertWebhookUrl: env.ALERT_WEBHOOK_URL ?? "",
    fetchImpl: extras.fetchImpl ?? fetch,
    now: extras.now ?? (() => Date.now()),
    assets: extras.assets,
    readPublic: extras.readPublic,
    signMockWaffo: extras.signMockWaffo,
    signMockPaypal: extras.signMockPaypal,
    signMockStripe: extras.signMockStripe,
  };
}
