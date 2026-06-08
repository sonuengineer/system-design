// app/order-service.js — HTTP API for the order + outbox demo
//
// POST /orders          — transactional outbox write (the star of the show)
// GET  /orders          — list orders
// GET  /outbox/...      — inspect the outbox queue
// POST /outbox/retry/:id — re-queue a DLQ event
// GET  /health, /metrics
//
// The interesting part is POST /orders: it does BOTH the order INSERT
// and the outbox INSERT in a SINGLE transaction. Either both rows land
// or neither does. That atomicity is the whole point of the pattern.

'use strict';

const express = require('express');
const cors = require('cors');
const os = require('os');
const { randomUUID } = require('crypto');
const {
  makePool,
  createOrderWithOutbox,
  listOrders,
  listOutbox,
  outboxCounts,
  retryFailed,
} = require('./outbox');

const PORT = parseInt(process.env.PORT || '3000', 10);
const SERVICE_NAME = process.env.SERVICE_NAME || 'order-service';
const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://app:apppass@postgres:5432/outbox_db';
const BROKER_URL = process.env.BROKER_URL || 'http://fake-kafka:4000';

const db = makePool(DATABASE_URL, { max: 10 });
const app = express();
app.disable('x-powered-by');
app.use(express.json());
app.use(cors());

// ── Counters (in-process) ──────────────────────────────────
let requestsTotal = 0;
let activeRequests = 0;
let ordersCreated = 0;
let outboxWritten = 0;
let outboxFailed = 0;
const startTime = Date.now();

// ── Middleware ──────────────────────────────────────────────
app.use((req, res, next) => {
  req.id = req.headers['x-request-id'] || randomUUID();
  res.setHeader('X-Request-ID', req.id);
  res.setHeader('X-Service', SERVICE_NAME);
  next();
});

app.use((req, res, next) => {
  const t0 = process.hrtime.bigint();
  activeRequests++;
  res.on('finish', () => {
    activeRequests--;
    requestsTotal++;
    const durMs = Number(process.hrtime.bigint() - t0) / 1e6;
    console.log(JSON.stringify({
      ts: new Date().toISOString(), level: 'info', service: SERVICE_NAME,
      requestId: req.id, method: req.method, path: req.originalUrl,
      status: res.statusCode, durationMs: Math.round(durMs * 100) / 100,
    }));
  });
  next();
});

// ── Health ─────────────────────────────────────────────────
app.get('/health', async (_req, res) => {
  let dbOk = false;
  try { await db.query('SELECT 1'); dbOk = true; } catch {}
  res.status(dbOk ? 200 : 503).json({
    status: dbOk ? 'ok' : 'degraded',
    service: SERVICE_NAME,
    pid: process.pid,
    host: os.hostname(),
    uptimeSec: Math.round(process.uptime()),
    startedAt: new Date(startTime).toISOString(),
    dbConnected: dbOk,
    brokerUrl: BROKER_URL,
  });
});

// ── Metrics (Prometheus) ───────────────────────────────────
app.get('/metrics', async (_req, res) => {
  let counts = { pending: 0, sent: 0, failed: 0 };
  try { counts = await outboxCounts(db); } catch {}
  const mem = process.memoryUsage();
  const body = [
    `# HELP service_uptime_seconds Service uptime`,
    `service_uptime_seconds ${process.uptime()}`,
    ``,
    `# HELP orders_created_total Total orders created (in this process)`,
    `# TYPE orders_created_total counter`,
    `orders_created_total ${ordersCreated}`,
    ``,
    `# HELP outbox_written_total Total outbox rows written (in this process)`,
    `# TYPE outbox_written_total counter`,
    `outbox_written_total ${outboxWritten}`,
    ``,
    `# HELP outbox_failed_total Total outbox write failures (in this process)`,
    `# TYPE outbox_failed_total counter`,
    `outbox_failed_total ${outboxFailed}`,
    ``,
    `# HELP outbox_depth_pending Current pending outbox events (DB)`,
    `# TYPE outbox_depth_pending gauge`,
    `outbox_depth_pending ${counts.pending}`,
    ``,
    `# HELP outbox_depth_sent Total sent events (DB)`,
    `# TYPE outbox_depth_sent gauge`,
    `outbox_depth_sent ${counts.sent}`,
    ``,
    `# HELP outbox_depth_failed Total failed events in DLQ (DB)`,
    `# TYPE outbox_depth_failed gauge`,
    `outbox_depth_failed ${counts.failed}`,
    ``,
    `# HELP process_resident_memory_bytes RSS`,
    `process_resident_memory_bytes ${mem.rss}`,
    ``,
  ].join('\n');
  res.setHeader('Content-Type', 'text/plain; version=0.0.4');
  res.send(body);
});

// ── POST /orders (the key endpoint) ────────────────────────
//
// Body: { product_id: 1, quantity: 2 }
// Looks up product price, then in ONE transaction:
//   INSERT INTO orders
//   INSERT INTO outbox
// Both rows commit, or neither.
app.post('/orders', async (req, res) => {
  const { product_id, quantity } = req.body || {};
  if (!product_id || !quantity) {
    return res.status(400).json({ error: 'product_id and quantity are required' });
  }
  if (quantity < 1 || quantity > 1000) {
    return res.status(400).json({ error: 'quantity must be 1..1000' });
  }

  const client = await db.connect();
  try {
    // Look up price (this is a read; could be cached, but we go direct for the demo)
    const pRes = await client.query('SELECT price, name FROM products WHERE id = $1', [product_id]);
    if (pRes.rows.length === 0) {
      return res.status(404).json({ error: `product ${product_id} not found` });
    }
    const { price, name } = pRes.rows[0];
    const total = (Number(price) * Number(quantity)).toFixed(2);

    // THE WHOLE POINT: one transaction, two writes, atomic.
    const { order, outbox } = await createOrderWithOutbox(client, {
      product_id, quantity, total,
    });

    ordersCreated++;
    outboxWritten++;
    res.status(201).json({
      order,
      outbox_event: outbox,
      message: 'Order + outbox event written in one transaction',
      broker_url: BROKER_URL,
    });
  } catch (err) {
    outboxFailed++;
    console.error(JSON.stringify({ level: 'error', service: SERVICE_NAME, requestId: req.id, msg: 'create order failed', err: err.message }));
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// ── Read-only views ────────────────────────────────────────
app.get('/orders', async (_req, res) => {
  try {
    const orders = await listOrders(db, 50);
    res.json({ count: orders.length, orders });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/outbox/pending', async (_req, res) => {
  try {
    const rows = await listOutbox(db, 'pending', 50);
    res.json({ count: rows.length, events: rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/outbox/sent', async (_req, res) => {
  try {
    const rows = await listOutbox(db, 'sent', 50);
    res.json({ count: rows.length, events: rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/outbox/failed', async (_req, res) => {
  try {
    const rows = await listOutbox(db, 'failed', 50);
    res.json({ count: rows.length, events: rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/outbox/all', async (_req, res) => {
  try {
    const rows = await listOutbox(db, null, 100);
    const counts = await outboxCounts(db);
    res.json({ counts, events: rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Cheap count endpoint — just the {counts} object, no events.
// Used by the load test handleSummary to avoid pulling 2000+ rows of payload over HTTP.
app.get('/outbox/count', async (_req, res) => {
  try {
    const counts = await outboxCounts(db);
    res.json(counts);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/outbox/retry/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) return res.status(400).json({ error: 'bad id' });
  const client = await db.connect();
  try {
    const row = await retryFailed(client, id);
    if (!row) return res.status(404).json({ error: 'no failed event with that id' });
    res.json({ requeued: row });
  } catch (err) {
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

app.get('/', (_req, res) => {
  res.json({
    service: SERVICE_NAME, port: PORT,
    brokerUrl: BROKER_URL,
    docs: {
      'POST /orders':           'create an order + outbox event in one tx',
      'GET  /orders':           'list recent orders',
      'GET  /outbox/pending':   'events not yet published',
      'GET  /outbox/sent':      'events successfully published',
      'GET  /outbox/failed':    'events in DLQ (max attempts reached)',
      'GET  /outbox/all':       'counts + last 100 events',
      'GET  /outbox/count':     'counts only (cheap, for healthchecks/load tests)',
      'POST /outbox/retry/:id': 're-queue a failed event',
    },
  });
});

app.use((req, res) => res.status(404).json({ error: 'Not Found' }));

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(JSON.stringify({ level: 'info', service: SERVICE_NAME, msg: 'listening', port: PORT, pid: process.pid }));
});

const shutdown = (sig) => {
  console.log(JSON.stringify({ level: 'info', service: SERVICE_NAME, msg: `Received ${sig}, draining` }));
  server.close(async () => {
    try { await db.end(); } catch {}
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown('SIGINT'));
process.on('uncaughtException', (e) => console.error(JSON.stringify({ level: 'fatal', service: SERVICE_NAME, err: e.message, stack: e.stack })));
process.on('unhandledRejection', (r) => console.error(JSON.stringify({ level: 'fatal', service: SERVICE_NAME, reason: String(r) })));
