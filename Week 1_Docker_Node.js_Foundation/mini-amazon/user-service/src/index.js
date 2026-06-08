const express = require('express');
const os = require('os');
const { randomUUID } = require('crypto');

const PORT = parseInt(process.env.PORT || '3001', 10);
const SERVICE_NAME = process.env.SERVICE_NAME || 'user-service';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(express.json({ limit: '100kb' }));

let requestsTotal = 0;
let activeRequests = 0;
const startTime = Date.now();
const users = new Map();

function seed() {
  for (let i = 1; i <= 5; i++) {
    const id = randomUUID();
    users.set(id, {
      id, email: `user${i}@example.com`, name: `User ${i}`,
      createdAt: new Date().toISOString(),
    });
  }
}
seed();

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
    userCount: users.size,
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
    `# HELP process_resident_memory_bytes RSS in bytes`,
    `# TYPE process_resident_memory_bytes gauge`,
    `process_resident_memory_bytes ${mem.rss}`,
    ``,
  ].join('\n');
  res.setHeader('Content-Type', 'text/plain; version=0.0.4');
  res.send(metrics);
});

app.get('/users', (req, res) => {
  res.json({ count: users.size, users: Array.from(users.values()) });
});

app.get('/users/:id', (req, res) => {
  const u = users.get(req.params.id);
  if (!u) return res.status(404).json({ error: 'User not found' });
  res.json(u);
});

app.post('/users', (req, res) => {
  const { email, name } = req.body || {};
  if (!email) return res.status(400).json({ error: 'email is required' });
  const id = randomUUID();
  const u = { id, email, name: name || email.split('@')[0], createdAt: new Date().toISOString() };
  users.set(id, u);
  res.status(201).json(u);
});

app.get('/', (req, res) => {
  res.json({ service: SERVICE_NAME, port: PORT, userCount: users.size });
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
