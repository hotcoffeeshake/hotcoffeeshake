import { createHmac, createSign, generateKeyPairSync, type KeyObject } from "node:crypto";
import { paypalSignedMessage } from "../src/payments/verify.ts";

export interface TestKeys {
  waffoPublicKey: string;
  waffoPrivateKey: KeyObject;
  paypalPublicKey: string;
  paypalPrivateKey: KeyObject;
  paypalWebhookId: string;
  stripeSecret: string;
}

export function makeKeys(): TestKeys {
  const waffo = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const paypal = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    waffoPublicKey: waffo.publicKey.export({ type: "spki", format: "pem" }).toString(),
    waffoPrivateKey: waffo.privateKey,
    paypalPublicKey: paypal.publicKey.export({ type: "spki", format: "pem" }).toString(),
    paypalPrivateKey: paypal.privateKey,
    paypalWebhookId: "WHTESTID123",
    stripeSecret: "whsec_test_only_not_a_real_secret",
  };
}

export function signWaffo(privateKey: KeyObject, rawBody: string, timestampMs: number): string {
  const signature = createSign("RSA-SHA256").update(`${timestampMs}.${rawBody}`).sign(privateKey).toString("base64");
  return `t=${timestampMs},v1=${signature}`;
}

export function signPaypal(
  privateKey: KeyObject,
  webhookId: string,
  rawBody: string,
  transmissionId: string,
  transmissionTime: string,
): string {
  const message = paypalSignedMessage(rawBody, transmissionId, transmissionTime, webhookId);
  return createSign("RSA-SHA256").update(message).sign(privateKey).toString("base64");
}

export function signStripe(secret: string, rawBody: string, timestampSec: number): string {
  const v1 = createHmac("sha256", secret).update(`${timestampSec}.${rawBody}`).digest("hex");
  return `t=${timestampSec},v1=${v1}`;
}
