// product-service/src/index.js
// Week 3: Cache-Aside pattern on GET /products/:id
//
// Read path:
//   1. (if CACHE_ENABLED) try Redis: GET product:<id>
//   2. HIT  -> log HIT, return cached value
//   3. MISS -> query Postgres, SETEX product:<id> (TTL), return value
//   4. Redis errors are non-fatal: log and fall back to Postgres
//
// Environment variables:
//   DATABASE_URL         postgres connection string (required)
//   DB_POOL_MAX          max pool size                  (default 10)
//   DB_STATEMENT_TIMEOUT_MS  per-query timeout         (default 5000)
//   REDIS_URL            redis connection string        (default disabled)
//   CACHE_ENABLED        "true" to use Redis            (default true if REDIS_URL set)
//   CACHE_TTL_SECONDS    TTL for cached products        (default 300)

const express = require('express');
const { Pool } = require('pg');
const { createClient } = require('redis');
const os = require('os');
const { randomUUID } = require('crypto');

const PORT = parseInt(process.env.PORT || '3002', 10);
const SERVICE_NAME = process.env.SERVICE_NAME || 'product-service';
const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://app:apppass@postgres:5432/appdb';
const DB_POOL_MAX = parseInt(process.env.DB_POOL_MAX || '10', 10);
const DB_STATEMENT_TIMEOUT_MS = parseInt(process.env.DB_STATEMENT_TIMEOUT_MS || '5000', 10);
const REDIS_URL = process.env.REDIS_URL || '';
const CACHE_ENABLED = (process.env.CACHE_ENABLED || 'true').toLowerCase() === 'true';
const CACHE_TTL_SECONDS = parseInt(process.env.CACHE_TTL_SECONDS || '300', 10);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);

// ── Postgres pool ────────────────────────────────────────────
const db = new Pool({
  connectionString: DATABASE_URL,
  max: DB_POOL_MAX,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  statement_timeout: DB_STATEMENT_TIMEOUT_MS,
});
db.on('error', (err) => console.error(JSON.stringify({ level: 'error', service: SERVICE_NAME, msg: 'idle pg client error', err: err.message })));

// ── Redis client (lazy, optional) ───────────────────────────
let redis = null;
let redisReady = false;

async function initRedis() {
  if (!CACHE_ENABLED || !REDIS_URL) {
    console.log(JSON.stringify({ level: 'info', service: SERVICE_NAME, msg: 'cache disabled', cacheEnabled: false }));
    return;
  }
  redis = createClient({ url: REDIS_URL, socket: { connectTimeout: 3000 } });
  redis.on('error', (err) => {
    if (redisReady) console.error(JSON.stringify({ level: 'error', service: SERVICE_NAME, msg: 'redis error', err: err.message }));
    redisReady = false;
  });
  redis.on('ready', () => { redisReady = true; console.log(JSON.stringify({ level: 'info', service: SERVICE_NAME, msg: 'redis ready' })); });
  redis.on('end',  () => { redisReady = false; });
  try {
    await redis.connect();
  } catch (err) {
    console.error(JSON.stringify({ level: 'warn', service: SERVICE_NAME, msg: 'redis connect failed; will run DB-only', err: err.message }));
    redis = null;
  }
}

// ── Metrics (in-process) ─────────────────────────────────────
let requestsTotal = 0;
let activeRequests = 0;
let cacheHits = 0;
let cacheMisses = 0;
let cacheErrors = 0;
let dbQueries = 0;
const startTime = Date.now();

// ── Middleware: request id + structured log ──────────────────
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
      cacheEnabled: CACHE_ENABLED,
    }));
  });
  next();
});

// ── Health ───────────────────────────────────────────────────
app.get('/health', async (req, res) => {
  let dbOk = false, redisOk = false;
  try { await db.query('SELECT 1'); dbOk = true; } catch {}
  if (CACHE_ENABLED && redis && redisReady) {
    try { await redis.ping(); redisOk = true; } catch {}
  }
  const ok = dbOk && (!CACHE_ENABLED || redisOk);
  res.status(ok ? 200 : 503).json({
    status: ok ? 'ok' : 'degraded',
    service: SERVICE_NAME,
    pid: process.pid,
    host: os.hostname(),
    uptimeSec: Math.round(process.uptime()),
    startedAt: new Date(startTime).toISOString(),
    cacheEnabled: CACHE_ENABLED,
    redisReady,
    dbConnected: dbOk,
    cacheStats: { hits: cacheHits, misses: cacheMisses, errors: cacheErrors, hitRate: cacheHits + cacheMisses === 0 ? null : +(cacheHits / (cacheHits + cacheMisses)).toFixed(4) },
  });
});

// ── Metrics (Prometheus format) ──────────────────────────────
app.get('/metrics', (req, res) => {
  const mem = process.memoryUsage();
  const total = cacheHits + cacheMisses;
  const hitRate = total === 0 ? 0 : cacheHits / total;
  const lines = [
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
    `# HELP cache_hits_total Total cache hits`,
    `# TYPE cache_hits_total counter`,
    `cache_hits_total{service="${SERVICE_NAME}"} ${cacheHits}`,
    ``,
    `# HELP cache_misses_total Total cache misses`,
    `# TYPE cache_misses_total counter`,
    `cache_misses_total{service="${SERVICE_NAME}"} ${cacheMisses}`,
    ``,
    `# HELP cache_errors_total Total cache errors (Redis unavailable etc.)`,
    `# TYPE cache_errors_total counter`,
    `cache_errors_total{service="${SERVICE_NAME}"} ${cacheErrors}`,
    ``,
    `# HELP cache_hit_ratio Current hit ratio (0..1)`,
    `# TYPE cache_hit_ratio gauge`,
    `cache_hit_ratio{service="${SERVICE_NAME}"} ${hitRate.toFixed(4)}`,
    ``,
    `# HELP db_queries_total Total Postgres queries`,
    `# TYPE db_queries_total counter`,
    `db_queries_total{service="${SERVICE_NAME}"} ${dbQueries}`,
    ``,
    `# HELP process_resident_memory_bytes RSS in bytes`,
    `# TYPE process_resident_memory_bytes gauge`,
    `process_resident_memory_bytes ${mem.rss}`,
    ``,
  ];
  res.setHeader('Content-Type', 'text/plain; version=0.0.4');
  res.send(lines.join('\n'));
});

// ── Data access helpers ──────────────────────────────────────

async function getProductFromDb(id) {
  dbQueries++;
  const { rows } = await db.query(
    'SELECT id, name, description, price, stock, category, created_at FROM products WHERE id = $1',
    [id]
  );
  return rows[0] || null;
}

async function getProductFromCache(id) {
  if (!CACHE_ENABLED || !redis || !redisReady) return null;
  const key = `product:${id}`;
  try {
    const cached = await redis.get(key);
    return cached ? JSON.parse(cached) : null;
  } catch (err) {
    cacheErrors++;
    console.error(JSON.stringify({ level: 'warn', service: SERVICE_NAME, msg: 'cache get failed; falling back to db', err: err.message }));
    return null;
  }
}

async function setProductInCache(id, product) {
  if (!CACHE_ENABLED || !redis || !redisReady) return;
  const key = `product:${id}`;
  try {
    await redis.setEx(key, CACHE_TTL_SECONDS, JSON.stringify(product));
  } catch (err) {
    cacheErrors++;
    console.error(JSON.stringify({ level: 'warn', service: SERVICE_NAME, msg: 'cache set failed', err: err.message }));
  }
}

// ── Routes ───────────────────────────────────────────────────

// GET /products/:id — the cache-aside star of the show
app.get('/products/:id', async (req, res) => {
  const { id } = req.params;
  const t0 = process.hrtime.bigint();

  // 1. Cache check
  const cached = await getProductFromCache(id);
  if (cached) {
    cacheHits++;
    res.setHeader('X-Cache', 'HIT');
    res.setHeader('X-Cache-TTL', String(CACHE_TTL_SECONDS));
    const durMs = Number(process.hrtime.bigint() - t0) / 1e6;
    console.log(JSON.stringify({
      level: 'info', service: SERVICE_NAME, requestId: req.id,
      event: 'cache', result: 'HIT', productId: id, durationMs: +durMs.toFixed(3),
    }));
    return res.json(cached);
  }

  // 2. DB fallback
  cacheMisses++;
  const dbStart = process.hrtime.bigint();
  let product;
  try {
    product = await getProductFromDb(id);
  } catch (err) {
    console.error(JSON.stringify({ level: 'error', service: SERVICE_NAME, requestId: req.id, msg: 'db query failed', err: err.message }));
    return res.status(500).json({ error: 'Internal Server Error' });
  }
  const dbDurMs = Number(process.hrtime.bigint() - dbStart) / 1e6;

  if (!product) {
    const durMs = Number(process.hrtime.bigint() - t0) / 1e6;
    console.log(JSON.stringify({
      level: 'info', service: SERVICE_NAME, requestId: req.id,
      event: 'cache', result: 'MISS-NOTFOUND', productId: id, dbMs: +dbDurMs.toFixed(3), durationMs: +durMs.toFixed(3),
    }));
    res.setHeader('X-Cache', 'MISS');
    return res.status(404).json({ error: 'Product not found' });
  }

  // 3. Populate cache (fire and forget — don't block response)
  setProductInCache(id, product).catch(() => {});

  const durMs = Number(process.hrtime.bigint() - t0) / 1e6;
  res.setHeader('X-Cache', 'MISS');
  res.setHeader('X-Cache-TTL', String(CACHE_TTL_SECONDS));
  console.log(JSON.stringify({
    level: 'info', service: SERVICE_NAME, requestId: req.id,
    event: 'cache', result: 'MISS', productId: id, dbMs: +dbDurMs.toFixed(3), durationMs: +durMs.toFixed(3),
  }));
  res.json(product);
});

// GET /products — list (DB only, no caching — list shape changes with filters)
app.get('/products', async (req, res) => {
  const { category, q } = req.query;
  const params = [];
  let where = '';
  if (category) { params.push(category); where += `WHERE category = $${params.length} `; }
  if (q)        { params.push(`%${q}%`); where += `${where ? 'AND' : 'WHERE'} name ILIKE $${params.length} `; }
  dbQueries++;
  try {
    const { rows } = await db.query(`SELECT id, name, price, stock, category FROM products ${where} ORDER BY created_at DESC`, params);
    res.json({ count: rows.length, products: rows });
  } catch (err) {
    console.error(JSON.stringify({ level: 'error', service: SERVICE_NAME, requestId: req.id, msg: 'list query failed', err: err.message }));
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// Admin: inspect a single cache entry
app.get('/products/:id/cache', async (req, res) => {
  if (!CACHE_ENABLED || !redis) return res.status(404).json({ error: 'cache disabled' });
  try {
    const v = await redis.get(`product:${req.params.id}`);
    const ttl = await redis.ttl(`product:${req.params.id}`);
    res.json({ key: `product:${req.params.id}`, exists: !!v, ttlSeconds: ttl, value: v ? JSON.parse(v) : null });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin: invalidate a single key
app.delete('/products/:id/cache', async (req, res) => {
  if (!CACHE_ENABLED || !redis) return res.status(404).json({ error: 'cache disabled' });
  try {
    const n = await redis.del(`product:${req.params.id}`);
    res.json({ deleted: n });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/', (req, res) => {
  res.json({
    service: SERVICE_NAME, port: PORT,
    cacheEnabled: CACHE_ENABLED, cacheTtlSeconds: CACHE_TTL_SECONDS,
    stats: { hits: cacheHits, misses: cacheMisses, errors: cacheErrors, dbQueries, hitRate: (cacheHits + cacheMisses) === 0 ? null : +(cacheHits / (cacheHits + cacheMisses)).toFixed(4) },
  });
});

app.use((req, res) => res.status(404).json({ error: 'Not Found' }));

app.use((err, req, res, next) => {
  console.error(JSON.stringify({ level: 'error', service: SERVICE_NAME, requestId: req.id, err: err.message, stack: err.stack }));
  if (!res.headersSent) res.status(500).json({ error: 'Internal Server Error' });
});

// ── Start ────────────────────────────────────────────────────
const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(JSON.stringify({ level: 'info', service: SERVICE_NAME, msg: 'listening', port: PORT, pid: process.pid, cacheEnabled: CACHE_ENABLED }));
});

(async () => {
  await initRedis();
})();

const shutdown = (signal) => {
  console.log(JSON.stringify({ level: 'info', service: SERVICE_NAME, msg: `Received ${signal}, draining` }));
  server.close(async () => {
    try { if (redis) await redis.quit(); } catch {}
    try { await db.end(); } catch {}
    console.log(JSON.stringify({ level: 'info', service: SERVICE_NAME, msg: 'closed' }));
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown('SIGINT'));
process.on('uncaughtException', (e) => console.error(JSON.stringify({ level: 'fatal', service: SERVICE_NAME, err: e.message, stack: e.stack })));
process.on('unhandledRejection', (r) => console.error(JSON.stringify({ level: 'fatal', service: SERVICE_NAME, reason: String(r) })));
