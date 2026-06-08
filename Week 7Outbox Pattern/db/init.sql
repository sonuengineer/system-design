-- Week 7 — Outbox Pattern
-- Schema for the order service + transactional outbox.
-- The two tables live in the same database so they can be written in
-- the same transaction (the whole point of the pattern).

-- ── Orders (the business data) ────────────────────────────
CREATE TABLE IF NOT EXISTS orders (
  id          SERIAL PRIMARY KEY,
  product_id  INTEGER NOT NULL,
  quantity    INTEGER NOT NULL,
  total       NUMERIC(10,2) NOT NULL,
  status      VARCHAR(50) DEFAULT 'pending',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_orders_created_at ON orders(created_at DESC);

-- ── Outbox (the events) ───────────────────────────────────
-- Every state change that other services need to know about
-- gets a row here, written in the SAME transaction as the order.
-- A separate worker then relays these to the broker.
CREATE TABLE IF NOT EXISTS outbox (
  id            BIGSERIAL PRIMARY KEY,
  aggregate_id  INTEGER NOT NULL,                  -- the order id this event is about
  event_type    VARCHAR(100) NOT NULL,             -- e.g. "order.created"
  payload       JSONB NOT NULL,                    -- the event body
  status        VARCHAR(20) NOT NULL DEFAULT 'pending',  -- pending | sent | failed
  attempts      INTEGER NOT NULL DEFAULT 0,
  last_error    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at       TIMESTAMPTZ
);

-- Partial index: only pending rows are hot. Sent/failed are cold.
CREATE INDEX idx_outbox_pending ON outbox(created_at) WHERE status = 'pending';
CREATE INDEX idx_outbox_aggregate ON outbox(aggregate_id);

-- ── Seed a few products ──────────────────────────────────
-- (orders reference product_id; in a real system this would be
--  another service, but here we hard-code for the demo)
CREATE TABLE IF NOT EXISTS products (
  id    SERIAL PRIMARY KEY,
  name  TEXT NOT NULL,
  price NUMERIC(10,2) NOT NULL,
  stock INTEGER NOT NULL DEFAULT 0
);

INSERT INTO products (name, price, stock) VALUES
  ('Wireless Mouse', 29.99, 100),
  ('Mechanical Keyboard', 89.99, 50),
  ('USB-C Hub', 45.99, 75),
  ('27" Monitor', 299.99, 30),
  ('Webcam 1080p', 69.99, 60)
ON CONFLICT DO NOTHING;
