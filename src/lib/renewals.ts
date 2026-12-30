import { loadShopCatalog, priceForCycle } from "./catalog";
import { isCycle, type Cycle } from "./pricing";
import { ApiError, getAccount, quoteServerRenewal } from "./rdpmonster";
import { createCheckout } from "./zenobank";
import { verifyTurnstile } from "./turnstile";
import { raiseAlert } from "./alerts";
import { renewalEnabled } from "./renewal-policy";
import { formatAmount } from "./checkout";
import { cancelMissingOrder, SERVER_GONE_MESSAGE } from "./orders";
import {
  activeRenewalForOrder,
  createRenewal,
  expireStaleRenewals,
  getOrderById,
  getOrderByToken,
  updateOrder,
  updateRenewal,
} from "./store";
import type { Order } from "./storage/types";

export class RenewalError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "RenewalError";
  }
}

export type RenewalSubject =
  { kind: "token"; token: string } | { kind: "account"; userId: string; orderId: number };

export interface RenewalInput {
  cycle: Cycle | null;
  turnstileToken: string | null;
}

export interface RenewalCheckoutResult {
  checkoutUrl: string;
  renewalId: number;
  existing: boolean;
}

const STALE_CHECKOUT_BUFFER_MS = 5 * 60 * 1000;

export function parseRenewalInput(payload: unknown, fallbackCycle: string): RenewalInput {
  if (payload !== undefined && payload !== null) {
    if (typeof payload !== "object" || Array.isArray(payload)) {
      throw new RenewalError("A JSON object is required", 400, "invalid_request");
    }
  }
  const record = (payload ?? {}) as Record<string, unknown>;

  let cycle: Cycle | null = null;
  if (record.cycle !== undefined && record.cycle !== null && record.cycle !== "") {
    if (typeof record.cycle !== "string" || !isCycle(record.cycle)) {
      throw new RenewalError("Choose a supported billing term", 400, "invalid_cycle");
    }
    cycle = record.cycle;
  } else if (isCycle(fallbackCycle)) {
    cycle = fallbackCycle;
  }

  let turnstileToken: string | null = null;
  if (record.turnstileToken !== undefined && record.turnstileToken !== null) {
    if (typeof record.turnstileToken !== "string" || record.turnstileToken.length > 4096) {
      throw new RenewalError("Complete the human verification challenge", 400, "invalid_turnstile");
    }
    turnstileToken = record.turnstileToken.trim() || null;
  }

  return { cycle, turnstileToken };
}

async function resolveOrder(subject: RenewalSubject): Promise<Order | null> {
  if (subject.kind === "token") return getOrderByToken(subject.token);
  const order = await getOrderById(subject.orderId);
  if (!order || order.user_id !== subject.userId) return null;
  return order;
}

/**
 * Create a hosted renewal checkout for an ACTIVE order.
 * The order is resolved by the bearer token or by a verified account owner;
 * no renewal row exists before the supplier dry-run quote and balance checks pass.
 */
export async function createRenewalCheckout(
  subject: RenewalSubject,
  payload: unknown,
  options: { origin?: string; remoteIp?: string | null; now?: Date } = {},
): Promise<RenewalCheckoutResult> {
  if (!renewalEnabled()) {
    throw new RenewalError("Renewals are not available yet.", 503, "renewals_unavailable");
  }

  const order = await resolveOrder(subject);
  if (!order) {
    throw new RenewalError("This order does not exist.", 404, "not_found");
  }
  if (order.status !== "ACTIVE" || !order.service_id) {
    throw new RenewalError(
      "Renewal is available for active servers only. Contact support.",
      409,
      "not_active",
    );
  }

  const input = parseRenewalInput(payload, order.cycle);
  const cycle = input.cycle;
  if (!cycle) {
    throw new RenewalError("Choose a supported billing term", 400, "invalid_cycle");
  }

  if (process.env.TURNSTILE_SECRET_KEY) {
    const verification = await verifyTurnstile(input.turnstileToken, options.remoteIp ?? null);
    if (!verification.success) {
      const missing = verification.codes.includes("missing-token");
      throw new RenewalError(
        missing
          ? "Complete the human verification challenge and try again."
          : "Human verification failed. Try again.",
        403,
        missing ? "turnstile_required" : "turnstile_failed",
      );
    }
  }

  let shop;
  try {
    shop = await loadShopCatalog();
  } catch (error) {
    if (!(error instanceof ApiError)) {
      raiseAlert({
        code: "catalog_unavailable",
        severity: "warning",
        message: "The catalogue could not be assembled for a renewal",
      });
    }
    throw new RenewalError("The catalogue is unavailable", 502, "catalog_unavailable");
  }

  const plan = shop.plans.find((candidate) => candidate.sku === order.plan_sku);
  if (!plan || typeof plan.retail[cycle] !== "number") {
    throw new RenewalError(
      "This plan cannot be renewed right now. Contact support.",
      409,
      "plan_unavailable",
    );
  }
  const amountCents = priceForCycle(plan, cycle);

  let quote;
  try {
    quote = await quoteServerRenewal(order.service_id, cycle);
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 404) {
        await cancelMissingOrder(order.id);
        throw new RenewalError(SERVER_GONE_MESSAGE, 409, "server_missing");
      }
      if (error.status === 409 && error.code === "renewal_in_progress") {
        throw new RenewalError(
          "A renewal is already being processed. Wait a moment and refresh.",
          409,
          "renewal_in_progress",
        );
      }
      if (error.status === 409) {
        throw new RenewalError(
          "This server cannot be renewed right now. Contact support.",
          409,
          "not_renewable",
        );
      }
      if (error.status === 400 && error.code === "cycle_not_offered") {
        throw new RenewalError(
          "This billing term is not offered for this server.",
          400,
          "invalid_cycle",
        );
      }
      if (error.status === 402) {
        throw new RenewalError(
          "Renewals are temporarily paused while capacity is replenished. No payment was taken.",
          503,
          "insufficient_supplier_balance",
        );
      }
    }
    throw new RenewalError(
      "Renewals are temporarily unavailable. No payment was taken.",
      502,
      "renewal_unavailable",
    );
  }

  if (!Number.isInteger(quote.totalCents) || quote.totalCents <= 0) {
    raiseAlert({
      code: "renewal_quote_invalid",
      severity: "critical",
      message: "The supplier returned an invalid renewal quote",
      context: { orderId: order.id, supplierTotalCents: quote.totalCents },
    });
    throw new RenewalError(
      "Renewals are temporarily unavailable. No payment was taken.",
      502,
      "renewal_unavailable",
    );
  }

  let balanceCents =
    typeof quote.balanceCents === "number" && Number.isFinite(quote.balanceCents)
      ? quote.balanceCents
      : undefined;
  if (balanceCents === undefined) {
    try {
      balanceCents = (await getAccount()).balanceCents;
    } catch {
      throw new RenewalError(
        "Renewals are paused while capacity is verified. No payment was taken.",
        503,
        "supplier_balance_unavailable",
      );
    }
  }
  if (balanceCents < quote.totalCents) {
    raiseAlert({
      code: "renewal_blocked_supplier_balance",
      severity: "critical",
      message: "Renewal is blocked because the supplier balance is below the quoted renewal cost",
      context: {
        orderId: order.id,
        requiredCents: quote.totalCents,
        availableCents: balanceCents,
      },
    });
    throw new RenewalError(
      "Renewals are temporarily paused while capacity is replenished. No payment was taken.",
      503,
      "insufficient_supplier_balance",
    );
  }

  if (amountCents < quote.totalCents) {
    raiseAlert({
      code: "renewal_pricing_below_cost",
      severity: "critical",
      message: "Renewal checkout is blocked because the retail price is below the supplier cost",
      context: {
        orderId: order.id,
        amountCents,
        supplierTotalCents: quote.totalCents,
      },
    });
    throw new RenewalError(
      "Renewal pricing is temporarily unavailable. No payment was taken.",
      503,
      "pricing_unavailable",
    );
  }

  const now = options.now ?? new Date();
  await expireStaleRenewals(
    order.id,
    new Date(now.getTime() - STALE_CHECKOUT_BUFFER_MS).toISOString(),
  );

  const active = await activeRenewalForOrder(order.id);
  if (active) {
    if (active.status === "PENDING_PAYMENT" && active.checkout_url) {
      return { checkoutUrl: active.checkout_url, renewalId: active.id, existing: true };
    }
    if (active.status === "PAID" || active.status === "RENEWING") {
      throw new RenewalError(
        "A renewal payment is already being processed.",
        409,
        "renewal_in_progress",
      );
    }
    if (active.status === "PENDING_PAYMENT") {
      await updateRenewal(active.id, {
        status: "EXPIRED",
        error: "Checkout could not be started. No payment was taken.",
      });
    }
  }

  if (quote.expiresAt) {
    await updateOrder(order.id, { expires_at: quote.expiresAt });
  }

  const renewal = await createRenewal({
    orderId: order.id,
    cycle,
    amountCents,
    chargeCurrency: "USD",
    chargeAmountMinor: amountCents,
    supplierCostCents: quote.totalCents,
    supplierPreviousExpiresAt: quote.expiresAt ?? order.expires_at,
  });
  if (!renewal) {
    const raced = await activeRenewalForOrder(order.id);
    if (raced?.status === "PENDING_PAYMENT" && raced.checkout_url) {
      return { checkoutUrl: raced.checkout_url, renewalId: raced.id, existing: true };
    }
    throw new RenewalError(
      "Another renewal is already being started. Refresh and try again.",
      409,
      "renewal_in_progress",
    );
  }

  const origin = options.origin?.replace(/\/+$/, "") ?? "";
  let checkout;
  try {
    checkout = await createCheckout({
      orderId: `renewal:${renewal.id}`,
      priceAmount: formatAmount(amountCents),
      priceCurrency: "USD",
      successRedirectUrl: origin
        ? `${origin}/order/${order.token}?renewal=${renewal.id}`
        : undefined,
    });
  } catch {
    await updateRenewal(renewal.id, {
      status: "EXPIRED",
      error: "Checkout could not be started. No payment was taken; try again.",
    });
    throw new RenewalError("The payment gateway is unavailable", 502, "gateway_unavailable");
  }

  await updateRenewal(renewal.id, {
    payment_reference: checkout.id,
    checkout_url: checkout.checkoutUrl,
    checkout_expires_at: checkout.expiresAt,
  });

  return { checkoutUrl: checkout.checkoutUrl, renewalId: renewal.id, existing: false };
}
