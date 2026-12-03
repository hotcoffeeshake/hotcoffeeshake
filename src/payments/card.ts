/**
 * The one module to swap when the card provider changes.
 * Waffo is the default card provider. PayPal stays registered in ./index.ts.
 * To use Stripe instead of Waffo, comment the first line and uncomment the second.
 */
export { waffoProvider as cardProvider } from "./waffo.ts";
// export { stripeProvider as cardProvider } from "./stripe.ts";
