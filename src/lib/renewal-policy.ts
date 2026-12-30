import { checkoutEnabled } from "./checkout-policy";

/**
 * Server-side renewal gate. Checkout must be enabled and the reviewed
 * per-environment switch must be on. The browser receives only the boolean
 * result, never the deployment environment.
 */
export function renewalEnabled(): boolean {
  return checkoutEnabled() && process.env.RENEWAL_ENABLED === "true";
}
