/**
 * Week 10: Distributed Tracing — Inventory Service
 *
 * Final service in the trace chain. Reserves inventory and ends the distributed trace.
 * Adds custom span attributes and events for bottleneck detection.
 */

const express = require("express");
const { trace, SpanStatusCode } = require("@opentelemetry/api");

const app = express();
const PORT = process.env.PORT || 3003;
const SERVICE_NAME = process.env.OTEL_SERVICE_NAME || "inventory-service";
const INSTANCE_ID = process.env.INSTANCE_ID || "inventory-service";

app.use(express.json());
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Headers", "*");
  res.header("Access-Control-Allow-Methods", "*");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

const inventory = {
  "item-1": { name: "Wireless Mouse", total: 100, reserved: 0 },
  "item-2": { name: "Mechanical Keyboard", total: 50, reserved: 0 },
  "item-3": { name: "USB-C Hub", total: 80, reserved: 0 },
  "item-4": { name: "Standing Desk", total: 20, reserved: 0 },
  "item-5": { name: "Monitor Arm", total: 60, reserved: 0 },
};

const stats = { processed: 0, failed: 0, totalReserved: 0, startTime: Date.now() };

app.get("/health", (req, res) => res.json({ status: "healthy", service: INSTANCE_ID }));
app.get("/", (req, res) => res.json({ service: INSTANCE_ID, stats }));

app.post("/reserve", async (req, res) => {
  const tracer = trace.getTracer(SERVICE_NAME);
  const span = tracer.startSpan("inventory-service.reserve-item");

  try {
    const { itemId, quantity } = req.body;
    span.setAttribute("inventory.item_id", itemId);
    span.setAttribute("inventory.quantity", quantity || 1);
    span.addEvent("inventory.lookup.started");

    // Simulate DB lookup delay
    await new Promise((r) => setTimeout(r, Math.random() * 25 + 5));
    const item = inventory[itemId];

    if (!item) {
      span.setStatus({ code: SpanStatusCode.ERROR });
      span.addEvent("inventory.item_not_found");
      stats.failed++;
      return res.status(400).json({ error: "Item not found" });
    }

    span.setAttribute("inventory.item_name", item.name);
    span.setAttribute("inventory.available", item.total - item.reserved);

    // Simulate reservation delay
    await new Promise((r) => setTimeout(r, Math.random() * 20 + 10));
    span.addEvent("inventory.reservation.executed");

    const qty = quantity || 1;
    if (item.total - item.reserved >= qty) {
      item.reserved += qty;
      stats.processed++;
      stats.totalReserved += qty;
      span.setStatus({ code: SpanStatusCode.OK });
      res.json({ reserved: true, item: item.name, quantity: qty, remaining: item.total - item.reserved });
    } else {
      span.setStatus({ code: SpanStatusCode.ERROR });
      span.addEvent("inventory.out_of_stock");
      stats.failed++;
      res.status(409).json({ error: "Out of stock", available: item.total - item.reserved });
    }
  } catch (err) {
    span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
    span.recordException(err);
    res.status(500).json({ error: err.message });
  } finally {
    span.end();
  }
});

app.get("/inventory", (req, res) => {
  res.json({
    inventory: Object.entries(inventory).map(([id, item]) => ({
      id, name: item.name, total: item.total, reserved: item.reserved, available: item.total - item.reserved,
    })),
  });
});

app.get("/stats", (req, res) => {
  res.json({ service: INSTANCE_ID, ...stats, uptime: Math.floor((Date.now() - stats.startTime) / 1000) });
});

app.listen(PORT, () => {
  console.log(`[inventory-service] Running with OpenTelemetry on port ${PORT}`);
});
