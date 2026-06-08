/**
 * Week 13: Kubernetes — Email Service (Kafka Consumer)
 *
 * Consumes order-created events from Kafka and sends order confirmation emails.
 * Tracks throughput, processing time, and consumer lag.
 */

const express = require("express");
const { kafka, TOPIC, ensureTopic } = require("./shared/kafka");

const app = express();
const PORT = process.env.PORT || 3002;
const INSTANCE_ID = process.env.INSTANCE_ID || "email-service";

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
  totalEmailsSent: 0,
  totalProcessingTime: 0,
  startTime: Date.now(),
  lastLag: 0,
};

const recentEmails = [];

async function sendEmail(order) {
  // Simulate email sending delay (1-10ms)
  const delay = Math.random() * 9 + 1;
  const start = Date.now();
  await new Promise((r) => setTimeout(r, delay));

  const emailRecord = {
    orderId: order.orderId,
    userId: order.userId,
    to: `${order.userId}@example.com`,
    subject: `Order Confirmed - ${order.item}`,
    body: `Hi ${order.userId},\n\nYour order for ${order.quantity}x ${order.item} ($${order.total}) has been confirmed!\n\nThank you for shopping with Mini Amazon.`,
    sentAt: new Date().toISOString(),
    tookMs: Math.round(delay),
  };

  stats.processed++;
  stats.totalEmailsSent++;
  stats.totalProcessingTime += delay;

  recentEmails.unshift(emailRecord);
  if (recentEmails.length > 50) recentEmails.pop();
}

async function init() {
  const consumer = kafka.consumer({
    groupId: "email-service-group",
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

  // Track rate
  let lastCount = 0;
  setInterval(() => {
    stats.lastRate = stats.processed - lastCount;
    lastCount = stats.processed;
  }, 1000);

  await consumer.run({
    autoCommit: true,
    autoCommitInterval: 5000,
    partitionsConsumedConcurrently: 3,
    eachMessage: async ({ topic, partition, message, heartbeat }) => {
      try {
        const order = JSON.parse(message.value.toString());
        await sendEmail(order);

        // Track lag
        if (message.offset) {
          const highWatermark = parseInt(message.offset) + 1;
          const currentOffset = parseInt(message.offset);
          stats.lastLag = Math.max(0, highWatermark - currentOffset - 1);
        }
      } catch (err) {
        stats.failed++;
        console.error("[email-service] Error processing message:", err.message);
      }
    },
  });

  console.log(`[email-service] Consumer running on Kubernetes — port ${PORT}`);

  // Fetch lag periodically
  setInterval(async () => {
    try {
      const admin = kafka.admin();
      await admin.connect();
      const groups = await admin.fetchOffsets({ groupId: "email-service-group" });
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
    totalEmailsSent: stats.totalEmailsSent,
    avgProcessingTime: stats.processed > 0 ? +(stats.totalProcessingTime / stats.processed).toFixed(2) : 0,
    lag: stats.lastLag,
    uptime: Math.floor((Date.now() - stats.startTime) / 1000),
  });
});

app.get("/emails", (req, res) => {
  res.json({ emails: recentEmails.slice(0, 20) });
});

app.get("/info", (req, res) => {
  res.json({
    service: INSTANCE_ID,
    pod: process.env.HOSTNAME || "unknown",
    kubernetes: {
      namespace: "mini-amazon",
      service: "email-service",
      cluster: "mini-amazon (kind)",
    },
  });
});

app.listen(PORT, () => {
  console.log(`[email-service] Running on Kubernetes — port ${PORT}`);
  init().catch((err) => console.error("[email-service] Init failed:", err));
});

process.on("SIGTERM", async () => {
  console.log("[email-service] Shutting down...");
  process.exit(0);
});
