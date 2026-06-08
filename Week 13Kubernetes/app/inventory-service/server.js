/**
 * Week 13: Kubernetes — Inventory Service (Kafka Consumer)
 *
 * Consumes order-created events from Kafka and reserves inventory.
 * Tracks stock levels, low stock alerts, and consumer lag.
 */

const express = require("express");
const { kafka, TOPIC, ensureTopic } = require("./shared/kafka");

const app = express();
const PORT = process.env.PORT || 3003;
const INSTANCE_ID = process.env.INSTANCE_ID || "inventory-service";

app.use(express.json());

// CORS
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Headers", "*");
  res.header("Access-Control-Allow-Methods", "*");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// Initial inventory
const inventory = {
  "item-1": { name: "Wireless Mouse", total: 1000, reserved: 0 },
  "item-2": { name: "Mechanical Keyboard", total: 500, reserved: 0 },
  "item-3": { name: "USB-C Hub", total: 800, reserved: 0 },
  "item-4": { name: "Standing Desk", total: 200, reserved: 0 },
  "item-5": { name: "Monitor Arm", total: 600, reserved: 0 },
  "item-6": { name: "Noise Cancelling Headphones", total: 300, reserved: 0 },
  "item-7": { name: "Webcam 4K", total: 400, reserved: 0 },
  "item-8": { name: "Laptop Stand", total: 700, reserved: 0 },
  "item-9": { name: "Desk Lamp", total: 500, reserved: 0 },
  "item-10": { name: "Coffee Mug Warmer", total: 900, reserved: 0 },
};

const stats = {
  processed: 0,
  failed: 0,
  lastRate: 0,
  totalItemsReserved: 0,
  lowStockAlerts: 0,
  startTime: Date.now(),
  lastLag: 0,
};

const recentReservations = [];

async function reserveInventory(order) {
  // Simulate inventory processing delay (2-8ms)
  const delay = Math.random() * 6 + 2;
  await new Promise((r) => setTimeout(r, delay));

  const item = inventory[order.itemId];
  if (!item) {
    stats.failed++;
    return;
  }

  const qty = order.quantity || 1;
  if (item.total - item.reserved >= qty) {
    item.reserved += qty;
    stats.totalItemsReserved += qty;

    const lowStock = item.total - item.reserved < 20;
    if (lowStock) stats.lowStockAlerts++;
  }

  stats.processed++;

  recentReservations.unshift({
    orderId: order.orderId,
    itemId: order.itemId,
    itemName: item.name,
    quantity: qty,
    remaining: item.total - item.reserved,
    timestamp: new Date().toISOString(),
  });
  if (recentReservations.length > 50) recentReservations.pop();
}

async function init() {
  const consumer = kafka.consumer({
    groupId: "inventory-service-group",
    sessionTimeout: 30000,
    rebalanceTimeout: 60000,
    heartbeatInterval: 3000,
  });

  await consumer.connect();
  const admin = kafka.admin();
  await admin.connect();
  await ensureTopic(admin, TOPIC, 3);
  await admin.disconnect();

  await consumer.subscribe({ topic: TOPIC, fromBeginning: false });

  let lastCount = 0;
  setInterval(() => {
    stats.lastRate = stats.processed - lastCount;
    lastCount = stats.processed;
  }, 1000);

  await consumer.run({
    autoCommit: true,
    autoCommitInterval: 5000,
    partitionsConsumedConcurrently: 3,
    eachMessage: async ({ topic, partition, message }) => {
      try {
        const order = JSON.parse(message.value.toString());
        await reserveInventory(order);
      } catch (err) {
        stats.failed++;
        console.error("[inventory-service] Error:", err.message);
      }
    },
  });

  console.log(`[inventory-service] Consumer running on Kubernetes — port ${PORT}`);

  // Fetch lag periodically
  setInterval(async () => {
    try {
      const admin = kafka.admin();
      await admin.connect();
      const groups = await admin.fetchOffsets({ groupId: "inventory-service-group" });
      for (const part of groups) {
        stats.lastLag = part.partitions.reduce((sum, p) => sum + (parseInt(p.high) - parseInt(p.offset)), 0);
      }
      await admin.disconnect();
    } catch (_) {}
  }, 5000);
}

app.get("/", (req, res) => {
  res.json({
    service: INSTANCE_ID,
    node: process.env.HOSTNAME || "unknown",
    namespace: "mini-amazon",
    message: "Running on Kubernetes!",
    pod: process.env.HOSTNAME || "unknown",
    processed: stats.processed,
  });
});

app.get("/health", (req, res) => {
  res.json({ status: "healthy", service: INSTANCE_ID, processed: stats.processed, node: process.env.HOSTNAME || "unknown" });
});

app.get("/stats", (req, res) => {
  res.json({
    service: INSTANCE_ID,
    node: process.env.HOSTNAME || "unknown",
    namespace: "mini-amazon",
    processed: stats.processed,
    failed: stats.failed,
    rate: stats.lastRate,
    totalItemsReserved: stats.totalItemsReserved,
    lowStockAlerts: stats.lowStockAlerts,
    lag: stats.lastLag,
    uptime: Math.floor((Date.now() - stats.startTime) / 1000),
  });
});

app.get("/inventory", (req, res) => {
  res.json({
    inventory: Object.entries(inventory).map(([id, item]) => ({
      id,
      name: item.name,
      total: item.total,
      reserved: item.reserved,
      available: item.total - item.reserved,
      lowStock: item.total - item.reserved < 20,
    })),
  });
});

app.get("/reservations", (req, res) => {
  res.json({ reservations: recentReservations.slice(0, 20) });
});

app.get("/info", (req, res) => {
  res.json({
    service: INSTANCE_ID,
    pod: process.env.HOSTNAME || "unknown",
    kubernetes: {
      namespace: "mini-amazon",
      service: "inventory-service",
      cluster: "mini-amazon (kind)",
    },
  });
});

app.listen(PORT, () => {
  console.log(`[inventory-service] Running on Kubernetes — port ${PORT}`);
  init().catch((err) => console.error("[inventory-service] Init failed:", err));
});

process.on("SIGTERM", async () => {
  console.log("[inventory-service] Shutting down...");
  process.exit(0);
});
