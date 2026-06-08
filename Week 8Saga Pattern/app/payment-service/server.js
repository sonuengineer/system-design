/**
 * Week 8: Saga Pattern — Payment Service
 *
 * Processes payments for orders. Can succeed or fail based on configurable logic.
 * Handles compensating refund transactions when inventory fails.
 */

const express = require("express");
const { kafka, TOPICS, ensureTopics } = require("./shared/kafka");

const app = express();
const PORT = process.env.PORT || 3002;
const INSTANCE_ID = process.env.INSTANCE_ID || "payment-service";
let FAIL_RATE = parseFloat(process.env.PAYMENT_FAIL_RATE || "0.2"); // 20% failure rate

app.use(express.json());

// CORS
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Headers", "*");
  res.header("Access-Control-Allow-Methods", "*");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

const payments = {};
const stats = { processed: 0, succeeded: 0, failed: 0, refunded: 0, startTime: Date.now() };
const recentPayments = [];
let producer = null;

async function publish(topic, msg) {
  if (!producer) return;
  try {
    await producer.send({
      topic,
      messages: [{ key: msg.sagaId, value: JSON.stringify(msg) }],
    });
  } catch (err) {
    console.error(`[payment-service] Failed to publish:`, err.message);
  }
}

async function processPayment(msg) {
  const { sagaId, total, userId, item } = msg;
  const processingDelay = Math.random() * 50 + 10; // 10-60ms
  await new Promise(r => setTimeout(r, processingDelay));

  const shouldFail = Math.random() < FAIL_RATE;

  const payment = {
    sagaId,
    amount: total,
    userId,
    item,
    status: shouldFail ? "FAILED" : "SUCCESS",
    transactionId: `txn-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`,
    processedAt: new Date().toISOString(),
  };

  payments[sagaId] = payment;
  stats.processed++;

  if (shouldFail) {
    payment.reason = "insufficient_funds";
    stats.failed++;
    recentPayments.unshift(payment);
    if (recentPayments.length > 50) recentPayments.pop();
    await publish(TOPICS.PAYMENT_FAILED, { sagaId, reason: "insufficient_funds", amount: total });
    console.log(`[payment-service] Payment FAILED for saga ${sagaId}: $${total}`);
  } else {
    stats.succeeded++;
    recentPayments.unshift(payment);
    if (recentPayments.length > 50) recentPayments.pop();
    await publish(TOPICS.PAYMENT_PROCESSED, { sagaId, amount: total, transactionId: payment.transactionId });
    console.log(`[payment-service] Payment SUCCESS for saga ${sagaId}: $${total}`);
  }
}

async function handleRefund(msg) {
  const { sagaId, reason } = msg;
  const payment = payments[sagaId];
  if (!payment) return;

  payment.status = "REFUNDED";
  payment.refundReason = reason;
  payment.refundedAt = new Date().toISOString();
  stats.refunded++;

  console.log(`[payment-service] Refund issued for saga ${sagaId}: $${payment.amount} (${reason})`);
}

async function init() {
  producer = kafka.producer({ allowAutoTopicCreation: true });
  await producer.connect();

  const admin = kafka.admin();
  await admin.connect();
  await ensureTopics(admin);
  await admin.disconnect();

  console.log("[payment-service] Connected to Kafka");

  const consumer = kafka.consumer({
    groupId: "saga-payment",
    sessionTimeout: 30000,
  });
  await consumer.connect();
  await consumer.subscribe({
    topics: [TOPICS.ORDER_CREATED, TOPICS.PAYMENT_REFUND],
    fromBeginning: false,
  });

  await consumer.run({
    eachMessage: async ({ topic, message }) => {
      try {
        const msg = JSON.parse(message.value.toString());
        if (topic === TOPICS.ORDER_CREATED) {
          await processPayment(msg);
        } else if (topic === TOPICS.PAYMENT_REFUND) {
          await handleRefund(msg);
        }
      } catch (err) {
        console.error("[payment-service] Error:", err.message);
      }
    },
  });
}

// ── Routes ──
app.get("/health", (req, res) => {
  res.json({ status: "healthy", service: INSTANCE_ID, processed: stats.processed });
});

app.get("/", (req, res) => {
  res.json({ service: INSTANCE_ID, stats, failRate: FAIL_RATE });
});

app.get("/stats", (req, res) => {
  res.json({
    service: INSTANCE_ID,
    ...stats,
    failRate: FAIL_RATE,
    uptime: Math.floor((Date.now() - stats.startTime) / 1000),
  });
});

app.get("/payments", (req, res) => {
  res.json({ payments: recentPayments.slice(0, 20) });
});

app.post("/fail-rate", (req, res) => {
  const rate = parseFloat(req.body?.rate);
  if (rate >= 0 && rate <= 1) {
    FAIL_RATE = rate;
    process.env.PAYMENT_FAIL_RATE = String(rate);
    console.log(`[payment-service] Fail rate updated to ${rate}`);
    res.json({ success: true, failRate: rate });
  } else {
    res.status(400).json({ error: "Rate must be between 0 and 1" });
  }
});

app.listen(PORT, () => {
  console.log(`[payment-service] Running on port ${PORT} (fail rate: ${FAIL_RATE})`);
  init().catch(err => console.error("[payment-service] Init failed:", err));
});

process.on("SIGTERM", async () => {
  if (producer) await producer.disconnect();
  process.exit(0);
});
