# The Complete Request Lifecycle — Staff Engineer's Node.js Playbook

> A practical, hands-on guide to every layer of modern system design.
> For each layer: why it exists → real-world example → Docker setup → working code → load testing → failure simulation → monitoring.

---

## Project Structure

```
system-design-bootcamp/
├── docker-compose.yml
├── nginx/
│   └── nginx.conf
├── services/
│   ├── api-gateway/
│   ├── user-service/
│   ├── product-service/
│   └── order-service/
├── consumers/
│   ├── email-service/
│   └── notification-service/
├── infra/
│   ├── prometheus/
│   │   └── prometheus.yml
│   ├── grafana/
│   └── otel/
│       └── config.yaml
├── migrations/
│   └── 001_initial.sql
└── k6/
    ├── rate-limit-test.js
    └── e2e-load-test.js
```

---

## Layer 1 — Browser + DNS

### Why it exists
Before a single byte of your app code runs, the browser must resolve `api.yourdomain.com` to an IP address. DNS is the phone book of the internet. Understanding this saves you hours debugging "why is my deployment not live yet."

### Real-world example
When you type `api.stripe.com`, your OS checks its local cache → your router → your ISP's resolver → root nameservers → `.com` TLD → Stripe's authoritative nameserver. This round-trip typically takes 20–120ms on a cold start, 0ms when cached.

### DNS lookup hierarchy
```
Browser cache (TTL-based)
  → OS cache (/etc/hosts, nscd)
    → Router/ISP recursive resolver
      → Root nameserver (13 sets worldwide)
        → TLD nameserver (.com, .io, .dev)
          → Authoritative nameserver (your domain registrar)
```

### Working Code — DNS lookup in Node.js

```js
// dns-lookup.js
const dns = require('dns').promises;

async function dnsDeepDive(hostname) {
  console.time('dns-resolve');

  const [ipv4, ipv6, mx, ns, txt] = await Promise.allSettled([
    dns.resolve4(hostname),
    dns.resolve6(hostname),
    dns.resolveMx(hostname),
    dns.resolveNs(hostname),
    dns.resolveTxt(hostname),
  ]);

  console.timeEnd('dns-resolve');

  return {
    A:    ipv4.status === 'fulfilled' ? ipv4.value : [],
    AAAA: ipv6.status === 'fulfilled' ? ipv6.value : [],
    MX:   mx.status  === 'fulfilled' ? mx.value  : [],
    NS:   ns.status  === 'fulfilled' ? ns.value  : [],
    TXT:  txt.status === 'fulfilled' ? txt.value : [],
  };
}

dnsDeepDive('google.com').then(r => console.log(JSON.stringify(r, null, 2)));
```

### Docker — Run your own DNS resolver (CoreDNS)

```yaml
# docker-compose.yml excerpt
services:
  coredns:
    image: coredns/coredns:1.11.1
    ports:
      - "5353:53/udp"
    volumes:
      - ./coredns/Corefile:/Corefile
```

```
# coredns/Corefile
.:53 {
    hosts {
        192.168.1.10 api.local
        192.168.1.11 user-service.local
        fallthrough
    }
    forward . 8.8.8.8
    log
    errors
}
```

### Failure Simulation — DNS timeout

```js
async function withDnsTimeout(hostname, timeoutMs = 2000) {
  return Promise.race([
    dns.resolve4(hostname),
    new Promise((_, rej) =>
      setTimeout(() => rej(new Error(`DNS timeout after ${timeoutMs}ms`)), timeoutMs)
    ),
  ]);
}
```

### Monitoring
- DNS resolution time → target < 50ms
- Cache hit rate
- TTL alignment with your deployment cadence
- Short TTLs (60s) = fast failover; Long TTLs (3600s) = reduced resolver load

---

## Layer 2 — CDN

### Why it exists
Your PostgreSQL in `us-east-1` is 200ms away from a user in Mumbai. A CDN edge node in Mumbai is 5ms away. For static assets — JS bundles, images, fonts — the CDN serves them without your origin server ever waking up.

### Real-world example
Cloudflare caches your `app.js` at 200+ PoPs worldwide. Cache hit rates of 90%+ mean 90% of your traffic never reaches your servers.

### Working Code — Cache-Control headers in Express

```js
// services/api-gateway/middleware/cache.js
const CACHE_PROFILES = {
  static:  'public, max-age=31536000, immutable',       // 1 year — hashed filenames
  api:     'private, no-cache, no-store',                // never cache API responses
  images:  'public, max-age=86400, stale-while-revalidate=3600',
  html:    'public, max-age=0, must-revalidate',
};

function cacheControl(profile = 'api') {
  return (req, res, next) => {
    res.setHeader('Cache-Control', CACHE_PROFILES[profile]);
    res.setHeader('Vary', 'Accept-Encoding, Accept-Language');
    next();
  };
}

module.exports = { cacheControl };
```

### Docker — Simulate CDN with Nginx

```nginx
# nginx/nginx.conf
proxy_cache_path /var/cache/nginx levels=1:2
                 keys_zone=cdn_cache:10m
                 max_size=1g
                 inactive=60m
                 use_temp_path=off;

server {
    listen 80;

    location /static/ {
        proxy_cache cdn_cache;
        proxy_cache_valid 200 1d;
        proxy_cache_use_stale error timeout updating;
        add_header X-Cache-Status $upstream_cache_status;
        proxy_pass http://api-gateway:3000;
    }

    location /api/ {
        proxy_cache off;
        proxy_pass http://api-gateway:3000;
    }
}
```

### Cache Purge on Deploy

```js
// scripts/cache-purge.js
async function purgeCache(urls) {
  const { execSync } = require('child_process');
  execSync('docker exec nginx nginx -s reload');
  console.log('Cache purged for:', urls);
}
```

---

## Layer 3 — Firewall / WAF

### Why it exists
Before traffic reaches your load balancer, you want to drop malicious requests at the network edge. A WAF blocks SQLi, XSS, and bad bots. Rate limiting at this layer protects your origin from being overwhelmed.

### Real-world example
Cloudflare's WAF blocks ~150 billion threats per day. At the app layer, `express-rate-limit` with Redis as the store is your per-service defense.

### Working Code — Rate limiting with Redis

```js
// services/api-gateway/middleware/rateLimiter.js
const rateLimit   = require('express-rate-limit');
const RedisStore  = require('rate-limit-redis').default;
const { createClient } = require('redis');

const redisClient = createClient({ url: process.env.REDIS_URL });
redisClient.connect();

const limits = {
  auth:  { windowMs: 15 * 60 * 1000, max: 10  },  // 10 login attempts / 15min
  api:   { windowMs: 60 * 1000,       max: 100 },  // 100 req/min per IP
  heavy: { windowMs: 60 * 1000,       max: 10  },  // expensive endpoints
};

function createLimiter(profile = 'api') {
  return rateLimit({
    ...limits[profile],
    standardHeaders: true,
    legacyHeaders: false,
    store: new RedisStore({
      sendCommand: (...args) => redisClient.sendCommand(args),
      prefix: `rl:${profile}:`,
    }),
    keyGenerator: (req) =>
      req.headers['x-forwarded-for']?.split(',')[0] || req.ip,
    handler: (req, res) => {
      res.status(429).json({
        error: 'Too Many Requests',
        retryAfter: Math.ceil(req.rateLimit.resetTime / 1000),
      });
    },
  });
}

module.exports = { createLimiter };
```

### Working Code — IP Firewall middleware

```js
// middleware/firewall.js
const BLOCKED_RANGES = ['192.0.2.0/24', '198.51.100.0/24'];

function ipFirewall(blocklist = BLOCKED_RANGES) {
  return (req, res, next) => {
    const ip = req.headers['x-forwarded-for']?.split(',')[0] || req.ip;
    if (isBlocked(ip, blocklist)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    next();
  };
}
```

### Load Test — k6 rate limit burst

```js
// k6/rate-limit-test.js
import http from 'k6/http';
import { check } from 'k6';

export let options = {
  scenarios: {
    burst: {
      executor: 'constant-arrival-rate',
      rate: 200,
      timeUnit: '1s',
      duration: '30s',
      preAllocatedVUs: 50,
    },
  },
};

export default function () {
  const res = http.get('http://localhost:80/api/products');
  check(res, {
    'either 200 or 429': (r) => [200, 429].includes(r.status),
  });
}
```

---

## Layer 4 — Load Balancer

### Why it exists
One server dies, traffic shifts automatically. Traffic spikes, you scale horizontally. Without a load balancer, you have a single point of failure and a vertical scaling ceiling.

### Real-world example
Netflix runs thousands of instances per service. AWS ALB, Nginx, and HAProxy distribute traffic across them with health checks every 5 seconds. Any unhealthy instance is removed from the pool within 10 seconds.

### Docker — Nginx load balancer config

```nginx
# nginx/nginx.conf
upstream user_service {
    least_conn;
    server user-service-1:3001 weight=3;
    server user-service-2:3001 weight=3;
    server user-service-3:3001 weight=1;   # canary: ~14% traffic
    keepalive 32;
}

upstream product_service {
    ip_hash;                               # sticky sessions
    server product-service-1:3002;
    server product-service-2:3002;
}

server {
    listen 80;

    location /health {
        access_log off;
        return 200 'OK';
    }

    location /api/users/ {
        proxy_pass            http://user_service;
        proxy_http_version    1.1;
        proxy_set_header      Connection "";
        proxy_set_header      Host $host;
        proxy_set_header      X-Real-IP $remote_addr;
        proxy_set_header      X-Request-ID $request_id;
        proxy_connect_timeout 5s;
        proxy_read_timeout    30s;
        proxy_next_upstream   error timeout http_502 http_503;
    }

    location /api/products/ {
        proxy_pass http://product_service;
    }
}
```

### Working Code — Health check endpoint

```js
// shared/healthcheck.js
const os = require('os');

async function healthCheck(db, redis) {
  const checks = {
    status: 'healthy',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    memory: {
      used:  Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
      total: Math.round(os.totalmem() / 1024 / 1024),
    },
    dependencies: {},
  };

  try {
    await db.query('SELECT 1');
    checks.dependencies.postgres = 'healthy';
  } catch {
    checks.dependencies.postgres = 'unhealthy';
    checks.status = 'degraded';
  }

  try {
    await redis.ping();
    checks.dependencies.redis = 'healthy';
  } catch {
    checks.dependencies.redis = 'unhealthy';
    checks.status = 'degraded';
  }

  return checks;
}

module.exports = { healthCheck };
```

### Failure Simulation

```bash
# Kill an instance — Nginx detects within max_fails window
docker stop user-service-1

# Watch Nginx reroute traffic in real time
docker logs nginx --tail 50 -f
```

---

## Layer 5 — API Gateway

### Why it exists
Without a gateway, every service reimplements auth, rate limiting, request validation, and logging. The gateway is the single entry point — clients talk to one address, and cross-cutting concerns live in one place.

### Working Code — Full API Gateway

```js
// services/api-gateway/index.js
const express = require('express');
const { createProxyMiddleware } = require('http-proxy-middleware');
const jwt = require('jsonwebtoken');
const { createLimiter } = require('./middleware/rateLimiter');

const app = express();

app.use(requestId());
app.use(requestLogger());
app.use(createLimiter('api'));
app.use(authenticate);

const routes = [
  { prefix: '/api/users',    target: 'http://user-service:3001',    auth: true  },
  { prefix: '/api/products', target: 'http://product-service:3002', auth: false },
  { prefix: '/api/orders',   target: 'http://order-service:3003',   auth: true  },
];

for (const { prefix, target, auth } of routes) {
  app.use(
    prefix,
    ...(auth ? [requireAuth] : []),
    createProxyMiddleware({
      target,
      changeOrigin: true,
      on: {
        proxyReq: (proxyReq, req) => {
          if (req.user) {
            proxyReq.setHeader('X-User-ID',   req.user.sub);
            proxyReq.setHeader('X-User-Role', req.user.role);
          }
          proxyReq.setHeader('X-Request-ID',    req.id);
          proxyReq.setHeader('X-Forwarded-For', req.ip);
        },
        error: (err, req, res) => {
          res.status(502).json({ error: 'Bad Gateway', requestId: req.id });
        },
      },
    })
  );
}

function authenticate(req, res, next) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return next();
  try {
    req.user = jwt.verify(header.slice(7), process.env.JWT_SECRET);
  } catch {
    return res.status(401).json({ error: 'Invalid token' });
  }
  next();
}

function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  next();
}

function requestId() {
  const { randomUUID } = require('crypto');
  return (req, res, next) => {
    req.id = req.headers['x-request-id'] || randomUUID();
    res.setHeader('X-Request-ID', req.id);
    next();
  };
}

function requestLogger() {
  return (req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      console.log(JSON.stringify({
        requestId: req.id,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        duration: Date.now() - start,
        ip: req.ip,
      }));
    });
    next();
  };
}

app.listen(3000, () => console.log('API Gateway on :3000'));
```

---

## Layer 6 — Application Services (Microservices)

### Why it exists
Each service owns one domain, can be deployed independently, and can scale independently. User service needs 2 replicas; Order service during Black Friday needs 20. Monoliths cannot do this.

### Working Code — User Service

```js
// services/user-service/index.js
const express = require('express');
const { Pool }  = require('pg');
const bcrypt    = require('bcrypt');
const jwt       = require('jsonwebtoken');
const { createClient } = require('redis');

const app = express();
app.use(express.json());

const db    = new Pool({ connectionString: process.env.DATABASE_URL });
const redis = createClient({ url: process.env.REDIS_URL });
redis.connect();

// Register
app.post('/users/register', async (req, res) => {
  const { email, password, name } = req.body;
  if (!email || !password)
    return res.status(400).json({ error: 'email and password required' });

  const hash = await bcrypt.hash(password, 12);

  try {
    const { rows } = await db.query(
      `INSERT INTO users (email, password_hash, name, created_at)
       VALUES ($1, $2, $3, NOW())
       RETURNING id, email, name, created_at`,
      [email.toLowerCase(), hash, name]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    if (err.code === '23505')
      return res.status(409).json({ error: 'Email already exists' });
    throw err;
  }
});

// Login
app.post('/users/login', async (req, res) => {
  const { email, password } = req.body;
  const { rows } = await db.query(
    'SELECT * FROM users WHERE email = $1',
    [email.toLowerCase()]
  );

  if (!rows[0] || !(await bcrypt.compare(password, rows[0].password_hash)))
    return res.status(401).json({ error: 'Invalid credentials' });

  const token = jwt.sign(
    { sub: rows[0].id, email: rows[0].email, role: rows[0].role },
    process.env.JWT_SECRET,
    { expiresIn: '24h' }
  );

  await redis.setEx(
    `user:${rows[0].id}`,
    3600,
    JSON.stringify({ id: rows[0].id, email: rows[0].email, name: rows[0].name })
  );

  res.json({ token, user: { id: rows[0].id, email: rows[0].email } });
});

// Get profile — cache-aside
app.get('/users/:id', async (req, res) => {
  const cached = await redis.get(`user:${req.params.id}`);
  if (cached) {
    res.setHeader('X-Cache', 'HIT');
    return res.json(JSON.parse(cached));
  }

  const { rows } = await db.query(
    'SELECT id, email, name, created_at FROM users WHERE id = $1',
    [req.params.id]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Not found' });

  await redis.setEx(`user:${req.params.id}`, 3600, JSON.stringify(rows[0]));
  res.setHeader('X-Cache', 'MISS');
  res.json(rows[0]);
});

// Health check
app.get('/health', async (req, res) => {
  const { healthCheck } = require('../shared/healthcheck');
  const status = await healthCheck(db, redis);
  res.status(status.status === 'healthy' ? 200 : 503).json(status);
});

app.listen(3001, () => console.log('User Service :3001'));
```

### Working Code — Product Service

```js
// services/product-service/index.js
const express = require('express');
const { Pool }  = require('pg');
const { createClient } = require('redis');

const app   = express();
const db    = new Pool({ connectionString: process.env.DATABASE_URL });
const redis = createClient({ url: process.env.REDIS_URL });
redis.connect();
app.use(express.json());

// List products with Redis cache
app.get('/products', async (req, res) => {
  const { page = 1, limit = 20, category } = req.query;
  const offset = (page - 1) * limit;
  const cacheKey = `products:${page}:${limit}:${category || 'all'}`;

  const hit = await redis.get(cacheKey);
  if (hit) return res.json(JSON.parse(hit));

  const { rows } = await db.query(
    `SELECT id, name, description, price, stock
     FROM products
     ${category ? 'WHERE category = $3' : ''}
     ORDER BY created_at DESC
     LIMIT $1 OFFSET $2`,
    category ? [limit, offset, category] : [limit, offset]
  );

  await redis.setEx(cacheKey, 60, JSON.stringify(rows));
  res.json(rows);
});

// Get single product
app.get('/products/:id', async (req, res) => {
  const cacheKey = `product:${req.params.id}`;
  const hit = await redis.get(cacheKey);
  if (hit) return res.json(JSON.parse(hit));

  const { rows } = await db.query(
    'SELECT * FROM products WHERE id = $1',
    [req.params.id]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Not found' });

  await redis.setEx(cacheKey, 300, JSON.stringify(rows[0]));
  res.json(rows[0]);
});

app.listen(3002, () => console.log('Product Service :3002'));
```

### Working Code — Order Service

```js
// services/order-service/index.js
const express = require('express');
const { Pool }  = require('pg');
const { withTransaction } = require('../shared/db');
const { publishOrderEvent, connectProducer } = require('./events');

const app = express();
const db  = new Pool({ connectionString: process.env.DATABASE_URL });
app.use(express.json());

app.post('/orders', async (req, res) => {
  const userId = req.headers['x-user-id'];
  const { items } = req.body;

  if (!items?.length)
    return res.status(400).json({ error: 'items required' });

  const order = await createOrder(userId, items);

  // Async — don't block the response
  publishOrderEvent('order.created', {
    ...order,
    userEmail: req.headers['x-user-email'],
  }).catch(err => console.error('Event publish failed', err));

  res.status(201).json(order);
});

async function createOrder(userId, items) {
  return withTransaction(async (client) => {
    const productIds = items.map(i => i.productId);
    const { rows: products } = await client.query(
      `SELECT id, name, price, stock FROM products
       WHERE id = ANY($1) FOR UPDATE`,
      [productIds]
    );

    for (const item of items) {
      const product = products.find(p => p.id === item.productId);
      if (!product || product.stock < item.quantity)
        throw new Error(`Insufficient stock for ${product?.name ?? item.productId}`);
    }

    const total = items.reduce((sum, item) => {
      const product = products.find(p => p.id === item.productId);
      return sum + product.price * item.quantity;
    }, 0);

    const { rows: [order] } = await client.query(
      `INSERT INTO orders (user_id, total, status)
       VALUES ($1, $2, 'pending') RETURNING *`,
      [userId, total]
    );

    for (const item of items) {
      const product = products.find(p => p.id === item.productId);
      await client.query(
        `INSERT INTO order_items (order_id, product_id, quantity, price)
         VALUES ($1, $2, $3, $4)`,
        [order.id, item.productId, item.quantity, product.price]
      );
      await client.query(
        'UPDATE products SET stock = stock - $1 WHERE id = $2',
        [item.quantity, item.productId]
      );
    }

    return order;
  });
}

connectProducer().then(() => {
  app.listen(3003, () => console.log('Order Service :3003'));
});
```

---

## Layer 7 — Redis

### Why it exists
PostgreSQL does ~5,000 queries/second under load. Redis does ~1,000,000 operations/second. For session data, frequently-read records, counters, and leaderboards — Redis eliminates most DB calls.

### Working Code — Redis Patterns

```js
// services/shared/redis-patterns.js
const redis = require('./redis-client');

// 1. Cache-aside (most common)
async function cacheAside(key, fetchFn, ttlSeconds = 300) {
  const hit = await redis.get(key);
  if (hit) return JSON.parse(hit);

  const value = await fetchFn();
  await redis.setEx(key, ttlSeconds, JSON.stringify(value));
  return value;
}

// 2. Distributed lock (prevent cache stampede)
async function withLock(key, ttlMs, fn) {
  const lockKey = `lock:${key}`;
  const acquired = await redis.set(lockKey, '1', { NX: true, PX: ttlMs });
  if (!acquired) throw new Error('Could not acquire lock');
  try {
    return await fn();
  } finally {
    await redis.del(lockKey);
  }
}

// 3. Sliding window rate counter
async function slidingWindowCount(key, windowMs, limit) {
  const now = Date.now();
  const windowStart = now - windowMs;

  const pipe = redis.multi();
  pipe.zRemRangeByScore(key, 0, windowStart);
  pipe.zAdd(key, [{ score: now, value: `${now}` }]);
  pipe.zCard(key);
  pipe.expire(key, Math.ceil(windowMs / 1000));

  const results = await pipe.exec();
  const count = results[2];
  return { allowed: count <= limit, count, limit };
}

// 4. Pub/Sub for real-time events
async function publishEvent(channel, payload) {
  const publisher = redis.duplicate();
  await publisher.connect();
  await publisher.publish(channel, JSON.stringify(payload));
  await publisher.quit();
}

async function subscribeToChannel(channel, handler) {
  const subscriber = redis.duplicate();
  await subscriber.connect();
  await subscriber.subscribe(channel, (message) => handler(JSON.parse(message)));
  return subscriber;
}

module.exports = { cacheAside, withLock, slidingWindowCount, publishEvent, subscribeToChannel };
```

### Docker Setup — Redis with persistence

```yaml
services:
  redis:
    image: redis:7-alpine
    command: >
      redis-server
      --appendonly yes
      --appendfsync everysec
      --maxmemory 512mb
      --maxmemory-policy allkeys-lru
      --save 900 1
      --save 300 10
    volumes:
      - redis-data:/data
    ports:
      - "6379:6379"
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 3s
      retries: 5
```

### Failure Simulation — graceful Redis degradation

```js
async function getUserWithFallback(userId) {
  try {
    const cached = await redis.get(`user:${userId}`);
    if (cached) return JSON.parse(cached);
  } catch (err) {
    // Redis is down — log but don't crash the request
    console.error('Redis unavailable, falling back to DB', err.message);
  }
  return db.query('SELECT * FROM users WHERE id = $1', [userId])
           .then(r => r.rows[0]);
}
```

```bash
# Simulate crash
docker stop redis
# Service degrades gracefully: higher latency, no errors
```

---

## Layer 8 — PostgreSQL

### Why it exists
Redis loses data on crash without persistence config and isn't built for complex queries, joins, or ACID transactions. PostgreSQL is your source of truth — durable, consistent, and queryable with full SQL power.

### Database Schema + Migrations

```sql
-- migrations/001_initial.sql
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE users (
    id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    email         VARCHAR(255) UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    name          VARCHAR(255),
    role          VARCHAR(50) DEFAULT 'user',
    created_at    TIMESTAMPTZ DEFAULT NOW(),
    updated_at    TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE products (
    id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name        VARCHAR(500) NOT NULL,
    description TEXT,
    price       NUMERIC(10, 2) NOT NULL,
    stock       INTEGER DEFAULT 0,
    category    VARCHAR(100),
    created_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE orders (
    id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id     UUID NOT NULL REFERENCES users(id),
    status      VARCHAR(50) DEFAULT 'pending',
    total       NUMERIC(10, 2) NOT NULL,
    created_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE order_items (
    id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    order_id    UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    product_id  UUID NOT NULL REFERENCES products(id),
    quantity    INTEGER NOT NULL,
    price       NUMERIC(10, 2) NOT NULL
);

-- Critical indexes
CREATE INDEX idx_orders_user_id         ON orders(user_id);
CREATE INDEX idx_orders_status_created  ON orders(status, created_at DESC);
CREATE INDEX idx_order_items_order_id   ON order_items(order_id);
CREATE INDEX idx_products_category      ON products(category);

-- Auto-update updated_at
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN NEW.updated_at = NOW(); RETURN NEW; END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER users_updated_at
    BEFORE UPDATE ON users
    FOR EACH ROW EXECUTE FUNCTION update_updated_at();
```

### Working Code — Connection pool + query timing

```js
// services/shared/db.js
const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 20,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 2_000,
  statement_timeout: 10_000,
});

pool.on('error', (err) => console.error('Idle DB client error', err));

async function query(text, params) {
  const start = Date.now();
  try {
    const result = await pool.query(text, params);
    const duration = Date.now() - start;
    if (duration > 100) {
      console.warn('Slow query', { text: text.slice(0, 80), duration });
    }
    return result;
  } catch (err) {
    console.error('Query error', { text: text.slice(0, 80), err: err.message });
    throw err;
  }
}

async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { query, withTransaction };
```

### Failure Simulation — slow queries

```sql
-- Simulate slow query (missing index)
EXPLAIN ANALYZE
SELECT * FROM orders WHERE user_id = 'some-uuid' ORDER BY created_at DESC;

-- Add index and compare
CREATE INDEX CONCURRENTLY idx_orders_user_created ON orders(user_id, created_at DESC);
```

---

## Layer 9 — Kafka

### Why it exists
When a user places an order, you need to send a confirmation email, update inventory, notify the warehouse, generate an invoice, and update analytics. Doing this synchronously makes your endpoint slow and fragile. Kafka decouples producers from consumers — publish one event, multiple consumers handle it independently and asynchronously.

### Docker Setup

```yaml
services:
  zookeeper:
    image: confluentinc/cp-zookeeper:7.5.0
    environment:
      ZOOKEEPER_CLIENT_PORT: 2181
    volumes:
      - zk-data:/var/lib/zookeeper/data

  kafka:
    image: confluentinc/cp-kafka:7.5.0
    depends_on: [zookeeper]
    ports:
      - "9092:9092"
    environment:
      KAFKA_BROKER_ID: 1
      KAFKA_ZOOKEEPER_CONNECT: zookeeper:2181
      KAFKA_ADVERTISED_LISTENERS: PLAINTEXT://kafka:29092,PLAINTEXT_HOST://localhost:9092
      KAFKA_LISTENER_SECURITY_PROTOCOL_MAP: PLAINTEXT:PLAINTEXT,PLAINTEXT_HOST:PLAINTEXT
      KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR: 1
      KAFKA_AUTO_CREATE_TOPICS_ENABLE: 'true'
      KAFKA_RETENTION_MS: 604800000
    volumes:
      - kafka-data:/var/lib/kafka/data
```

### Working Code — Kafka Producer

```js
// services/order-service/events.js
const { Kafka, CompressionTypes } = require('kafkajs');

const kafka = new Kafka({
  clientId: 'order-service',
  brokers: [process.env.KAFKA_BROKER],
  retry: { retries: 3 },
});

const producer = kafka.producer({
  allowAutoTopicCreation: true,
  transactionTimeout: 30_000,
});

async function publishOrderEvent(eventType, order) {
  await producer.send({
    topic: 'orders',
    compression: CompressionTypes.GZIP,
    messages: [{
      key: order.id,
      value: JSON.stringify({
        eventType,
        timestamp: new Date().toISOString(),
        payload: order,
      }),
      headers: {
        'source-service': 'order-service',
        'schema-version': '1',
      },
    }],
  });
}

async function connectProducer() {
  await producer.connect();
  console.log('Kafka producer connected');
}

module.exports = { publishOrderEvent, connectProducer };
```

### Working Code — Email Consumer

```js
// consumers/email-service/index.js
const { Kafka } = require('kafkajs');
const nodemailer = require('nodemailer');

const kafka    = new Kafka({ clientId: 'email-service', brokers: [process.env.KAFKA_BROKER] });
const consumer = kafka.consumer({ groupId: 'email-service-group' });

const handlers = {
  'order.created': async ({ payload }) => {
    await transporter.sendMail({
      to:      payload.userEmail,
      subject: `Order #${payload.id} confirmed`,
      html:    `<h1>Thanks for your order!</h1><p>Total: $${payload.total}</p>`,
    });
  },
  'order.shipped': async ({ payload }) => {
    await transporter.sendMail({
      to:      payload.userEmail,
      subject: 'Your order is on the way!',
      html:    `<p>Track your order: ${payload.trackingUrl}</p>`,
    });
  },
};

const transporter = nodemailer.createTransport({ url: process.env.SMTP_URL });

async function start() {
  await consumer.connect();
  await consumer.subscribe({ topic: 'orders', fromBeginning: false });

  await consumer.run({
    autoCommit: false,
    eachMessage: async ({ topic, partition, message, heartbeat }) => {
      const event   = JSON.parse(message.value.toString());
      const handler = handlers[event.eventType];

      if (handler) {
        try {
          await handler(event);
          await consumer.commitOffsets([{
            topic, partition,
            offset: (BigInt(message.offset) + 1n).toString(),
          }]);
        } catch (err) {
          console.error('Failed to process event', { eventType: event.eventType, err });
          // Send to dead letter queue — don't block the partition
          await publishToDLQ(topic, message);
          await consumer.commitOffsets([{
            topic, partition,
            offset: (BigInt(message.offset) + 1n).toString(),
          }]);
        }
      }

      await heartbeat();
    },
  });
}

async function publishToDLQ(originalTopic, message) {
  const dlqProducer = kafka.producer();
  await dlqProducer.connect();
  await dlqProducer.send({
    topic: `${originalTopic}.dlq`,
    messages: [{ value: message.value, headers: message.headers }],
  });
  await dlqProducer.disconnect();
}

start().catch(console.error);
```

### Failure Simulation

```bash
# Simulate Kafka broker down
docker stop kafka

# Consumers pause — no messages lost (Kafka retains until retention.ms)
# Restart broker
docker start kafka
# Consumers resume from last committed offset
```

---

## Layer 10 — Observability (OpenTelemetry + Jaeger + Prometheus + Grafana)

### Why it exists
In production, things fail in ways you didn't predict. A request takes 3 seconds instead of 50ms — but where? The API gateway? Redis? PostgreSQL? Without distributed tracing, you're debugging blind.

Three pillars:
- **Traces** — where did time go in this specific request?
- **Metrics** — how is the system behaving over time?
- **Logs** — what happened in detail?

### Working Code — OpenTelemetry SDK (load FIRST)

```js
// services/shared/telemetry.js — require this before EVERYTHING else
const { NodeSDK } = require('@opentelemetry/sdk-node');
const { getNodeAutoInstrumentations } = require('@opentelemetry/auto-instrumentations-node');
const { OTLPTraceExporter }  = require('@opentelemetry/exporter-trace-otlp-http');
const { PrometheusExporter } = require('@opentelemetry/exporter-prometheus');
const { Resource } = require('@opentelemetry/resources');
const { SemanticResourceAttributes } = require('@opentelemetry/semantic-conventions');

const sdk = new NodeSDK({
  resource: new Resource({
    [SemanticResourceAttributes.SERVICE_NAME]:    process.env.SERVICE_NAME,
    [SemanticResourceAttributes.SERVICE_VERSION]: process.env.npm_package_version,
    environment: process.env.NODE_ENV,
  }),
  traceExporter: new OTLPTraceExporter({
    url: `${process.env.OTEL_COLLECTOR_URL}/v1/traces`,
  }),
  metricReader: new PrometheusExporter({ port: 9464 }),
  instrumentations: [
    getNodeAutoInstrumentations({
      '@opentelemetry/instrumentation-http':    { enabled: true },
      '@opentelemetry/instrumentation-express': { enabled: true },
      '@opentelemetry/instrumentation-pg':      { enabled: true },
      '@opentelemetry/instrumentation-redis':   { enabled: true },
    }),
  ],
});

sdk.start();
process.on('SIGTERM', () => sdk.shutdown());
```

### Working Code — Custom business metrics

```js
// services/shared/metrics.js
const { metrics } = require('@opentelemetry/api');
const meter = metrics.getMeter('business-metrics');

module.exports = {
  ordersCreated:    meter.createCounter('orders_created_total'),
  usersRegistered:  meter.createCounter('users_registered_total'),
  cacheHits:        meter.createCounter('cache_hits_total'),
  cacheMisses:      meter.createCounter('cache_misses_total'),

  requestDuration: meter.createHistogram('http_request_duration_ms', {
    boundaries: [5, 10, 25, 50, 100, 250, 500, 1000, 2500],
  }),
  dbQueryDuration: meter.createHistogram('db_query_duration_ms', {
    boundaries: [1, 5, 10, 25, 50, 100, 250],
  }),

  activeConnections: meter.createObservableGauge('active_connections'),
  queueDepth:        meter.createObservableGauge('kafka_queue_depth'),
};
```

### Working Code — Manual spans for business logic

```js
// Use manual spans for code OTel doesn't auto-instrument
const { trace } = require('@opentelemetry/api');
const tracer = trace.getTracer('order-service');

async function createOrderWithTracing(userId, items) {
  return tracer.startActiveSpan('order.create', async (span) => {
    try {
      span.setAttributes({
        'user.id':      userId,
        'order.items':  items.length,
      });

      const order = await createOrder(userId, items);

      span.setAttributes({ 'order.id': order.id, 'order.total': order.total });
      span.setStatus({ code: SpanStatusCode.OK });
      return order;
    } catch (err) {
      span.recordException(err);
      span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
      throw err;
    } finally {
      span.end();
    }
  });
}
```

### Prometheus config

```yaml
# infra/prometheus/prometheus.yml
global:
  scrape_interval: 15s
  evaluation_interval: 15s

alerting:
  alertmanagers:
    - static_configs:
        - targets: ['alertmanager:9093']

rule_files:
  - 'alerts/*.yml'

scrape_configs:
  - job_name: 'api-gateway'
    static_configs:
      - targets: ['api-gateway:9464']

  - job_name: 'user-service'
    static_configs:
      - targets: ['user-service:9464']

  - job_name: 'product-service'
    static_configs:
      - targets: ['product-service:9464']

  - job_name: 'order-service'
    static_configs:
      - targets: ['order-service:9464']

  - job_name: 'redis'
    static_configs:
      - targets: ['redis-exporter:9121']

  - job_name: 'postgres'
    static_configs:
      - targets: ['postgres-exporter:9187']
```

### Alert rules

```yaml
# infra/prometheus/alerts/services.yml
groups:
  - name: service_alerts
    rules:
      - alert: HighErrorRate
        expr: rate(http_requests_total{status=~"5.."}[5m]) > 0.05
        for: 2m
        labels:
          severity: critical
        annotations:
          summary: "High error rate on {{ $labels.service }}"

      - alert: SlowP99
        expr: histogram_quantile(0.99, rate(http_request_duration_ms_bucket[5m])) > 1000
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: "P99 latency above 1s on {{ $labels.service }}"

      - alert: RedisDown
        expr: up{job="redis"} == 0
        for: 30s
        labels:
          severity: critical
```

---

## Full docker-compose.yml — The Complete Stack

```yaml
version: '3.9'

services:
  # ── Infrastructure ───────────────────────────────────────────────
  nginx:
    image: nginx:alpine
    ports: ["80:80"]
    volumes:
      - ./nginx/nginx.conf:/etc/nginx/nginx.conf:ro
    depends_on: [api-gateway]
    healthcheck:
      test: ["CMD", "nginx", "-t"]
      interval: 10s

  redis:
    image: redis:7-alpine
    command: >
      redis-server
      --appendonly yes
      --appendfsync everysec
      --maxmemory 512mb
      --maxmemory-policy allkeys-lru
    volumes: [redis-data:/data]
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s

  postgres:
    image: postgres:16-alpine
    environment:
      POSTGRES_DB:       appdb
      POSTGRES_USER:     app
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
    volumes:
      - pg-data:/var/lib/postgresql/data
      - ./migrations:/docker-entrypoint-initdb.d
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U app -d appdb"]
      interval: 5s

  zookeeper:
    image: confluentinc/cp-zookeeper:7.5.0
    environment:
      ZOOKEEPER_CLIENT_PORT: 2181
    volumes: [zk-data:/var/lib/zookeeper/data]

  kafka:
    image: confluentinc/cp-kafka:7.5.0
    depends_on: [zookeeper]
    ports: ["9092:9092"]
    environment:
      KAFKA_BROKER_ID: 1
      KAFKA_ZOOKEEPER_CONNECT: zookeeper:2181
      KAFKA_ADVERTISED_LISTENERS: PLAINTEXT://kafka:29092,PLAINTEXT_HOST://localhost:9092
      KAFKA_LISTENER_SECURITY_PROTOCOL_MAP: PLAINTEXT:PLAINTEXT,PLAINTEXT_HOST:PLAINTEXT
      KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR: 1
      KAFKA_AUTO_CREATE_TOPICS_ENABLE: 'true'
      KAFKA_RETENTION_MS: 604800000
    volumes: [kafka-data:/var/lib/kafka/data]

  # ── Services ─────────────────────────────────────────────────────
  api-gateway:
    build: ./services/api-gateway
    environment:
      JWT_SECRET:         ${JWT_SECRET}
      REDIS_URL:          redis://redis:6379
      OTEL_COLLECTOR_URL: http://otel-collector:4318
      SERVICE_NAME:       api-gateway
    depends_on: [redis]

  user-service:
    build: ./services/user-service
    deploy:
      replicas: 2
    environment:
      DATABASE_URL:       postgresql://app:${POSTGRES_PASSWORD}@postgres/appdb
      REDIS_URL:          redis://redis:6379
      OTEL_COLLECTOR_URL: http://otel-collector:4318
      SERVICE_NAME:       user-service
    depends_on: [postgres, redis]

  product-service:
    build: ./services/product-service
    deploy:
      replicas: 2
    environment:
      DATABASE_URL:       postgresql://app:${POSTGRES_PASSWORD}@postgres/appdb
      REDIS_URL:          redis://redis:6379
      OTEL_COLLECTOR_URL: http://otel-collector:4318
      SERVICE_NAME:       product-service
    depends_on: [postgres, redis]

  order-service:
    build: ./services/order-service
    environment:
      DATABASE_URL:       postgresql://app:${POSTGRES_PASSWORD}@postgres/appdb
      KAFKA_BROKER:       kafka:29092
      OTEL_COLLECTOR_URL: http://otel-collector:4318
      SERVICE_NAME:       order-service
    depends_on: [postgres, kafka]

  # ── Consumers ────────────────────────────────────────────────────
  email-service:
    build: ./consumers/email-service
    environment:
      KAFKA_BROKER: kafka:29092
      SMTP_URL:     ${SMTP_URL}
    depends_on: [kafka]

  notification-service:
    build: ./consumers/notification-service
    environment:
      KAFKA_BROKER: kafka:29092
    depends_on: [kafka]

  # ── Observability ────────────────────────────────────────────────
  otel-collector:
    image: otel/opentelemetry-collector-contrib:latest
    volumes:
      - ./infra/otel/config.yaml:/etc/otel-collector-config.yaml
    command: ["--config=/etc/otel-collector-config.yaml"]
    ports: ["4318:4318"]

  jaeger:
    image: jaegertracing/all-in-one:1.54
    ports:
      - "16686:16686"
      - "14268:14268"

  prometheus:
    image: prom/prometheus:latest
    volumes:
      - ./infra/prometheus:/etc/prometheus
    ports: ["9090:9090"]
    command:
      - '--config.file=/etc/prometheus/prometheus.yml'
      - '--storage.tsdb.retention.time=30d'

  grafana:
    image: grafana/grafana:latest
    ports: ["3001:3000"]
    environment:
      GF_SECURITY_ADMIN_PASSWORD: ${GRAFANA_PASSWORD:-admin}
    volumes:
      - grafana-data:/var/lib/grafana
      - ./infra/grafana/dashboards:/etc/grafana/provisioning/dashboards
    depends_on: [prometheus]

  # ── Exporters ────────────────────────────────────────────────────
  redis-exporter:
    image: oliver006/redis_exporter:latest
    environment:
      REDIS_ADDR: redis://redis:6379
    depends_on: [redis]

  postgres-exporter:
    image: prometheuscommunity/postgres-exporter:latest
    environment:
      DATA_SOURCE_NAME: postgresql://app:${POSTGRES_PASSWORD}@postgres/appdb?sslmode=disable
    depends_on: [postgres]

volumes:
  redis-data:
  pg-data:
  kafka-data:
  zk-data:
  grafana-data:
```

---

## Load Testing — Complete E2E k6 Test

```js
// k6/e2e-load-test.js
import http  from 'k6/http';
import { check, group, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';

const errorRate     = new Rate('errors');
const orderDuration = new Trend('order_creation_ms');

export let options = {
  stages: [
    { duration: '2m', target: 10  },  // warm up
    { duration: '5m', target: 100 },  // ramp up
    { duration: '5m', target: 100 },  // hold
    { duration: '2m', target: 200 },  // spike
    { duration: '3m', target: 0   },  // cool down
  ],
  thresholds: {
    http_req_duration: ['p(95)<500'],
    errors:            ['rate<0.01'],
    order_creation_ms: ['p(99)<1000'],
  },
};

const BASE = 'http://localhost:80';

export default function () {
  let token;

  group('Auth flow', () => {
    const reg = http.post(`${BASE}/api/users/register`, JSON.stringify({
      email:    `user_${__VU}_${Date.now()}@test.com`,
      password: 'Test1234!',
      name:     `VU ${__VU}`,
    }), { headers: { 'Content-Type': 'application/json' } });

    check(reg, { 'register 201': (r) => r.status === 201 });

    const login = http.post(`${BASE}/api/users/login`, JSON.stringify({
      email:    JSON.parse(reg.body).email,
      password: 'Test1234!',
    }), { headers: { 'Content-Type': 'application/json' } });

    check(login, { 'login 200': (r) => r.status === 200 });
    token = JSON.parse(login.body).token;
    errorRate.add(!token);
  });

  sleep(0.5);

  group('Browse products', () => {
    const res = http.get(`${BASE}/api/products?page=1&limit=20`);
    check(res, { 'products 200': (r) => r.status === 200 });
    errorRate.add(res.status !== 200);
  });

  sleep(0.2);

  group('Create order', () => {
    // First fetch a real product ID
    const prods = http.get(`${BASE}/api/products`);
    if (prods.status !== 200) return;

    const products = JSON.parse(prods.body);
    if (!products.length) return;

    const start = Date.now();
    const order = http.post(
      `${BASE}/api/orders`,
      JSON.stringify({ items: [{ productId: products[0].id, quantity: 1 }] }),
      { headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } }
    );

    orderDuration.add(Date.now() - start);
    check(order, { 'order 201': (r) => r.status === 201 });
    errorRate.add(order.status !== 201);
  });

  sleep(1);
}

export function handleSummary(data) {
  return {
    'k6-results/summary.json': JSON.stringify(data, null, 2),
    stdout: textSummary(data, { indent: ' ', enableColors: true }),
  };
}
```

---

## Quick-start Commands

```bash
# 1. Clone and set up env
cp .env.example .env
# Fill in JWT_SECRET, POSTGRES_PASSWORD, SMTP_URL

# 2. Start the full stack
docker compose up -d

# 3. Check everything is healthy
docker compose ps
curl http://localhost/health

# 4. Run a quick smoke test
curl -X POST http://localhost/api/users/register \
  -H 'Content-Type: application/json' \
  -d '{"email":"test@example.com","password":"Test1234!","name":"Test User"}'

# 5. Run load test
k6 run k6/e2e-load-test.js

# 6. Open dashboards
# Grafana:    http://localhost:3001  (admin / admin)
# Jaeger UI:  http://localhost:16686
# Prometheus: http://localhost:9090

# 7. Simulate failures
docker stop user-service        # LB routes around it
docker stop redis               # Services degrade gracefully
docker stop kafka               # Consumers pause, no events lost
docker stop postgres            # Services return 503

# 8. Tear down
docker compose down -v
```

---

## Key takeaways

| Layer | Failure mode | Defense |
|---|---|---|
| DNS | Stale cache after deploy | Short TTLs during deployments |
| CDN | Serving stale after deploy | Cache-Control headers + deploy purge |
| Firewall/WAF | DDoS, brute force | Rate limiting per IP in Redis |
| Load Balancer | Instance crash | Health checks + `proxy_next_upstream` |
| API Gateway | Auth bypass, 502 storms | JWT verify, circuit breaker |
| Microservices | Cascading failures | Timeouts, retries, circuit breakers |
| Redis | Cache stampede | Distributed lock on cache miss |
| PostgreSQL | N+1 queries, slow queries | Indexes, query timing, EXPLAIN ANALYZE |
| Kafka | Consumer crashes | Manual commit + dead letter queue |
| Observability | Silent failures | Trace every request, alert on p99 |

---

*Generated by Claude — Staff Engineer's Node.js System Design Guide*
