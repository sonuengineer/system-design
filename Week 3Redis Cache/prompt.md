Architecture:

User
 ↓
Node.js
 ↓
Redis
 ↓
PostgreSQL



AI Prompt:

Create Product Service.

Implement:

GET /products/:id

Use Cache Aside pattern.

If cache miss:
Read from Postgres.

If cache hit:
Read from Redis.

Add cache hit and miss logs.

Create load test.
Goal:

Measure:

Without Redis
With Redis

Compare latency.