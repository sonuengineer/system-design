// broker/server.js — fake-kafka
//
// Simulated message broker for the outbox demo.
// - POST /publish     store message, return 200 (or 500 if "killed")
// - GET  /messages    return all received messages
// - POST /kill        future publishes return 503
// - POST /revive      future publishes return 200 again
// - GET  /health      status + counters
//
// In-memory only — restart loses messages. That's fine for the demo,
// because the outbox replays on the next worker tick after restart.

const express = require('express');
const cors = require('cors');
const os = require('os');

const PORT = parseInt(process.env.PORT || '4000', 10);
const INSTANCE_ID = process.env.INSTANCE_ID || `fake-kafka-${os.hostname()}`;

const app = express();
app.disable('x-powered-by');
app.use(express.json());
app.use(cors());

const state = {
  isKilled: false,
  killedAt: null,
  messages: [],          // { id, receivedAt, topic, key, value }
  nextId: 1,
  received: 0,           // total ever received (includes lost-on-restart)
  accepted: 0,           // 200 responses
  rejected: 0,           // 5xx responses
  topics: new Set(),
};

app.use((req, res, next) => {
  const t0 = process.hrtime.bigint();
  res.on('finish', () => {
    const dur = Number(process.hrtime.bigint() - t0) / 1e6;
    console.log(JSON.stringify({
      ts: new Date().toISOString(), service: INSTANCE_ID,
      method: req.method, path: req.originalUrl,
      status: res.statusCode, durationMs: +dur.toFixed(3),
    }));
  });
  next();
});

// Publish — the call the worker makes
app.post('/publish', (req, res) => {
  if (state.isKilled) {
    state.rejected++;
    return res.status(503).json({
      error: 'broker_unavailable',
      message: 'broker is in killed state',
      killedAt: state.killedAt,
    });
  }
  const { topic = 'default', key = null, value = null, headers = {} } = req.body || {};
  if (value === null || value === undefined) {
    return res.status(400).json({ error: 'value is required' });
  }
  const msg = {
    id: state.nextId++,
    receivedAt: new Date().toISOString(),
    topic, key, value, headers,
  };
  state.messages.push(msg);
  state.topics.add(topic);
  state.received++;
  state.accepted++;
  res.status(200).json({ ok: true, id: msg.id, topic });
});

// Inspect
app.get('/messages', (req, res) => {
  const { topic, limit = 100 } = req.query;
  let msgs = state.messages;
  if (topic) msgs = msgs.filter(m => m.topic === topic);
  res.json({
    count: msgs.length,
    total_ever_received: state.received,
    messages: msgs.slice(-parseInt(limit, 10)),
  });
});

app.get('/topics', (req, res) => {
  res.json({ topics: Array.from(state.topics) });
});

// Failure injection
app.post('/kill', (_req, res) => {
  state.isKilled = true;
  state.killedAt = new Date().toISOString();
  console.log(JSON.stringify({ level: 'warn', service: INSTANCE_ID, msg: 'broker KILLED' }));
  res.json({ killed: true, killedAt: state.killedAt });
});

app.post('/revive', (_req, res) => {
  state.isKilled = false;
  state.killedAt = null;
  console.log(JSON.stringify({ level: 'info', service: INSTANCE_ID, msg: 'broker REVIVED' }));
  res.json({ killed: false });
});

// Reset (useful for tests)
app.post('/reset', (_req, res) => {
  state.messages = [];
  state.received = 0;
  state.accepted = 0;
  state.rejected = 0;
  state.nextId = 1;
  state.topics.clear();
  state.isKilled = false;
  state.killedAt = null;
  res.json({ reset: true });
});

app.get('/health', (_req, res) => {
  res.json({
    status: state.isKilled ? 'killed' : 'ok',
    service: INSTANCE_ID,
    pid: process.pid,
    host: os.hostname(),
    uptimeSec: Math.round(process.uptime()),
    killed: state.isKilled,
    killedAt: state.killedAt,
    counters: {
      received: state.received,
      accepted: state.accepted,
      rejected: state.rejected,
      in_memory: state.messages.length,
    },
    topics: Array.from(state.topics),
  });
});

app.get('/', (_req, res) => {
  res.json({
    service: INSTANCE_ID, port: PORT,
    killed: state.isKilled,
    counters: { received: state.received, accepted: state.accepted, rejected: state.rejected, in_memory: state.messages.length },
  });
});

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(JSON.stringify({ level: 'info', service: INSTANCE_ID, msg: 'listening', port: PORT, pid: process.pid }));
});

const shutdown = (sig) => {
  console.log(JSON.stringify({ level: 'info', service: INSTANCE_ID, msg: `Received ${sig}, draining` }));
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown('SIGINT'));
