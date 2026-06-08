// app/outbox.js — the transactional outbox library
//
// Used by both the order-service (to write) and the order-worker (to relay).
// All write functions take a `client` (a pg.Client or pool client) and run
// inside the caller's transaction. The order-service opens the transaction
// that writes BOTH orders and outbox in one shot.
//
// The key trick in pollPending: FOR UPDATE SKIP LOCKED. This lets multiple
// workers run safely in parallel — each one grabs a different batch of rows
// without blocking on the others.

'use strict';

const { Pool } = require('pg');

// ── Connection helpers ─────────────────────────────────────

function makePool(connectionString, opts = {}) {
  return new Pool({
    connectionString,
    max: opts.max || 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    statement_timeout: opts.statementTimeoutMs || 10_000,
  });
}

// ── Core writes ────────────────────────────────────────────

/**
 * In a SINGLE transaction:
 *   1. INSERT into orders
 *   2. INSERT into outbox
 * Returns { order, outbox }.
 *
 * If either INSERT fails, the whole transaction rolls back — there is
 * no scenario where the order exists without its event (or vice versa).
 */
async function createOrderWithOutbox(client, { product_id, quantity, total, event_type = 'order.created' }) {
  if (!product_id || !quantity || total == null) {
    throw new Error('product_id, quantity, total are required');
  }
  await client.query('BEGIN');
  let order, outbox;
  try {
    const orderRes = await client.query(
      'INSERT INTO orders (product_id, quantity, total) VALUES ($1, $2, $3) RETURNING *',
      [product_id, quantity, total]
    );
    order = orderRes.rows[0];

    const outboxRes = await client.query(
      `INSERT INTO outbox (aggregate_id, event_type, payload)
       VALUES ($1, $2, $3)
       RETURNING *`,
      [
        order.id,
        event_type,
        { order_id: order.id, product_id, quantity, total, status: order.status, created_at: order.created_at },
      ]
    );
    outbox = outboxRes.rows[0];

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  }
  return { order, outbox };
}

/**
 * Worker: claim a batch of pending events atomically.
 * FOR UPDATE SKIP LOCKED means N parallel workers each get a disjoint set.
 * The transaction must commit for the row locks to release, so the caller
 * should COMMIT after publishing (or rolling back on failure).
 */
async function claimPending(client, limit = 10) {
  const { rows } = await client.query(
    `SELECT id, aggregate_id, event_type, payload, attempts, created_at
     FROM outbox
     WHERE status = 'pending'
     ORDER BY id
     LIMIT $1
     FOR UPDATE SKIP LOCKED`,
    [limit]
  );
  return rows;
}

/** Mark a single event as sent (commit time). */
async function markSent(client, id) {
  const { rows } = await client.query(
    `UPDATE outbox
     SET status = 'sent', sent_at = NOW(), last_error = NULL
     WHERE id = $1
     RETURNING *`,
    [id]
  );
  return rows[0];
}

/** Mark a publish attempt as failed. Bumps attempts. After `maxAttempts`, moves to DLQ ('failed'). */
async function markAttemptFailed(client, id, errMessage, maxAttempts = 5) {
  const { rows } = await client.query(
    `UPDATE outbox
     SET attempts    = attempts + 1,
         last_error  = $2,
         status      = CASE WHEN attempts + 1 >= $3 THEN 'failed' ELSE 'pending' END
     WHERE id = $1
     RETURNING *`,
    [id, String(errMessage).slice(0, 1000), maxAttempts]
  );
  return rows[0];
}

/** Manually re-queue a failed (DLQ) event. */
async function retryFailed(client, id) {
  const { rows } = await client.query(
    `UPDATE outbox
     SET status = 'pending', attempts = 0, last_error = NULL
     WHERE id = $1 AND status = 'failed'
     RETURNING *`,
    [id]
  );
  return rows[0] || null;
}

// ── Read helpers (used by the service's GET endpoints) ─────

async function listOrders(pool, limit = 50) {
  const { rows } = await pool.query('SELECT * FROM orders ORDER BY id DESC LIMIT $1', [limit]);
  return rows;
}

async function listOutbox(pool, status, limit = 50) {
  const { rows } = await pool.query(
    `SELECT id, aggregate_id, event_type, payload, status, attempts, last_error, created_at, sent_at
     FROM outbox
     WHERE ($1::text IS NULL OR status = $1)
     ORDER BY id DESC
     LIMIT $2`,
    [status || null, limit]
  );
  return rows;
}

async function outboxCounts(pool) {
  const { rows } = await pool.query(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
       COUNT(*) FILTER (WHERE status = 'sent')::int    AS sent,
       COUNT(*) FILTER (WHERE status = 'failed')::int  AS failed
     FROM outbox`
  );
  return rows[0];
}

// ── In-memory mock (for the CLI demo) ─────────────────────

/**
 * A tiny mock that mimics the subset of the pg client used by the
 * functions above. The demo.js uses this so the whole flow can be
 * demonstrated in pure Node, no Postgres, no Docker.
 *
 * The mock is intentionally simple — it stores rows in arrays and
 * supports the four operations we actually use.
 */
function makeMockClient() {
  const orders = [];
  const outbox = [];
  let nextOrderId = 1;
  let nextOutboxId = 1n;
  let inTx = false;
  const inTxRows = [];     // rows modified inside the current transaction (for rollback)

  function snapshot() {
    // shallow copy of current state for rollback
    return { orders: orders.slice(), outbox: outbox.slice() };
  }

  return {
    _state: { orders, outbox },

    async query(sql, params) {
      const s = sql.trim();
      // BEGIN / COMMIT / ROLLBACK
      if (/^BEGIN/i.test(s)) { inTx = true; inTxRows.push(snapshot()); return { rows: [] }; }
      if (/^COMMIT/i.test(s)) { inTx = false; inTxRows.length = 0; return { rows: [] }; }
      if (/^ROLLBACK/i.test(s)) {
        if (inTxRows.length) {
          const snap = inTxRows.pop();
          orders.length = 0; orders.push(...snap.orders);
          outbox.length = 0; outbox.push(...snap.outbox);
        }
        inTx = false;
        return { rows: [] };
      }

      // INSERT INTO orders
      if (/INSERT INTO orders/i.test(s)) {
        if (inTx) inTxRows.push(snapshot());
        const row = { id: nextOrderId++, product_id: params[0], quantity: params[1], total: params[2], status: 'pending', created_at: new Date() };
        orders.push(row);
        return { rows: [row] };
      }
      // INSERT INTO outbox
      if (/INSERT INTO outbox/i.test(s)) {
        if (inTx) inTxRows.push(snapshot());
        const row = {
          id: nextOutboxId++,
          aggregate_id: params[0],
          event_type: params[1],
          payload: params[2],
          status: 'pending',
          attempts: 0,
          last_error: null,
          created_at: new Date(),
          sent_at: null,
        };
        outbox.push(row);
        return { rows: [row] };
      }
      // SELECT FOR UPDATE SKIP LOCKED
      if (/SELECT.*FROM outbox.*FOR UPDATE SKIP LOCKED/is.test(s)) {
        const limit = params[0] || 10;
        const rows = outbox.filter(r => r.status === 'pending').sort((a, b) => Number(a.id - b.id)).slice(0, limit);
        return { rows };
      }
      // UPDATE ... SET status = 'sent'
      if (/UPDATE outbox.*SET status = 'sent'/is.test(s)) {
        if (inTx) inTxRows.push(snapshot());
        const id = params[0];
        const r = outbox.find(x => x.id === id);
        if (r) { r.status = 'sent'; r.sent_at = new Date(); r.last_error = null; }
        return { rows: r ? [r] : [] };
      }
      // UPDATE ... SET attempts = attempts + 1
      if (/UPDATE outbox.*SET attempts/is.test(s)) {
        if (inTx) inTxRows.push(snapshot());
        const id = params[0];
        const errMsg = params[1];
        const max = params[2] || 5;
        const r = outbox.find(x => x.id === id);
        if (r) {
          r.attempts += 1;
          r.last_error = errMsg;
          if (r.attempts >= max) r.status = 'failed';
        }
        return { rows: r ? [r] : [] };
      }
      // SELECT * FROM orders
      if (/SELECT \* FROM orders/i.test(s)) {
        return { rows: orders.slice().reverse().slice(0, params[0] || 50) };
      }
      // outboxCounts helper (COUNT FILTER) — must come BEFORE the generic SELECT handler
      if (/COUNT.*FILTER.*FROM outbox/is.test(s)) {
        return {
          rows: [{
            pending: outbox.filter(r => r.status === 'pending').length,
            sent:    outbox.filter(r => r.status === 'sent').length,
            failed:  outbox.filter(r => r.status === 'failed').length,
          }],
        };
      }
      // SELECT from outbox
      if (/SELECT.*FROM outbox/is.test(s)) {
        const status = params[0];
        const limit  = params[1] || 50;
        let r = outbox.slice().reverse();
        if (status) r = r.filter(x => x.status === status);
        return { rows: r.slice(0, limit) };
      }
      throw new Error('mock: unsupported query: ' + s);
    },
  };
}

module.exports = {
  makePool,
  createOrderWithOutbox,
  claimPending,
  markSent,
  markAttemptFailed,
  retryFailed,
  listOrders,
  listOutbox,
  outboxCounts,
  makeMockClient,
};
