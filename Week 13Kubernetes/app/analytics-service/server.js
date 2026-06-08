/**
 * Week 13: Kubernetes — Analytics Service (Kafka Consumer)
 *
 * Consumes order-created events from Kafka and aggregates analytics data.
 * Tracks revenue, orders by category/city, top items, and hourly distribution.
 */

const express = require("express");
const { kafka, TOPIC, ensureTopic } = require("./shared/kafka");

const app = express();
const PORT = process.env.PORT || 3004;
const INSTANCE_ID = process.env.INSTANCE_ID || "analytics-service";

app.use(express.json());

// CORS
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Headers", "*");
  res.header("Access-Control-Allow-Methods", "*");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

const stats = {
  processed: 0,
  failed: 0,
  lastRate: 0,
  startTime: Date.now(),
  lastLag: 0,
};

// Analytics aggregations
const analytics = {
  totalRevenue: 0,
  totalOrders: 0,
  ordersByCategory: {},
  ordersByCity: {},
  topItems: {},
  hourlyBuckets: [],
};

const recentAnalytics = [];

async function processAnalytics(order) {
  // Simulate analytics processing delay (3-12ms)
  const delay = Math.random() * 9 + 3;
  await new Promise((r) => setTimeout(r, delay));

  stats.processed++;
  analytics.totalRevenue += order.total || 0;
  analytics.totalOrders++;

  // By category
  const cat = order.category || "unknown";
  analytics.ordersByCategory[cat] = (analytics.ordersByCategory[cat] || 0) + 1;

  // By city
  const city = order.city || "unknown";
  analytics.ordersByCity[city] = (analytics.ordersByCity[city] || 0) + 1;

  // Top items
  const item = order.itemId || order.item || "unknown";
  analytics.topItems[item] = (analytics.topItems[item] || 0) + (order.quantity || 1);

  // Hourly bucket
  const hour = new Date().getHours();
  const bucketIndex = analytics.hourlyBuckets.findIndex((b) => b.hour === hour);
  if (bucketIndex >= 0) {
    analytics.hourlyBuckets[bucketIndex].count++;
    analytics.hourlyBuckets[bucketIndex].revenue += order.total || 0;
  } else {
    analytics.hourlyBuckets.push({ hour, count: 1, revenue: order.total || 0 });
  }

  recentAnalytics.unshift({
    orderId: order.orderId,
    revenue: order.total,
    category: cat,
    city: city,
    timestamp: new Date().toISOString(),
  });
  if (recentAnalytics.length > 50) recentAnalytics.pop();
}

async function init() {
  const consumer = kafka.consumer({
    groupId: "analytics-service-group",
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
        await processAnalytics(order);
      } catch (err) {
        stats.failed++;
        console.error("[analytics-service] Error:", err.message);
      }
    },
  });

  console.log(`[analytics-service] Consumer running on Kubernetes — port ${PORT}`);

  // Fetch lag periodically
  setInterval(async () => {
    try {
      const admin = kafka.admin();
      await admin.connect();
      const groups = await admin.fetchOffsets({ groupId: "analytics-service-group" });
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
    lag: stats.lastLag,
    uptime: Math.floor((Date.now() - stats.startTime) / 1000),
  });
});

app.get("/analytics", (req, res) => {
  // Sort top items
  const sortedItems = Object.entries(analytics.topItems)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([id, count]) => ({ id, count }));

  const sortedCategories = Object.entries(analytics.ordersByCategory)
    .sort((a, b) => b[1] - a[1])
    .map(([category, count]) => ({ category, count }));

  const sortedCities = Object.entries(analytics.ordersByCity)
    .sort((a, b) => b[1] - a[1])
    .map(([city, count]) => ({ city, count }));

  res.json({
    totalRevenue: +analytics.totalRevenue.toFixed(2),
    totalOrders: analytics.totalOrders,
    avgOrderValue: analytics.totalOrders > 0 ? +(analytics.totalRevenue / analytics.totalOrders).toFixed(2) : 0,
    topItems: sortedItems,
    ordersByCategory: sortedCategories,
    ordersByCity: sortedCities,
    hourlyBuckets: analytics.hourlyBuckets.sort((a, b) => a.hour - b.hour),
  });
});

app.get("/recent", (req, res) => {
  res.json({ events: recentAnalytics.slice(0, 20) });
});

app.get("/info", (req, res) => {
  res.json({
    service: INSTANCE_ID,
    pod: process.env.HOSTNAME || "unknown",
    kubernetes: {
      namespace: "mini-amazon",
      service: "analytics-service",
      cluster: "mini-amazon (kind)",
    },
  });
});

app.listen(PORT, () => {
  console.log(`[analytics-service] Running on Kubernetes — port ${PORT}`);
  init().catch((err) => console.error("[analytics-service] Init failed:", err));
});

process.on("SIGTERM", async () => {
  console.log("[analytics-service] Shutting down...");
  process.exit(0);
});
