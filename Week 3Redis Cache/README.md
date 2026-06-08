# Week 3 — Redis Cache (Cache-Aside Pattern)

> **Goal:** Drop read latency for `GET /products/:id` by serving hot reads from Redis instead of Postgres, and *prove* the win with a side-by-side k6 load test.

---

## 1. Why does this exist

In Week 1, the product-service held products in **process memory**. That gave us sub-millisecond reads — and a hard ceiling of 1 replica (any new replica has a different map; horizontal scaling becomes impossible).

In Week 2-style realism, the product catalog lives in **Postgres** so every replica sees the same data. The trade-off: every `GET /products/:id` now costs a network round-trip + query parse + table scan (or index lookup) on a separate machine. Under load, that round-trip dominates the response time, the connection pool saturates, and the service becomes a noisy neighbour to other services sharing the database.

**The cache exists to break that trade-off**: keep the canonical data in Postgres, but copy hot reads into a much faster in-memory store (Redis) that sits on the same network as the application, so we can serve most reads without touching Postgres at all.

### What changes
- Adds 2 services to the stack: `postgres` (16-alpine) and `redis` (7-alpine)
- `product-service` now connects to both; read path goes Redis-first, Postgres-on-miss
- New env vars: `CACHE_ENABLED`, `CACHE_TTL_SECONDS`, `REDIS_URL`, `DATABASE_URL`
- New `/api/products/:id/cache` admin endpoint to inspect / delete a single cache entry
- 4 new Prometheus metrics: `cache_hits_total`, `cache_misses_total`, `cache_errors_total`, `cache_hit_ratio`

---

## 2. Real-world problem

> "Our product detail page takes ~150 ms on the 95th percentile. Most users see the same ~10 products. We have 8 application replicas hitting one Postgres primary. CPU on the database is fine, but `pg_stat_activity` shows thousands of idle-in-transaction rows from product-service. The PM wants < 50 ms p95. We can't change the page; we need to drop the read latency without changing Postgres."

**Symptoms without cache:** p95 latency dominated by DB round-trip, connection-pool exhaustion under traffic spikes, slow failure recovery when Postgres is slow (every request waits).

**Symptoms if we just add replicas:** more load on the same Postgres, the bottleneck moves but doesn't go away.

**Solution: cache-aside.** On a hit, the read doesn't even leave the machine's network. On a miss, we go to Postgres *once*, then store the result in Redis with a TTL. Future reads hit the cache.

### Why not write-through?
- Couples write latency to cache availability
- Two writes per change → harder to keep consistent
- Cache-aside: the cache is **read-only** from the app's perspective; the DB is still the source of truth. Simpler mental model.

### Why not just put everything in Redis?
- Redis persistence is best-effort (RDB snapshot + AOF; not ACID)
- No rich querying, no joins, no proper indexing
- Cache is for **hot data**, not the system of record

---

## 3. Architecture

```
                   ┌──────────────┐
                   │   Gateway    │   :8080  (api/* → service:port)
                   └──────┬───────┘
                          │  /api/products/:id
                          ▼
                   ┌──────────────┐
                   │ product-svc  │   :3002  (Node.js + Express)
                   │              │
                   │ 1. GET Redis │──── miss? ──┐
                   │ 2. cache.set │             │
                   │ 3. GET PG    │◀────────────┘
                   └──────┬───────┘
            ┌─────────────┴────────────┐
            ▼                          ▼
     ┌─────────────┐            ┌──────────────┐
     │   Redis 7   │            │ Postgres 16  │
     │   :6379     │            │   :5432      │
     │ AOF + LRU   │            │ products tbl │
     └─────────────┘            └──────────────┘
```

### Read path (cache-aside)
```
GET /products/p-001
  │
  ├─► Redis: GET product:p-001
  │     │
  │     ├─ HIT  → return cached JSON, X-Cache: HIT
  │     │
  │     └─ MISS → Postgres: SELECT * FROM products WHERE id = $1
  │                  │
  │                  ├─ not found → 404, X-Cache: MISS
  │                  │
  │                  └─ found → Redis: SETEX product:p-001 300 <json>
  │                              return JSON, X-Cache: MISS
```

### Write path
**Not implemented in Week 3.** Writes still go through `POST /api/orders` (which creates an order in Postgres, no product mutation). A write would: 1) `UPDATE products`, 2) `DEL product:<id>` in Redis (cache invalidation, not update). See §11 for write-through vs write-behind trade-offs.

---

## 4. Docker setup

Two new services, two new env vars, one new `depends_on` chain. Everything else from Week 1 is unchanged.

```yaml
# mini-amazon/docker-compose.yml (additions)

  postgres:
    image: postgres:16-alpine
    environment:
      POSTGRES_USER: app
      POSTGRES_PASSWORD: apppass
      POSTGRES_DB: appdb
    volumes:
      - pg-data:/var/lib/postgresql/data
      - ./postgres/init:/docker-entrypoint-initdb.d:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U app -d appdb"]
      interval: 5s
      timeout: 3s
      retries: 10
    networks: [mini-amazon-net]

  redis:
    image: redis:7-alpine
    command: ["redis-server", "--appendonly", "yes", "--maxmemory", "256mb", "--maxmemory-policy", "allkeys-lru"]
    volumes:
      - redis-data:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 3s
      retries: 10
    networks: [mini-amazon-net]

  product-service:
    # ... unchanged except:
    environment:
      DATABASE_URL: postgresql://app:apppass@postgres:5432/appdb
      REDIS_URL:    redis://redis:6379
      CACHE_ENABLED: ${CACHE_ENABLED:-true}
      CACHE_TTL_SECONDS: ${CACHE_TTL_SECONDS:-300}
    depends_on:
      postgres: { condition: service_healthy }
      redis:    { condition: service_healthy }

volumes:
  pg-data:
  redis-data:
```

### Schema (`postgres/init/001_products.sql`)
```sql
CREATE TABLE products (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT,
  price       NUMERIC(10,2) NOT NULL,
  stock       INTEGER NOT NULL DEFAULT 0,
  category    TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO products (id, name, description, price, stock, category) VALUES
  ('p-001', 'Mechanical Keyboard', 'Hot-swappable switches, RGB backlight', 129.99, 42, 'electronics'),
  ('p-002', 'Wireless Mouse',      'Bluetooth + 2.4GHz, 6-button',          49.99,  120, 'electronics'),
  ('p-003', '27" 4K Monitor',      'IPS panel, 60Hz, USB-C hub',           349.00,  18, 'electronics'),
  ('p-004', 'USB-C Hub',           '7-in-1, 100W PD passthrough',           59.00,  75, 'accessories'),
  ('p-005', 'Webcam 1080p',        'Auto-focus, built-in mic',              79.99,  60, 'electronics'),
  ('p-006', 'Desk Lamp',           'Adjustable colour temperature',         39.50,  90, 'home-office'),
  ('p-007', 'Standing Desk',       'Electric, 120x60cm, memory presets',   399.00,  12, 'furniture'),
  ('p-008', 'Office Chair',        'Mesh back, lumbar support, 4D armrests',299.00,  24, 'furniture');
```

### Why `command` for Redis instead of `redis.conf`?
In dev / a single-container demo, command-line flags are enough. In prod, mount a `redis.conf` and reference it — you'll want `maxmemory-samples 10`, `tcp-keepalive 300`, slow log settings, etc.

### Why AOF + `allkeys-lru`?
- **AOF** (`appendonly yes`): durability on restart. Without it, a Redis crash = total cache loss = thundering herd to Postgres on restart. Even with `everysec` (the default), the chance of losing > 1s of writes is small.
- **`allkeys-lru`**: when memory fills, evict least-recently-used keys. Better than `noeviction` (which errors on writes) for a pure cache.

---

## 5. Folder structure

```
Week 1_Docker_Node.js_Foundation/mini-amazon/
├── docker-compose.yml          ← +postgres, +redis, +env vars, +depends_on
├── .env.example                ← +CACHE_ENABLED, +CACHE_TTL_SECONDS
├── postgres/
│   └── init/
│       └── 001_products.sql    ← NEW: schema + seed
├── product-service/
│   ├── package.json            ← +pg, +redis
│   ├── package-lock.json       ← regenerated
│   └── src/
│       └── index.js            ← REWRITTEN: cache-aside
├── k6/
│   ├── cache-compare.js        ← NEW: hot-product workload
│   └── results/                ← NEW: with-redis.json, without-redis.json
└── scripts/
    ├── compare-latency.ps1     ← NEW: orchestrates the A/B test
    └── show-comparison.ps1     ← NEW: pretty-prints the JSON summary
```

---

## 6. Code walkthrough

`product-service/src/index.js` — the only file that changes. Three pieces.

### 6.1 Connections

```js
// Postgres: a pool, not a single client
const db = new Pool({
  connectionString: DATABASE_URL,
  max: DB_POOL_MAX,                      // 10
  statement_timeout: DB_STATEMENT_TIMEOUT_MS,  // 5s
});

// Redis: one shared client, async connect
const redis = createClient({ url: REDIS_URL });
redis.on('error', (err) => { /* logged, but we keep serving from PG */ });
await redis.connect();
```

The `redis.on('error')` handler is **non-fatal**. The service treats Redis as best-effort: if it's down, we log `cache_errors_total++` and fall through to Postgres. The service stays up.

### 6.2 The cache-aside read

```js
app.get('/products/:id', async (req, res) => {
  const { id } = req.params;

  // 1. Try cache
  const cached = await getProductFromCache(id);
  if (cached) {
    cacheHits++;
    res.setHeader('X-Cache', 'HIT');
    return res.json(cached);
  }

  // 2. Miss → Postgres
  cacheMisses++;
  const product = await getProductFromDb(id);
  if (!product) return res.status(404).json({ error: 'Product not found' });

  // 3. Populate cache (fire-and-forget — don't block the response)
  setProductInCache(id, product).catch(() => {});

  res.setHeader('X-Cache', 'MISS');
  res.json(product);
});
```

Three subtleties:
- **Fire-and-forget cache write.** The user gets their response the instant Postgres replies. The cache populates in the background. This saves ~0.5–2ms per request.
- **`X-Cache` header.** Lets you (and k6 checks, and curl, and Grafana) see HIT vs MISS in flight. The k6 test asserts this.
- **404 doesn't cache.** A negative cache would need a separate short-TTL key (`product:miss:p-001`) — Week 3 doesn't bother because the miss path is rare and cheap.

### 6.3 Graceful degradation

```js
async function getProductFromCache(id) {
  if (!CACHE_ENABLED || !redis || !redisReady) return null;   // cache off → skip
  try {
    return JSON.parse(await redis.get(`product:${id}`));
  } catch (err) {
    cacheErrors++;
    return null;                                                // Redis down → fall through to DB
  }
}
```

The two early-returns are the difference between "cache failure takes down the service" and "cache failure is invisible to users".

### 6.4 Why JSON in Redis, not MessagePack/Protobuf?
Dev simplicity. ~200 bytes per product is fine. If you have 1M products × 5KB each = 5GB in Redis, you'd want binary. For us, the bottleneck is network, not serialization.

---

## 7. Load test

### 7.1 Workload

`k6/cache-compare.js` — 10 virtual users, 30 seconds, all hitting `GET /api/products/p-001` (the "hot product" scenario).

```js
import http from 'k6/http';
import { check } from 'k6';
export const options = {
  vus: 10,
  duration: '30s',
  summaryTrendStats: ['avg','min','med','p(50)','p(90)','p(95)','p(99)','max'],
};
export default function () {
  const res = http.get(`${__ENV.BASE_URL || 'http://localhost:8080'}/api/products/p-001`);
  const xcache = res.headers['x-cache'] || res.headers['X-Cache'];
  check(res, {
    'status 200':          (r) => r.status === 200,
    'has x-cache header':  () => xcache !== undefined,
    'x-cache is HIT/MISS': () => xcache === 'HIT' || xcache === 'MISS',
    'has product id':      (r) => r.json('id') === 'p-001',
  });
}
```

This is the **best case for cache**: 1 unique key, infinite reuse. A mixed workload (8 products, 12.5% each) would show a *smaller* speedup because the working set doesn't fit in cache (well, 8 keys do — but you'd see eviction behaviour).

### 7.2 The A/B test

`scripts/compare-latency.ps1`:
1. `FLUSHALL` Redis (cold start)
2. Restart product-service with `CACHE_ENABLED=true`, wait for healthy
3. Warm up: 5 warm-up requests + 2s settle
4. Run k6 → save `with-redis.json`
5. Repeat with `CACHE_ENABLED=false` → save `without-redis.json`
6. Parse both, print the comparison table

### 7.3 Results (this run, 10 VUs × 30s, single product)

| Phase       | p50 ms | p90 ms | p95 ms | p99 ms | avg ms | RPS  |
|-------------|-------:|-------:|-------:|-------:|-------:|-----:|
| WITH redis  | 124.0  | 216.1  | 253.8  | 310.8  | 141.8  | 66.9 |
| NO redis    | 145.5  | 271.0  | 313.3  | 428.0  | 170.3  | 56.0 |

```
Speedup vs no-cache:  p50 = 1.17 x  p95 = 1.23 x  p99 = 1.38 x  avg = 1.20 x
Throughput gain:      with = 66.9 rps  vs  no = 56.0 rps  (1.19 x more)
Failure rate:         0 in both
```

### 7.4 What this *doesn't* show (and why the number is modest)

The speedup is **1.2x at p50** and **1.4x at p99**. That's smaller than the 5–10x you'd see in textbook examples, because:
- **Postgres is on the same Docker network** (sub-ms RTT). In production, Postgres is often 5–50 ms away → the win scales with the DB RTT.
- **Only 1 product is cached**. A real workload with 1000 products would still hit the same Redis hot path; the only difference is cache-miss on the *first* read of each.
- **The service is on Windows, single replica.** The "no Redis" baseline isn't actually a slow Postgres — it's the same Postgres, just without the network hop avoided.

**What this *does* show:** the p99 is 117 ms lower (428 → 311), and the **shape of the tail is different**. Without cache, p99 ≈ 3× p50. With cache, p99 ≈ 2.5× p50. The cache doesn't just lower the mean, it **tightens the distribution** — which is what your SLO actually cares about.

---

## 8. Failure modes

| What breaks                  | What users see                          | What ops sees                                            | Mitigation |
|------------------------------|-----------------------------------------|----------------------------------------------------------|------------|
| Redis container down         | Same as no-cache (slightly higher p99)  | `cache_errors_total` climbing, `/health` returns 503     | `redis.on('error')` falls through to PG; service stays up |
| Redis returns wrong data     | Stale product info                      | Hard to detect without version checks                    | Short TTL (5 min) bounds staleness; re-fetch on demand |
| Redis OOM (LRU evicts)       | `cache_hit_ratio` drops, more PG load   | `used_memory` near `maxmemory`; `evicted_keys` rises      | Bump `maxmemory`; add replicas; lower TTL on big keys |
| Postgres slow                | Cache hits still fast; misses slow      | `pg_stat_activity` full, `db_queries_total` per request  | Cache buys you time, doesn't fix PG; that's Week 5+ |
| Thundering herd on restart   | Cache cold → every replica hits PG at once | p99 spike, PG connection saturation                    | (See §8.1) |
| Network partition            | Half the requests get 5xx               | Healthcheck goes red                                     | Multi-AZ Redis Sentinel/Cluster; see Week 9 |
| Cache poisoning (bad write)  | All replicas serve bad data             | Logs from set cache                                     | Always set with TTL; never trust a cache value for decisions |

### 8.1 The thundering herd problem

Imagine 5 product-service replicas all restart at once after a deploy. Redis is empty. The first 5 requests to each product all MISS. That's 5× the normal Postgres load, all at the same instant. PG connection pool exhausts, requests time out.

**Mitigations (in increasing complexity):**
1. **Don't flush Redis on deploy** — let entries expire naturally.
2. **Single-flight / request coalescing** — only one request per key reaches PG; the others wait for the in-flight result. (`promise-share` pattern; ~20 LOC.)
3. **Stale-while-revalidate** — return the stale value (if any) and refresh in the background. (Harder; need to keep the old value past TTL.)
4. **Pre-warm the cache** at startup with a known hot set.

Week 3 doesn't implement any of these. The problem only shows up under coordinated restart, which is rare in dev.

---

## 9. Monitoring

### 9.1 Prometheus metrics (added)

```
# HELP cache_hits_total Total cache hits
# TYPE cache_hits_total counter
cache_hits_total{service="product-service"} 4

# HELP cache_misses_total Total cache misses
# TYPE cache_misses_total counter
cache_misses_total{service="product-service"} 1

# HELP cache_errors_total Total cache errors (Redis unavailable etc.)
# TYPE cache_errors_total counter
cache_errors_total{service="product-service"} 0

# HELP cache_hit_ratio Current hit ratio (0..1)
# TYPE cache_hit_ratio gauge
cache_hit_ratio{service="product-service"} 0.8000

# HELP db_queries_total Total Postgres queries
# TYPE db_queries_total counter
db_queries_total{service="product-service"} 1
```

### 9.2 Alerts (Grafana / Alertmanager)

| Metric                              | Condition                       | Severity | Meaning |
|-------------------------------------|---------------------------------|----------|---------|
| `cache_hit_ratio`                   | < 0.80 for 5m                   | warn     | Working set too big for cache, or TTL too short |
| `cache_errors_total`                | rate > 1/s for 1m               | page     | Redis is down or unreachable |
| `db_queries_total`                  | rate > 2× baseline for 5m       | warn     | Cache stopped working, or traffic shifted to cold keys |
| `cache_hit_ratio`                   | sudden drop from 0.95 to 0.00    | page     | Redis was FLUSHALL'd, or the service restarted cold |
| `service_uptime_seconds` (gateway)  | reset to 0 unexpectedly         | info     | Restart — expect a cold cache |
| `process_resident_memory_bytes`     | growing past 500 MB             | info     | Possible memory leak in cache client |

### 9.3 The most important metric

**`cache_hit_ratio` over time, broken down by endpoint.**

A 100% hit rate is suspicious (data isn't changing? stale cache?). A 0% hit rate means the cache is useless. 80–95% is the sweet spot for a typical e-commerce catalog.

In this run, after 1 cold MISS + 4 HITs, ratio = 0.80. Steady-state under the hot-product workload, it converges to ~0.999.

---

## 10. Interview Qs

**Q1. Cache-aside vs read-through — what's the difference?**
A: Read-through: the cache *is* the data source from the app's perspective; the cache library handles the DB fallback. Cache-aside: the app code explicitly calls the cache, then the DB on miss. Cache-aside is simpler (no library), gives the app full control over TTL, key shape, and serialization.

**Q2. How do you handle cache invalidation on writes?**
A: Three options: (1) Write-through — write to DB and cache in one transaction (consistency hard). (2) Write-behind — write to cache, async flush to DB (fast, lossy). (3) **Invalidate** — write to DB, then `DEL` the cache key. The next read repopulates. Invalidation is the most common because it's the simplest and avoids the "stale write" problem.

**Q3. Why is your p99 only 1.4x better, not 10x?**
A: The DB is on the same Docker network (~0.5 ms RTT). In production with a cross-AZ Postgres (5–10 ms RTT), the cache saves the entire RTT, so speedup scales with RTT. Plus, this workload is the best case (1 key) — a mixed workload would show smaller per-request gains.

**Q4. The cache hit rate is 80%, not 100%. Why?**
A: Cold start. The first request to a key always misses. With a small working set (1 key) the first MISS is significant. Steady-state ratio is ~100%.

**Q5. What happens if Redis is full?**
A: With `maxmemory-policy allkeys-lru`, the least-recently-used keys are evicted to make room. We never get an error from Redis on writes — we just lose entries. The trade-off: cache size is bounded, so under memory pressure, hit ratio drops. Monitor `used_memory` vs `maxmemory`.

**Q6. How do you prevent cache stampede?**
A: (See §8.1.) Single-flight with a per-key mutex, or stale-while-revalidate. The simplest: a `SETNX` lock that only the first requester takes; the rest wait on a local promise.

**Q7. Why JSON in Redis, not a binary format?**
A: Dev simplicity and `redis-cli` readability. Binary (MessagePack, Protobuf) is ~30% smaller on the wire and ~3x faster to serialize, but you lose the ability to `redis-cli GET` and see the value. For a small cache with < 100K entries, JSON is fine.

**Q8. Would you use Redis for the order list too?**
A: No. Orders are write-heavy, user-specific, and need strong consistency (you don't want to cache "this order doesn't exist" and then have it appear). Cache is for **read-mostly, shared, hot** data. Per-user lists are not a fit.

**Q9. What's the difference between Redis and Memcached?**
A: Memcached is multi-threaded (better for raw GET throughput on a single big box), pure cache, simpler. Redis is single-threaded for commands, has persistence (RDB/AOF), pub/sub, Lua scripts, sorted sets, streams. For most app-side caching, Redis wins on features; Memcached wins on extreme throughput.

**Q10. How do you size Redis memory?**
A: Working set × safety factor. If you have 10,000 products × 500 bytes each = 5 MB. Allow 5x = 25 MB minimum. For session data, measure peak RPS × avg session size × avg session duration. Always set `maxmemory` (don't let Redis use swap).

---

## 11. Theory Deep-Dive

### 11.1 Cache-aside in detail

The pattern is also called **lazy loading** or **load on demand**. The cache is a *side effect* of reads, not a destination of writes.

```
read(k):
  if cache.has(k): return cache.get(k)
  v = db.get(k)
  if v: cache.setex(k, TTL, v)         // fire-and-forget
  return v
```

Properties:
- **Cache miss penalty:** every miss pays the DB cost + the cache write cost. Hot keys pay only the cache cost.
- **Stale data:** TTL bounds staleness; explicit `DEL` on writes bounds it tighter.
- **Cold start:** an empty cache after restart means 100% miss rate. Mitigated by warming, single-flight, or stale-while-revalidate.

### 11.2 Cache stampede / thundering herd

When a key expires under load, N concurrent requests all miss, all hit the DB. If the DB is slow, all N requests queue at the DB connection pool. The DB has to do N copies of the same work.

Single-flight (per-key mutex) is the standard fix:

```js
const inflight = new Map();  // key -> Promise<value>
async function read(k) {
  if (cache.has(k)) return cache.get(k);
  if (inflight.has(k)) return inflight.get(k);     // join the existing fetch
  const p = (async () => {
    const v = await db.get(k);
    if (v) cache.setex(k, TTL, v);
    inflight.delete(k);
    return v;
  })();
  inflight.set(k, p);
  return p;
}
```

The first requester does the work; everyone else awaits the same `Promise`. With 1 key, this collapses N concurrent misses to 1 DB query. The trade-off: `Map` grows with active keys → use LRU eviction in the map too.

### 11.3 Cache invalidation: the two hard problems

> "There are only two hard things in Computer Science: cache invalidation and naming things." — Phil Karlton

For a write that updates product p-001's price from $100 to $90:

| Strategy | Code | Pros | Cons |
|----------|------|------|------|
| **Update cache** | `UPDATE products SET price=90 WHERE id='p-001'; SET product:p-001 {...} ` | Cache stays warm | Two writes per change; if SET fails, cache has stale data |
| **Invalidate** | `UPDATE products SET price=90; DEL product:p-001` | One source of truth (DB); next read repopulates | Next reader pays the miss penalty |
| **Write-through** | App writes both, in one transaction | Read-after-write is consistent | Slow; couples cache and DB availability |
| **Write-behind** | App writes cache; background job flushes to DB | Fastest writes | Lossy; harder to reason about |

Most production systems use **invalidate** for hot data (simplest, eventually consistent within TTL) and **update** for the few things that must be read-after-write consistent.

### 11.4 TTL strategies

| Strategy | Pros | Cons |
|----------|------|------|
| **Fixed TTL** | Simple, predictable | A key popular at t=TTL-1 expires at t=TTL even though it's still hot |
| **Sliding TTL** (refresh on hit) | Hot keys stay cached | Cold keys can still expire randomly |
| **No TTL** | Always fresh from cache | Cache grows unbounded; stuck stale forever if not invalidated |
| **Tiered TTL** (long base + short refresh) | Bounded staleness, hot keys stay | More code |

Week 3 uses fixed TTL. Sliding TTL is ~5 LOC extra (`EXPIRE` on each hit) and avoids the "evict the popular key" problem.

### 11.5 LRU vs LFU vs FIFO

Redis's eviction policies:
- `noeviction` — refuse writes when full (default; bad for a pure cache)
- `allkeys-lru` — evict least-recently-used key (good general choice)
- `allkeys-lfu` — evict least-frequently-used key (good for "some keys are always hot")
- `volatile-lru` / `volatile-lfu` — only evict keys that have a TTL set
- `allkeys-random` — random eviction (good only if access is uniform)

For an e-commerce catalog: `allkeys-lru` works because popular products are accessed frequently and recently. If your access pattern is "everyone reads p-001 once on Black Friday", LFU would help.

### 11.6 Redis persistence modes

| Mode | What's saved | Cost | Recovery |
|------|--------------|------|----------|
| **RDB** (snapshot) | Point-in-time dump every N seconds/M writes | Cheap; some data loss on crash | Load snapshot on startup |
| **AOF** (append-only file) | Every write command | Higher disk IO; can rewrite/compact | Replay AOF on startup |
| **AOF + RDB** | Both | Highest | RDB first, then AOF replay |
| **None** | Nothing | Fastest | Cache is empty on restart |

Week 3 uses AOF (`appendonly yes`). For a pure cache, AOF is enough: even if you lose 1s of writes, the DB is the source of truth — those entries will be re-cached on the next miss. **Never** use Redis as a primary store without backups and a tested restore procedure.

### 11.7 Why 1.2x is fine, actually

A 1.2x speedup at p50 is not impressive. A 1.4x speedup at p99 **is** impressive, because:
- p99 is what your SLO is written against
- p99 is what your pager is woken up by
- A 117 ms drop in p99 is 117 ms less of user-visible "the app is slow" complaints

The hidden win is **headroom for traffic growth**. If your current load drives PG to 80% CPU, a 1.4x p99 improvement usually means you can serve 1.4x the traffic before PG becomes the bottleneck. That's the metric to put in front of your manager.

### 11.8 When NOT to use a cache

- **Data changes on every read** (e.g., `SELECT NOW()`) — caching is useless.
- **Per-user data with strong consistency** (e.g., "my bank balance") — cache invalidation races with transactions; you'd be debugging stale balances for a living.
- **Data fits entirely in PG shared_buffers** — adding a cache is overhead with no speedup.
- **Working set is much larger than cache** — hit rate will be < 10%, cache is just adding latency and complexity.
- **You can't measure** — if you don't have hit-rate and miss-staleness metrics, you're flying blind and the cache will silently serve stale data for weeks.

---

## Appendix: File map for this week

| File | What it does |
|------|--------------|
| `mini-amazon/docker-compose.yml` | Adds postgres + redis services; product-service env vars; depends_on |
| `mini-amazon/.env.example` | New vars: CACHE_ENABLED, CACHE_TTL_SECONDS |
| `mini-amazon/postgres/init/001_products.sql` | Schema + 8 seed products |
| `mini-amazon/product-service/src/index.js` | Rewritten: cache-aside read path, X-Cache header, cache metrics, /products/:id/cache admin |
| `mini-amazon/product-service/package.json` | Adds `pg` and `redis` |
| `mini-amazon/k6/cache-compare.js` | Hot-product load test (10 VU × 30s) |
| `mini-amazon/scripts/compare-latency.ps1` | A/B orchestrator (toggles env, restarts, runs k6 twice) |
| `mini-amazon/scripts/show-comparison.ps1` | Prints the side-by-side table from saved JSON |
| `mini-amazon/k6/results/with-redis.json` | Last with-redis run summary |
| `mini-amazon/k6/results/without-redis.json` | Last without-redis run summary |
