import { SCHEMA } from "./schema.ts";
import type { Db } from "./db.ts";
import type { Deps } from "./env.ts";
import {
  attribution,
  canonicalOrigin,
  dayUtc,
  isProductionHost,
  iso,
  publishSite,
  requestHost,
} from "./config.ts";
import { centsToDisplay, formatUsd, newId } from "./money.ts";
import { track } from "./analytics.ts";
import { notify } from "./alerts.ts";
import { runGeneration, type Simulate } from "./generate.ts";
import { applyPaymentEvent } from "./fulfill.ts";
import { activeProviders, providerById } from "./payments/index.ts";
import type { NormalizedEvent, ProviderId } from "./payments/types.ts";
import {
  renderContact,
  renderHome,
  renderHowItWorks,
  renderMessage,
  renderMockCheckout,
  renderOrder,
  renderPricing,
  renderPrivacy,
  renderTerms,
  type PageCtx,
} from "./pages.ts";

const PUBLIC_PATHS = ["/", "/pricing", "/privacy", "/terms", "/contact", "/how-it-works"];
const STATIC_PATHS = new Set(["/favicon.svg", "/favicon.png", "/og.png"]);
const ready = new WeakMap<Db, Promise<void>>();

function ensureSchema(deps: Deps): Promise<void> {
  let pending = ready.get(deps.db);
  if (!pending) {
    pending = deps.db.exec(SCHEMA);
    ready.set(deps.db, pending);
  }
  return pending;
}

function pageCtx(request: Request, deps: Deps, path: string): PageCtx {
  const site = publishSite(deps.config);
  const host = requestHost(request);
  return {
    site,
    production: isProductionHost(host, site.domain),
    canonicalOrigin: canonicalOrigin(request, site.domain),
    path,
    paymentMode: deps.paymentMode,
  };
}

function browsingOrigin(request: Request): string {
  const url = new URL(request.url);
  const host = request.headers.get("host") ?? url.host;
  const proto = request.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "");
  return `${proto}://${host}`;
}

function htmlResponse(body: string, status: number, indexable: boolean): Response {
  const headers = new Headers();
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("x-content-type-options", "nosniff");
  headers.set("referrer-policy", "strict-origin-when-cross-origin");
  headers.set(
    "content-security-policy",
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'",
  );
  headers.set("cache-control", "no-store");
  if (!indexable) headers.set("x-robots-tag", "noindex, nofollow");
  return new Response(body, { status, headers });
}

function json(data: unknown, status: number): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function readForm(request: Request): Promise<URLSearchParams> {
  const raw = await request.text();
  const type = request.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string" || typeof value === "number") params.set(key, String(value));
    }
    return params;
  }
  return new URLSearchParams(raw);
}

function simulateOf(value: string | null, mode: Deps["paymentMode"]): Simulate | null {
  if (mode !== "test") return null;
  if (value === "failure" || value === "timeout" || value === "success") return value;
  return "success";
}

function safeSource(form: URLSearchParams, request: Request): { source: string; referrer: string } {
  const fallback = attribution(request);
  const source = form.get("source") ?? "";
  const referrer = form.get("referrer") ?? "";
  const sourceOk = /^[a-zA-Z0-9._:-]{1,120}$/.test(source);
  let referrerOk = false;
  if (referrer === "") referrerOk = true;
  else {
    try {
      const url = new URL(referrer);
      referrerOk = url.protocol === "http:" || url.protocol === "https:";
    } catch {
      referrerOk = false;
    }
  }
  return {
    source: sourceOk ? source : fallback.source,
    referrer: referrerOk ? referrer.slice(0, 500) : fallback.referrer,
  };
}

async function freeOpen(deps: Deps): Promise<boolean> {
  const cap = deps.config.dailySpendCapCents;
  const cost = deps.config.freeGenerationCostCents;
  if (typeof cap !== "number" || typeof cost !== "number") return false;
  const row = await deps.db.get<{ total: number }>(
    `SELECT COALESCE(SUM(cost_cents), 0) AS total FROM free_spend WHERE day = ?`,
    dayUtc(deps.now()),
  );
  return Number(row?.total ?? 0) + cost <= cap;
}

async function serveStatic(request: Request, deps: Deps, path: string): Promise<Response | null> {
  if (!STATIC_PATHS.has(path)) return null;
  if (deps.assets) {
    const asset = await deps.assets.fetch(request);
    if (asset.ok) return asset;
  }
  if (deps.readPublic) return deps.readPublic(path);
  return null;
}

export async function handle(request: Request, deps: Deps): Promise<Response> {
  await ensureSchema(deps);
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const ctx = pageCtx(request, deps, path);
  const indexable = ctx.production && PUBLIC_PATHS.includes(path);
  const attr = attribution(request);

  const staticFile = await serveStatic(request, deps, path);
  if (staticFile) return staticFile;

  if (method === "GET" && path === "/api/health") {
    const card = activeProviders().find((provider) => provider.id !== "paypal");
    return json(
      {
        ok: true,
        paymentMode: deps.paymentMode,
        livePayments: deps.paymentMode === "live",
        cardProvider: card?.id ?? "none",
        providers: activeProviders().map((provider) => provider.id),
        mockCheckout: deps.allowMockCheckout,
        priceConfigured: typeof deps.config.priceCents === "number",
        domainConfigured: ctx.site.domain !== null,
      },
      200,
    );
  }

  if (method === "GET" && path === "/robots.txt") {
    const body = `User-agent: Googlebot\nAllow: /\n\nUser-agent: Bingbot\nAllow: /\n\nUser-agent: GPTBot\nAllow: /\n\nUser-agent: *\nAllow: /\n\nSitemap: ${ctx.canonicalOrigin}/sitemap.xml\n`;
    return new Response(body, { headers: { "content-type": "text/plain; charset=utf-8" } });
  }

  if (method === "GET" && path === "/sitemap.xml") {
    const urls = PUBLIC_PATHS.map((item) => `<url><loc>${escapeXml(new URL(item, ctx.canonicalOrigin + "/").href)}</loc></url>`).join("");
    const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>\n`;
    return new Response(body, { headers: { "content-type": "application/xml; charset=utf-8" } });
  }

  if (method === "GET" && PUBLIC_PATHS.includes(path)) {
    await track(deps, "visit", { source: attr.source, referrer: attr.referrer, path });
  }

  if (method === "GET" && path === "/") {
    const body = renderHome(ctx, {
      providers: activeProviders().map((provider) => ({ id: provider.id, label: provider.label })),
      freeOpen: await freeOpen(deps),
      source: attr.source,
      referrer: attr.referrer,
    });
    return htmlResponse(body, 200, indexable);
  }
  if (method === "GET" && path === "/pricing") return htmlResponse(renderPricing(ctx), 200, indexable);
  if (method === "GET" && path === "/privacy") return htmlResponse(renderPrivacy(ctx), 200, indexable);
  if (method === "GET" && path === "/terms") return htmlResponse(renderTerms(ctx), 200, indexable);
  if (method === "GET" && path === "/how-it-works") return htmlResponse(renderHowItWorks(ctx), 200, indexable);
  if (method === "GET" && path === "/contact") return htmlResponse(renderContact(ctx), 200, indexable);

  if (method === "POST" && path === "/contact") {
    const form = await readForm(request);
    const email = (form.get("email") ?? "").trim();
    const message = (form.get("message") ?? "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || message.length < 1 || message.length > 2000) {
      return htmlResponse(renderContact(ctx, "Enter a valid email and a message under 2000 characters."), 400, indexable);
    }
    await deps.db.run(
      `INSERT INTO contact_messages (id, email, message, created_at) VALUES (?, ?, ?, ?)`,
      newId(16),
      email,
      message,
      iso(deps.now()),
    );
    return htmlResponse(
      renderContact(ctx, "Saved on this server. This skeleton does not send email."),
      200,
      indexable,
    );
  }

  if (method === "POST" && path === "/api/start") {
    const form = await readForm(request);
    const who = safeSource(form, request);
    const result = await runGeneration(deps, {
      prompt: form.get("prompt") ?? "",
      simulate: simulateOf(form.get("simulate"), deps.paymentMode),
      kind: "free",
      orderId: null,
      source: who.source,
      referrer: who.referrer,
      path: "/",
    });
    const body = renderHome(
      { ...ctx, path: "/" },
      {
        providers: activeProviders().map((provider) => ({ id: provider.id, label: provider.label })),
        freeOpen: await freeOpen(deps),
        source: who.source,
        referrer: who.referrer,
        notice: result.status === "success" ? undefined : result.message,
        resultText: result.resultText,
      },
    );
    return htmlResponse(body, 200, indexable);
  }

  if (method === "POST" && path === "/api/checkout") {
    const form = await readForm(request);
    const requested = form.get("provider") ?? "";
    const provider = activeProviders().find((item) => item.id === requested);
    if (!provider) {
      return htmlResponse(renderMessage(ctx, "Checkout", "Choose card or PayPal."), 400, false);
    }
    const price = deps.config.priceCents;
    if (typeof price !== "number") {
      return htmlResponse(renderMessage(ctx, "Checkout", "The price is not set yet."), 409, false);
    }
    const who = safeSource(form, request);
    const orderId = newId(32);
    const origin = browsingOrigin(request);
    await deps.db.run(
      `INSERT INTO orders (id, status, provider, amount_cents, currency, provider_ref, provider_payment_id, credits, prompt_draft, source, referrer, created_at, paid_at)
       VALUES (?, 'pending', ?, ?, 'USD', NULL, NULL, 0, ?, ?, ?, ?, NULL)`,
      orderId,
      provider.id,
      price,
      (form.get("prompt") ?? "").slice(0, 4000),
      who.source,
      who.referrer,
      iso(deps.now()),
    );
    await track(deps, "click_pay", { orderId, source: who.source, referrer: who.referrer, path: "/api/checkout" });
    try {
      const checkout = await provider.createCheckout(
        {
          orderId,
          amountCents: price,
          currency: "USD",
          description: ctx.site.name,
          successUrl: `${origin}/o/${orderId}`,
          cancelUrl: `${origin}/pay/cancel?order=${orderId}`,
          origin,
        },
        deps,
      );
      await deps.db.run(`UPDATE orders SET provider_ref = ? WHERE id = ?`, checkout.providerRef, orderId);
      return new Response(null, { status: 303, headers: { location: checkout.redirectUrl } });
    } catch {
      return htmlResponse(
        renderMessage(ctx, "Checkout", "Checkout could not be started. No charge was made."),
        502,
        false,
      );
    }
  }

  const orderMatch = path.match(/^\/o\/([A-Za-z0-9_-]{16,80})$/);
  if (orderMatch && method === "GET") {
    const exists = await deps.db.get<{ id: string }>(`SELECT id FROM orders WHERE id = ?`, orderMatch[1]);
    if (!exists) return htmlResponse(renderMessage(ctx, "Not found", "That order link does not exist."), 404, false);
    return htmlResponse(await orderHtml(request, deps, orderMatch[1], ctx), 200, false);
  }
  const generateMatch = path.match(/^\/o\/([A-Za-z0-9_-]{16,80})\/generate$/);
  if (generateMatch && method === "POST") {
    const orderId = generateMatch[1];
    const order = await deps.db.get<{ id: string; source: string; referrer: string; status: string }>(
      `SELECT id, source, referrer, status FROM orders WHERE id = ?`,
      orderId,
    );
    if (!order) return htmlResponse(renderMessage(ctx, "Not found", "That order link does not exist."), 404, false);
    const form = await readForm(request);
    const result = await runGeneration(deps, {
      prompt: form.get("prompt") ?? "",
      simulate: simulateOf(form.get("simulate"), deps.paymentMode),
      kind: "paid",
      orderId,
      source: order.source,
      referrer: order.referrer,
      path: `/o/${orderId}`,
    });
    const body = await orderHtml(request, deps, orderId, { ...ctx, path: `/o/${orderId}` }, result.message);
    return htmlResponse(body, 200, false);
  }

  const mockMatch = path.match(/^\/pay\/mock\/([A-Za-z0-9_-]{16,80})$/);
  if (mockMatch && method === "GET") {
    if (!deps.allowMockCheckout || deps.paymentMode !== "test") {
      return htmlResponse(renderMessage(ctx, "Not found", "Mock checkout is off."), 404, false);
    }
    const order = await deps.db.get<{ id: string; provider: string; amount_cents: number; currency: string }>(
      `SELECT id, provider, amount_cents, currency FROM orders WHERE id = ?`,
      mockMatch[1],
    );
    if (!order) return htmlResponse(renderMessage(ctx, "Not found", "That order link does not exist."), 404, false);
    return htmlResponse(
      renderMockCheckout(
        { ...ctx, path: path },
        { orderId: order.id, provider: order.provider, amountLabel: formatUsd(order.amount_cents) },
      ),
      200,
      false,
    );
  }

  const mockPost = path.match(/^\/pay\/mock\/([A-Za-z0-9_-]{16,80})\/complete$/);
  if (mockPost && method === "POST") {
    if (!deps.allowMockCheckout || deps.paymentMode !== "test") {
      return htmlResponse(renderMessage(ctx, "Not found", "Mock checkout is off."), 404, false);
    }
    const completed = await completeMock(deps, mockPost[1]);
    if (!completed) return htmlResponse(renderMessage(ctx, "Checkout", "This test payment could not be signed."), 400, false);
    return new Response(null, { status: 303, headers: { location: `/o/${mockPost[1]}` } });
  }

  if (method === "GET" && (path === "/pay/return" || path === "/pay/cancel")) {
    const order = url.searchParams.get("order") ?? "";
    const title = path === "/pay/cancel" ? "Checkout canceled" : "Back from checkout";
    const message =
      path === "/pay/cancel"
        ? "No credit was added. You can start again from the home page."
        : "If the provider confirmed the payment, the credit shows up on the private order page after the signed webhook. The redirect itself does not add a credit.";
    const extra = /^[A-Za-z0-9_-]{16,80}$/.test(order) ? `Order link: /o/${order}` : undefined;
    return htmlResponse(renderMessage({ ...ctx, path }, title, message, extra), 200, false);
  }

  if (method === "POST" && path === "/api/webhooks/waffo") return webhookResponse(request, deps, "waffo");
  if (method === "POST" && path === "/api/webhooks/paypal") return webhookResponse(request, deps, "paypal");
  if (method === "POST" && path === "/api/webhooks/stripe") return webhookResponse(request, deps, "stripe");

  return htmlResponse(renderMessage(ctx, "Not found", "That page is not on this site."), 404, false);
}

async function orderHtml(request: Request, deps: Deps, orderId: string, ctx: PageCtx, notice?: string): Promise<string> {
  const order = await deps.db.get<{
    id: string;
    status: string;
    credits: number;
    amount_cents: number;
    prompt_draft: string;
  }>(`SELECT id, status, credits, amount_cents, prompt_draft FROM orders WHERE id = ?`, orderId);
  if (!order) return renderMessage(ctx, "Not found", "That order link does not exist.");
  const results = await deps.db.all<{ status: string; result_text: string | null; created_at: string }>(
    `SELECT status, result_text, created_at FROM generations WHERE order_id = ? ORDER BY created_at`,
    orderId,
  );
  return renderOrder(
    { ...ctx, path: `/o/${orderId}` },
    {
      id: order.id,
      status: order.status,
      credits: Number(order.credits),
      amountLabel: formatUsd(Number(order.amount_cents)),
      prompt: order.prompt_draft,
      results,
      notice,
      origin: browsingOrigin(request),
    },
  );
}

async function webhookResponse(request: Request, deps: Deps, id: ProviderId): Promise<Response> {
  const provider = providerById(id);
  if (!provider) return json({ ok: false, error: "unknown_provider" }, 404);
  const raw = await request.text();
  const parsed = await provider.parseWebhook(raw, request.headers, deps);
  if (!parsed.ok) {
    if (parsed.reason === "invalid_signature") {
      await notify(deps, "signature_failure", { provider: id });
    }
    const status = parsed.reason === "invalid_signature" ? 401 : 400;
    return json({ ok: false, error: parsed.reason }, status);
  }
  const applied = await applyPaymentEvent(deps, parsed.event);
  return json(applied.body, applied.httpStatus);
}

async function completeMock(deps: Deps, orderId: string): Promise<boolean> {
  const order = await deps.db.get<{ id: string; provider: string; amount_cents: number; currency: string }>(
    `SELECT id, provider, amount_cents, currency FROM orders WHERE id = ?`,
    orderId,
  );
  if (!order) return false;
  const amount = centsToDisplay(Number(order.amount_cents));
  const eventId = `mock_${newId(12)}`;
  if (order.provider === "waffo") {
    if (!deps.signMockWaffo) return false;
    const payload = JSON.stringify({
      id: eventId,
      timestamp: iso(deps.now()),
      eventType: "order.completed",
      eventId,
      storeId: "STO_local",
      storeName: "local",
      mode: "test",
      data: {
        orderMerchantExternalId: order.id,
        orderMetadata: { order_id: order.id },
        currency: order.currency,
        chargedAmount: amount,
        amount,
        paymentId: eventId,
        paymentStatus: "succeeded",
      },
    });
    const header = deps.signMockWaffo(payload, deps.now());
    const headers = new Headers({ "x-waffo-signature": header });
    const provider = providerById("waffo");
    if (!provider) return false;
    const parsed = await provider.parseWebhook(payload, headers, deps);
    if (!parsed.ok) return false;
    await applyPaymentEvent(deps, parsed.event);
    return true;
  }
  if (order.provider === "paypal") {
    if (!deps.signMockPaypal) return false;
    const payload = JSON.stringify({
      id: eventId,
      event_type: "PAYMENT.CAPTURE.COMPLETED",
      resource: {
        id: eventId,
        custom_id: order.id,
        amount: { currency_code: order.currency, value: amount },
      },
    });
    const transmissionId = `tx_${eventId}`;
    const transmissionTime = iso(deps.now());
    const sig = deps.signMockPaypal(payload, transmissionId, transmissionTime);
    const headers = new Headers({
      "paypal-transmission-id": sig.transmissionId,
      "paypal-transmission-time": sig.transmissionTime,
      "paypal-transmission-sig": sig.signature,
      "paypal-cert-url": sig.certUrl,
      "paypal-auth-algo": sig.authAlgo,
    });
    const provider = providerById("paypal");
    if (!provider) return false;
    const parsed = await provider.parseWebhook(payload, headers, deps);
    if (!parsed.ok) return false;
    await applyPaymentEvent(deps, parsed.event);
    return true;
  }
  if (order.provider === "stripe") {
    if (!deps.signMockStripe) return false;
    const payload = JSON.stringify({
      id: eventId,
      type: "checkout.session.completed",
      livemode: false,
      data: {
        object: {
          client_reference_id: order.id,
          amount_total: Number(order.amount_cents),
          currency: "usd",
          payment_status: "paid",
          payment_intent: eventId,
          livemode: false,
          metadata: { order_id: order.id },
        },
      },
    });
    const header = deps.signMockStripe(payload, Math.floor(deps.now() / 1000));
    const headers = new Headers({ "stripe-signature": header });
    const provider = providerById("stripe");
    if (!provider) return false;
    const parsed = await provider.parseWebhook(payload, headers, deps);
    if (!parsed.ok) return false;
    await applyPaymentEvent(deps, parsed.event as NormalizedEvent);
    return true;
  }
  return false;
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
