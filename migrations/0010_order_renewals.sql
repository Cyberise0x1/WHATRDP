-- Customer self-service renewal. Additive only.
-- Rollback: drop order_renewals and its indexes; the nullable orders.expires_at
-- column is harmless if left in place.
ALTER TABLE orders ADD COLUMN expires_at TEXT;

CREATE TABLE IF NOT EXISTS order_renewals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL,
  cycle TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  charge_currency TEXT,
  charge_amount_minor INTEGER,
  status TEXT NOT NULL DEFAULT 'PENDING_PAYMENT',
  supplier_cost_cents INTEGER,
  supplier_total_cents INTEGER,
  supplier_previous_expires_at TEXT,
  supplier_new_expires_at TEXT,
  payment_reference TEXT,
  checkout_url TEXT,
  checkout_expires_at TEXT,
  error TEXT,
  paid_at TEXT,
  claimed_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_order_renewals_order
  ON order_renewals(order_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_order_renewals_payment_reference
  ON order_renewals(payment_reference) WHERE payment_reference IS NOT NULL;

-- One outstanding renewal per order at the database level.
CREATE UNIQUE INDEX IF NOT EXISTS idx_order_renewals_active_order
  ON order_renewals(order_id) WHERE status IN ('PENDING_PAYMENT', 'PAID', 'RENEWING');
