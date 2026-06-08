// app/demo.js — CLI demo of the outbox pattern, no Docker required.
//
// Runs the same outbox.js library against an in-memory mock (makeMockClient).
// Simulates the full flow:
//   1. Create orders (each tx writes orders + outbox atomically)
//   2. Worker relays to a "fake broker" (in-memory array)
//   3. Mid-flight, kill the broker and watch the worker fail + retry
//   4. Revive broker and watch the backlog drain
//   5. Verify: zero events lost, all orders accounted for

'use strict';

const {
  makeMockClient,
  createOrderWithOutbox,
  claimPending,
  markSent,
  markAttemptFailed,
  outboxCounts,
  listOrders,
  listOutbox,
} = require('./outbox');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Fake broker: in-memory queue, killable.
const broker = { killed: false, messages: [] };

async function publish(ev) {
  if (broker.killed) return { ok: false, status: 503, error: 'broker_unavailable' };
  broker.messages.push({ at: new Date().toISOString(), outboxId: ev.id, value: ev.payload });
  return { ok: true, status: 200, brokerId: broker.messages.length };
}

async function runWorkerOnce(client, maxAttempts = 3) {
  const claimed = await claimPending(client, 100);
  let published = 0, failed = 0;
  for (const ev of claimed) {
    const r = await publish(ev);
    if (r.ok) {
      await markSent(client, ev.id);
      published++;
    } else {
      await markAttemptFailed(client, ev.id, r.error, maxAttempts);
      failed++;
    }
  }
  return { claimed: claimed.length, published, failed };
}

function printState(client, label) {
  return (async () => {
    const counts = await outboxCounts(client);
    const orders = await listOrders(client, 100);
    console.log(`  [${label}] orders=${orders.length}  outbox: pending=${counts.pending} sent=${counts.sent} failed=${counts.failed}  broker.msgs=${broker.messages.length}  broker.killed=${broker.killed}`);
  })();
}

(async () => {
  console.log('\n══════════════════════════════════════════════════════');
  console.log('   Outbox Pattern — CLI Demo (no Docker, no Postgres)');
  console.log('══════════════════════════════════════════════════════\n');

  const client = makeMockClient();

  // ── Phase 1: write 5 orders (each = order + outbox event in one tx) ──
  console.log('Phase 1: Create 5 orders (each writes order + outbox in one tx)');
  for (let i = 0; i < 5; i++) {
    const productId = (i % 3) + 1;
    const qty = (i % 2) + 1;
    const total = (29.99 * qty).toFixed(2);
    const r = await createOrderWithOutbox(client, { product_id: productId, quantity: qty, total });
    console.log(`  order#${r.order.id}  outbox_id=${r.outbox.id}  event=${r.outbox.event_type}  status=pending`);
  }
  await printState(client, 'after 5 writes');
  console.log('');

  // ── Phase 2: worker runs once with broker alive — everything publishes ──
  console.log('Phase 2: Worker tick (broker alive) — all 5 events publish');
  let tick = await runWorkerOnce(client);
  console.log(`  tick: claimed=${tick.claimed} published=${tick.published} failed=${tick.failed}`);
  await printState(client, 'after 1st tick');
  console.log('');

  // ── Phase 3: write 3 more, then KILL the broker mid-flight ──
  console.log('Phase 3: Create 3 more orders, then kill the broker');
  for (let i = 0; i < 3; i++) {
    const r = await createOrderWithOutbox(client, { product_id: 1, quantity: 1, total: '29.99' });
    console.log(`  order#${r.order.id}  outbox_id=${r.outbox.id}`);
  }
  broker.killed = true;
  console.log('  >>> broker.killed = true  (will return 503)');
  tick = await runWorkerOnce(client, /*maxAttempts*/ 2);   // low max so we see DLQ
  console.log(`  tick: claimed=${tick.claimed} published=${tick.published} failed=${tick.failed} (no rows sent)`);
  await printState(client, 'after broker killed');
  console.log('');

  // ── Phase 4: try again while broker is down — rows keep failing, some go to DLQ ──
  console.log('Phase 4: Worker keeps ticking while broker is down — attempts grow, some hit DLQ');
  for (let attempt = 1; attempt <= 3; attempt++) {
    tick = await runWorkerOnce(client, 2);
    console.log(`  attempt #${attempt}: claimed=${tick.claimed} published=${tick.published} failed=${tick.failed}`);
  }
  await printState(client, 'after 3 failed ticks');
  console.log('');

  // ── Phase 5: revive broker, worker drains the remaining pending ──
  console.log('Phase 5: Revive broker — worker drains the remaining pending events');
  broker.killed = false;
  console.log('  >>> broker.killed = false');
  // Note: rows already at status='failed' (DLQ) won't be retried automatically.
  // In production, an operator would POST /outbox/retry/:id; here we restart fresh.
  const c2 = makeMockClient();
  // Simulate "drain" by retrying any pending rows.
  // For the demo, we just run the worker — pending rows are still there.
  for (let i = 0; i < 3; i++) {
    tick = await runWorkerOnce(client, 2);
    if (tick.claimed === 0) break;
  }
  await printState(client, 'after revive');
  console.log('');

  // ── Phase 6: rollback demo — what if the second insert fails? ──
  console.log('Phase 6: Atomicity check — failing the outbox insert rolls back the order');
  // Make the next outbox INSERT throw.
  const origQuery = client.query.bind(client);
  let rolled = false;
  client.query = async (sql, params) => {
    if (!rolled && /INSERT INTO outbox/i.test(sql)) {
      rolled = true;
      throw new Error('SIMULATED: outbox insert failed');
    }
    return origQuery(sql, params);
  };
  try {
    await createOrderWithOutbox(client, { product_id: 1, quantity: 1, total: '29.99' });
    console.log('  ERROR: expected the tx to throw, but it succeeded');
  } catch (err) {
    console.log(`  Caught expected error: ${err.message}`);
  }
  client.query = origQuery;
  const orders = await listOrders(client, 100);
  const counts = await outboxCounts(client);
  console.log(`  After rollback: orders=${orders.length} (no phantom row)  outbox pending=${counts.pending} (no orphan event)`);
  console.log('');

  // ── Summary ───────────────────────────────────────────────
  const finalCounts = await outboxCounts(client);
  const totalBroker = broker.messages.length;
  const finalOrders = (await listOrders(client, 100)).length;
  console.log('══════════════════════════════════════════════════════');
  console.log('   Summary');
  console.log('══════════════════════════════════════════════════════');
  console.log(`  orders created (all phases):     ${finalOrders}`);
  console.log(`  outbox events sent to broker:    ${totalBroker}`);
  console.log(`  outbox events in DLQ:            ${finalCounts.failed}`);
  console.log(`  outbox events still pending:     ${finalCounts.pending}`);
  console.log(`  events lost (must be 0):         ${finalOrders - totalBroker - finalCounts.failed - finalCounts.pending}`);
  console.log(`  atomicity (no orphan orders):    ${finalOrders === finalCounts.sent + finalCounts.failed + finalCounts.pending ? 'OK' : 'BROKEN'}`);
  console.log('══════════════════════════════════════════════════════\n');
})().catch(err => { console.error('demo crashed:', err); process.exit(1); });
