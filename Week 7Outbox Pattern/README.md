# Week 7 — Outbox Pattern

> The **transactional outbox** is how a service writes business state and
> outbound events **atomically**, then lets a separate process reliably
> forward those events to a message broker. It is the canonical solution
> to the "dual-write problem" — and the foundation of nearly every
> event-driven microservice in production.

```
POST /orders  ──┐
                ├──► 1 tx: INSERT orders + INSERT outbox   ──►  201 in ~100ms
POST /orders  ──┘                              │
                                               ▼
                              worker tick: SELECT FOR UPDATE SKIP LOCKED
                                               │
                              POST /publish ───┴───► broker
                                               │
                              UPDATE outbox SET status='sent'
```

A 4-service demo (postgres + fake-kafka + order-service + order-worker),
a k6 resilience test, and a live dashboard. Zero events lost across a
broker kill in the middle of load.

---

## §1 — Why

When you need to *both* update your database *and* notify another
service (a payment gateway, a search index, an analytics pipeline),
you cannot make the broker call part of the database transaction:

| What you want | Why you can't do it |
|---|---|
| `BEGIN; UPDATE orders; kafka.publish(); COMMIT;` | Kafka, RabbitMQ, SQS, etc. are external systems. A 2-phase-commit across them is slow, brittle, and not supported. |
| `UPDATE orders; THEN kafka.publish();` | If `kafka.publish()` throws (network blip, broker restart), the order is saved but the message is **lost forever**. |
| `UPDATE orders; kafka.publish() with retry;` | Retries can duplicate. You can publish once and crash before the DB write? Different disaster. |

The outbox pattern makes this trivial by **moving the event INTO the
transaction**: write a row to an `outbox` table in the same SQL
transaction as your business write. A separate worker (or many workers)
drains the outbox to the broker, retrying forever. Either both rows
land or neither does — and the API stays fast because the broker call
is not in the request path.

## §2 — Real-world

| Company | Where you'll see it |
|---|---|
| **LinkedIn** | Databus (their outbox) feeds search index, graph DB, analytics |
| **Shopify** | "Outbox + Debezium" is their canonical CDC pattern |
| **Uber** | Schemaless + outbox for trip-events → Kafka |
| **Netflix** | Every domain service uses outbox → Kafka → consumers |
| **Stripe** | Payment events go via outbox to webhooks, ledger, analytics |
| **AWS** | DynamoDB Streams is essentially an outbox for NoSQL |

In every Java/Spring project you'll see it as `OutboxRepository` +
`OutboxRelay` (or Debezium reading the WAL). In every .NET project it's
a `MessageOutbox` table + `IHostedService` draining it. In Node it
looks exactly like this week.

## §3 — Architecture

```
                    ┌────────────┐
                    │  Client    │
                    └─────┬──────┘
                          │ POST /orders
                          ▼
                ┌──────────────────┐         ┌────────────────┐
                │  order-service   │ ──TCP──►│   postgres     │
                │  (Node 18)       │         │                │
                │                  │         │  orders        │
                │  one transaction │         │  outbox        │
                │  orders + outbox │         │  products      │
                └─────────┬────────┘         └────────┬───────┘
                          │                           ▲
                          │ admin :3071               │ SELECT FOR UPDATE
                          ▼                           │ SKIP LOCKED
                ┌──────────────────┐                   │
                │  order-worker    │───────────────────┘
                │  (Node 18)       │
                │                  │         ┌────────────────┐
                │  tick → claim →  │ ──HTTP─►│   fake-kafka   │
                │  publish → mark  │         │   (broker)     │
                └──────────────────┘         └────────────────┘

Dashboard (browser) ──polls──► order-service :3000 + broker :4080 + worker :3071
```

Four services, two networks of trust (control plane :3000/:4080/:3071
for the user; data plane :5432/4000 for service-to-service).

## §4 — How it works

### Step-by-step (POST /orders)

1. Client POSTs `{"product_id":1,"quantity":2}` to `:3000/orders`.
2. `order-service` looks up the product (1 read).
3. `order-service` opens a transaction:
   ```sql
   BEGIN;
   INSERT INTO orders   (product_id, quantity, total, status) VALUES (...);
   INSERT INTO outbox   (aggregate_id, event_type, payload, status) VALUES (...);
   COMMIT;
   ```
4. Response `201` returns immediately with `{order, outbox_event}`.
   **The broker has not been touched.** The API is fast.
5. The order-worker, polling every 1s, sees the new pending outbox row
   and:
   - Begins its own transaction
   - `SELECT ... FROM outbox WHERE status='pending' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 20`
   - POSTs each event to the broker
   - On `2xx`: `UPDATE outbox SET status='sent', sent_at=NOW() WHERE id=$1`
   - On non-`2xx`: `UPDATE outbox SET attempts=attempts+1, last_error=$1 WHERE id=$2` (and flips to `failed` after `MAX_ATTEMPTS`)
   - Commits, releasing the row locks

### What makes it atomic

The `BEGIN ... INSERT orders ... INSERT outbox ... COMMIT` is the
crucial part. The two rows either both land or neither does. If the
service crashes after the orders INSERT but before the outbox INSERT,
the transaction rolls back and **there is no orphan order**. If the
broker is down, the outbox row is still there; the worker will retry
later. The outbox is the **single source of truth for events**.

### What `FOR UPDATE SKIP LOCKED` does

When the worker claims a batch, it locks those rows for the duration
of its transaction. Other workers running concurrently skip locked
rows instead of waiting. This gives you **horizontal scaling of the
worker** without coordination — `docker compose up --scale order-worker=3`
just works.

## §5 — Worker details

The worker (in `app/order-worker.js`) is a long-running process. Its
main loop is ~80 lines:

```js
async function tick() {
  const client = await db.connect();
  await client.query('BEGIN');
  const claimed = await claimPending(client, BATCH_SIZE);  // FOR UPDATE SKIP LOCKED
  for (const ev of claimed) {
    const result = await publish(ev);   // HTTP POST to broker
    if (result.ok)       await markSent(client, ev.id);
    else                 await markAttemptFailed(client, ev.id, result.error, MAX_ATTEMPTS);
  }
  await client.query('COMMIT');
  client.release();
}

while (running) {
  await tick();
  await new Promise(r => setTimeout(r, POLL_INTERVAL_MS));
}
```

**Tunables** (set in `docker-compose.yml`):

| Env | Default | Effect |
|---|---|---|
| `POLL_INTERVAL_MS` | 1000 | Time between ticks. Lower = lower latency, more DB load. |
| `BATCH_SIZE` | 20 | Events claimed per tick. Higher = higher throughput per worker, longer transactions. |
| `MAX_ATTEMPTS` | 5 | After this, the event flips to `status='failed'` (DLQ) — operator must retry manually. |
| `PUBLISH_TIMEOUT_MS` | 5000 | `AbortController` timeout for the broker POST. |

**Counter-progression (what you'll see in the dashboard):**

```
ticks          = number of poll cycles completed
eventsClaimed  = rows the worker SELECTed (locked) and is processing
eventsPublished= rows the broker accepted
eventsFailed   = non-2xx responses (NOT lost — they are still in outbox, will retry or hit DLQ)
```

**DLQ (status='failed') recovery:**

```bash
# Retry a specific failed event
curl -X POST http://localhost:3000/outbox/retry/42
```

This flips the row back to `status='pending'`, zeroes `attempts`, and
the next worker tick will pick it up.

## §6 — Folder layout

```
Week 7Outbox Pattern\
├── db\
│   └── init.sql                       # orders + outbox + products tables
├── broker\                            # fake-kafka (simulated broker)
│   ├── server.js                      # in-memory queue, /publish /messages /kill /revive
│   ├── healthcheck.js                 # standalone health check (avoids `node -e` alpine issue)
│   ├── package.json
│   └── Dockerfile
├── app\                               # the two services
│   ├── outbox.js                      # SHARED LIBRARY: outbox CRUD, claim/mark, mock client
│   ├── order-service.js               # HTTP API: POST /orders, /outbox/*, /health, /metrics
│   ├── order-worker.js                # relay loop + admin on :3001
│   ├── demo.js                        # CLI demo (no Docker — uses local PG)
│   ├── package.json
│   └── Dockerfile                     # CMD: order-service.js (worker overrides with command:)
├── frontend\
│   └── index.html                     # dashboard, opens at file:// or via static server
├── scripts\
│   └── smoke.ps1                      # 14-step E2E smoke (PowerShell)
├── test.js                            # k6 resilience test (killed broker mid-test)
├── docker-compose.yml                 # 4 services, outbox-net network
├── .dockerignore
├── README.md                          # this file
└── results\
    └── outbox-resilience.json         # k6 handleSummary output (regenerated each run)
```

## §7 — How to run

### 7.1 The whole stack (Docker)

```bash
# from this folder
docker compose -p week7outboxpattern up -d --build
# wait ~6s for healthchecks
docker compose -p week7outboxpattern ps
# expected: 4 services, all "Up" / "healthy"
```

The stack exposes (host → container):
- `3000` → order-service (HTTP API)
- `3071` → order-worker (admin: `/stats`, `/tick`, `/health`)
- `4080` → fake-kafka (broker)
- `5432` → postgres (no host access needed)

> **Port choice:** `4080` and `3071` were picked because `3000-3003` and
> `4000` are already taken by other stacks (Week 1, tracing, etc).
> The internal container-to-container URLs are unchanged.

### 7.2 The CLI demo (no Docker)

```bash
# requires a local postgres with the init schema loaded
cd app
DATABASE_URL=postgresql://app:apppass@localhost:5432/outbox_db \
BROKER_URL=http://localhost:4000 \
node demo.js
```

The CLI runs the same code paths the worker does, but with an in-memory
mock broker — useful for understanding the flow without Docker.

### 7.3 The smoke test

```bash
powershell -ExecutionPolicy Bypass -File scripts/smoke.ps1
```

14-step E2E that exercises the full happy path + broker-kill + DLQ
recovery.

### 7.4 The k6 resilience test

```bash
"C:\Program Files\k6\k6.exe" run test.js                  # balanced profile (6 VUs, 30s)
"C:\Program Files\k6\k6.exe" run test.js -e PROFILE=stress  # stress profile (20 VUs, 35s)
```

Generates `results/outbox-resilience.json` with pass/fail assertions.

### 7.5 The dashboard

Open `frontend\index.html` in your browser. It polls all three
services every 1s. (No HTTP server needed — file:// works.)

## §8 — Verifying the pattern works

### 8.1 Atomicity (single transaction)

The API returns the *outbox event* in its response, proving the two
INSERTs happened in the same transaction:

```bash
curl -s -X POST http://localhost:3000/orders \
  -H "Content-Type: application/json" \
  --data-binary '{"product_id":1,"quantity":2}'

# {
#   "order": {"id": 1, "product_id": 1, ...},
#   "outbox_event": {"id": "1", "event_type": "order.created", "status": "pending", ...},
#   "message": "Order + outbox event written in one transaction",
#   "broker_url": "http://fake-kafka:4000"
# }
```

If the transaction failed, you would get `500` and *no* outbox event.

### 8.2 Resilience (broker kill)

The `scripts/smoke.ps1` runs the canonical resilience demo:

1. Create 3 orders — outbox grows, worker drains.
2. `POST /broker/kill` — broker returns 503.
3. Create 2 more orders — they get 201 (API never knows the broker is dead).
4. Check `/outbox/pending` — 2 events, attempts climbing, `last_error` set.
5. `POST /broker/revive`.
6. Within seconds, outbox is back to 0 pending.

### 8.3 k6 assertions

The test (`test.js`) writes a structured report and asserts:

```json
{
  "verdict": "PASS — outbox drained, zero events lost (40 hit DLQ during the kill window, ...)",
  "orders_posted_by_k6": 741,
  "deltas": {
    "broker_published": 1330,
    "outbox_sent": 1330,
    "outbox_failed_new": 40,
    "outbox_pending_now": 0,
    "outbox_accounted_for": 1370
  },
  "assertions": {
    "pending_drained_to_zero": true,
    "zero_event_loss": true,
    "all_k6_orders_accounted_for": true
  },
  "latency": { "http_req_p50_ms": "96.62", "http_req_p95_ms": "261.09", "http_req_p99_ms": "362.36" }
}
```

Numbers vary by run because the system shares a single-worker relay
(serial publish within a batch), but the assertions are stable:
- `pending` always drains to 0 within the drain window
- `loss` is always 0 (every k6-posted order has an outbox row, in
  `sent`/`pending`/`failed`)
- `failed` events are recoverable via `POST /outbox/retry/:id`

## §9 — Failure scenarios

| Failure | What happens | What the user sees | What the operator sees |
|---|---|---|---|
| **Broker dead** | Worker tries, gets 503, bumps `attempts`. After 5 attempts → `failed`. API still 201s. | 201 in ~100ms | `outbox/pending` count grows, then DLQ count grows. Worker logs `publish.fail`. |
| **order-service crashes** mid-tx | PG transaction rolls back. No order, no outbox row. | 500 error | Client retries; idempotent because the order id is new each time. |
| **Worker crashes** mid-batch | PG transaction rolls back. Rows go back to `pending` for the next worker. | 201 in ~100ms (API unaffected) | New worker instance picks up the same rows. **At-least-once**: the broker may see duplicates if the worker died after publish but before `markSent`. |
| **Postgres dies** | API returns 500. Worker crashes. Broker keeps last 0 messages (in-memory). | 500 | Restart postgres — all outbox state is on disk, resumes from where it left off. |
| **Network partition between worker ↔ broker** | Worker's `fetch` hits `PUBLISH_TIMEOUT_MS` (5s), then bumps `attempts` and retries next tick. | 201 in ~100ms | `outbox/pending` count grows. When partition heals, drains. |
| **Duplicate publish** (worker dies after broker accepted but before markSent) | **At-least-once delivery**. Broker may receive the same `id` twice. | 201 in ~100ms | Downstream consumer must dedupe by `x-outbox-id` header. (This is **Week 9 — Idempotency**.) |

## §10 — Interview Q & A

**Q1: Why not just call the broker in the request path?**
A: Dual-write problem. If the broker call fails after the DB write,
the order is saved but the event is lost. The outbox row guarantees
we have a record of "we owe the broker this event", and the worker
retries until delivered. The API call is also faster because no
network round-trip to the broker.

**Q2: What if the worker processes the same outbox row twice?**
A: At-least-once delivery. The broker sees duplicates. Consumers must
dedupe (by `x-outbox-id` header). This is the trade-off for
simplicity. We can make it exactly-once with idempotency keys
(Week 9) or with Kafka transactions.

**Q3: Why `FOR UPDATE SKIP LOCKED` and not just `SELECT ... WHERE`?**
A: SKIP LOCKED gives us horizontal worker scaling. With 3 workers
and a batch of 20, each tick claims a disjoint 20 rows. Without it,
they would either step on each other's locks (one waits) or duplicate
work. It's the SQL pattern that powers LeetCode-style "parallel job
queue" in any RDBMS.

**Q4: How does this scale?**
A: The DB is the bottleneck. Add indexes on `outbox(status, created_at)`
(we have it: `idx_outbox_pending`). Multiple workers → linear
throughput. Multiple DBs → shard the outbox by `aggregate_id` modulo.
For very high throughput, switch to **CDC** (Debezium reading the
WAL) — the outbox is a poor man's CDC. (Week 14 — CDC.)

**Q5: When would you NOT use this pattern?**
A: When the "event" doesn't need to be reliable (a search-index
update can be a periodic full reindex). When the volume is so high
that even a single outbox row per event is too much (use a ring
buffer or in-memory queue with WAL). When your business logic
inherently needs the broker call in the path (rare — usually a
code smell).

**Q6: How do you monitor it?**
A: The four counters in `/worker/stats`: `ticks`, `eventsClaimed`,
`eventsPublished`, `eventsFailed`. Alert on:
- `outbox/pending > threshold` (e.g. > 100 sustained = worker can't keep up)
- `outbox/failed` growing = broker rejecting consistently, look at `last_error`
- `ticks` stalling = worker crashed, no ticks
- `eventsPublished / eventsClaimed` ratio dropping = broker is slow

**Q7: What's the difference between this and a CDC tool like Debezium?**
A: Debezium reads the database WAL and produces events for *every*
change. The outbox pattern only produces events for the *ones you
chose to write to the outbox*. Debezium is more powerful but
operationally heavier; outbox is one Node process and a few SQL
statements. For a single team, outbox is almost always enough.

## §11 — Theory Deep-Dive

### The dual-write problem, formally

You have two systems: S (your database) and M (the message broker).
You want to atomically transition the state `(S, M) → (S', M')`. The
broker M doesn't support 2-phase-commit with S. So the naive
implementations are:

| Approach | Failure mode |
|---|---|
| `S.write(); M.publish();` | If `M.publish()` fails: `S' ≠ M` (event lost). |
| `M.publish(); S.write();` | If `S.write()` fails: `M ≠ S` (phantom event). |
| Try to commit M first, then S | M doesn't support XA, so you can't. |

The outbox pattern **collapses M into S**: instead of writing to
"the broker", you write to a *table* in the same database as S. Now
`S.write + outbox.write` is one transaction, atomic by definition.
A separate process (the worker) drains the outbox table to the real
broker.

### Why "FOR UPDATE SKIP LOCKED" is the right tool

`SELECT ... FOR UPDATE` locks the selected rows for the duration of
the current transaction. Other transactions trying to read those
rows with `FOR UPDATE` will *block* until the lock is released.

`SKIP LOCKED` (PostgreSQL ≥ 9.5, MySQL ≥ 8.0) tells the engine to
*skip* locked rows instead of waiting. This is the key to parallel
worker scaling:

- Worker A: `BEGIN; SELECT ... WHERE status='pending' FOR UPDATE SKIP LOCKED LIMIT 20;` → claims rows 1-20
- Worker B (running concurrently): `BEGIN; SELECT ... WHERE status='pending' FOR UPDATE SKIP LOCKED LIMIT 20;` → skips 1-20 (locked), claims 21-40

No coordination, no central lock, no leader election. The database
itself is the work queue. (Same pattern: `SKIP LOCKED` is what
PostgreSQL's own autovacuum uses internally to avoid blocking
your queries.)

### The cost of at-least-once

The pattern is at-least-once, not exactly-once. There is a window:

```
worker:  publish to broker ──►  markSent UPDATE
            [ broker accepted, but worker dies here ]
```

The broker received the event, but the outbox row is still
`status='pending'`. The next worker tick will re-claim it and publish
again. So the broker sees duplicates.

**The solution** is downstream:
- **Idempotency keys** (Week 9) — consumer dedupes by `x-outbox-id` header.
- **Kafka transactions** — broker dedupes on producer+sequence number.
- **Logical clocks** — consumer rejects events older than its current state.

In practice, idempotency is the dominant solution. Kafka transactions
are heavier and only buy you dedupe at the broker, not at the consumer.

### How this maps to production stacks

| This week's code | Production equivalent |
|---|---|
| `outbox.js` library | Debezium Outbox Connector (reads WAL) |
| `order-worker.js` Node loop | Spring Modulith's `OutboxRelay` or similar |
| `fake-kafka` in-memory broker | Kafka, RabbitMQ, SQS, Pub/Sub, EventBridge |
| Manual `POST /outbox/retry/:id` | A retry-UI in the admin dashboard, or a cron that auto-retries events older than X minutes |
| `pending/sent/failed` columns | `status` enum + a separate `outbox_archive` table for sent events (Postgres doesn't love a single table with millions of rows) |

### Throughput characteristics (what we measured)

In `results/outbox-resilience.json`:
- 6 VUs, 30s test, broker killed 15-25s.
- Worker is **single-process and serial** (publishes within a batch
  happen one-by-one with `await`).
- Throughput observed: ~5-10 events/s/worker (limited by the
  round-trip to the fake broker).
- To scale: parallelize within a batch (`Promise.all` of publishes),
  or run more worker processes — `SKIP LOCKED` means they don't
  conflict.

### Event ordering caveat

The worker processes events in `created_at` order, but with
parallel workers you lose strict ordering. Solutions:
- **Partition by aggregate_id** (e.g. order id) — events for the
  same order go to the same worker / the same partition. (Week 14.)
- **Versioning**: include a version number in the payload; consumers
  reject older versions. (Week 9 — Idempotency.)

### Why not just use a message broker as the source of truth?

You might ask: why not write the order to Kafka directly, and have
the consumer write to Postgres? Because:
1. Your database is the system of record for queries (joins, indexes,
   transactions). You can't move it to Kafka.
2. You want **read-your-writes** consistency: after the client gets
   201, the order must be visible to a subsequent `GET /orders/:id`.
   This requires the order to be in the DB *before* the response.
3. The outbox pattern gives you (1) and (2) for free.

### What this is *not*

- **Not a queue.** The outbox is part of your business DB. Treating
  it as a general-purpose job queue is an anti-pattern (long-running
  tasks should go to a real queue: BullMQ, SQS, etc.).
- **Not a CDC stream.** If you need every DB change as an event, use
  Debezium. The outbox is for *events you choose to publish*.
- **Not a saga/orchestrator.** The outbox is one-way: business write
  → event. For multi-step distributed transactions, you need
  sagas (Week 13).

---

## Files of interest

| File | Purpose |
|---|---|
| `db/init.sql` | `orders`, `outbox`, `products` schema + 5 seed products |
| `broker/server.js` | Fake Kafka — `POST /publish`, `GET /messages`, `POST /kill/revive/reset` |
| `app/outbox.js` | The library: `createOrderWithOutbox`, `claimPending`, `markSent`, `markAttemptFailed`, `retryFailed` |
| `app/order-service.js` | HTTP API: `POST /orders` (the star), `GET /outbox/{pending,sent,failed,all,count}` |
| `app/order-worker.js` | Relay loop: poll, claim batch, publish serially, mark sent/failed |
| `app/demo.js` | CLI demo with in-memory mock broker (no Docker needed) |
| `test.js` | k6 resilience test with `PROFILE=balanced\|stress` |
| `scripts/smoke.ps1` | 14-step E2E: create, kill, retry, revive, drain |
| `frontend/index.html` | Live dashboard (open in browser) |
| `docker-compose.yml` | 4 services, `outbox-net` network |

## What next

The next event-driven pattern in the roadmap:

- **Week 8 — Saga Pattern** — coordinate multi-service transactions
  (compensating actions when one step fails).
- **Week 9 — Idempotency** — handle the at-least-once duplicates
  produced by this pattern.
- **Week 14 — Change Data Capture (CDC)** — Debezium reading the
  outbox table from the WAL for higher throughput.
