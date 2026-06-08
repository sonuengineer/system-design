/**
 * Week 8: Saga Pattern — Inventory Service
 *
 * Reserves inventory for orders after payment succeeds.
 * Can fail based on configurable rate to test saga compensation.
 * Handles inventory release compensating transactions.
 */

const express = require("express");
const { kafka, TOPICS, ensureTopics } = require("./shared/kafka");

const app = express();
const PORT = process.env.PORT || 3003;
const INSTANCE_ID = process.env.INSTANCE_ID || "inventory-service";
let FAIL_RATE = parseFloat(process.env.INVENTORY_FAIL_RATE || "0.15"); // 15% failure rate

app.use(express.json());

// CORS
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Headers", "*");
  res.header("Access-Control-Allow-Methods", "*");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// ── Inventory Store ──
const inventory = {
  "item-1": { name: "Wireless Mouse", total: 100, reserved: 0 },
  "item-2": { name: "Mechanical Keyboard", total: 50, reserved: 0 },
  "item-3": { name: "USB-C Hub", total: 80, reserved: 0 },
  "item-4": { name: "Standing Desk", total: 20, reserved: 0 },
  "item-5": { name: "Monitor Arm", total: 60, reserved: 0 },
};

const stats = {
  processed: 0,
  succeeded: 0,
  failed: 0,
  released: 0,
  totalReserved: 0,
  startTime: Date.now(),
};

const recentReservations = [];
let producer = null;

async function publish(topic, msg) {
  if (!producer) return;
  try {
    await producer.send({
      topic,
      messages: [{ key: msg.sagaId, value: JSON.stringify(msg) }],
    });
  } catch (err) {
    console.error(`[inventory-service] Failed to publish:`, err.message);
  }
}

async function reserveInventory(msg) {
  const { sagaId, itemId, quantity } = msg;
  const processingDelay = Math.random() * 30 + 5; // 5-35ms
  await new Promise(r => setTimeout(r, processingDelay));

  const item = inventory[itemId];
  const shouldFail = Math.random() < FAIL_RATE;

  stats.processed++;

  if (shouldFail || !item || (item.total - item.reserved) < (quantity || 1)) {
    stats.failed++;
    const reason = !item ? "unknown_item" : "out_of_stock";
    console.log(`[inventory-service] Reservation FAILED for saga ${sagaId}: ${reason}`);
    await publish(TOPICS.INVENTORY_FAILED, { sagaId, reason, itemId });
  } else {
    item.reserved += quantity || 1;
    stats.succeeded++;
    stats.totalReserved += quantity || 1;

    const reservation = {
      sagaId, itemId, itemName: item.name,
      quantity: quantity || 1,
      remaining: item.total - item.reserved,
      timestamp: new Date().toISOString(),
    };
    recentReservations.unshift(reservation);
    if (recentReservations.length > 50) recentReservations.pop();

    console.log(`[inventory-service] Reservation SUCCESS for saga ${sagaId}: ${quantity}x ${item.name}`);
    await publish(TOPICS.INVENTORY_RESERVED, { sagaId, itemId, quantity: quantity || 1, itemName: item.name });
  }
}

async function releaseInventory(msg) {
  const { sagaId, itemId, quantity } = msg;
  const item = inventory[itemId];
  if (item) {
    item.reserved = Math.max(0, item.reserved - (quantity || 1));
    stats.released++;
    console.log(`[inventory-service] Released inventory for saga ${sagaId}: ${quantity || 1}x ${item.name}`);
  }
}

async function init() {
  producer = kafka.producer({ allowAutoTopicCreation: true });
  await producer.connect();

  const admin = kafka.admin();
  await admin.connect();
  await ensureTopics(admin);
  await admin.disconnect();

  console.log("[inventory-service] Connected to Kafka");

  const consumer = kafka.consumer({
    groupId: "saga-inventory",
    sessionTimeout: 30000,
  });
  await consumer.connect();
  await consumer.subscribe({
    topics: [TOPICS.PAYMENT_PROCESSED, TOPICS.INVENTORY_RELEASE],
    fromBeginning: false,
  });

  await consumer.run({
    eachMessage: async ({ topic, message }) => {
      try {
        const msg = JSON.parse(message.value.toString());
        if (topic === TOPICS.PAYMENT_PROCESSED) {
          await reserveInventory(msg);
        } else if (topic === TOPICS.INVENTORY_RELEASE) {
          await releaseInventory(msg);
        }
      } catch (err) {
        console.error("[inventory-service] Error:", err.message);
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

app.post("/fail-rate", (req, res) => {
  const rate = parseFloat(req.body?.rate);
  if (rate >= 0 && rate <= 1) {
    FAIL_RATE = rate;
    process.env.INVENTORY_FAIL_RATE = String(rate);
    console.log(`[inventory-service] Fail rate updated to ${rate}`);
    res.json({ success: true, failRate: rate });
  } else {
    res.status(400).json({ error: "Rate must be between 0 and 1" });
  }
});

app.get("/inventory", (req, res) => {
  res.json({
    inventory: Object.entries(inventory).map(([id, item]) => ({
      id, name: item.name, total: item.total,
      reserved: item.reserved, available: item.total - item.reserved,
    })),
  });
});

app.get("/reservations", (req, res) => {
  res.json({ reservations: recentReservations.slice(0, 20) });
});

app.listen(PORT, () => {
  console.log(`[inventory-service] Running on port ${PORT} (fail rate: ${FAIL_RATE})`);
  init().catch(err => console.error("[inventory-service] Init failed:", err));
});

process.on("SIGTERM", async () => {
  if (producer) await producer.disconnect();
  process.exit(0);
});
