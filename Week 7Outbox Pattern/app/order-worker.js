// app/order-worker.js — the outbox relay
//
// Long-running process. On every tick:
//
//   1. BEGIN
//   2. SELECT ... FROM outbox WHERE status='pending' FOR UPDATE SKIP LOCKED
//      (this claims a disjoint batch even if many workers run in parallel)
//   3. For each event, attempt to publish to the broker.
//      - HTTP 2xx   → mark sent
//      - HTTP non-2xx → markAttemptFailed (bumped, may go to DLQ)
//      - Network err → markAttemptFailed
//   4. COMMIT (releases the row locks)
//
// At-least-once delivery: if the worker dies between "publish" and
// "markSent", the event will be re-claimed on the next tick. Consumers
// MUST be idempotent (consumer-side dedupe by event id). This is what
// Week 9 — Idempotency — is about.

'use strict';

const os = require('os');
const {
  makePool,
  claimPending,
  markSent,
  markAttemptFailed,
  outboxCounts,
} = require('./outbox');

const SERVICE_NAME    = process.env.SERVICE_NAME    || 'order-worker';
const DATABASE_URL    = process.env.DATABASE_URL    || 'postgresql://app:apppass@postgres:5432/outbox_db';
const BROKER_URL      = process.env.BROKER_URL      || 'http://fake-kafka:4000';
const POLL_INTERVAL_MS = parseInt(process.env.POLL_INTERVAL_MS || '1000', 10);
const BATCH_SIZE       = parseInt(process.env.BATCH_SIZE       || '20',  10);
const MAX_ATTEMPTS     = parseInt(process.env.MAX_ATTEMPTS     || '5',   10);
const PUBLISH_TIMEOUT_MS = parseInt(process.env.PUBLISH_TIMEOUT_MS || '5000', 10);

// ── Counters ───────────────────────────────────────────────
let ticks = 0;
let eventsClaimed = 0;
let eventsPublished = 0;
let eventsFailed = 0;
let lastTickAt = null;
let lastError = null;
const startTime = Date.now();

const db = makePool(DATABASE_URL, { max: 4 });

function log(level, msg, extra = {}) {
  console.log(JSON.stringify({
    ts: new Date().toISOString(), level, service: SERVICE_NAME,
    pid: process.pid, host: os.hostname(), msg, ...extra,
  }));
}

// ── Publish one event ─────────────────────────────────────
async function publish(event) {
  const body = {
    topic: event.event_type,
    key:   String(event.aggregate_id),
    value: event.payload,
    headers: { 'x-outbox-id': String(event.id), 'x-event-type': event.event_type },
  };
  const controller = new AbortController();
  const to = setTimeout(() => controller.abort(), PUBLISH_TIMEOUT_MS);
  try {
    const res = await fetch(`${BROKER_URL}/publish`, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(body),
      signal:  controller.signal,
    });
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      return { ok: true, brokerId: data.id, status: res.status };
    }
    const text = await res.text().catch(() => '');
    return { ok: false, status: res.status, error: `broker ${res.status}: ${text.slice(0, 200)}` };
  } catch (err) {
    return { ok: false, status: 0, error: err.name === 'AbortError' ? `publish timeout (${PUBLISH_TIMEOUT_MS}ms)` : err.message };
  } finally {
    clearTimeout(to);
  }
}

// ── One poll cycle ────────────────────────────────────────
async function tick() {
  ticks++;
  lastTickAt = new Date().toISOString();
  const client = await db.connect();
  let claimed = [];
  try {
    await client.query('BEGIN');
    claimed = await claimPending(client, BATCH_SIZE);
    if (claimed.length === 0) {
      await client.query('COMMIT');
      return;
    }
    eventsClaimed += claimed.length;
    log('info', 'tick.claimed', { batch: claimed.length, ids: claimed.map(c => c.id) });

    // Publish serially within a batch (parallelism can be added later).
    for (const ev of claimed) {
      const result = await publish(ev);
      if (result.ok) {
        await markSent(client, ev.id);
        eventsPublished++;
        log('info', 'publish.ok', { outboxId: ev.id, aggregateId: ev.aggregate_id, brokerId: result.brokerId });
      } else {
        const updated = await markAttemptFailed(client, ev.id, result.error, MAX_ATTEMPTS);
        eventsFailed++;
        log('warn', 'publish.fail', {
          outboxId: ev.id, attempts: updated.attempts, status: updated.status,
          error: result.error, httpStatus: result.status,
        });
      }
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    lastError = err.message;
    log('error', 'tick.failed', { err: err.message, stack: err.stack });
  } finally {
    client.release();
  }
}

// ── HTTP admin: tick once, get stats ─────────────────────
const express = require('express');
const admin = express();
admin.disable('x-powered-by');
admin.use(express.json());

admin.get('/health', (_req, res) => {
  res.json({
    status: 'ok', service: SERVICE_NAME, pid: process.pid, host: os.hostname(),
    uptimeSec: Math.round(process.uptime()),
    startedAt: new Date(startTime).toISOString(),
    brokerUrl: BROKER_URL,
    pollIntervalMs: POLL_INTERVAL_MS, batchSize: BATCH_SIZE, maxAttempts: MAX_ATTEMPTS,
  });
});

admin.get('/stats', async (_req, res) => {
  let counts = { pending: 0, sent: 0, failed: 0 };
  try { counts = await outboxCounts(db); } catch (e) { lastError = e.message; }
  res.json({
    service: SERVICE_NAME,
    uptimeSec: Math.round(process.uptime()),
    startedAt: new Date(startTime).toISOString(),
    lastTickAt, lastError,
    counters: { ticks, eventsClaimed, eventsPublished, eventsFailed },
    outbox: counts,
    config: { brokerUrl: BROKER_URL, pollIntervalMs: POLL_INTERVAL_MS, batchSize: BATCH_SIZE, maxAttempts: MAX_ATTEMPTS },
  });
});

admin.post('/tick', async (_req, res) => {
  await tick();
  res.json({ ok: true, lastTickAt });
});

const ADMIN_PORT = parseInt(process.env.ADMIN_PORT || '3001', 10);
admin.listen(ADMIN_PORT, '0.0.0.0', () => {
  log('info', 'admin.listening', { port: ADMIN_PORT });
});

// ── Main loop ─────────────────────────────────────────────
log('info', 'starting', { brokerUrl: BROKER_URL, pollIntervalMs: POLL_INTERVAL_MS, batchSize: BATCH_SIZE, maxAttempts: MAX_ATTEMPTS });

let running = true;
async function loop() {
  while (running) {
    await tick();
    await new Promise(r => setTimeout(r, POLL_INTERVAL_MS));
  }
}
loop().catch(err => log('fatal', 'loop.crashed', { err: err.message, stack: err.stack }));

// ── Graceful shutdown ─────────────────────────────────────
const shutdown = (sig) => {
  log('info', `Received ${sig}, draining`);
  running = false;
  setTimeout(async () => {
    try { await db.end(); } catch {}
    process.exit(0);
  }, 2000);
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown('SIGINT'));
process.on('uncaughtException', (e) => log('fatal', 'uncaught', { err: e.message, stack: e.stack }));
process.on('unhandledRejection', (r) => log('fatal', 'unhandledRejection', { reason: String(r) }));
