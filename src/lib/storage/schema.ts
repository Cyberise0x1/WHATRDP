// Fresh local databases use the current schema. Historical databases require
// the reviewed forward migration; this bootstrap must not rewrite user data.
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT UNIQUE NOT NULL,
  plan_sku TEXT NOT NULL,
  os TEXT NOT NULL,
  cycle TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING_PAYMENT',
  email TEXT,
  user_id TEXT,
  service_id TEXT,
  primary_ip TEXT,
  power_state TEXT,
  power_checked_at TEXT,
  expires_at TEXT,
  username TEXT,
  password_enc TEXT,
  error TEXT,
  payment_reference TEXT,
  currency TEXT NOT NULL DEFAULT 'USD',
  charge_currency TEXT,
  charge_amount_minor INTEGER,
  fx_rate TEXT,
  quote_expires_at TEXT,
  credentials_emailed_at TEXT,
  credentials_email_attempts INTEGER NOT NULL DEFAULT 0,
  credentials_email_last_attempt_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_service ON orders(service_id);
CREATE INDEX IF NOT EXISTS idx_orders_payment_reference ON orders(payment_reference);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
CREATE TABLE IF NOT EXISTS webhook_events (
  svix_id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS power_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  outcome TEXT NOT NULL,
  actor_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_power_actions_order_created
  ON power_actions(order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_power_actions_actor
  ON power_actions(actor_id, created_at DESC);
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
CREATE UNIQUE INDEX IF NOT EXISTS idx_order_renewals_active_order
  ON order_renewals(order_id) WHERE status IN ('PENDING_PAYMENT', 'PAID', 'RENEWING');
CREATE TABLE IF NOT EXISTS backup_heartbeat (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  environment TEXT NOT NULL,
  exported_at TEXT NOT NULL,
  sql_key TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_backup_heartbeat_environment
  ON backup_heartbeat(environment, exported_at DESC);
-- Auth tables mirror migrations/0008_staff_auth.sql. The role column's DB
-- default is 'staff'; Better Auth always writes 'customer' or 'staff' on create.
CREATE TABLE IF NOT EXISTS user (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  email_verified INTEGER NOT NULL DEFAULT 0,
  image TEXT,
  role TEXT NOT NULL DEFAULT 'staff',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS session (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_session_user ON session(user_id);
CREATE TABLE IF NOT EXISTS account (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  access_token TEXT,
  refresh_token TEXT,
  access_token_expires_at TEXT,
  refresh_token_expires_at TEXT,
  scope TEXT,
  id_token TEXT,
  password TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS verification (
  id TEXT PRIMARY KEY,
  identifier TEXT NOT NULL,
  value TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_verification_identifier ON verification(identifier);
CREATE TABLE IF NOT EXISTS staff_revocations (
  email TEXT PRIMARY KEY,
  reason TEXT,
  revoked_at TEXT NOT NULL
);
`;
