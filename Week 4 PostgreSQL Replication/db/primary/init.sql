-- ── Primary: Create replication user + schema ────────────
CREATE USER replicator WITH REPLICATION ENCRYPTED PASSWORD 'replicator_pass';

-- Mini Amazon schema
CREATE TABLE IF NOT EXISTS products (
  id SERIAL PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  price NUMERIC(10,2) NOT NULL,
  stock INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS orders (
  id SERIAL PRIMARY KEY,
  product_id INTEGER REFERENCES products(id),
  quantity INTEGER NOT NULL,
  total NUMERIC(10,2) NOT NULL,
  status VARCHAR(50) DEFAULT 'pending',
  created_at TIMESTAMP DEFAULT NOW()
);

-- Seed products
INSERT INTO products (name, price, stock) VALUES
  ('Wireless Mouse', 29.99, 100),
  ('Mechanical Keyboard', 89.99, 50),
  ('USB-C Hub', 45.99, 75),
  ('27" Monitor', 299.99, 30),
  ('Webcam 1080p', 69.99, 60);

-- Create replication slot for the replica
SELECT pg_create_physical_replication_slot('replica_slot');
