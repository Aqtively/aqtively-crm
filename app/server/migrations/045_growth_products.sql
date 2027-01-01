-- Aqtively CRM — Growth Suite: saved products and services for payment requests.

CREATE TABLE growth_products (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 50 AND amount_cents <= 10000000),
  currency TEXT NOT NULL DEFAULT 'usd' CHECK (length(currency) = 3),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_growth_products_tenant ON growth_products (tenant_id, created_at DESC);

ALTER TABLE payment_requests ADD COLUMN product_id TEXT REFERENCES growth_products(id) ON DELETE SET NULL;
CREATE INDEX ix_payment_requests_product ON payment_requests (tenant_id, product_id);
