import type { PublishedSite } from "./config.ts";
import type { PaymentMode } from "./config.ts";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function layout(input: {
  site: PublishedSite;
  production: boolean;
  canonical: string;
  pageTitle: string;
  description: string;
  paymentMode: PaymentMode;
  main: string;
  /** Private order pages stay out of the index even on the production host. */
  indexable?: boolean;
}): string {
  const title = input.site.keyword ? `${input.site.keyword} — ${input.pageTitle}` : input.pageTitle;
  const indexable = input.indexable !== false && input.production;
  const robots = indexable ? "" : `<meta name="robots" content="noindex, nofollow">`;
  const mode =
    input.paymentMode === "test"
      ? "Test mode. No live charges."
      : "Live payment mode. Real charges are enabled.";
  const placeholder = input.site.placeholdersRemain
    ? `<p class="banner">Skeleton build. The product name, domain, support email, and search keyword are unset until 5 Dec 2026. The price and the free-tier cap are placeholders, not a launch offer.</p>`
    : "";
  const email = input.site.supportEmail
    ? `<a href="mailto:${escapeHtml(input.site.supportEmail)}">${escapeHtml(input.site.supportEmail)}</a>`
    : "Support email not set";
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(input.description)}">
<link rel="canonical" href="${escapeHtml(input.canonical)}">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(input.description)}">
<meta property="og:url" content="${escapeHtml(input.canonical)}">
<meta property="og:image" content="${escapeHtml(new URL("/og.png", input.canonical).href)}">
<meta property="og:type" content="website">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#f3ecdf">
${robots}
<style>
:root { color-scheme: light; --paper: #f3ecdf; --ink: #1b1714; --red: #8f2d2a; --line: #d7c7b2; --card: #fffaf3; --muted: #5c534c; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body { font-family: Georgia, "Iowan Old Style", Palatino, "Palatino Linotype", serif; background: var(--paper); color: var(--ink); line-height: 1.5; overflow-wrap: anywhere; }
img, svg, video, canvas { max-width: 100%; height: auto; }
a { color: var(--red); }
.wrap { width: min(40rem, calc(100% - 2rem)); margin: 0 auto; }
header { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 0.5rem 1rem; padding: 0.85rem 0 0.4rem; }
.brand { font-weight: 700; color: inherit; text-decoration: none; letter-spacing: 0.01em; }
nav { display: flex; flex-wrap: wrap; gap: 0.35rem 0.8rem; }
nav a { color: inherit; text-decoration: none; border-bottom: 1px solid transparent; }
nav a:hover { border-bottom-color: var(--red); }
.mode { margin: 0; font-family: ui-sans-serif, system-ui, sans-serif; font-size: 0.78rem; letter-spacing: 0.04em; text-transform: uppercase; color: var(--red); }
.banner { font-family: ui-sans-serif, system-ui, sans-serif; font-size: 0.92rem; background: #f7e1c4; border: 1px solid #e2c39a; padding: 0.6rem 0.75rem; margin: 0.4rem 0 0.8rem; }
h1 { font-size: 1.85rem; line-height: 1.12; margin: 0.2rem 0 0.4rem; font-weight: 700; }
h2 { font-size: 1.25rem; line-height: 1.25; margin: 1.4rem 0 0.4rem; }
.lede { font-size: 1.05rem; margin: 0 0 0.9rem; }
.tool { background: var(--card); border: 1px solid var(--line); padding: 0.85rem; margin: 0 0 1rem; }
label { display: block; font-family: ui-sans-serif, system-ui, sans-serif; font-size: 0.82rem; margin-bottom: 0.35rem; }
textarea, input, select, button { width: 100%; max-width: 100%; font: 1rem/1.4 ui-sans-serif, system-ui, sans-serif; }
textarea, input, select { border: 1px solid var(--line); background: white; color: var(--ink); padding: 0.65rem 0.7rem; border-radius: 0; }
textarea { min-height: 7.5rem; resize: vertical; }
button, .button { display: inline-block; text-align: center; background: var(--red); color: white; border: 0; padding: 0.75rem 0.9rem; text-decoration: none; cursor: pointer; margin-top: 0.55rem; }
button.secondary { background: var(--ink); }
.actions { display: flex; flex-direction: column; gap: 0; }
.note, footer, .meta { font-family: ui-sans-serif, system-ui, sans-serif; color: var(--muted); font-size: 0.92rem; }
.result, .warn { border-left: 4px solid var(--red); padding: 0.2rem 0 0.2rem 0.8rem; margin: 0.8rem 0; }
footer { border-top: 1px solid var(--line); margin-top: 2rem; padding: 1rem 0 2rem; display: flex; flex-wrap: wrap; gap: 0.4rem 0.9rem; }
footer a { color: inherit; }
code, .break { word-break: break-all; }
@media (min-width: 720px) {
  h1 { font-size: 2.5rem; }
  .actions { flex-direction: row; gap: 0.6rem; }
  .actions button { width: auto; }
}
</style>
</head>
<body>
<div class="wrap">
<header>
  <a class="brand" href="/">${escapeHtml(input.site.name)}</a>
  <nav>
    <a href="/pricing">Pricing</a>
    <a href="/how-it-works">How it works</a>
    <a href="/contact">Contact</a>
  </nav>
</header>
<p class="mode">${escapeHtml(mode)}</p>
<main>
${placeholder}
${input.main}
</main>
<footer>
  <a href="/">Home</a>
  <a href="/pricing">Pricing</a>
  <a href="/how-it-works">How it works</a>
  <a href="/privacy">Privacy</a>
  <a href="/terms">Terms</a>
  <a href="/terms#refund">Refunds</a>
  <a href="/terms#acceptable-use">Acceptable use</a>
  <a href="/contact">Contact</a>
  <span>${email}</span>
</footer>
</div>
</body>
</html>`;
}
