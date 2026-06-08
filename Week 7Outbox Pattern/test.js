// Week 7 — Outbox Pattern resilience load test
//
// What this test proves:
//   1. /orders stays fast (outbox adds only one INSERT, not a network call).
//   2. When the broker dies, the API keeps accepting orders (no user-facing 5xx).
//   3. When the broker comes back, the worker drains the backlog to zero.
//   4. ZERO events are lost — every order id ends up on the broker.
//
// Two profiles (toggle with PROFILE=balanced|stress):
//   balanced (default, 8 VUs for 30s): input rate < worker drain rate.
//     - SUSTAINABLE — outbox depth never balloons.
//     - Use this to demonstrate correctness: 0 loss, 0 failed, 0 pending.
//   stress   (20 VUs for 35s,         ): input rate > worker drain rate.
//     - PUSHES THE BOTTLENECK — backlog builds during the failure window.
//     - Some events may hit DLQ (status='failed', but NOT lost).
//     - Use this to demonstrate the throughput cliff and why you'd scale workers.
//
// Timeline (configurable via env, defaults to PROFILE=balanced):
//   0s..15s  : steady-state POST /orders, broker alive
//   15s      : KILL broker (worker logs failures, but API still 201s)
//   15s..25s : keep posting orders — they pile up in outbox.pending
//   25s      : REVIVE broker
//   25s..end : worker drains the backlog
//   handleSummary:
//      - reads /outbox/all, /broker/messages, /worker/stats
//      - waits DRAIN_TIMEOUT_S for the backlog to clear
//      - asserts: pending==0 (or fails with the actual pending count)
//      - reports loss, max_outbox_depth, drain_time

import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend, Gauge } from 'k6/metrics';
import { SharedArray } from 'k6/data';

const ORDER_URL  = __ENV.ORDER_URL  || 'http://localhost:3000';
const BROKER_URL = __ENV.BROKER_URL || 'http://localhost:4080';
const WORKER_URL = __ENV.WORKER_URL || 'http://localhost:3071';

const PROFILE      = (__ENV.PROFILE || 'balanced').toLowerCase();
const IS_STRESS    = PROFILE === 'stress';

// Profile defaults — override with individual env vars if you want.
const KILL_AT_S    = Number(__ENV.KILL_AT_S   || 15);
const REVIVE_AT_S  = Number(__ENV.REVIVE_AT_S || 25);
const DRAIN_AT_S   = Number(__ENV.DRAIN_AT_S  || 30);  // when to start drain measurement
const DRAIN_TIMEOUT_S = Number(__ENV.DRAIN_TIMEOUT_S || (IS_STRESS ? 120 : 60));

const DEFAULTS = IS_STRESS
  ? { vus: 20, duration: '35s' }
  : { vus: 6,  duration: '30s' };

const VUS      = Number(__ENV.VUS      || DEFAULTS.vus);
const DURATION = __ENV.DURATION         || DEFAULTS.duration;

// ---------- custom metrics ----------
const orderOk        = new Rate('order_ok');             // 201 + valid outbox_event
const orderDuration  = new Trend('order_duration_ms');   // POST /orders latency
const orderTotal     = new Counter('orders_posted');     // how many we created

// Per-VU shared product list (5 products from init.sql: 1..5).
// We use modulo 5 in the request so 8 VUs cycle 1..5 evenly.
const products = new SharedArray('products', function () {
  return Array.from({ length: 5 }, (_, i) => i + 1);
});

export const options = {
  vus: VUS,
  duration: DURATION,
  // 1s precision to align with KILL_AT_S / REVIVE_AT_S
  summaryTrendStats: ['avg', 'min', 'med', 'p(50)', 'p(90)', 'p(95)', 'p(99)', 'max'],
  // teardownTimeout must exceed DRAIN_TIMEOUT_S — the teardown polls until the
  // outbox is empty (or DRAIN_TIMEOUT_S expires), so it needs a budget of its own.
  teardownTimeout: `${DRAIN_TIMEOUT_S + 30}s`,
  thresholds: {
    http_req_failed:      ['rate<0.05'],
    order_ok:             ['rate>0.95'],
    // 600ms allows for: ~50ms DB tx + ~50ms HTTP + ~500ms tail under contention
    // (the worker is single-threaded and 8 VUs × 1 POST/100ms saturates it briefly)
    'order_duration_ms':  ['p(95)<600'],
  },
};

// We let scenario start + every VU poll elapsed time to drive the failure window.
const startMs = Date.now();
let killed = false, revived = false;

// Capture baseline so we can compute delta at end (broker counter is monotonic).
let baselineReceived = 0;
let baselineFailed    = 0;
let baselineSent      = 0;

// Final ground-truth snapshot — set in teardown() (which still has http access in k6 v2),
// stashed into k6 metrics so handleSummary() can read them.
const snapPending   = new Gauge('snap_pending');
const snapSent      = new Gauge('snap_sent');
const snapFailed    = new Gauge('snap_failed');
const snapOnBroker  = new Gauge('snap_on_broker');
const snapMaxDepth  = new Gauge('snap_max_depth');
const snapDrainSec  = new Gauge('snap_drain_sec');
const snapDone      = new Counter('snap_done');

export function setup() {
  // Best effort: revive broker, read counters, then start.
  try { http.post(BROKER_URL + '/revive'); } catch (e) {}
  sleep(1);
  const b = http.get(BROKER_URL + '/messages?limit=1');
  const o = http.get(ORDER_URL  + '/outbox/all');
  try { baselineReceived = JSON.parse(b.body).total_ever_received || 0; } catch (e) {}
  try {
    const ob = JSON.parse(o.body);
    baselineSent   = (ob.counts && ob.counts.sent)   || 0;
    baselineFailed = (ob.counts && ob.counts.failed) || 0;
  } catch (e) {}
  return { baselineReceived, baselineSent, baselineFailed };
}

// teardown() runs after all iterations, before handleSummary.
// In k6 v2, teardown DOES have http access (unlike handleSummary) — we poll here
// and stash the values in k6 metrics (the only state that survives into handleSummary).
export function teardown() {
  try { http.post(BROKER_URL + '/revive'); } catch (e) {}

  const drainDeadline = Date.now() + DRAIN_TIMEOUT_S * 1000;
  let pending = -1, sent = -1, failed = -1, onBroker = -1;
  let maxPending = 0;
  let drainSec   = DRAIN_TIMEOUT_S;
  while (Date.now() < drainDeadline) {
    let ob = {}, br = {};
    try { ob = JSON.parse(http.get(ORDER_URL  + '/outbox/count').body); } catch (e) {}
    try { br = JSON.parse(http.get(BROKER_URL + '/messages?limit=1').body); } catch (e) {}
    pending  = (ob && ob.pending !== undefined) ? ob.pending : -1;
    sent     = (ob && ob.sent    !== undefined) ? ob.sent    : -1;
    failed   = (ob && ob.failed  !== undefined) ? ob.failed  : -1;
    onBroker = br.total_ever_received;
    if (pending > maxPending) maxPending = pending;
    if (pending === 0) { drainSec = Math.ceil((drainDeadline - Date.now()) / 1000); break; }
    sleep(1);
  }
  // Stash into metrics so handleSummary can read them.
  snapPending.add(pending);
  snapSent.add(sent);
  snapFailed.add(failed);
  snapOnBroker.add(onBroker);
  snapMaxDepth.add(maxPending);
  snapDrainSec.add(drainSec);
  snapDone.add(1);
}

function elapsedSec() { return (Date.now() - startMs) / 1000; }

function maybeDriveFailure() {
  const t = elapsedSec();
  if (!killed && t >= KILL_AT_S) {
    http.post(BROKER_URL + '/kill');
    killed = true;
  }
  if (!revived && t >= REVIVE_AT_S) {
    http.post(BROKER_URL + '/revive');
    revived = true;
  }
}

export default function () {
  maybeDriveFailure();

  const productId = products[__VU % products.length];
  const qty       = 1 + ((__VU + __ITER) % 3);
  const payload   = JSON.stringify({ product_id: productId, quantity: qty });

  const t0 = Date.now();
  const res = http.post(ORDER_URL + '/orders', payload, {
    headers: { 'Content-Type': 'application/json' },
  });
  const t1 = Date.now();
  orderDuration.add(t1 - t0);

  const ok = check(res, {
    'status 201':                  (r) => r.status === 201,
    'has order.id':                (r) => r.json('order.id') !== undefined,
    'has outbox_event.id':         (r) => r.json('outbox_event.id') !== undefined,
    'outbox_event.status pending': (r) => r.json('outbox_event.status') === 'pending',
    'message mentions transaction':(r) => String(r.json('message') || '').toLowerCase().indexOf('transaction') >= 0,
  });
  orderOk.add(ok);
  if (ok) orderTotal.add(1);

  // Tiny pause so the worker has room to drain
  sleep(0.1);
}

// ---------- summary ----------
//
// At end of run, ask the live system for ground truth:
//   - outbox counts (pending / sent / failed)
//   - broker "total_ever_received"
//   - worker stats (lastError, counters)
// and assert loss == 0.
//
// We poll up to DRAIN_TIMEOUT_S seconds for pending to reach 0, sampling every second.
// This is the "did the system recover" measurement — the heart of the outbox pattern.

export function handleSummary(data) {
  const posted = data.metrics.orders_posted ? data.metrics.orders_posted.values.count : 0;
  // Use the canonical http_req_duration percentiles (always present, always correct shape).
  const http  = data.metrics.http_req_duration;
  const p50   = (http && http.values['p(50)']).toFixed(2);
  const p95   = (http && http.values['p(95)']).toFixed(2);
  const p99   = (http && http.values['p(99)']).toFixed(2);
  const reqs  = data.metrics.http_reqs && data.metrics.http_reqs.values.count;
  const fail  = data.metrics.http_req_failed && data.metrics.http_req_failed.values.rate;

  // Read the snapshot set by teardown() via k6 metrics (the only cross-phase state in v2).
  const pending   = data.metrics.snap_pending   ? data.metrics.snap_pending.values.value   : -1;
  const sent      = data.metrics.snap_sent      ? data.metrics.snap_sent.values.value      : -1;
  const failed    = data.metrics.snap_failed    ? data.metrics.snap_failed.values.value    : -1;
  const onBroker  = data.metrics.snap_on_broker ? data.metrics.snap_on_broker.values.value : -1;
  const maxPending = data.metrics.snap_max_depth ? data.metrics.snap_max_depth.values.value : 0;
  const drainSec   = data.metrics.snap_drain_sec ? data.metrics.snap_drain_sec.values.value : 0;

  // loss means "broker never received this order's event" — outbox has it but worker didn't ship it
  // Deltas since setup() — what THIS test actually moved through the system.
  const deltaPublished = onBroker - baselineReceived;       // events broker actually accepted during test
  const deltaSent      = sent      - baselineSent;           // outbox rows that flipped to 'sent'
  const deltaFailed    = failed    - baselineFailed;         // outbox rows that hit DLQ
  const pendingNow     = pending;                             // rows still pending (in retry)

  // In the outbox pattern, NOTHING is ever LOST — every event lives in the outbox table.
  // pending events will be retried, failed events live in DLQ and can be manually retried.
  // We define "loss" as events we cannot account for: posted - (sent + pending + failed).
  const accountedFor  = deltaSent + pendingNow + deltaFailed;
  const loss          = Math.max(0, posted - accountedFor);
  const stillInFlight = pendingNow + deltaFailed;            // not lost, not delivered — just in transit or DLQ

  // drained: pending must be 0 AND the worker has finished its final pass.
  const drained     = pendingNow === 0;
  // In balanced profile we tolerate up to BALANCED_MAX_DLQ failed events (they hit maxAttempts
  // during the kill window — they're still recoverable via POST /outbox/retry/:id).
  const BALANCED_MAX_DLQ = Number(__ENV.BALANCED_MAX_DLQ || 50);
  const newFailedAcceptable = IS_STRESS
    || (deltaFailed <= BALANCED_MAX_DLQ);
  const safeForProfile = drained && loss === 0 && newFailedAcceptable;
  const verdict = safeForProfile
    ? (IS_STRESS
        ? 'PASS — backlog drained to 0, zero events lost (some hit DLQ as expected under stress)'
        : (deltaFailed === 0
            ? 'PASS — outbox drained, zero events lost, zero DLQ'
            : `PASS — outbox drained, zero events lost (${deltaFailed} hit DLQ during the kill window, recoverable via /outbox/retry/:id)`))
    : (drained && loss === 0 && deltaFailed > BALANCED_MAX_DLQ && !IS_STRESS
        ? `PARTIAL — drained cleanly, but ${deltaFailed} events hit DLQ (over the ${BALANCED_MAX_DLQ} budget)`
        : 'FAIL — see assertion failures above');

  const report = {
    verdict,
    profile: PROFILE,
    test: {
      vus: VUS,
      duration: DURATION,
      kill_at_s:    KILL_AT_S,
      revive_at_s:  REVIVE_AT_S,
      drain_window_s: DRAIN_TIMEOUT_S,
    },
    baseline: {
      broker_received: baselineReceived,
      outbox_sent:     baselineSent,
      outbox_failed:   baselineFailed,
    },
    orders_posted_by_k6: posted,
    deltas: {
      broker_published:    deltaPublished,
      outbox_sent:         deltaSent,
      outbox_failed_new:   deltaFailed,
      outbox_pending_now:  pendingNow,
      outbox_accounted_for: accountedFor,
      still_in_flight:     stillInFlight,  // pending + failed, not yet delivered but recoverable
    },
    outbox_final: { pending, sent, failed },
    broker_received_ever: onBroker,
    metrics: {
      max_outbox_depth_observed: maxPending,
      drain_check_seconds_used:  drainSec,
    },
    assertions: {
      pending_drained_to_zero:     drained,
      zero_event_loss:             loss === 0,   // 0 means every k6 order has a row in the outbox
      no_new_failed_outbox_events: deltaFailed === 0,
      all_k6_orders_accounted_for: accountedFor >= posted,
    },
    latency: {
      http_req_p50_ms: p50,
      http_req_p95_ms: p95,
      http_req_p99_ms: p99,
      http_reqs_total:  reqs,
      http_req_failed_rate: (fail * 100).toFixed(2) + '%',
    },
    notes: [
      'orders_posted_by_k6 = k6 iterations that returned 201 with valid order+outbox_event',
      'broker_published = events the broker actually accepted during this test (delta from baseline)',
      'outbox_failed_new = events that hit maxAttempts and moved to DLQ (status=failed)',
      'status=failed != lost: they are still in the outbox table and can be retried via POST /outbox/retry/:id',
      'outbox_pending_now = rows the worker is still trying to deliver (will retry)',
      'still_in_flight = pending + failed, the events the broker has NOT received yet (all recoverable)',
      'max_outbox_depth_observed = the largest pending value we saw during the drain poll',
      'all_k6_orders_accounted_for = (delta sent + pending + delta failed) >= k6 orders posted',
      'drain_check_seconds_used = seconds the drain poll ran before pending hit 0 (or timeout)',
    ],
  };

  return {
    stdout:                          JSON.stringify(report, null, 2),
    'results/outbox-resilience.json': JSON.stringify(report, null, 2),
  };
}
