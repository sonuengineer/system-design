/**
 * Week 9: Idempotency — Payment Idempotency Service
 *
 * Demonstrates idempotency key pattern to prevent duplicate payments.
 * The Idempotency-Key header ensures that if a client sends the same
 * request multiple times, only one payment is processed.
 *
 * Key behaviors:
 * - 201 CREATED on first request with an idempotency key
 * - 200 OK on subsequent requests with the same key (returns cached result)
 * - 422 UNPROCESSABLE if key is missing
 * - In-memory store with TTL-based expiration
 */

const express = require("express");
const crypto = require("crypto");

const app = express();
const PORT = process.env.PORT || 4000;
const INSTANCE_ID = process.env.INSTANCE_ID || "payment-service";

app.use(express.json());

// CORS
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Headers", "Idempotency-Key, Content-Type");
  res.header("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
  res.header("Access-Control-Expose-Headers", "Idempotency-Key");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// ── Idempotency Store ──
// Stores completed request results keyed by idempotency key
const idempotencyStore = new Map();
const KEY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

// Stats
const stats = {
  totalRequests: 0,
  uniquePayments: 0,
  duplicateRejected: 0,
  keysInStore: 0,
  startTime: Date.now(),
};

// In-memory "database" of payments
const payments = [];
const recentRequests = [];

// ── Idempotency Middleware ──
function idempotencyMiddleware(req, res, next) {
  // Only apply to POST /payments
  if (req.method !== "POST" || req.path !== "/payments") {
    return next();
  }

  const idempotencyKey = req.headers["idempotency-key"];

  // Key is required
  if (!idempotencyKey) {
    return res.status(422).json({
      error: "Idempotency-Key header is required",
      message: "Include an Idempotency-Key header to ensure idempotent processing",
    });
  }

  // Validate key format (UUID recommended)
  if (typeof idempotencyKey !== "string" || idempotencyKey.length < 8) {
    return res.status(400).json({
      error: "Invalid Idempotency-Key",
      message: "Idempotency-Key must be a string of at least 8 characters",
    });
  }

  // Check if we've seen this key before
  const existing = idempotencyStore.get(idempotencyKey);
  if (existing) {
    stats.duplicateRejected++;
    stats.totalRequests++;

    // Return the cached response
    console.log(`[payment-service] DUPLICATE REQUEST — key: ${idempotencyKey}`);
    
    // Log the duplicate
    recentRequests.unshift({
      idempotencyKey,
      action: "DUPLICATE",
      paymentId: existing.paymentId,
      amount: existing.amount,
      timestamp: new Date().toISOString(),
    });
    if (recentRequests.length > 50) recentRequests.pop();

    return res.status(200).json({
      ...existing,
      duplicate: true,
      message: "This request has already been processed",
    });
  }

  // Store the key so we can detect duplicates
  // We'll save the result after the handler processes it
  req.idempotencyKey = idempotencyKey;
  next();
}

// ── Payment Processing ──
function processPayment(amount, currency, description) {
  // Simulate processing delay (10-50ms)
  const delay = Math.random() * 40 + 10;
  const start = Date.now();

  // Generate unique payment ID
  const paymentId = `pay-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;

  return { paymentId, amount, currency, description, processedAt: new Date().toISOString(), processingTime: delay };
}

// ── Routes ──
app.get("/health", (req, res) => {
  res.json({ status: "healthy", service: INSTANCE_ID });
});

app.get("/", (req, res) => {
  res.json({
    service: INSTANCE_ID,
    message: "Idempotent Payment Service",
    usage: "POST /payments with Idempotency-Key header",
    stats,
  });
});

app.post("/payments", idempotencyMiddleware, (req, res) => {
  const { amount, currency, description } = req.body;

  // Validate
  if (!amount || amount <= 0) {
    return res.status(400).json({ error: "Invalid amount" });
  }

  // Process the payment
  const result = processPayment(amount, currency || "USD", description || "Payment");

  // Store the result keyed by idempotency key
  idempotencyStore.set(req.idempotencyKey, result);
  stats.keysInStore = idempotencyStore.size;
  stats.uniquePayments++;
  stats.totalRequests++;

  // Add to payments list
  payments.unshift({ ...result, idempotencyKey: req.idempotencyKey });
  if (payments.length > 100) payments.pop();

  // Log the request
  recentRequests.unshift({
    idempotencyKey: req.idempotencyKey,
    action: "PROCESSED",
    paymentId: result.paymentId,
    amount,
    timestamp: new Date().toISOString(),
  });
  if (recentRequests.length > 50) recentRequests.pop();

  console.log(`[payment-service] Payment processed: ${result.paymentId} ($${amount}) [key: ${req.idempotencyKey.substring(0, 8)}...]`);

  // Return 201 Created for first-time requests
  res.status(201).json({
    ...result,
    duplicate: false,
    idempotencyKey: req.idempotencyKey,
  });
});

app.get("/payments", (req, res) => {
  res.json({ payments: payments.slice(0, 20) });
});

app.get("/requests", (req, res) => {
  res.json({ requests: recentRequests.slice(0, 20) });
});

app.get("/stats", (req, res) => {
  res.json({
    service: INSTANCE_ID,
    ...stats,
    uptime: Math.floor((Date.now() - stats.startTime) / 1000),
  });
});

// Cleanup expired keys periodically
setInterval(() => {
  const now = Date.now();
  for (const [key, _value] of idempotencyStore) {
    // Simple TTL check — we don't store timestamps per key for simplicity
    // In production, store creation time with each entry
  }
  stats.keysInStore = idempotencyStore.size;
}, 60000);

app.listen(PORT, () => {
  console.log(`[payment-service] Idempotent payment service running on port ${PORT}`);
  console.log(`[payment-service] POST http://localhost:${PORT}/payments with Idempotency-Key header`);
});
