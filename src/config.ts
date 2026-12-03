import { siteConfig, type SiteConfig } from "../site.config.ts";

export type PaymentMode = "test" | "live";

export interface PublishedSite {
  config: SiteConfig;
  name: string;
  title: string;
  description: string;
  keyword: string | null;
  domain: string | null;
  supportEmail: string | null;
  priceCents: number | null;
  dailySpendCapCents: number;
  freeGenerationCostCents: number;
  modelName: string | null;
  modelVendor: string | null;
  placeholdersRemain: boolean;
}

function unset(value: string): boolean {
  return value === "TODO";
}

export function publishSite(config: SiteConfig = siteConfig): PublishedSite {
  const placeholdersRemain =
    unset(config.siteName) ||
    unset(config.domain) ||
    unset(config.supportEmail) ||
    unset(config.primaryKeyword) ||
    unset(config.title) ||
    unset(config.description) ||
    unset(config.modelName) ||
    unset(config.modelVendor);
  return {
    config,
    name: unset(config.siteName) ? "Untitled tool" : config.siteName,
    title: unset(config.title) ? "One generation on a private link" : config.title,
    description: unset(config.description)
      ? "Pay once, open a private link, and run a single generation. No account."
      : config.description,
    keyword: unset(config.primaryKeyword) ? null : config.primaryKeyword,
    domain: unset(config.domain) ? null : config.domain,
    supportEmail: unset(config.supportEmail) ? null : config.supportEmail,
    priceCents: typeof config.priceCents === "number" ? config.priceCents : null,
    dailySpendCapCents: typeof config.dailySpendCapCents === "number" ? config.dailySpendCapCents : 0,
    freeGenerationCostCents:
      typeof config.freeGenerationCostCents === "number" ? config.freeGenerationCostCents : 0,
    modelName: unset(config.modelName) ? null : config.modelName,
    modelVendor: unset(config.modelVendor) ? null : config.modelVendor,
    placeholdersRemain,
  };
}

export function parsePaymentMode(value: string | undefined): PaymentMode {
  if (value === "live") return "live";
  return "test";
}

export function requestHost(request: Request): string {
  return (request.headers.get("host") ?? new URL(request.url).host).toLowerCase();
}

export function isProductionHost(host: string, domain: string | null): boolean {
  if (!domain) return false;
  return host.split(":")[0].toLowerCase() === domain.toLowerCase();
}

export function canonicalOrigin(request: Request, domain: string | null): string {
  if (domain) return `https://${domain}`;
  const url = new URL(request.url);
  return `${url.protocol}//${url.host}`;
}

export function attribution(request: Request): { source: string; referrer: string } {
  const url = new URL(request.url);
  const referrer = (request.headers.get("referer") ?? "").slice(0, 500);
  const utm = url.searchParams.get("utm_source") || url.searchParams.get("src") || "";
  let source = utm;
  if (!source && referrer) {
    try {
      source = new URL(referrer).hostname;
    } catch {
      source = "referral";
    }
  }
  if (!source) source = "direct";
  return { source: source.slice(0, 120), referrer };
}

export function dayUtc(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function iso(nowMs: number): string {
  return new Date(nowMs).toISOString();
}
