import type { OrderRepository } from "./storage/repository";

// Internal seam only. A gateway adapter MUST verify authenticity and
// authoritative settlement before constructing this confirmation. The Zeno
// webhook is the only caller; checkout is gated by CHECKOUT_AVAILABLE.
export interface VerifiedPayment {
  reference: string;
  orderId: number;
  orderToken: string;
  amount: number;
  currency: string;
  paid: boolean;
}

export async function acceptVerifiedPayment(store: OrderRepository, payment: VerifiedPayment) {
  const order = await store.byPaymentReference(payment.reference);
  if (!order) return { kind: "unknown" as const };
  // Validate against what was CHARGED, not the USD cost basis. Legacy orders
  // without the new columns fall back to amount_cents/currency.
  const chargedAmount = order.charge_amount_minor ?? order.amount_cents;
  const chargedCurrency = order.charge_currency ?? order.currency;
  if (
    !payment.paid ||
    payment.orderId !== order.id ||
    payment.orderToken !== order.token ||
    payment.amount !== chargedAmount ||
    payment.currency !== chargedCurrency
  ) {
    return { kind: "mismatch" as const };
  }
  const claimed = await store.claimPayment(
    order.id,
    payment.reference,
    payment.amount,
    payment.currency,
  );
  return claimed ? { kind: "paid" as const, order: claimed } : { kind: "duplicate" as const };
}

export interface VerifiedRenewalPayment {
  reference: string;
  renewalId: number;
  orderId: string;
  amount: number;
  currency: string;
  paid: boolean;
}

export async function acceptVerifiedRenewalPayment(
  store: OrderRepository,
  payment: VerifiedRenewalPayment,
) {
  const renewal = await store.renewalById(payment.renewalId);
  if (!renewal) return { kind: "unknown" as const };
  const chargedAmount = renewal.charge_amount_minor ?? renewal.amount_cents;
  const chargedCurrency = renewal.charge_currency ?? renewal.currency;
  if (
    !payment.paid ||
    payment.reference !== renewal.payment_reference ||
    payment.orderId !== `renewal:${renewal.id}` ||
    payment.amount !== chargedAmount ||
    payment.currency !== chargedCurrency
  ) {
    return { kind: "mismatch" as const };
  }
  const claimed = await store.claimRenewalPayment(
    renewal.id,
    payment.reference,
    payment.amount,
    payment.currency,
  );
  return claimed ? { kind: "paid" as const, renewal: claimed } : { kind: "duplicate" as const };
}
