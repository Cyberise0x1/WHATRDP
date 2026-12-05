-- Optional customer accounts (D-051). Additive only.
-- Rollback: drop idx_orders_user; the nullable user_id column is harmless if left in place.
ALTER TABLE orders ADD COLUMN user_id TEXT;

CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
