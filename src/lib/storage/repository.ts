import { randomBytes } from "node:crypto";
import type { Order, OrderRenewal, OrderStatus, RenewalStatus, SqlDatabase } from "./types";

type Patch = Partial<Omit<Order, "id" | "token" | "created_at">>;
const PATCH_KEYS = new Set([
  "plan_sku",
  "os",
  "cycle",
  "amount_cents",
  "status",
  "email",
  "service_id",
  "primary_ip",
  "power_state",
  "power_checked_at",
  "expires_at",
  "username",
  "password_enc",
  "error",
  "payment_reference",
  "currency",
  "charge_currency",
  "charge_amount_minor",
  "fx_rate",
  "quote_expires_at",
]);

export class OrderRepository {
  constructor(private readonly db: SqlDatabase) {}

  async create(input: {
    planSku: string;
    os: string;
    cycle: string;
    amountCents: number;
    email?: string | null;
    chargeCurrency?: string;
    chargeAmountMinor?: number;
    fxRate?: string | null;
    quoteExpiresAt?: string | null;
  }): Promise<Order> {
    const now = new Date().toISOString();
    const row = await this.db
      .prepare(
        `INSERT INTO orders (token, plan_sku, os, cycle, amount_cents, status, email, charge_currency, charge_amount_minor, fx_rate, quote_expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'PENDING_PAYMENT', ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      )
      .bind(
        randomBytes(24).toString("base64url"),
        input.planSku,
        input.os,
        input.cycle,
        input.amountCents,
        input.email ?? null,
        input.chargeCurrency ?? "USD",
        input.chargeAmountMinor ?? input.amountCents,
        input.fxRate ?? null,
        input.quoteExpiresAt ?? null,
        now,
        now,
      )
      .first<Order>();
    if (!row) throw new Error("Order could not be persisted");
    return row;
  }

  byId(id: number) {
    return this.db.prepare("SELECT * FROM orders WHERE id = ?").bind(id).first<Order>();
  }

  byToken(token: string) {
    return this.db.prepare("SELECT * FROM orders WHERE token = ?").bind(token).first<Order>();
  }

  byService(id: string) {
    return this.db.prepare("SELECT * FROM orders WHERE service_id = ?").bind(id).first<Order>();
  }

  byPaymentReference(id: string) {
    return this.db
      .prepare("SELECT * FROM orders WHERE payment_reference = ?")
      .bind(id)
      .first<Order>();
  }

  hasWebhookEvent(svixId: string) {
    if (!svixId) return Promise.resolve(false);
    return this.db
      .prepare("SELECT svix_id FROM webhook_events WHERE svix_id = ?")
      .bind(svixId)
      .first<{ svix_id: string }>()
      .then((row) => Boolean(row));
  }

  async recordWebhookEvent(svixId: string, type: string) {
    if (!svixId) return;
    await this.db
      .prepare(
        "INSERT OR IGNORE INTO webhook_events (svix_id, type, created_at) VALUES (?, ?, ?) RETURNING svix_id",
      )
      .bind(svixId, type, new Date().toISOString())
      .first<{ svix_id: string }>();
  }

  private fieldEntries(patch: Patch): [string, string | number | null][] {
    const entries = Object.entries(patch).filter(([, value]) => value !== undefined) as [
      string,
      string | number | null,
    ][];
    if (entries.some(([key]) => !PATCH_KEYS.has(key))) throw new Error("Unsupported order field");
    return entries;
  }

  async update(id: number, patch: Patch): Promise<Order> {
    const entries = this.fieldEntries(patch);
    if (!entries.length) {
      const row = await this.byId(id);
      if (!row) throw new Error("Order not found");
      return row;
    }
    const row = await this.db
      .prepare(
        `UPDATE orders SET ${entries.map(([key]) => `${key} = ?`).join(", ")}, updated_at = ? WHERE id = ? RETURNING *`,
      )
      .bind(...entries.map(([, value]) => value), new Date().toISOString(), id)
      .first<Order>();
    if (!row) throw new Error("Order not found");
    return row;
  }

  /**
   * Compare-and-swap update for supplier-driven writes.
   *
   * Returns null when another writer already moved the order, so a stale
   * observation can never regress or resurrect a status. Callers must re-read
   * rather than retrying the write with a fresh expectation.
   */
  updateStatus(id: number, expected: OrderStatus, patch: Patch): Promise<Order | null> {
    const entries = this.fieldEntries(patch);
    if (!entries.length) {
      return this.byId(id).then((row) => (row?.status === expected ? row : null));
    }
    return this.db
      .prepare(
        `UPDATE orders SET ${entries.map(([key]) => `${key} = ?`).join(", ")}, updated_at = ? WHERE id = ? AND status = ? RETURNING *`,
      )
      .bind(...entries.map(([, value]) => value), new Date().toISOString(), id, expected)
      .first<Order>();
  }

  /**
   * Authoritative deletion. Cancellation beats a concurrent stale sync because
   * the write is not conditional on the status the caller last read.
   */
  async cancel(id: number, error: string): Promise<Order> {
    const row = await this.db
      .prepare(
        `UPDATE orders
       SET status = 'CANCELLED', primary_ip = NULL, power_state = NULL,
           power_checked_at = NULL, username = NULL, password_enc = NULL,
           error = ?, updated_at = ?
       WHERE id = ? AND status != 'CANCELLED' RETURNING *`,
      )
      .bind(error, new Date().toISOString(), id)
      .first<Order>();
    if (row) return row;
    const existing = await this.byId(id);
    if (!existing) throw new Error("Order not found");
    return existing;
  }

  // One database write claims a verified payment. Duplicate webhooks cannot win twice.
  // Compares the CHARGED amount/currency; COALESCE keeps legacy rows (which only
  // have amount_cents/currency) working until they are backfilled.
  claimPayment(id: number, reference: string, amount: number, currency = "USD") {
    return this.db
      .prepare(
        `UPDATE orders SET status = 'PAID', error = NULL, updated_at = ?
       WHERE id = ? AND payment_reference = ? AND COALESCE(charge_amount_minor, amount_cents) = ? AND COALESCE(charge_currency, currency) = ? AND status = 'PENDING_PAYMENT' RETURNING *`,
      )
      .bind(new Date().toISOString(), id, reference, amount, currency)
      .first<Order>();
  }

  // Persist intent BEFORE the billable API call. An interrupted claim never auto-creates again.
  claimProvision(id: number) {
    return this.db
      .prepare(
        `UPDATE orders SET status = 'PROVISIONING', error = 'Creation started; awaiting confirmation', updated_at = ?
       WHERE id = ? AND status = 'PAID' AND service_id IS NULL RETURNING *`,
      )
      .bind(new Date().toISOString(), id)
      .first<Order>();
  }

  // One accepted power action per order per window. The conditional insert is
  // atomic, so concurrent requests cannot both reach the supplier. actor_id is
  // null for customer-driven actions and the session user id for staff.
  claimPowerAction(orderId: number, action: string, cooldownMs = 10_000) {
    return this.claimPowerActionForActor(orderId, action, null, cooldownMs);
  }

  claimPowerActionForActor(
    orderId: number,
    action: string,
    actorId: string | null,
    cooldownMs = 10_000,
  ) {
    const now = new Date();
    const cutoff = new Date(now.getTime() - Math.max(0, cooldownMs)).toISOString();
    return this.db
      .prepare(
        `INSERT INTO power_actions (order_id, action, outcome, actor_id, created_at, updated_at)
       SELECT ?, ?, 'requested', ?, ?, ?
       WHERE NOT EXISTS (
         SELECT 1 FROM power_actions WHERE order_id = ? AND created_at > ?
       )
       RETURNING id`,
      )
      .bind(orderId, action, actorId, now.toISOString(), now.toISOString(), orderId, cutoff)
      .first<{ id: number }>();
  }

  finishPowerAction(id: number, outcome: string) {
    return this.db
      .prepare("UPDATE power_actions SET outcome = ?, updated_at = ? WHERE id = ? RETURNING id")
      .bind(outcome, new Date().toISOString(), id)
      .first<{ id: number }>();
  }

  // Credentials are written once. The CAS makes every concurrent writer safe;
  // only the winner may notify the customer.
  claimCredentials(id: number, username: string, passwordEnc: string) {
    return this.db
      .prepare(
        `UPDATE orders SET username = ?, password_enc = ?, updated_at = ?
       WHERE id = ? AND password_enc IS NULL AND status = 'ACTIVE' RETURNING *`,
      )
      .bind(username, passwordEnc, new Date().toISOString(), id)
      .first<Order>();
  }

  // One send attempt per claim, spaced by the caller. Attempts are bounded so a
  // persistent failure cannot notify forever.
  claimCredentialEmail(id: number, retryAfter: string, maxAttempts = 3) {
    const now = new Date().toISOString();
    return this.db
      .prepare(
        `UPDATE orders
       SET credentials_email_attempts = credentials_email_attempts + 1,
           credentials_email_last_attempt_at = ?,
           updated_at = ?
       WHERE id = ? AND status = 'ACTIVE' AND credentials_emailed_at IS NULL
         AND email IS NOT NULL AND password_enc IS NOT NULL
         AND credentials_email_attempts < ?
         AND (credentials_email_last_attempt_at IS NULL OR credentials_email_last_attempt_at < ?)
       RETURNING *`,
      )
      .bind(now, now, id, maxAttempts, retryAfter)
      .first<Order>();
  }

  markCredentialEmailSent(id: number) {
    const now = new Date().toISOString();
    return this.db
      .prepare(
        `UPDATE orders SET credentials_emailed_at = ?, updated_at = ?
       WHERE id = ? AND credentials_emailed_at IS NULL RETURNING *`,
      )
      .bind(now, now, id)
      .first<Order>();
  }

  async pendingCredentialEmails(cutoff: string, limit = 5, maxAttempts = 3) {
    return (
      await this.db
        .prepare(
          `SELECT * FROM orders
         WHERE status = 'ACTIVE' AND credentials_emailed_at IS NULL
           AND email IS NOT NULL AND password_enc IS NOT NULL
           AND credentials_email_attempts < ?
           AND (credentials_email_last_attempt_at IS NULL OR credentials_email_last_attempt_at < ?)
         ORDER BY updated_at ASC LIMIT ?`,
        )
        .bind(maxAttempts, cutoff, limit)
        .all<Order>()
    ).results;
  }

  // Bounded reconciliation query: only settled work that has not moved recently.
  // The caller passes the statuses it can actually act on, so parked PAID work
  // cannot occupy the window and starve PROVISIONING syncs.
  async stale(
    cutoff: string,
    limit = 25,
    statuses: readonly OrderStatus[] = ["PAID", "PROVISIONING"],
  ) {
    if (!statuses.length) return [];
    const placeholders = statuses.map(() => "?").join(", ");
    return (
      await this.db
        .prepare(
          `SELECT * FROM orders WHERE status IN (${placeholders}) AND updated_at < ? ORDER BY updated_at ASC LIMIT ?`,
        )
        .bind(...statuses, cutoff, limit)
        .all<Order>()
    ).results;
  }

  async recent(limit = 50) {
    return (
      await this.db
        .prepare("SELECT * FROM orders ORDER BY id DESC LIMIT ?")
        .bind(limit)
        .all<Order>()
    ).results;
  }

  // Staff console reads. These are deliberately full-table reads bounded by a
  // limit; the console is a low-traffic operator surface, not a public API.
  async statusCounts(): Promise<{ status: OrderStatus; count: number }[]> {
    return (
      await this.db
        .prepare("SELECT status, COUNT(*) AS count FROM orders GROUP BY status")
        .all<{ status: OrderStatus; count: number }>()
    ).results;
  }

  async powerHistoryForOrder(orderId: number, limit = 25) {
    return (
      await this.db
        .prepare(
          `SELECT id, order_id, action, outcome, actor_id, created_at
         FROM power_actions WHERE order_id = ? ORDER BY id DESC LIMIT ?`,
        )
        .bind(orderId, limit)
        .all<PowerActionRecord>()
    ).results;
  }

  async recentActivity(limit = 100) {
    return (
      await this.db
        .prepare(
          `SELECT id, order_id, action, outcome, actor_id, created_at
         FROM power_actions ORDER BY id DESC LIMIT ?`,
        )
        .bind(limit)
        .all<PowerActionRecord>()
    ).results;
  }

  // Account linkage. A verified email claims only unlinked orders; an order
  // already linked to another user is never reassigned.
  claimOrdersForUser(userId: string, email: string) {
    return this.db
      .prepare(
        `UPDATE orders SET user_id = ?, updated_at = ?
       WHERE user_id IS NULL AND lower(email) = ?
       RETURNING id`,
      )
      .bind(userId, new Date().toISOString(), email.trim().toLowerCase())
      .all<{ id: number }>();
  }

  async ordersForUser(userId: string, limit = 100) {
    return (
      await this.db
        .prepare(
          `SELECT id, token, plan_sku, os, cycle, status, amount_cents, expires_at, created_at
         FROM orders WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
        )
        .bind(userId, limit)
        .all<AccountOrderSummary>()
    ).results;
  }

  private renewalFieldEntries(patch: RenewalPatch): [string, string | number | null][] {
    const entries = Object.entries(patch).filter(([, value]) => value !== undefined) as [
      string,
      string | number | null,
    ][];
    if (entries.some(([key]) => !RENEWAL_PATCH_KEYS.has(key))) {
      throw new Error("Unsupported renewal field");
    }
    return entries;
  }

  // A conditional insert plus the partial unique index allows exactly one
  // outstanding renewal per order. A concurrent second writer gets null.
  async createRenewal(input: {
    orderId: number;
    cycle: string;
    amountCents: number;
    chargeCurrency?: string;
    chargeAmountMinor?: number;
    supplierCostCents?: number | null;
    supplierPreviousExpiresAt?: string | null;
  }): Promise<OrderRenewal | null> {
    const now = new Date().toISOString();
    try {
      return await this.db
        .prepare(
          `INSERT INTO order_renewals (
             order_id, cycle, amount_cents, currency, charge_currency, charge_amount_minor,
             status, supplier_cost_cents, supplier_previous_expires_at, created_at, updated_at
           ) VALUES (?, ?, ?, 'USD', ?, ?, 'PENDING_PAYMENT', ?, ?, ?, ?) RETURNING *`,
        )
        .bind(
          input.orderId,
          input.cycle,
          input.amountCents,
          input.chargeCurrency ?? "USD",
          input.chargeAmountMinor ?? input.amountCents,
          input.supplierCostCents ?? null,
          input.supplierPreviousExpiresAt ?? null,
          now,
          now,
        )
        .first<OrderRenewal>();
    } catch (error) {
      if (/UNIQUE constraint failed/i.test(String(error))) return null;
      throw error;
    }
  }

  renewalById(id: number) {
    return this.db
      .prepare("SELECT * FROM order_renewals WHERE id = ?")
      .bind(id)
      .first<OrderRenewal>();
  }

  renewalByPaymentReference(reference: string) {
    return this.db
      .prepare("SELECT * FROM order_renewals WHERE payment_reference = ?")
      .bind(reference)
      .first<OrderRenewal>();
  }

  activeRenewalForOrder(orderId: number) {
    return this.db
      .prepare(
        `SELECT * FROM order_renewals
         WHERE order_id = ? AND status IN ('PENDING_PAYMENT', 'PAID', 'RENEWING')
         ORDER BY id DESC LIMIT 1`,
      )
      .bind(orderId)
      .first<OrderRenewal>();
  }

  latestRenewalForOrder(orderId: number) {
    return this.db
      .prepare("SELECT * FROM order_renewals WHERE order_id = ? ORDER BY id DESC LIMIT 1")
      .bind(orderId)
      .first<OrderRenewal>();
  }

  async renewalsForOrder(orderId: number, limit = 25) {
    return (
      await this.db
        .prepare("SELECT * FROM order_renewals WHERE order_id = ? ORDER BY id DESC LIMIT ?")
        .bind(orderId, limit)
        .all<OrderRenewal>()
    ).results;
  }

  async updateRenewal(id: number, patch: RenewalPatch): Promise<OrderRenewal> {
    const entries = this.renewalFieldEntries(patch);
    if (!entries.length) {
      const row = await this.renewalById(id);
      if (!row) throw new Error("Renewal not found");
      return row;
    }
    const row = await this.db
      .prepare(
        `UPDATE order_renewals SET ${entries.map(([key]) => `${key} = ?`).join(", ")}, updated_at = ? WHERE id = ? RETURNING *`,
      )
      .bind(...entries.map(([, value]) => value), new Date().toISOString(), id)
      .first<OrderRenewal>();
    if (!row) throw new Error("Renewal not found");
    return row;
  }

  async expireStaleRenewals(orderId: number, cutoffIso: string) {
    return (
      await this.db
        .prepare(
          `UPDATE order_renewals
           SET status = 'EXPIRED', error = COALESCE(error, 'Checkout expired before payment.'), updated_at = ?
           WHERE order_id = ? AND status = 'PENDING_PAYMENT'
             AND COALESCE(checkout_expires_at, updated_at) < ? RETURNING id`,
        )
        .bind(new Date().toISOString(), orderId, cutoffIso)
        .all<{ id: number }>()
    ).results;
  }

  async claimRenewalPayment(id: number, reference: string, amount: number, currency = "USD") {
    const now = new Date().toISOString();
    try {
      return await this.db
        .prepare(
          `UPDATE order_renewals SET status = 'PAID', paid_at = ?, error = NULL, updated_at = ?
           WHERE id = ? AND payment_reference = ?
             AND COALESCE(charge_amount_minor, amount_cents) = ?
             AND COALESCE(charge_currency, currency) = ?
             AND status IN ('PENDING_PAYMENT', 'EXPIRED') RETURNING *`,
        )
        .bind(now, now, id, reference, amount, currency)
        .first<OrderRenewal>();
    } catch (error) {
      // A late payment for an EXPIRED checkout can collide with the partial
      // unique index when a newer renewal is active. Money moved: record it for
      // operator review instead of failing the webhook and losing the event.
      if (!/UNIQUE constraint failed/i.test(String(error))) throw error;
      return await this.db
        .prepare(
          `UPDATE order_renewals
           SET status = 'REVIEW_REQUIRED', paid_at = ?, updated_at = ?,
               error = 'Payment received after checkout expiry while another renewal is active; support review required.'
           WHERE id = ? AND payment_reference = ?
             AND COALESCE(charge_amount_minor, amount_cents) = ?
             AND COALESCE(charge_currency, currency) = ?
             AND status IN ('PENDING_PAYMENT', 'EXPIRED') RETURNING *`,
        )
        .bind(now, now, id, reference, amount, currency)
        .first<OrderRenewal>();
    }
  }

  claimRenewal(id: number) {
    const now = new Date().toISOString();
    return this.db
      .prepare(
        `UPDATE order_renewals SET status = 'RENEWING', claimed_at = ?, updated_at = ?
         WHERE id = ? AND status = 'PAID' AND claimed_at IS NULL RETURNING *`,
      )
      .bind(now, now, id)
      .first<OrderRenewal>();
  }

  finishRenewal(id: number, expectedStatus: RenewalStatus, patch: RenewalPatch) {
    const entries = this.renewalFieldEntries(patch);
    if (!entries.length) {
      return this.renewalById(id).then((row) => (row?.status === expectedStatus ? row : null));
    }
    return this.db
      .prepare(
        `UPDATE order_renewals SET ${entries.map(([key]) => `${key} = ?`).join(", ")}, updated_at = ?
         WHERE id = ? AND status = ? RETURNING *`,
      )
      .bind(...entries.map(([, value]) => value), new Date().toISOString(), id, expectedStatus)
      .first<OrderRenewal>();
  }

  async staleRenewals(
    cutoff: string,
    limit = 25,
    statuses: readonly RenewalStatus[] = ["PAID", "RENEWING"],
  ) {
    if (!statuses.length) return [];
    const placeholders = statuses.map(() => "?").join(", ");
    return (
      await this.db
        .prepare(
          `SELECT * FROM order_renewals WHERE status IN (${placeholders}) AND updated_at < ? ORDER BY updated_at ASC LIMIT ?`,
        )
        .bind(...statuses, cutoff, limit)
        .all<OrderRenewal>()
    ).results;
  }

  async stalePendingRenewals(cutoff: string, limit = 25) {
    return (
      await this.db
        .prepare(
          `SELECT * FROM order_renewals
           WHERE status = 'PENDING_PAYMENT' AND COALESCE(checkout_expires_at, updated_at) < ?
           ORDER BY updated_at ASC LIMIT ?`,
        )
        .bind(cutoff, limit)
        .all<OrderRenewal>()
    ).results;
  }
}

type RenewalPatch = Partial<Omit<OrderRenewal, "id" | "order_id" | "created_at">>;
const RENEWAL_PATCH_KEYS = new Set([
  "cycle",
  "amount_cents",
  "currency",
  "charge_currency",
  "charge_amount_minor",
  "status",
  "supplier_cost_cents",
  "supplier_total_cents",
  "supplier_previous_expires_at",
  "supplier_new_expires_at",
  "payment_reference",
  "checkout_url",
  "checkout_expires_at",
  "error",
  "paid_at",
  "claimed_at",
  "completed_at",
]);

export interface AccountOrderSummary {
  id: number;
  token: string;
  plan_sku: string;
  os: string;
  cycle: string;
  status: OrderStatus;
  amount_cents: number;
  expires_at: string | null;
  created_at: string;
}

export interface PowerActionRecord {
  id: number;
  order_id: number;
  action: string;
  outcome: string;
  actor_id: string | null;
  created_at: string;
}
