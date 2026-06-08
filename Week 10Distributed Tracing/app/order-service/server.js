/**
 * Week 10: Distributed Tracing — Order Service
 *
 * Processes orders and forwards to Payment Service.
 * Creates child spans within the distributed trace.
 */

const express = require("express");
const http = require("http");
const { trace, SpanStatusCode } = require("@opentelemetry/api");

const app = express();
const PORT = process.env.PORT || 3001;
const SERVICE_NAME = process.env.OTEL_SERVICE_NAME || "order-service";
const PAYMENT_SERVICE_URL = process.env.PAYMENT_SERVICE_URL || "http://payment-service:3002";
const INSTANCE_ID = process.env.INSTANCE_ID || "order-service";

app.use(express.json());
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Headers", "*");
  res.header("Access-Control-Allow-Methods", "*");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

const stats = { processed: 0, startTime: Date.now() };
const recentOrders = [];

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
    userId: `user-${Math.floor(Math.random() * 1000) + 1}`,
    item: item.name, itemId: item.id, quantity: qty,
    total: +(item.price * qty).toFixed(2),
    timestamp: new Date().toISOString(),
  };
}

function callService(url, path, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const u = new URL(url);
    const options = {
      hostname: u.hostname, port: u.port, path, method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) },
    };
    const req = http.request(options, (res) => {
      let b = "";
      res.on("data", (c) => (b += c));
      res.on("end", () => { try { resolve(JSON.parse(b)); } catch { resolve({ raw: b }); } });
    });
    req.on("error", reject);
    req.write(data);
    req.end();
  });
}

app.get("/health", (req, res) => res.json({ status: "healthy", service: INSTANCE_ID }));
app.get("/", (req, res) => res.json({ service: INSTANCE_ID, stats }));

app.post("/orders", async (req, res) => {
  const tracer = trace.getTracer(SERVICE_NAME);
  const span = tracer.startSpan("order-service.process-order");

  try {
    // Simulate order processing
    const order = req.body?.itemId ? req.body : randomOrder();
    await new Promise((r) => setTimeout(r, Math.random() * 30 + 10));

    span.setAttribute("order.id", order.orderId);
    span.setAttribute("order.total", order.total);
    span.setAttribute("order.item", order.item);
    span.addEvent("order.validated");

    stats.processed++;
    recentOrders.unshift(order);
    if (recentOrders.length > 50) recentOrders.pop();

    // Call payment service — trace context propagates automatically
    const paymentResult = await callService(PAYMENT_SERVICE_URL, "/process", order);
    span.addEvent("payment.processed", { paymentId: paymentResult.paymentId || "unknown" });

    span.setStatus({ code: SpanStatusCode.OK });
    res.json({ ...order, payment: paymentResult, service: INSTANCE_ID });
  } catch (err) {
    span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
    span.recordException(err);
    res.status(500).json({ error: err.message });
  } finally {
    span.end();
  }
});

app.get("/stats", (req, res) => {
  res.json({ service: INSTANCE_ID, ...stats, uptime: Math.floor((Date.now() - stats.startTime) / 1000) });
});

app.listen(PORT, () => {
  console.log(`[order-service] Running with OpenTelemetry on port ${PORT}`);
});
