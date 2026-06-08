/**
 * Week 10: Distributed Tracing — Payment Service
 *
 * Processes payments and forwards to Inventory Service.
 * Creates child spans and adds custom events to the trace.
 */

const express = require("express");
const http = require("http");
const { trace, SpanStatusCode } = require("@opentelemetry/api");

const app = express();
const PORT = process.env.PORT || 3002;
const SERVICE_NAME = process.env.OTEL_SERVICE_NAME || "payment-service";
const INVENTORY_SERVICE_URL = process.env.INVENTORY_SERVICE_URL || "http://inventory-service:3003";
const INSTANCE_ID = process.env.INSTANCE_ID || "payment-service";

app.use(express.json());
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Headers", "*");
  res.header("Access-Control-Allow-Methods", "*");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

const stats = { processed: 0, succeeded: 0, failed: 0, startTime: Date.now() };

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

app.post("/process", async (req, res) => {
  const tracer = trace.getTracer(SERVICE_NAME);
  const span = tracer.startSpan("payment-service.process-payment");

  try {
    const { orderId, total, userId } = req.body;

    span.setAttribute("payment.order_id", orderId);
    span.setAttribute("payment.amount", total);
    span.addEvent("payment.authorization.started");

    // Simulate payment processing delay
    await new Promise((r) => setTimeout(r, Math.random() * 50 + 20));
    span.addEvent("payment.authorization.complete");

    const paymentId = `pay-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
    stats.processed++;
    stats.succeeded++;

    span.setAttribute("payment.id", paymentId);

    // Call inventory service
    span.addEvent("inventory.reservation.started");
    const inventoryResult = await callService(INVENTORY_SERVICE_URL, "/reserve", req.body);
    span.addEvent("inventory.reservation.complete");

    span.setStatus({ code: SpanStatusCode.OK });
    res.json({ paymentId, status: "completed", amount: total, inventory: inventoryResult });
  } catch (err) {
    stats.failed++;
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
  console.log(`[payment-service] Running with OpenTelemetry on port ${PORT}`);
});
