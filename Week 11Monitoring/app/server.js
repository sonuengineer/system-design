/**
 * Week 11: Monitoring — Prometheus Metrics in Node.js
 *
 * Exposes Prometheus metrics: Request Count, Latency, CPU, Memory.
 * Includes a Grafana-ready dashboard for visualizing metrics.
 */

const express = require("express");
const promClient = require("prom-client");

const app = express();
const PORT = process.env.PORT || 5000;

// ── Prometheus Metrics Registry ──
const register = new promClient.Registry();
promClient.collectDefaultMetrics({ register });

// ── Custom Metrics ──
const httpRequestCounter = new promClient.Counter({
  name: "http_requests_total",
  help: "Total number of HTTP requests",
  labelNames: ["method", "path", "status"],
  registers: [register],
});

const httpRequestDuration = new promClient.Histogram({
  name: "http_request_duration_ms",
  help: "HTTP request duration in milliseconds",
  labelNames: ["method", "path"],
  buckets: [5, 10, 25, 50, 100, 250, 500, 1000, 2500],
  registers: [register],
});

const activeOrders = new promClient.Gauge({
  name: "active_orders",
  help: "Number of active orders being processed",
  registers: [register],
});

const revenueTotal = new promClient.Counter({
  name: "revenue_total",
  help: "Total revenue processed",
  registers: [register],
});

const orderFailures = new promClient.Counter({
  name: "order_failures_total",
  help: "Total number of failed orders",
  registers: [register],
});

// ── Metrics Middleware ──
app.use((req, res, next) => {
  const end = httpRequestDuration.startTimer();
  res.on("finish", () => {
    const labels = { method: req.method, path: req.route?.path || req.path, status: res.statusCode };
    httpRequestCounter.inc(labels);
    end(labels);
  });
  next();
});

app.use(express.json());
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Headers", "*");
  res.header("Access-Control-Allow-Methods", "*");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// ── In-Memory Orders ──
const orders = [];
const stats = { processed: 0, failed: 0, startTime: Date.now() };

const ITEMS = [
  { id: "item-1", name: "Wireless Mouse", price: 29.99 },
  { id: "item-2", name: "Mechanical Keyboard", price: 89.99 },
  { id: "item-3", name: "USB-C Hub", price: 34.99 },
  { id: "item-4", name: "Standing Desk", price: 399.99 },
  { id: "item-5", name: "Monitor Arm", price: 59.99 },
];

function randomOrder() {
  const item = ITEMS[Math.floor(Math.random() * ITEMS.length)];
  const qty = Math.floor(Math.random() * 3) + 1;
  return {
    orderId: `ord-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`,
    item: item.name, itemId: item.id, quantity: qty,
    total: +(item.price * qty).toFixed(2),
    timestamp: new Date().toISOString(),
  };
}

// ── Routes ──
app.get("/health", (req, res) => res.json({ status: "healthy" }));

app.get("/", (req, res) => {
  res.json({ service: "monitored-service", stats: { processed: stats.processed, failed: stats.failed } });
});

app.get("/metrics", async (req, res) => {
  res.set("Content-Type", register.contentType);
  res.send(await register.metrics());
});

app.post("/orders", async (req, res) => {
  activeOrders.inc();
  try {
    const order = req.body?.itemId ? req.body : randomOrder();
    const delay = Math.random() * 50 + 10;
    await new Promise((r) => setTimeout(r, delay));

    // Simulate occasional failures
    if (Math.random() < 0.05) {
      stats.failed++;
      orderFailures.inc();
      activeOrders.dec();
      return res.status(500).json({ error: "Order processing failed" });
    }

    stats.processed++;
    revenueTotal.inc(order.total);
    orders.unshift(order);
    if (orders.length > 100) orders.pop();
    activeOrders.dec();

    res.json({ success: true, order, processingTime: Math.round(delay) });
  } catch (err) {
    activeOrders.dec();
    orderFailures.inc();
    res.status(500).json({ error: err.message });
  }
});

app.get("/orders", (req, res) => {
  res.json({ orders: orders.slice(0, 20) });
});

app.get("/stats", (req, res) => {
  res.json({
    processed: stats.processed,
    failed: stats.failed,
    totalOrders: orders.length,
    uptime: Math.floor((Date.now() - stats.startTime) / 1000),
  });
});

app.listen(PORT, () => {
  console.log(`[monitored-service] Running on port ${PORT}`);
  console.log(`[monitored-service] Metrics: http://localhost:${PORT}/metrics`);
});
