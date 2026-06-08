/**
 * Week 8: Saga Pattern — Order Service (Saga Orchestrator)
 *
 * Manages the distributed transaction state machine for order processing.
 * Coordinates Payment and Inventory services through Kafka events.
 * On failure, executes compensating transactions to maintain data consistency.
 */

const express = require("express");
const { kafka, TOPICS, ensureTopics } = require("./shared/kafka");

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

// ── Saga State ──
const ORDER_STATUS = {
  PENDING: "PENDING",
  PAYMENT_PROCESSING: "PAYMENT_PROCESSING",
  INVENTORY_PROCESSING: "INVENTORY_PROCESSING",
  COMPLETED: "COMPLETED",
  CANCELLED: "CANCELLED",
  REFUNDING: "REFUNDING",
};

const orders = {};    // sagaId -> order details
const sagas = {};     // sagaId -> saga state machine
const stats = { created: 0, completed: 0, cancelled: 0, refunds: 0, startTime: Date.now() };
const recentOrders = [];
const sagaLog = [];

let producer = null;

// ── Items Catalog ──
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
    orderId: `saga-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`,
    userId: `user-${Math.floor(Math.random() * 1000) + 1}`,
    item: item.name,
    itemId: item.id,
    quantity: qty,
    total: +(item.price * qty).toFixed(2),
    timestamp: new Date().toISOString(),
  };
}

async function publish(topic, msg) {
  if (!producer) return;
  try {
    await producer.send({
      topic,
      messages: [{ key: msg.sagaId, value: JSON.stringify(msg) }],
    });
  } catch (err) {
    console.error(`[order-service] Failed to publish to ${topic}:`, err.message);
  }
}

function logSaga(sagaId, step, status, detail) {
  sagaLog.unshift({ sagaId, step, status, detail, timestamp: new Date().toISOString() });
  if (sagaLog.length > 200) sagaLog.pop();
}

// ── Saga Orchestrator ──
async function startSaga(order) {
  const sagaId = order.orderId;
  sagas[sagaId] = { status: ORDER_STATUS.PENDING, order, steps: [] };
  orders[sagaId] = order;

  stats.created++;
  recentOrders.unshift(order);
  if (recentOrders.length > 50) recentOrders.pop();

  // Step 1: Create order → trigger payment
  sagas[sagaId].status = ORDER_STATUS.PAYMENT_PROCESSING;
  sagas[sagaId].steps.push({ step: "order-created", timestamp: Date.now() });
  logSaga(sagaId, "order-created", "STARTED", `Order $${order.total} created, triggering payment`);
  await publish(TOPICS.ORDER_CREATED, { sagaId, ...order });

  return sagaId;
}

// ── Handle Payment Result ──
async function handlePaymentProcessed(msg) {
  const { sagaId } = msg;
  if (!sagas[sagaId] || sagas[sagaId].status === ORDER_STATUS.CANCELLED) return;

  sagas[sagaId].status = ORDER_STATUS.INVENTORY_PROCESSING;
  sagas[sagaId].steps.push({ step: "payment-processed", timestamp: Date.now() });
  logSaga(sagaId, "payment-processed", "SUCCESS", `Payment of $${msg.amount} processed`);
  await publish(TOPICS.PAYMENT_PROCESSED, { sagaId, ...orders[sagaId] });
}

async function handlePaymentFailed(msg) {
  const { sagaId, reason } = msg;
  if (!sagas[sagaId]) return;

  sagas[sagaId].status = ORDER_STATUS.CANCELLED;
  sagas[sagaId].steps.push({ step: "payment-failed", timestamp: Date.now(), reason });
  logSaga(sagaId, "payment-failed", "COMPENSATING", `Payment failed: ${reason}. Cancelling order.`);
  stats.cancelled++;

  // Compensating: Cancel the order
  await publish(TOPICS.ORDER_CANCELLED, { sagaId, reason: "payment_failed" });
}

// ── Handle Inventory Result ──
async function handleInventoryReserved(msg) {
  const { sagaId } = msg;
  if (!sagas[sagaId] || sagas[sagaId].status === ORDER_STATUS.CANCELLED) return;

  sagas[sagaId].status = ORDER_STATUS.COMPLETED;
  sagas[sagaId].steps.push({ step: "inventory-reserved", timestamp: Date.now() });
  logSaga(sagaId, "inventory-reserved", "SUCCESS", "Inventory reserved — saga complete");
  stats.completed++;
}

async function handleInventoryFailed(msg) {
  const { sagaId, reason } = msg;
  if (!sagas[sagaId]) return;

  sagas[sagaId].status = ORDER_STATUS.CANCELLED;
  sagas[sagaId].steps.push({ step: "inventory-failed", timestamp: Date.now(), reason });
  logSaga(sagaId, "inventory-failed", "COMPENSATING", `Inventory failed: ${reason}. Issuing refund.`);
  stats.cancelled++;

  // Compensating: Refund payment + cancel order
  await publish(TOPICS.PAYMENT_REFUND, { sagaId, reason: "inventory_failed" });
  await publish(TOPICS.ORDER_CANCELLED, { sagaId, reason: "inventory_failed" });
}

async function init() {
  producer = kafka.producer({ allowAutoTopicCreation: true });
  await producer.connect();

  const admin = kafka.admin();
  await admin.connect();
  await ensureTopics(admin);
  await admin.disconnect();

  console.log("[order-service] Saga orchestrator connected to Kafka");

  // Consumer for saga responses
  const consumer = kafka.consumer({
    groupId: "saga-orchestrator",
    sessionTimeout: 30000,
  });
  await consumer.connect();
  await consumer.subscribe({
    topics: [
      TOPICS.PAYMENT_PROCESSED,
      TOPICS.PAYMENT_FAILED,
      TOPICS.INVENTORY_RESERVED,
      TOPICS.INVENTORY_FAILED,
    ],
    fromBeginning: false,
  });

  await consumer.run({
    eachMessage: async ({ topic, message }) => {
      try {
        const msg = JSON.parse(message.value.toString());
        switch (topic) {
          case TOPICS.PAYMENT_PROCESSED:
            await handlePaymentProcessed(msg);
            break;
          case TOPICS.PAYMENT_FAILED:
            await handlePaymentFailed(msg);
            break;
          case TOPICS.INVENTORY_RESERVED:
            await handleInventoryReserved(msg);
            break;
          case TOPICS.INVENTORY_FAILED:
            await handleInventoryFailed(msg);
            break;
        }
      } catch (err) {
        console.error("[order-service] Error handling event:", err.message);
      }
    },
  });
}

// ── Routes ──
app.get("/health", (req, res) => {
  res.json({ status: "healthy", service: INSTANCE_ID, completed: stats.completed });
});

app.get("/", (req, res) => {
  res.json({ service: INSTANCE_ID, stats });
});

app.post("/orders", async (req, res) => {
  const order = req.body?.itemId ? req.body : randomOrder();
  const sagaId = await startSaga(order);
  res.json({ success: true, sagaId, order, status: "PENDING" });
});

app.post("/orders/batch", async (req, res) => {
  const count = Math.min(req.body?.count || 10, 100);
  const ids = [];
  for (let i = 0; i < count; i++) {
    ids.push(await startSaga(randomOrder()));
  }
  res.json({ success: true, count, sagaIds: ids });
});

app.get("/orders", (req, res) => {
  res.json({ orders: recentOrders.slice(0, 20) });
});

app.get("/saga/:sagaId", (req, res) => {
  const saga = sagas[req.params.sagaId];
  if (!saga) return res.status(404).json({ error: "Saga not found" });
  res.json({ saga, order: orders[req.params.sagaId] });
});

app.get("/sagas", (req, res) => {
  res.json({ sagas: Object.values(sagas).slice(-50) });
});

app.get("/stats", (req, res) => {
  res.json({
    service: INSTANCE_ID,
    ...stats,
    activeSagas: Object.values(sagas).filter(s => s.status === ORDER_STATUS.PAYMENT_PROCESSING || s.status === ORDER_STATUS.INVENTORY_PROCESSING).length,
    uptime: Math.floor((Date.now() - stats.startTime) / 1000),
  });
});

app.get("/log", (req, res) => {
  res.json({ entries: sagaLog.slice(0, 50) });
});

app.listen(PORT, () => {
  console.log(`[order-service] Saga orchestrator running on port ${PORT}`);
  init().catch(err => console.error("[order-service] Init failed:", err));
});

process.on("SIGTERM", async () => {
  if (producer) await producer.disconnect();
  process.exit(0);
});
