const express = require("express");
const { Pool } = require("pg");
const cors = require("cors");

const app = express();
const PORT = 3000;

app.use(cors());
app.use(express.json());

const primaryPool = new Pool({
  host: "primary",
  port: 5432,
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 10,
  idleTimeoutMillis: 30000,
});

const replicaPool = new Pool({
  host: "replica",
  port: 5432,
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 10,
  idleTimeoutMillis: 30000,
});

async function getReplicationLag() {
  try {
    const result = await replicaPool.query("SELECT EXTRACT(EPOCH FROM NOW() - pg_last_xact_replay_timestamp()) AS lag_seconds");
    return result.rows[0]?.lag_seconds ?? null;
  } catch { return null; }
}

app.get("/health", async (_req, res) => {
  try {
    await primaryPool.query("SELECT 1");
    await replicaPool.query("SELECT 1");
    const lag = await getReplicationLag();
    res.json({ status: "healthy", replication_lag_seconds: lag });
  } catch (err) {
    res.status(503).json({ status: "unhealthy", error: err.message });
  }
});

app.get("/products", async (_req, res) => {
  try {
    const result = await replicaPool.query("SELECT * FROM products ORDER BY id");
    res.json({ source: "replica", count: result.rows.length, data: result.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/orders", async (_req, res) => {
  try {
    const result = await replicaPool.query("SELECT o.*, p.name AS product_name FROM orders o JOIN products p ON p.id = o.product_id ORDER BY o.created_at DESC LIMIT 50");
    res.json({ source: "replica", count: result.rows.length, data: result.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/orders", async (req, res) => {
  const { product_id, quantity } = req.body;
  if (!product_id || !quantity) {
    return res.status(400).json({ error: "product_id and quantity are required" });
  }
  const client = await primaryPool.connect();
  try {
    await client.query("BEGIN");
    const product = await client.query("SELECT price, stock FROM products WHERE id = ", [product_id]);
    if (product.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Product not found" });
    }
    const { price, stock } = product.rows[0];
    if (stock < quantity) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Insufficient stock" });
    }
    await client.query("UPDATE products SET stock = stock -  WHERE id = ", [quantity, product_id]);
    const total = (price * quantity).toFixed(2);
    const order = await client.query("INSERT INTO orders (product_id, quantity, total) VALUES (, , ) RETURNING *", [product_id, quantity, total]);
    await client.query("COMMIT");
    const lag = await getReplicationLag();
    res.status(201).json({
      message: "Order created! Check GET /orders to see when it replicates.",
      order: order.rows[0],
      written_to: "primary",
      replication_lag_seconds: lag,
    });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

app.post("/orders/bulk", async (req, res) => {
  const { count = 10 } = req.body;
  const products = [1, 2, 3, 4, 5];
  const created = [];
  const client = await primaryPool.connect();
  try {
    for (let i = 0; i < count; i++) {
      const pid = products[Math.floor(Math.random() * products.length)];
      const qty = Math.floor(Math.random() * 3) + 1;
      const prod = await client.query("SELECT price FROM products WHERE id = ", [pid]);
      const total = (prod.rows[0].price * qty).toFixed(2);
      const order = await client.query("INSERT INTO orders (product_id, quantity, total) VALUES (, , ) RETURNING *", [pid, qty, total]);
      created.push(order.rows[0]);
    }
    res.status(201).json({ count: created.length, orders: created, written_to: "primary" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

app.get("/replication-status", async (_req, res) => {
  try {
    const p = await primaryPool.query("SELECT pg_is_in_recovery()");
    const r = await replicaPool.query("SELECT pg_is_in_recovery()");
    const lag = await getReplicationLag();
    const walSenders = await primaryPool.query("SELECT application_name, state, sync_state FROM pg_stat_replication");
    res.json({ primary: { in_recovery: p.rows[0].pg_is_in_recovery }, replica: { in_recovery: r.rows[0].pg_is_in_recovery }, replication_lag_seconds: lag, wal_senders: walSenders.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, () => {
  console.log("[replication-app] Server running on port " + PORT);
  console.log("[replication-app] Writes to PRIMARY, Reads from REPLICA");
});
