/**
 * Week 10: Distributed Tracing — API Gateway
 *
 * Entry point for all requests. Creates the root trace span and propagates
 * context to downstream services via HTTP headers.
 */

const express = require("express");
const http = require("http");
const { trace, SpanStatusCode } = require("@opentelemetry/api");

const app = express();
const PORT = process.env.PORT || 4000;
const SERVICE_NAME = process.env.OTEL_SERVICE_NAME || "gateway";
const ORDER_SERVICE_URL = process.env.ORDER_SERVICE_URL || "http://order-service:3001";
const INSTANCE_ID = process.env.INSTANCE_ID || "gateway";

app.use(express.json());

// CORS
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Headers", "*");
  res.header("Access-Control-Allow-Methods", "*");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

const stats = { requests: 0, startTime: Date.now() };

function callService(url, path, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const options = {
      hostname: new URL(url).hostname,
      port: new URL(url).port,
      path: path,
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) },
    };

    const req = http.request(options, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => {
        try {
          resolve(JSON.parse(body));
        } catch {
          resolve({ raw: body });
        }
      });
    });
    req.on("error", reject);
    req.write(data);
    req.end();
  });
}

// Routes
app.get("/health", (req, res) => {
  res.json({ status: "healthy", service: INSTANCE_ID });
});

app.get("/", (req, res) => {
  res.json({ service: INSTANCE_ID, message: "Tracing Gateway", stats });
});

app.post("/orders", async (req, res) => {
  const tracer = trace.getTracer(SERVICE_NAME);
  const span = tracer.startSpan("gateway.create-order");

  stats.requests++;

  try {
    // Simulate some gateway processing delay
    await new Promise((r) => setTimeout(r, Math.random() * 20 + 5));

    // Forward to order service — trace context propagates via HTTP headers
    const result = await callService(ORDER_SERVICE_URL, "/orders", req.body || {});

    span.setStatus({ code: SpanStatusCode.OK });
    span.setAttribute("order.id", result.orderId || "unknown");
    span.setAttribute("gateway.request_id", req.headers["x-request-id"] || "");

    res.json({ ...result, gateway: INSTANCE_ID, traceId: span.spanContext().traceId });
  } catch (err) {
    span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
    span.recordException(err);
    res.status(500).json({ error: "Order processing failed", detail: err.message });
  } finally {
    span.end();
  }
});

app.get("/stats", (req, res) => {
  res.json({ service: INSTANCE_ID, ...stats, uptime: Math.floor((Date.now() - stats.startTime) / 1000) });
});

app.listen(PORT, () => {
  console.log(`[gateway] Running with OpenTelemetry on port ${PORT}`);
});
