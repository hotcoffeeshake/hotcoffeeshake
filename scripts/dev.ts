import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { handle } from "../src/app.ts";
import { depsFromEnv } from "../src/env.ts";
import { openSqlite } from "./sqlite.ts";
import { makeKeys, signPaypal, signStripe, signWaffo } from "./keys.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = Number(process.env.PORT ?? 47231);
const dbPath = process.env.DB_PATH ?? join(root, ".data", "app.sqlite");
const mode = process.env.PAYMENT_MODE === "live" ? "live" : "test";

if (mode === "live" && process.env.ALLOW_LIVE_DEV !== "1") {
  console.error("Refusing to start in live mode. Set ALLOW_LIVE_DEV=1 only when you intend to take real charges.");
  process.exit(1);
}

const keys = makeKeys();
const db = openSqlite(dbPath);
const deps = depsFromEnv(
  {
    PAYMENT_MODE: mode,
    ALERT_WEBHOOK_URL: process.env.ALERT_WEBHOOK_URL,
    WAFFO_MERCHANT_ID: process.env.WAFFO_MERCHANT_ID,
    WAFFO_PRIVATE_KEY: process.env.WAFFO_PRIVATE_KEY,
    WAFFO_PRODUCT_ID: process.env.WAFFO_PRODUCT_ID,
    WAFFO_STORE_ID: process.env.WAFFO_STORE_ID,
    WAFFO_WEBHOOK_PUBLIC_KEY: process.env.WAFFO_WEBHOOK_PUBLIC_KEY,
    PAYPAL_CLIENT_ID: process.env.PAYPAL_CLIENT_ID,
    PAYPAL_CLIENT_SECRET: process.env.PAYPAL_CLIENT_SECRET,
    PAYPAL_WEBHOOK_ID: process.env.PAYPAL_WEBHOOK_ID,
    PAYPAL_WEBHOOK_PUBLIC_KEY: process.env.PAYPAL_WEBHOOK_PUBLIC_KEY,
    STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
    STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
  },
  db,
  {
    allowMockCheckout:
      mode === "test" &&
      !process.env.WAFFO_WEBHOOK_PUBLIC_KEY &&
      !process.env.PAYPAL_CLIENT_ID &&
      !process.env.STRIPE_SECRET_KEY,
    keys: {
      waffoPublicKey: process.env.WAFFO_WEBHOOK_PUBLIC_KEY || keys.waffoPublicKey,
      paypalWebhookId: process.env.PAYPAL_WEBHOOK_ID || keys.paypalWebhookId,
      paypalPublicKey: process.env.PAYPAL_WEBHOOK_PUBLIC_KEY || keys.paypalPublicKey,
      stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET || keys.stripeSecret,
    },
    signMockWaffo: (body, timestamp) => signWaffo(keys.waffoPrivateKey, body, timestamp),
    signMockPaypal: (body, transmissionId, transmissionTime) => ({
      transmissionId,
      transmissionTime,
      signature: signPaypal(keys.paypalPrivateKey, process.env.PAYPAL_WEBHOOK_ID || keys.paypalWebhookId, body, transmissionId, transmissionTime),
      certUrl: "https://api-m.sandbox.paypal.com/v1/notifications/certs/local",
      authAlgo: "SHA256withRSA",
    }),
    signMockStripe: (body, timestamp) => signStripe(process.env.STRIPE_WEBHOOK_SECRET || keys.stripeSecret, body, timestamp),
    readPublic: readPublicFile,
  },
);

const types: Record<string, string> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

async function readPublicFile(path: string): Promise<Response | null> {
  try {
    const file = await readFile(join(root, "public", path));
    return new Response(file, { headers: { "content-type": types[extname(path)] ?? "application/octet-stream" } });
  } catch {
    return null;
  }
}

function toRequest(req: IncomingMessage, body: Buffer): Request {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === "string") headers.set(key, value);
    else if (Array.isArray(value)) headers.set(key, value.join(", "));
  }
  const host = headers.get("host") ?? `127.0.0.1:${port}`;
  const method = req.method ?? "GET";
  return new Request(`http://${host}${req.url ?? "/"}`, {
    method,
    headers,
    body: method === "GET" || method === "HEAD" ? undefined : new Uint8Array(body),
  });
}

const server = createServer(async (req, res) => {
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const response = await handle(toRequest(req, Buffer.concat(chunks)), deps);
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      headers[key] = value;
    });
    res.writeHead(response.status, headers);
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    const message = error instanceof Error ? error.message : "error";
    console.error(`request failed: ${message.slice(0, 200)}`);
    res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
    res.end("Server error");
  }
});

server.listen(port, "0.0.0.0", () => {
  const line = mode === "live" ? "PAYMENT MODE: LIVE" : "PAYMENT MODE: TEST (no live charges)";
  console.log("=".repeat(56));
  console.log(line);
  console.log(`Card provider: waffo (swap in src/payments/card.ts)`);
  console.log(`Mock checkout: ${deps.allowMockCheckout ? "on" : "off"}`);
  console.log("=".repeat(56));
  console.log(`Local site  http://127.0.0.1:${port}`);
});
