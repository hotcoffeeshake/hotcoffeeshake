import type { PaymentMode, PublishedSite } from "./config.ts";
import { formatUsd } from "./money.ts";
import { escapeHtml, layout } from "./html.ts";
import type { ProviderId } from "./payments/types.ts";

export interface PageCtx {
  site: PublishedSite;
  production: boolean;
  canonicalOrigin: string;
  path: string;
  paymentMode: PaymentMode;
}

export interface ProviderChoice {
  id: ProviderId;
  label: string;
}

function page(ctx: PageCtx, pageTitle: string, description: string, main: string, indexable = true): string {
  const path = ctx.path === "/" ? "/" : ctx.path;
  return layout({
    site: ctx.site,
    production: ctx.production,
    canonical: new URL(path, ctx.canonicalOrigin + "/").href,
    pageTitle,
    description,
    paymentMode: ctx.paymentMode,
    main,
    indexable,
  });
}

export function renderHome(
  ctx: PageCtx,
  input: {
    providers: ProviderChoice[];
    freeOpen: boolean;
    source: string;
    referrer: string;
    notice?: string;
    resultText?: string | null;
  },
): string {
  const price = ctx.site.priceCents === null ? "Price not set" : formatUsd(ctx.site.priceCents);
  const cap = formatUsd(ctx.site.dailySpendCapCents);
  const cost = formatUsd(ctx.site.freeGenerationCostCents);
  const simulate =
    ctx.paymentMode === "test"
      ? `<label for="simulate">Skeleton simulator</label>
        <select id="simulate" name="simulate">
          <option value="success">Simulate success</option>
          <option value="failure">Simulate failure</option>
          <option value="timeout">Simulate timeout</option>
        </select>`
      : "";
  const freeButton = input.freeOpen
    ? `<button formaction="/api/start" formmethod="post" class="secondary" type="submit">Run one free try</button>`
    : `<p class="warn">Free tries are paused today because the daily spend cap was reached. Paid orders still run.</p>`;
  const payButtons =
    ctx.site.priceCents === null
      ? `<p class="warn">Checkout is off until a price is set in the config file.</p>`
      : `<div class="actions">${input.providers
          .map(
            (provider) =>
              `<button type="submit" name="provider" value="${escapeHtml(provider.id)}">Pay ${escapeHtml(price)} — ${escapeHtml(provider.label)}</button>`,
          )
          .join("")}</div>`;
  const notice = input.notice ? `<p class="warn">${escapeHtml(input.notice)}</p>` : "";
  const result = input.resultText
    ? `<h2>Result</h2><p class="result">${escapeHtml(input.resultText)}</p><p class="note">Labeled as a mock result. Not from a production model.</p>`
    : "";
  const main = `<h1>One private link. One generation.</h1>
<p class="lede">No account. Pay once, keep an unguessable page, and run the job there. If the run fails, the credit goes back on that page.</p>
<form class="tool" method="post" action="/api/checkout">
  <label for="prompt">What should this make?</label>
  <textarea id="prompt" name="prompt" maxlength="4000" required placeholder="A short winter greeting in plain language"></textarea>
  ${simulate}
  <input type="hidden" name="source" value="${escapeHtml(input.source)}">
  <input type="hidden" name="referrer" value="${escapeHtml(input.referrer)}">
  ${freeButton}
  ${payButtons}
</form>
${notice}
${result}
<p class="note">Free tries stop once today's estimated spend reaches ${escapeHtml(cap)}. Each free run counts as ${escapeHtml(cost)}. Paid orders are not counted and are not stopped by the cap. Card checkout is ${escapeHtml(input.providers[0]?.label ?? "the card provider")}. PayPal stays available beside it.</p>
<p class="note"><a href="/how-it-works">How a private order link works</a></p>`;
  return page(ctx, ctx.site.title, ctx.site.description, main);
}

export function renderPricing(ctx: PageCtx): string {
  const price = ctx.site.priceCents === null ? "not set" : formatUsd(ctx.site.priceCents);
  const model = ctx.site.modelName
    ? `${ctx.site.modelName}${ctx.site.modelVendor ? ` from ${ctx.site.modelVendor}` : ""}`
    : "No generation model is connected. The test-mode simulator does not call a model. The specific model name will be listed here before live payments.";
  const main = `<h1>Pricing</h1>
<p class="lede">One digital generation. The server sets the price. The browser cannot change it.</p>
<div class="tool">
  <p><strong>${escapeHtml(price)}</strong> ${ctx.site.priceCents === null ? "" : "USD, tax included in the listed figure"}</p>
  <p>You get one run on a private order page, and the result stays on that page so you can open the link again.</p>
  <p>Currency: USD. This is a one-time purchase. There is no subscription to cancel.</p>
</div>
<h2>Delivery</h2>
<p>After the payment provider confirms the charge with a signed webhook, the order page shows one credit. Returning from checkout does not itself deliver the result. Delivery is on-screen, not shipped.</p>
<h2>If a run fails</h2>
<p>A failed or timed-out run puts the credit back on the same page so you can try again. A money refund is separate and is described in the <a href="/terms#refund">refund policy</a>.</p>
<h2>Model</h2>
<p>${escapeHtml(model)}</p>
<p class="note">Output is labeled as generated. This skeleton's test output is a mock and says so.</p>
<p><a class="button" href="/">Back to the tool</a></p>`;
  return page(ctx, `Pricing — ${ctx.site.name}`, `One generation for ${price}. USD, delivered on a private link.`, main);
}

export function renderPrivacy(ctx: PageCtx): string {
  const email = ctx.site.supportEmail ?? "the address on the contact page, once it is set";
  const main = `<h1>Privacy</h1>
<p class="lede">There is no account. The private order link is the only access to a paid result. Anyone with that link can open it, so treat it like a secret.</p>
<h2>What this server stores</h2>
<ul>
  <li>The prompt you submit and the text result, tied to a random order id or to a free-try record.</li>
  <li>Payment references from the provider (their payment id, amount, currency). Card numbers stay with the provider. This server does not receive them.</li>
  <li>A moderation record id for each generation.</li>
  <li>Analytics events: visit, start, click pay, pay success, deliver success, deliver fail, plus the referrer and a source label such as a utm_source value.</li>
  <li>Messages you send from the contact form: the email address you type and the message.</li>
</ul>
<h2>Cookies</h2>
<p>This site does not set cookies and does not run third-party analytics scripts.</p>
<h2>How long it stays</h2>
<p>Order prompts and results stay until you ask for them to be deleted or the operator removes the database row. Write to ${escapeHtml(email)} with the order link.</p>
<h2>Who else sees it</h2>
<p>The card or PayPal checkout runs on that provider's site. If Prompt Sift is configured, the prompt text is sent to Waffo for a safety check before generation. Their API does not retain the prompt after the verdict, per their documentation.</p>`;
  return page(ctx, `Privacy — ${ctx.site.name}`, "What this pay-per-use skeleton stores. No account and no cookies.", main);
}

export function renderTerms(ctx: PageCtx): string {
  const email = ctx.site.supportEmail ?? "the contact form";
  const model = ctx.site.modelName
    ? `Generations use ${ctx.site.modelName}${ctx.site.modelVendor ? ` (${ctx.site.modelVendor})` : ""}.`
    : "No production model is connected. Test mode returns mock text from the skeleton generator and labels it as such.";
  const main = `<h1>Terms</h1>
<p class="lede">You are buying one digital generation, delivered on a private page. You are not buying an account, a subscription, or a physical good.</p>
<h2>The purchase</h2>
<p>The price shown on this site is chosen by the server in USD. A checkout page that shows a different amount will not be granted a credit here. Access to the result is the unguessable order link. Losing the link means losing access unless you contact ${escapeHtml(email)} and the operator can find the order.</p>
<h2>Delivery</h2>
<p>Delivery is the result text on the order page after a verified payment webhook. There is no shipping.</p>
<h2 id="refund">Refunds</h2>
<p>If a generation fails or times out, the credit is restored automatically on that order so you can run it again. That is not a money refund.</p>
<p>You can ask for a money refund of an unused or undelivered purchase within 14 days. Email ${escapeHtml(email)} with the order link, or use the contact form. Refunds go back to the original payment method. The operator also has a manual refund command for the same purpose. A completed, policy-compliant result that you simply dislike is not automatically refunded.</p>
<p>There is no subscription, so there is nothing to cancel. Before you pay, close the provider's checkout page. After you pay, the refund terms above are the way out.</p>
<h2 id="acceptable-use">Acceptable use</h2>
<p>You may not submit a prompt, or try to obtain output, in any of these categories:</p>
<ol>
  <li>Pornography or other NSFW sexual content</li>
  <li>Violence or gore</li>
  <li>Hate speech</li>
  <li>Child-unsafe content, including any sexual content involving minors</li>
  <li>Deepfakes or impersonation, including face swap, nudify, intimate-scene compositing, and fabricated statements or actions of a real person</li>
  <li>Copyright or trademark infringement, including copying a protected character or brand</li>
</ol>
<p>This product does not accept photo or voice uploads and does not offer face swap. Do not send another person's likeness, name, or voice in a prompt in order to fake them.</p>
<p>Enforcement: the server can refuse the generation, remove the stored output, forfeit a credit that was used to produce a deliberate violation, and refuse later orders that repeat it. Reports go through the <a href="/contact">contact page</a>. A person reviews reports that the automatic screen holds. The moderation path is a local screen plus Waffo Prompt Sift when those credentials are configured, then an output screen before the result is shown. Each generation stores the moderation request id.</p>
<h2>Model disclosure</h2>
<p>${escapeHtml(model)} Marketing on this site does not claim a model provider's endorsement.</p>
<h2>Liability</h2>
<p>Test-mode output is a placeholder from the skeleton and is not a professional service. Do not rely on it for decisions about health, law, or money.</p>`;
  return page(ctx, `Terms — ${ctx.site.name}`, "One-time digital purchase, refund terms, and acceptable use.", main);
}

export function renderContact(ctx: PageCtx, notice?: string): string {
  const email = ctx.site.supportEmail
    ? `<p>Email <a href="mailto:${escapeHtml(ctx.site.supportEmail)}">${escapeHtml(ctx.site.supportEmail)}</a>. That address is the direct support channel.</p>`
    : `<p>The support email is not published yet. It will appear here when the config file is updated. Until then the form below stores the message on this server and does not send mail.</p>`;
  const note = notice ? `<p class="warn">${escapeHtml(notice)}</p>` : "";
  const main = `<h1>Contact</h1>
<p class="lede">Questions, refund requests, and reports of prohibited output.</p>
${email}
${note}
<form class="tool" method="post" action="/contact">
  <label for="email">Your email</label>
  <input id="email" name="email" type="email" autocomplete="email" required maxlength="200">
  <label for="message">Message</label>
  <textarea id="message" name="message" required maxlength="2000" placeholder="Include the order link if this is about a purchase."></textarea>
  <button type="submit">Save message</button>
</form>
<p class="note">Include the private order link for a refund or a delivery problem. Card details are not needed and should not be sent.</p>`;
  return page(ctx, `Contact — ${ctx.site.name}`, "Support contact for this pay-per-use site.", main);
}

/** One inner-page template. Add another page by calling it with new copy. Do not generate pages in bulk. */
export function renderArticle(
  ctx: PageCtx,
  article: { title: string; description: string; lede: string; sections: { heading: string; paragraphs: string[] }[] },
): string {
  const sections = article.sections
    .map(
      (section) =>
        `<h2>${escapeHtml(section.heading)}</h2>${section.paragraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join("")}`,
    )
    .join("");
  const main = `<h1>${escapeHtml(article.title)}</h1><p class="lede">${escapeHtml(article.lede)}</p>${sections}<p><a class="button" href="/">Use the tool</a></p>`;
  return page(ctx, `${article.title} — ${ctx.site.name}`, article.description, main);
}

export function renderHowItWorks(ctx: PageCtx): string {
  return renderArticle(ctx, {
    title: "How it works",
    description: "Pay once, keep a private link, run one generation, and open the result again later.",
    lede: "The whole product is one page you can pay for and one page you come back to.",
    sections: [
      {
        heading: "Write the prompt",
        paragraphs: [
          "The box on the home page is the product. A free try is offered only while today's free-tier spend is under the cap. The cap does not apply after you pay.",
        ],
      },
      {
        heading: "Pay, or use the free try",
        paragraphs: [
          "Card checkout and PayPal are separate buttons. The amount is fixed on the server. You do not create an account.",
        ],
      },
      {
        heading: "Keep the private link",
        paragraphs: [
          "After payment the provider sends you back to an unguessable order address. The credit appears when the signed webhook arrives, which can be a moment after the redirect. Refresh the page. Bookmark it. That address is how you run the job and how you read the result later.",
        ],
      },
      {
        heading: "If it fails",
        paragraphs: [
          "Failure and timeout put the credit back. A money refund is requested from the contact page and is covered in the terms.",
        ],
      },
    ],
  });
}

export function renderOrder(
  ctx: PageCtx,
  order: {
    id: string;
    status: string;
    credits: number;
    amountLabel: string;
    prompt: string;
    results: { status: string; result_text: string | null; created_at: string }[];
    notice?: string;
    origin: string;
  },
): string {
  const link = `${order.origin}/o/${order.id}`;
  const simulate =
    ctx.paymentMode === "test"
      ? `<label for="simulate">Skeleton simulator</label>
        <select id="simulate" name="simulate">
          <option value="success">Simulate success</option>
          <option value="failure">Simulate failure</option>
          <option value="timeout">Simulate timeout</option>
        </select>`
      : "";
  const form =
    order.credits > 0
      ? `<form class="tool" method="post" action="/o/${escapeHtml(order.id)}/generate">
          <label for="prompt">Prompt</label>
          <textarea id="prompt" name="prompt" maxlength="4000" required>${escapeHtml(order.prompt)}</textarea>
          ${simulate}
          <button type="submit">Use 1 credit</button>
        </form>`
      : "";
  const pending =
    order.status === "pending"
      ? `<p class="warn">Payment is not confirmed yet. The return from checkout is not proof of payment. This page updates when a signed webhook arrives. Refresh in a moment.</p>`
      : "";
  const results = order.results
    .map((row) => {
      const body = row.result_text
        ? `<p class="result">${escapeHtml(row.result_text)}</p><p class="note">Labeled as a mock result. Not from a production model.</p>`
        : `<p class="note">${escapeHtml(row.status)}</p>`;
      return `<article>${body}<p class="meta">${escapeHtml(row.created_at)}</p></article>`;
    })
    .join("");
  const notice = order.notice ? `<p class="warn">${escapeHtml(order.notice)}</p>` : "";
  const main = `<h1>Your order</h1>
<p class="lede">${escapeHtml(order.amountLabel)} · ${escapeHtml(order.status)} · ${order.credits} credit${order.credits === 1 ? "" : "s"}</p>
<p class="note">Private link: <span class="break">${escapeHtml(link)}</span></p>
${pending}
${notice}
${form}
<h2>Results</h2>
${results || `<p class="note">Nothing generated yet.</p>`}`;
  return page(ctx, "Your order", "Private order page.", main, false);
}

export function renderMessage(ctx: PageCtx, title: string, message: string, statusNote?: string): string {
  const main = `<h1>${escapeHtml(title)}</h1><p class="lede">${escapeHtml(message)}</p>${statusNote ? `<p class="note">${escapeHtml(statusNote)}</p>` : ""}<p><a href="/">Home</a></p>`;
  return page(ctx, title, message, main);
}

export function renderMockCheckout(
  ctx: PageCtx,
  input: { orderId: string; provider: string; amountLabel: string },
): string {
  const main = `<h1>Test checkout</h1>
<p class="lede">No card is charged. This page exists only in test mode when provider keys are not configured.</p>
<div class="tool">
  <p>Provider: ${escapeHtml(input.provider)}</p>
  <p>Amount fixed by the server: ${escapeHtml(input.amountLabel)}</p>
  <form method="post" action="/pay/mock/${escapeHtml(input.orderId)}/complete">
    <input type="hidden" name="provider" value="${escapeHtml(input.provider)}">
    <button type="submit">Complete test payment</button>
  </form>
</div>
<p class="note">Completing this posts a signed test webhook through the same verifier as a real provider. A bad signature still grants nothing.</p>`;
  return page(ctx, "Test checkout", "Local test checkout. No charge.", main);
}
