/**
 * The only product file you should need to edit when this skeleton becomes a site.
 * Unset text fields use the uppercase placeholder. npm run verify fails until they
 * are replaced. Price and caps are numeric placeholders so the pay-per-use path
 * can be exercised; replace them when the product is decided (5 Dec 2026).
 */
export const siteConfig = {
  siteName: "TODO",
  domain: "TODO",
  supportEmail: "TODO",
  primaryKeyword: "TODO",
  title: "TODO",
  description: "TODO",
  /** Underlying model, disclosed on Pricing and Terms once a real generator is connected. */
  modelName: "TODO",
  modelVendor: "TODO",
  currency: "USD" as const,
  // TODO: set the real price in USD cents on 5 Dec 2026
  priceCents: 100,
  // TODO: set the real free-tier daily spend cap in USD cents on 5 Dec 2026
  dailySpendCapCents: 100,
  // TODO: set the estimated provider cost of one free generation in USD cents on 5 Dec 2026
  freeGenerationCostCents: 100,
};

export type SiteConfig = typeof siteConfig;
