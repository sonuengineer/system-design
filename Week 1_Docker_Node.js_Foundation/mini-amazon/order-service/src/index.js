const express = require('express');
const os = require('os');
const { randomUUID } = require('crypto');

const PORT = parseInt(process.env.PORT || '3003', 10);
const SERVICE_NAME = process.env.SERVICE_NAME || 'order-service';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(express.json({ limit: '200kb' }));

let requestsTotal = 0;
let activeRequests = 0;
const startTime = Date.now();
const orders = [];

app.use((req, res, next) => {
  req.id = req.headers['x-request-id'] || randomUUID();
  res.setHeader('X-Request-ID', req.id);
  res.setHeader('X-Service', SERVICE_NAME);
  next();
});

app.use((req, res, next) => {
  const start = process.hrtime.bigint();
  activeRequests++;
  res.on('finish', () => {
    activeRequests--;
    requestsTotal++;
    const durMs = Number(process.hrtime.bigint() - start) / 1e6;
    console.log(JSON.stringify({
      ts: new Date().toISOString(), level: 'info', service: SERVICE_NAME,
      requestId: req.id, method: req.method, path: req.originalUrl,
      status: res.statusCode, durationMs: Math.round(durMs * 100) / 100,
    }));
  });
  next();
});

app.get('/health', (req, res) => {
  res.json({
    status: 'ok', service: SERVICE_NAME, pid: process.pid,
    host: os.hostname(), uptimeSec: Math.round(process.uptime()),
    startedAt: new Date(startTime).toISOString(),
    orderCount: orders.length,
  });
});

app.get('/metrics', (req, res) => {
  const mem = process.memoryUsage();
  const metrics = [
    `# HELP service_uptime_seconds Service uptime`,
    `# TYPE service_uptime_seconds gauge`,
    `service_uptime_seconds ${process.uptime()}`,
    ``,
    `# HELP service_requests_total Total HTTP requests`,
    `# TYPE service_requests_total counter`,
    `service_requests_total{service="${SERVICE_NAME}"} ${requestsTotal}`,
    ``,
    `# HELP service_active_requests In-flight requests`,
    `# TYPE service_active_requests gauge`,
    `service_active_requests{service="${SERVICE_NAME}"} ${activeRequests}`,
    ``,
    `# HELP orders_created_total Total orders created`,
    `# TYPE orders_created_total counter`,
    `orders_created_total{service="${SERVICE_NAME}"} ${orders.length}`,
    ``,
    `# HELP process_resident_memory_bytes RSS in bytes`,
    `# TYPE process_resident_memory_bytes gauge`,
    `process_resident_memory_bytes ${mem.rss}`,
    ``,
  ].join('\n');
  res.setHeader('Content-Type', 'text/plain; version=0.0.4');
  res.send(metrics);
});

app.get('/orders', (req, res) => {
  res.json({ count: orders.length, orders });
});

app.get('/orders/:id', (req, res) => {
  const o = orders.find(x => x.id === req.params.id);
  if (!o) return res.status(404).json({ error: 'Order not found' });
  res.json(o);
});

app.post('/orders', (req, res) => {
  const { userId, items } = req.body || {};
  if (!userId || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'userId and items[] are required' });
  }
  const total = items.reduce((sum, it) => sum + (Number(it.price) || 0) * (Number(it.quantity) || 0), 0);
  const order = {
    id: randomUUID(),
    userId, items, total: Math.round(total * 100) / 100,
    status: 'pending',
    createdAt: new Date().toISOString(),
  };
  orders.push(order);
  res.status(201).json(order);
});

app.get('/', (req, res) => {
  res.json({ service: SERVICE_NAME, port: PORT, orderCount: orders.length });
});

app.use((req, res) => res.status(404).json({ error: 'Not Found' }));

app.use((err, req, res, next) => {
  console.error(JSON.stringify({ level: 'error', service: SERVICE_NAME, requestId: req.id, err: err.message, stack: err.stack }));
  if (!res.headersSent) res.status(500).json({ error: 'Internal Server Error' });
});

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(JSON.stringify({ level: 'info', service: SERVICE_NAME, msg: 'listening', port: PORT, pid: process.pid }));
});

const shutdown = (signal) => {
  console.log(JSON.stringify({ level: 'info', service: SERVICE_NAME, msg: `Received ${signal}, draining` }));
  server.close(() => { console.log(JSON.stringify({ level: 'info', service: SERVICE_NAME, msg: 'closed' })); process.exit(0); });
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown('SIGINT'));
process.on('uncaughtException', (e) => console.error(JSON.stringify({ level: 'fatal', service: SERVICE_NAME, err: e.message, stack: e.stack })));
process.on('unhandledRejection', (r) => console.error(JSON.stringify({ level: 'fatal', service: SERVICE_NAME, reason: String(r) })));
