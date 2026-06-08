# Week 9: Idempotency — Preventing Duplicate Payments

> **Learn how idempotency keys prevent duplicate payment processing in distributed systems.**

---

## 📋 Table of Contents

- [Why Idempotency Exists](#why-idempotency-exists)
- [Architecture](#architecture)
- [How It Works](#how-it-works)
- [Project Structure](#project-structure)
- [Prerequisites](#prerequisites)
- [Quick Start](#quick-start)
- [The Demo: Send Same Payment 10x](#the-demo-send-same-payment-10x)
- [API Reference](#api-reference)
- [Load Testing](#load-testing)
- [Interview Questions](#interview-questions)
- [Troubleshooting](#troubleshooting)

---

## Why Idempotency Exists

### The Problem

When a user clicks "Pay" on a website, many things can go wrong:

1. **Network timeout** — the payment was processed but the response was lost. The user refreshes and clicks Pay again.
2. **Browser crash** — the user reopens and the payment form resubmits.
3. **Mobile app retry** — the app retries automatically on connection loss.
4. **Race conditions** — multiple requests arrive before any response.

**Without idempotency:**
```text
Click 1 → Charge $29.99 ✅ (response lost)
Click 2 → Charge $29.99 ✅ (duplicate!)
Click 3 → Charge $29.99 ✅ (triplicate!)
Total charged: $89.97 instead of $29.99. 😡
```

### The Solution: Idempotency Keys

An **idempotency key** is a unique identifier that the client generates and sends with every request. The server ensures that:

- **First request** with key `abc-123` → process payment, store result, return **201 Created**
- **Second request** with same key `abc-123` → return stored result, **200 OK** (no duplicate charge)

```text
Click 1 → POST /payments [Idempotency-Key: abc-123] → Charge $29.99 ✅  (201)
Click 2 → POST /payments [Idempotency-Key: abc-123] → Cached result ✅ (200)
Click 3 → POST /payments [Idempotency-Key: abc-123] → Cached result ✅ (200)
Total charged: $29.99. ✅✅✅
```

---

## Architecture

```text
┌─────────────────────────────────────────────────────────────┐
│  Client (Browser / Mobile / API Consumer)                    │
│                                                              │
│  1. Generates unique Idempotency-Key (UUID)                  │
│  2. POST /payments with {Idempotency-Key: "abc-123"}        │
│  3. If timeout → retry with SAME key                         │
└──────────────────────┬──────────────────────────────────────┘
                       │
                       ▼
┌─────────────────────────────────────────────────────────────┐
│  Payment Service (Express)                                    │
│                                                              │
│  1. Extract Idempotency-Key from header                       │
│  2. Check in-memory store:                                    │
│     → Found? Return cached response (200 OK)                  │
│     → Not found? Process payment (201 Created)               │
│  3. Store result keyed by Idempotency-Key                     │
└──────────────────────┬──────────────────────────────────────┘
                       │
                       ▼
┌─────────────────────────────────────────────────────────────┐
│  Idempotency Store (In-Memory Map)                            │
│                                                              │
│  Key          Value                                           │
│  ───────────  ─────────────────────                          │
│  abc-123      { paymentId, amount, status... }               │
│  def-456      { paymentId, amount, status... }               │
│                                                              │
│  TTL: 24 hours (configurable)                                │
└─────────────────────────────────────────────────────────────┘
```

---

## Project Structure

```
Week 9Idempotency/
├── docker-compose.yml           # Payment service
├── test.js                      # k6 load test
├── README.md                    # This file
├── prompt.md                    # Exercise prompt
│
├── app/
│   ├── server.js                # Idempotent payment service (port 4000)
│   ├── package.json
│   └── Dockerfile
│
└── frontend/
    └── index.html               # Idempotency demo dashboard
```

---

## Prerequisites

- **Docker** + **Docker Compose** (v2.20+)
- **Node.js 18+** (for local development)
- **k6** (optional, for load testing)

---

## Quick Start

### 1. Start the service

```bash
cd "Week 9Idempotency"
docker compose up -d --build
```

This starts:
- Idempotent Payment Service on `http://localhost:4000`

### 2. Open the Dashboard

Open `frontend/index.html` in a browser.

### 3. Test idempotency

- Click **Pay Once** — a single payment is processed (201 Created)
- Click **Pay Same 10x** — sends 10 identical requests with the SAME idempotency key
- Observe: only **1** payment is created, **9** are blocked as duplicates

### 4. Verify with curl

```bash
# First request — should be 201 Created
curl -i -X POST http://localhost:4000/payments \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: test-key-123" \
  -d '{"amount": 29.99, "currency": "USD", "description": "Test"}'

# Duplicate request — should be 200 OK with duplicate: true
curl -i -X POST http://localhost:4000/payments \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: test-key-123" \
  -d '{"amount": 29.99, "currency": "USD", "description": "Test"}'
```

---

## The Demo: Send Same Payment 10x

This is the core exercise for Week 9. The dashboard demonstrates:

1. **Generate a unique Idempotency-Key** (UUID-like format)
2. **Fire 10 identical POST requests** with the same key
3. **Observe the results**:
   - 1st request → **201 Created** (payment processed)
   - 2nd-10th requests → **200 OK** (cached result returned, `duplicate: true`)

### Expected Output

```text
Request 1: 201 Created — Payment processed: pay-abc123 ($29.99)
Request 2: 200 OK — Duplicate: returning cached result
Request 3: 200 OK — Duplicate: returning cached result
...
Request 10: 200 OK — Duplicate: returning cached result
```

**Stats after demo:**
- Total Requests: 10
- Unique Payments: 1
- Duplicates Blocked: 9
- Dedup Rate: 90%

---

## API Reference

| Endpoint | Method | Headers | Description |
|---|---|---|---|
| `/health` | GET | — | Health check |
| `/stats` | GET | — | Idempotency stats |
| `/payments` | POST | `Idempotency-Key: <string>` | Process payment (idempotent) |
| `/payments` | GET | — | List processed payments |
| `/requests` | GET | — | Request log |

### POST /payments

**Request:**
```json
{
  "amount": 29.99,
  "currency": "USD",
  "description": "Wireless Mouse"
}
```

**Response (201 — first request):**
```json
{
  "paymentId": "pay-1712345678-a1b2c3d4",
  "amount": 29.99,
  "currency": "USD",
  "description": "Wireless Mouse",
  "processedAt": "2024-04-05T10:30:00.123Z",
  "processingTime": 23,
  "duplicate": false,
  "idempotencyKey": "abc-123"
}
```

**Response (200 — duplicate request):**
```json
{
  "paymentId": "pay-1712345678-a1b2c3d4",
  "amount": 29.99,
  "currency": "USD",
  "description": "Wireless Mouse",
  "processedAt": "2024-04-05T10:30:00.123Z",
  "processingTime": 23,
  "duplicate": true,
  "message": "This request has already been processed"
}
```

**Response (422 — missing key):**
```json
{
  "error": "Idempotency-Key header is required",
  "message": "Include an Idempotency-Key header to ensure idempotent processing"
}
```

---

## Load Testing

```bash
docker compose --profile load-test run k6
```

Each VU generates a unique idempotency key, so all requests should succeed as first-time payments. The test verifies idempotency at scale.

---

## Interview Questions

### Q1: What is idempotency in the context of APIs?

Idempotency means that making the same request multiple times has the same effect as making it once. For payment APIs, this means the customer is charged exactly once even if the request is retried.

### Q2: How do idempotency keys work?

1. Client generates a unique key (UUID v4) before sending the request
2. Client includes the key in the `Idempotency-Key` header
3. Server checks if it has processed this key before:
   - **No**: Process the request, store the result keyed by the idempotency key
   - **Yes**: Return the stored result without processing
4. The key is stored with a TTL (typically 24 hours)

### Q3: What's the difference between POST being idempotent and GET being idempotent?

GET is naturally idempotent (reading data doesn't change state). POST is NOT naturally idempotent — each POST typically creates a new resource. Idempotency keys make POST idempotent.

### Q4: How would you implement idempotency in production?

- **Storage**: Use Redis (with TTL) or PostgreSQL (with unique constraint on key column)
- **Atomic check-and-set**: Use `SET NX` in Redis or `INSERT ... ON CONFLICT DO NOTHING` in PostgreSQL
- **TTL**: 24 hours is standard (Stripe's TTL)
- **Cleanup**: Background job to remove expired keys
- **Monitoring**: Track idempotency key collision rate as a metric

### Q5: What happens if the idempotency key expires and the client retries?

If the key has expired, the server will process the request again — potentially creating a duplicate payment. Solutions:
- Use a longer TTL (24h is usually enough)
- Return the original `paymentId` and let the client verify
- Store payment IDs with a unique constraint on `(idempotency_key, amount, currency)`

### Q6: How do Stripe's idempotency keys work?

Stripe requires `Idempotency-Key` on all POST requests. Key behaviors:
- Keys expire after 24 hours
- Same key + same request body → cached response returned
- Same key + different request body → 409 Conflict error
- Keys are stored durably and survive server restarts

### Q7: Can idempotency keys collide?

Two clients generating UUIDs will never collide (UUID v4 has 122 bits of randomness). But if a bad client reuses a key intentionally, the second request is treated as a duplicate. This is by design — it prevents the client from accidentally charging twice.

### Q8: How does idempotency relate to the Saga pattern (Week 8)?

In saga compensating transactions:
- "Refund payment" must be idempotent — calling it twice shouldn't refund twice
- "Release inventory" must be idempotent — releasing the same item twice shouldn't double the stock
- Each compensating operation should use idempotency keys to ensure safe retries

---

## Troubleshooting

### Service won't start

```bash
docker compose logs
# Check if port 4000 is already in use
```

### Duplicate detection not working

Ensure the `Idempotency-Key` header is being sent correctly:
```bash
curl -v -X POST http://localhost:4000/payments \
  -H "Idempotency-Key: my-key" \
  -H "Content-Type: application/json" \
  -d '{"amount": 10}'
```

### Reset everything

```bash
docker compose down
docker compose up -d --build
# In-memory store is cleared on restart
```

---

## License

MIT — built for learning purposes as part of the System Design Mastery Roadmap.
