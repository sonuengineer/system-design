-- postgres/init/001_products.sql
-- Week 3: products table for cache-aside experiment.
-- Postgres 16.

CREATE TABLE IF NOT EXISTS products (
    id          VARCHAR(64)  PRIMARY KEY,
    name        VARCHAR(500) NOT NULL,
    description TEXT,
    price       NUMERIC(10, 2) NOT NULL,
    stock       INTEGER      NOT NULL DEFAULT 0,
    category    VARCHAR(100),
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_products_category ON products(category);

-- Seed data: 8 products (matches the in-memory list we used in Week 1
-- so the API surface stays identical when we add the DB).
INSERT INTO products (id, name, description, price, stock, category) VALUES
    ('p-001', 'Mechanical Keyboard',  'Hot-swappable switches, RGB backlight',  129.99, 42, 'electronics'),
    ('p-002', 'Noise-Cancel Headphones', '40h battery, ANC, multipoint',         249.50, 18, 'electronics'),
    ('p-003', 'Standing Desk',         'Electric height-adjust, 60x30 in',        499.00,  7, 'furniture'),
    ('p-004', 'Ergonomic Chair',       'Lumbar support, mesh, adjustable arms', 389.00, 12, 'furniture'),
    ('p-005', 'USB-C Hub',             '7-in-1, 4K HDMI, 100W PD passthrough',     49.99, 120, 'accessories'),
    ('p-006', 'Webcam 4K',             'Sony sensor, autofocus, dual mic',       159.00, 30, 'electronics'),
    ('p-007', 'Notebook A5',           'Dotted pages, hardcover, 200 pages',      12.50, 500, 'office'),
    ('p-008', 'Coffee Mug',            'Ceramic, 350ml, dishwasher safe',         14.00, 200, 'kitchen')
ON CONFLICT (id) DO NOTHING;

-- A "users" table for later weeks (referenced by the orders schema, optional here).
CREATE TABLE IF NOT EXISTS users (
    id            UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
    email         VARCHAR(255) UNIQUE NOT NULL,
    name          VARCHAR(255),
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
