export type OrderStatus =
  | "PENDING_PAYMENT"
  | "PAID"
  | "PROVISIONING"
  | "ACTIVE"
  | "FAILED"
  | "CANCELLED"
  | "REVIEW_REQUIRED";

export interface Order {
  id: number;
  token: string;
  plan_sku: string;
  os: string;
  cycle: string;
  amount_cents: number;
  currency: string;
  charge_currency: string | null;
  charge_amount_minor: number | null;
  fx_rate: string | null;
  quote_expires_at: string | null;
  status: OrderStatus;
  email: string | null;
  user_id: string | null;
  service_id: string | null;
  primary_ip: string | null;
  power_state: string | null;
  power_checked_at: string | null;
  username: string | null;
  password_enc: string | null;
  credentials_emailed_at: string | null;
  credentials_email_attempts: number;
  credentials_email_last_attempt_at: string | null;
  error: string | null;
  payment_reference: string | null;
  created_at: string;
  updated_at: string;
}

export interface SqlStatement {
  bind(...values: (string | number | null)[]): SqlStatement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
}

// Implemented by both a native D1 binding and the isolated Node/SQLite driver.
export interface SqlDatabase {
  prepare(sql: string): SqlStatement;
}
