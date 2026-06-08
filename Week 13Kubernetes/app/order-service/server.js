/**
 * Week 13: Kubernetes — Order Service (Kafka Producer)
 *
 * Full Kafka producer implementation for the Mini Amazon on Kubernetes.
 * Publishers order-created events to Kafka (Redpanda) for consumption
 * by Email, Inventory, and Analytics services.
 */

const express = require("express");
const { kafka, TOPIC, ensureTopic } = require("./shared/kafka");

const app = express();
const PORT = process.env.PORT || 3001;
const INSTANCE_ID = process.env.INSTANCE_ID || "order-service";

app.use(express.json());

// CORS
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Headers", "*");
  res.header("Access-Control-Allow-Methods", "*");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// In-memory stores
const recentOrders = [];
const stats = { produced: 0, failed: 0, lastRate: 0, startTime: Date.now() };
let producer = null;
let rateInterval = null;

// Items catalog
const ITEMS = [
  { id: "item-1", name: "Wireless Mouse", category: "electronics", price: 29.99 },
  { id: "item-2", name: "Mechanical Keyboard", category: "electronics", price: 89.99 },
  { id: "item-3", name: "USB-C Hub", category: "electronics", price: 34.99 },
  { id: "item-4", name: "Standing Desk", category: "furniture", price: 399.99 },
  { id: "item-5", name: "Monitor Arm", category: "furniture", price: 59.99 },
  { id: "item-6", name: "Noise Cancelling Headphones", category: "audio", price: 249.99 },
  { id: "item-7", name: "Webcam 4K", category: "electronics", price: 129.99 },
  { id: "item-8", name: "Laptop Stand", category: "furniture", price: 44.99 },
  { id: "item-9", name: "Desk Lamp", category: "furniture", price: 39.99 },
  { id: "item-10", name: "Coffee Mug Warmer", category: "accessories", price: 19.99 },
];

const CITIES = ["New York", "San Francisco", "London", "Tokyo", "Berlin", "Sydney", "Toronto", "Singapore"];

function randomOrder() {
  const item = ITEMS[Math.floor(Math.random() * ITEMS.length)];
  const qty = Math.floor(Math.random() * 3) + 1;
  return {
    orderId: `ord-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`,
    userId: `user-${Math.floor(Math.random() * 1000) + 1}`,
    item: item.name,
    itemId: item.id,
    category: item.category,
    quantity: qty,
    total: +(item.price * qty).toFixed(2),
    city: CITIES[Math.floor(Math.random() * CITIES.length)],
    timestamp: new Date().toISOString(),
  };
}

async function publishOrder(order) {
  if (!producer) return;
  try {
    await producer.send({
      topic: TOPIC,
      messages: [
        {
          key: order.orderId,
          value: JSON.stringify(order),
          headers: { source: INSTANCE_ID, eventType: "order-created" },
        },
      ],
    });
    stats.produced++;
    recentOrders.unshift(order);
    if (recentOrders.length > 100) recentOrders.pop();
  } catch (err) {
    stats.failed++;
    console.error("[order-service] Failed to publish:", err.message);
  }
}

async function init() {
  producer = kafka.producer({ allowAutoTopicCreation: true });
  await producer.connect();
  const admin = kafka.admin();
  await admin.connect();
  await ensureTopic(admin, TOPIC, 3);
  await admin.disconnect();
  console.log("[order-service] Kafka producer connected");

  // Track rate
  let lastCount = 0;
  rateInterval = setInterval(() => {
    stats.lastRate = stats.produced - lastCount;
    lastCount = stats.produced;
  }, 1000);
}

// Routes
app.get("/health", (req, res) => {
  res.json({ status: "healthy", service: INSTANCE_ID, produced: stats.produced, node: process.env.HOSTNAME || "unknown" });
});

app.post("/orders", async (req, res) => {
  const order = req.body && req.body.itemId ? req.body : randomOrder();
  await publishOrder(order);
  res.json({ success: true, order, service: INSTANCE_ID, node: process.env.HOSTNAME || "unknown" });
});

app.post("/orders/batch", async (req, res) => {
  const count = Math.min(req.body?.count || 100, 5000);
  const orders = [];
  for (let i = 0; i < count; i++) {
    orders.push(randomOrder());
  }
  for (const order of orders) {
    await publishOrder(order);
  }
  res.json({ success: true, count, service: INSTANCE_ID, node: process.env.HOSTNAME || "unknown" });
});

app.get("/orders", (req, res) => {
  const limit = parseInt(req.query.limit) || 20;
  res.json({ orders: recentOrders.slice(0, limit), service: INSTANCE_ID });
});

app.post("/auto-fire", (req, res) => {
  const perSecond = parseInt(req.body?.perSecond) || 10;
  const duration = parseInt(req.body?.duration) || 30;
  let count = 0;
  const total = perSecond * duration;
  const interval = setInterval(async () => {
    for (let i = 0; i < perSecond; i++) {
      if (count >= total) break;
      await publishOrder(randomOrder());
      count++;
    }
    if (count >= total) clearInterval(interval);
  }, 1000);
  res.json({ success: true, perSecond, duration, total });
});

app.get("/stats", (req, res) => {
  res.json({
    service: INSTANCE_ID,
    node: process.env.HOSTNAME || "unknown",
    namespace: "mini-amazon",
    produced: stats.produced,
    failed: stats.failed,
    rate: stats.lastRate,
    uptime: Math.floor((Date.now() - stats.startTime) / 1000),
  });
});

app.get("/", (req, res) => {
  res.json({
    service: INSTANCE_ID,
    node: process.env.HOSTNAME || "unknown",
    namespace: "mini-amazon",
    message: "Running on Kubernetes!",
    pod: process.env.HOSTNAME || "unknown",
    produced: stats.produced,
  });
});

app.get("/items", (req, res) => {
  res.json({ items: ITEMS });
});

app.get("/info", (req, res) => {
  res.json({
    service: INSTANCE_ID,
    pod: process.env.HOSTNAME || "unknown",
    kubernetes: {
      namespace: "mini-amazon",
      service: "order-service",
      cluster: "mini-amazon (kind)",
    },
    env: {
      kafkaBroker: process.env.KAFKA_BROKER || "not-set",
      logLevel: process.env.LOG_LEVEL || "not-set",
      nodeEnv: process.env.NODE_ENV || "not-set",
    },
  });
});

app.listen(PORT, () => {
  console.log(`[order-service] Running on Kubernetes — port ${PORT}`);
  init().catch((err) => console.error("[order-service] Init failed:", err));
});

process.on("SIGTERM", async () => {
  if (rateInterval) clearInterval(rateInterval);
  if (producer) await producer.disconnect();
  process.exit(0);
});
