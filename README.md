# Pay-per-use site skeleton

A small English, mobile-first site that runs on Cloudflare Workers. A visitor pays once, gets an unguessable order link, and runs a single generation there. There is no account.

Card checkout is Waffo. PayPal is the second provider. Stripe is implemented and stays unwired until you change one module.

The product name, domain, support email, search keyword, and model are unset on purpose. Price and the free-tier cap are numeric placeholders so the flow can be tried. Decide them on 5 Dec 2026, then replace the placeholders. `npm run verify` fails until `site.config.ts` no longer contains those markers.

No Cloudflare token and no payment keys are required to run it locally. Payments stay in **test mode**. Nothing in this repo is a live charge.

## Run locally

```bash
npm install
npm run assets   # writes public/og.png and public/favicon.png
npm run dev
```

Open http://127.0.0.1:47231

The process prints `PAYMENT MODE: TEST (no live charges)`. With no provider keys, card and PayPal buttons open a local test checkout. Completing it signs a webhook and runs it through the same verifier a real provider would hit. A bad signature still grants nothing.

Useful commands:

```bash
npm test
npm run verify
npm run funnel
npm run funnel -- --date 2026-12-03
npm run refund -- --order <order-id> --reason "customer asked"
```

`npm run funnel` reads `.data/app.sqlite` and prints the day's counts for visit, start, click_pay, pay_success, deliver_success, and deliver_fail, plus sources.

The dev server refuses `PAYMENT_MODE=live` unless you also set `ALLOW_LIVE_DEV=1`.

## What to edit for a real product

Only `site.config.ts` for the product:

| Field | What it controls |
| --- | --- |
| `siteName`, `title`, `description` | Visible name and the document title |
| `domain` | Production host. Canonical, sitemap, and robots use `https://` this host. Any other host gets `noindex`. |
| `supportEmail` | Shown in the footer and on Contact. Stripe's checklist wants a real mailbox, not only a form. |
| `primaryKeyword` | Prefixed to the title once it is set |
| `priceCents` | The only price. The browser cannot choose an amount. |
| `dailySpendCapCents` | Free-tier spend ceiling per UTC day. Hitting it pauses free tries and sends one alert. Paid orders keep working. |
| `freeGenerationCostCents` | Estimated cost counted against that cap |
| `modelName`, `modelVendor` | Disclosed on Pricing and Terms. Leave them unset until a real model is connected. Do not invent one. |

Then replace the mock in `src/generate.ts`. `generate()` is the only function that should call a model. `runGeneration()` already screens the prompt first and the output before it is shown. Do not add photo upload, face swap, or any deepfake path.

Prompt Sift runs when `WAFFO_MERCHANT_ID` and `WAFFO_PRIVATE_KEY` are set. Until then a short local screen runs, and every generation still stores a moderation id. A live Waffo review expects the real Prompt Sift call (`POST /v1/actions/verification/scan-prompt`) and an output check. Generate only when the verdict is `allow`.

## Swap Waffo for Stripe

Edit `src/payments/card.ts` and export `stripeProvider` instead of `waffoProvider`. PayPal is registered beside the card provider and does not move. Set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`. Test mode accepts only `sk_test_` / `rk_test_` keys. The secret key's mode must match `PAYMENT_MODE`.

Webhook URL for Stripe: `https://<domain>/api/webhooks/stripe`

## Test mode and live mode

`PAYMENT_MODE` defaults to `test`.

| | Test | Live |
| --- | --- | --- |
| Waffo | Test API key. Webhooks signed with the Test public key. `mode` in the payload must be `test`. | Live API key and the Production public key. `mode` must be `prod`. |
| PayPal | `api-m.sandbox.paypal.com` | `api-m.paypal.com` |
| Stripe | `sk_test_` only, if you have swapped the card module | `sk_live_` only |
| This skeleton's generator | Mock success, failure, and timeout | Refuses to deliver mock text |

Copy `.dev.vars.example` to `.dev.vars` for Wrangler. Put secrets in `.dev.vars` or `wrangler secret put`. Do not commit them. Do not paste them into logs.

Switching a deployed worker:

```bash
# test is the default; set the matching test keys as secrets
npx wrangler secret put PAYMENT_MODE          # value: test  or  live
npx wrangler secret put WAFFO_MERCHANT_ID
npx wrangler secret put WAFFO_PRIVATE_KEY
npx wrangler secret put WAFFO_PRODUCT_ID
npx wrangler secret put WAFFO_WEBHOOK_PUBLIC_KEY
npx wrangler secret put PAYPAL_CLIENT_ID
npx wrangler secret put PAYPAL_CLIENT_SECRET
npx wrangler secret put PAYPAL_WEBHOOK_ID
npx wrangler secret put ALERT_WEBHOOK_URL
```

`ALERT_WEBHOOK_URL` receives JSON when a paid order is granted, a delivery fails, a webhook signature fails, or the free-tier cap is hit. The body has ids and amounts. It does not include prompts, emails, or secrets.

Leave `ALLOW_MOCK_CHECKOUT` unset on any deployed worker.

## Deploy

1. Create a D1 database and paste the id into `wrangler.jsonc` (the committed id is a placeholder):

   ```bash
   npx wrangler d1 create seasonal-studio
   npx wrangler d1 migrations apply seasonal-studio --remote
   ```

2. Set the secrets above. Keep `PAYMENT_MODE` as `test` until a real provider test payment has gone through.
3. `npx wrangler deploy`
4. Point the provider's test webhook at `https://<your-host>/api/webhooks/waffo` and `https://<your-host>/api/webhooks/paypal`.
5. Run `npm run verify` against the deployed origin with `BASE_URL=https://<your-host> npm run verify` after the domain in `site.config.ts` is the real one.

`npm run dev` does not need a Cloudflare login. `wrangler deploy` does.

Preview hosts (anything other than `domain`) send `noindex`. The production host does not. Order links are `noindex` everywhere. Googlebot, Bingbot, and GPTBot get the same HTML as a browser.

## Refunds

A failed or timed-out generation puts the **credit** back on the order page automatically. That is not a money refund.

Money refunds:

```bash
npm run refund -- --order <order-id> --reason "unused purchase"
```

The command prints test vs live before it does anything. Without API keys it marks the order `refund_pending` and prints the dashboard steps. It does not claim the money moved. With test keys it calls the provider (Waffo refund ticket, PayPal capture refund, or Stripe refund). A later signed `refund.succeeded` / `PAYMENT.CAPTURE.REFUNDED` / `charge.refunded` webhook marks the order refunded. Live refunds also need `--confirm-live`.

Customers can ask within 14 days from the contact page. The terms page states this in the Refunds section.

## How a payment is accepted

The server creates the order and the price. Waffo sessions send `priceSnapshot` plus `orderMerchantExternalId`. PayPal orders use Orders v2 `intent: CAPTURE` and `custom_id`. Stripe, once selected, uses Checkout `price_data.unit_amount`.

Credits are added only after a webhook signature checks out:

- Waffo: RSA-SHA256 over `timestamp + "." + raw body`, header `t=,v1=`, 45-minute window, Test or Production public key.
- PayPal: `transmissionId|time|webhookId|crc32` verified with a PayPal cert, or with `PAYPAL_WEBHOOK_PUBLIC_KEY` in tests. Cert URLs are limited to PayPal's own hosts, sandbox in test mode and live hosts in live mode.
- Stripe: HMAC-SHA256 of `timestamp + "." + raw body`.

The same `(provider, event type, event id)` is stored once. A retry returns 200 and does not add a second credit. A signed payload whose amount or mode does not match the order is rejected and adds nothing.

Returning from the checkout page does not add a credit.

## Launch check

`npm run verify` starts the site and checks:

- the six pages return 200
- footer links return 200
- `site.config.ts` has no unfinished placeholders, and pages do not print them
- sitemap, robots, and canonical use the production domain, and the production host is not `noindex`
- Googlebot, Bingbot, and GPTBot receive the same full HTML as a browser
- webhook routes respond (401 without a signature, not 404)
- favicon and share image are served
- test vs live is printed in a banner

Until the product fields are filled in, the placeholder and production-domain checks fail on purpose. The rest should pass.

## Docs this skeleton follows

- [Cloudflare Workers](https://developers.cloudflare.com/workers/)
- [Static assets](https://developers.cloudflare.com/workers/static-assets/)
- [D1](https://developers.cloudflare.com/d1/)
- [Waffo webhooks](https://docs.waffo.ai/api-reference/webhooks)
- [Waffo account reviews](https://docs.waffo.ai/mor/account-reviews)
- [Waffo AIGC compliance](https://docs.waffo.ai/mor/account-reviews/aigc-compliance)
- [Prompt Sift](https://docs.waffo.ai/api-reference/endpoints/content-safety/scan-prompt)
- [PayPal Orders v2](https://developer.paypal.com/docs/api/orders/v2/)
- [PayPal webhook verification](https://developer.paypal.com/api/rest/webhooks/rest/)
- [Stripe Checkout](https://docs.stripe.com/checkout/quickstart)
- [Stripe website checklist](https://docs.stripe.com/get-started/checklist/website)
