# Week 8: Saga Pattern — Distributed Transactions with Kafka

> **Learn how to maintain data consistency across microservices using the Saga pattern with Kafka event-driven orchestration.**

---

## 📋 Table of Contents

- [Why Sagas Exist](#why-sagas-exist)
- [Architecture](#architecture)
- [Saga Flow](#saga-flow)
- [Project Structure](#project-structure)
- [Prerequisites](#prerequisites)
- [Quick Start](#quick-start)
- [Services](#services)
- [Failure Scenarios](#failure-scenarios)
- [Orchestration vs Choreography](#orchestration-vs-choreography)
- [Interview Questions](#interview-questions)
- [Troubleshooting](#troubleshooting)

---

## Why Sagas Exist

### The Problem

In a distributed system, a single business operation often spans multiple services:

1. **Order Service** — creates an order
2. **Payment Service** — charges the customer
3. **Inventory Service** — reserves stock

With ACID transactions, this would be a single database transaction. In microservices, each service has its own database. If the inventory reservation fails after the payment succeeds, you have **inconsistent data** — the customer paid but won't receive the item.

**Without Sagas:**
```text
Order Created ✅ → Payment Charged ✅ → Inventory Fails ❌
Result: Customer charged, no item reserved. ☠️
```

### The Saga Solution

A **Saga** breaks the distributed transaction into a sequence of **local transactions**, each with a **compensating transaction** that undoes it:

```text
Order Created ✅ → Payment Charged ✅ → Inventory Reserved ✅ → SAGA COMPLETE ✅
                                         ↓ (if fails)
                              Payment Refunded ✅ → Order Cancelled ✅ → SAGA COMPENSATED ✅
```

Each step publishes an event. If a step fails, **compensating transactions** undo previous steps. This ensures **eventual consistency** without distributed locks (2PC).

---

## Architecture

```text
┌─────────────────────────────────────────────────────────────┐
│                  Saga Orchestrator                         │
│               Order Service (port 3001)                     │
│  ┌─────────────────────────────────────────────────────┐   │
│  │  Creates orders, manages saga state machine          │   │
│  │  Publishes: saga.order.created                       │   │
│  │  Listens: saga.payment.processed/failed              │   │
│  │           saga.inventory.reserved/failed              │   │
│  │  Compensates: publishes saga.order.cancelled          │   │
│  │               saga.payment.refund, saga.inventory.release │
│  └─────────────────────────────────────────────────────┘   │
└────────────────────┬────────────────────────────────────────┘
                     │
                     ▼
┌─────────────────────────────────────────────────────────────┐
│                    Kafka / Redpanda                          │
│  Topics: saga.order.created     saga.payment.processed      │
│          saga.payment.failed    saga.inventory.reserved      │
│          saga.inventory.failed  saga.order.cancelled         │
│          saga.payment.refund    saga.inventory.release       │
└──────┬──────────────────┬───────────────────────────────────┘
       │                  │
       ▼                  ▼
┌──────────────┐  ┌──────────────┐
│  Payment     │  │  Inventory   │
│  Service     │  │  Service     │
│  (port 3002) │  │  (port 3003) │
│              │  │              │
│  - Processes │  │  - Reserves  │
│    payments  │  │    inventory │
│  - 20% fail  │  │  - 15% fail │
│  - Refunds   │  │  - Releases  │
└──────────────┘  └──────────────┘
```

### Saga Flow

```text
                  ┌──────────────┐
                  │  POST /orders │
                  └──────┬───────┘
                         │
                  ┌──────▼───────┐
                  │ Order Created │ ← Status: PENDING
                  │ (Step 1/3)   │
                  └──────┬───────┘
                         │ publish: saga.order.created
                         ▼
                  ┌──────────────┐
                  │   Payment    │
                  │  Processing   │ ← Simulates 10-60ms delay
                  └──────┬───────┘
                         │
              ┌──────────┴──────────┐
              ▼                     ▼
      ┌──────────────┐    ┌──────────────┐
      │  Payment ✅   │    │  Payment ❌   │
      └──────┬───────┘    └──────┬───────┘
             │                   │ publish: saga.payment.failed
             │                   ▼
             │           ┌──────────────┐
             │           │   Cancel     │ ← COMPENSATING
             │           │   Order      │
             │           └──────────────┘
             ▼
      ┌──────────────┐
      │  Inventory   │
      │  Processing  │ ← Simulates 5-35ms delay
      └──────┬───────┘
             │
    ┌────────┴────────┐
    ▼                 ▼
┌──────────┐   ┌──────────┐
│ Inv ✅   │   │ Inv ❌   │
└────┬─────┘   └────┬─────┘
     │              │ publish: saga.inventory.failed
     ▼              ▼
┌──────────┐  ┌──────────┐
│ COMPLETE │  │  Refund  │ ← COMPENSATING
│   ✅     │  │  Payment │
└──────────┘  └────┬─────┘
                   ▼
            ┌──────────┐
            │  Cancel   │ ← COMPENSATING
            │  Order    │
            └──────────┘
```

---

## Project Structure

```
Week 8Saga Pattern/
├── docker-compose.yml           # Orchestrates Redpanda + 3 saga services
├── test.js                      # k6 load test
├── README.md                    # This file
├── prompt.md                    # Exercise prompt
│
├── app/
│   ├── shared/
│   │   └── kafka.js             # Shared KafkaJS config + saga topics
│   │
│   ├── order-service/           # Saga Orchestrator (port 3001)
│   │   ├── server.js
│   │   ├── package.json
│   │   └── Dockerfile
│   │
│   ├── payment-service/         # Payment Participant (port 3002)
│   │   ├── server.js
│   │   ├── package.json
│   │   └── Dockerfile
│   │
│   └── inventory-service/       # Inventory Participant (port 3003)
│       ├── server.js
│       ├── package.json
│       └── Dockerfile
│
└── frontend/
    └── index.html               # Saga Dashboard
```

---

## Prerequisites

- **Docker** + **Docker Compose** (v2.20+)
- **Node.js 18+** (for local development)
- **k6** (optional, for load testing)

---

## Quick Start

### 1. Start all services

```bash
cd "Week 8Saga Pattern"
docker compose up -d --build
```

This starts:
- Redpanda (Kafka broker) on ports `9092`, `29092`
- Redpanda Console on `http://localhost:8080`
- Order Service (Saga Orchestrator) on `http://localhost:3001`
- Payment Service on `http://localhost:3002`
- Inventory Service on `http://localhost:3003`

### 2. Open the Dashboard

Open `frontend/index.html` in a browser.

### 3. Create orders and observe sagas

- Click **Start Saga** — creates an order and starts the saga
- Click **Batch (10)** — starts 10 sagas in rapid succession
- Watch the **Saga Event Log** to see each step
- Check which orders completed vs were cancelled (with 20% payment + 15% inventory fail rates)

### 4. Run Load Test

```bash
docker compose --profile load-test run k6
```

---

## Services

### Order Service (Saga Orchestrator — port 3001)

The central coordinator that manages the saga state machine.

| Endpoint | Method | Description |
|---|---|---|
| `/health` | GET | Health check |
| `/stats` | GET | Saga metrics (created, completed, cancelled, active) |
| `/orders` | POST | Create order and start saga |
| `/orders/batch` | POST | Start N sagas (`{"count": 20}`) |
| `/orders` | GET | Recent orders |
| `/saga/:sagaId` | GET | Get saga state machine details |
| `/sagas` | GET | All sagas |
| `/log` | GET | Saga event log entries |

### Payment Service (Participant — port 3002)

Processes payments with configurable failure rate.

| Endpoint | Method | Description |
|---|---|---|
| `/health` | GET | Health check |
| `/stats` | GET | Payment metrics (processed, succeeded, failed, refunded) |
| `/payments` | GET | Recent payments |
| `/fail-rate` | POST | Set fail rate (`{"rate": 0.5}`) |

### Inventory Service (Participant — port 3003)

Reserves stock with configurable failure rate. Releases on compensating transaction.

| Endpoint | Method | Description |
|---|---|---|
| `/health` | GET | Health check |
| `/stats` | GET | Inventory metrics |
| `/inventory` | GET | Current inventory levels |
| `/reservations` | GET | Recent reservations |

---

## Failure Scenarios

### 1. Payment Fails (20% chance)

**What happens:**
1. Order service receives `saga.payment.failed`
2. Publishes `saga.order.cancelled` (compensating)
3. Order status → CANCELLED
4. No inventory reservation needed — payment never completed

### 2. Inventory Fails (15% chance)

**What happens:**
1. Order service receives `saga.inventory.failed`
2. Publishes `saga.payment.refund` (compensating for payment)
3. Publishes `saga.order.cancelled` (compensating for order)
4. Payment service processes refund
5. Order status → CANCELLED

### 3. Service Crash Mid-Saga

**Scenario:** Payment service crashes after charging but before publishing result.

**What happens:**
1. Kafka detects consumer offline (session timeout: 30s)
2. When payment service restarts, it re-processes uncommitted messages
3. **Risk:** Customer may be charged twice if payment is not idempotent
4. **Solution:** Use idempotency keys (see Week 9)

### 4. All Steps Succeed

**Happy path:**
1. Order created → Payment processed → Inventory reserved
2. Order status → COMPLETED
3. All three services are in sync

---

## Orchestration vs Choreography

| Aspect | Orchestration (this week) | Choreography |
|---|---|---|
| **Control** | Central orchestrator | Decentralized, each service reacts |
| **Visibility** | Easy to monitor (single state machine) | Harder to trace |
| **Coupling** | Services depend on orchestrator | Services depend on events |
| **Complexity** | Simpler to implement | Complex event chains |
| **When to use** | Few services, clear flow | Many services, complex workflows |
| **Example** | Order → Payment → Inventory | User signs up → Email sent → CRM updated → Welcome kit shipped |

---

## Interview Questions

### Q1: What is the Saga pattern and when would you use it?

The Saga pattern manages distributed transactions across microservices by breaking them into a sequence of local transactions, each with a compensating undo operation. Use it when:
- You need data consistency across multiple services
- You can't use distributed transactions (2PC) due to performance or compatibility
- Operations are long-running (minutes/hours)
- Eventual consistency is acceptable

### Q2: How does orchestration-based saga differ from choreography?

Orchestration has a central coordinator that tells each service what to do — easier to monitor, manage, and reason about. Choreography has each service react to events independently — more decentralized, scalable, but harder to trace and debug.

### Q3: What are compensating transactions?

Operations that semantically undo a previous transaction. Examples:
- Payment charged → Payment refunded
- Inventory reserved → Inventory released
- Email sent → Email marked as bounced
They must be **idempotent** (safe to execute multiple times).

### Q4: What happens if the orchestrator crashes mid-saga?

The orchestrator is a single point of failure. Recovery strategies:
1. **Event sourcing** — replay events from Kafka to rebuild state
2. **Database-backed state** — persist saga state to database, resume on restart
3. **Idempotent participants** — services can safely re-process commands

### Q5: How do you handle the "dual-write" problem in sagas?

The dual-write problem: the orchestrator must atomically update its state AND publish an event. Solutions:
1. **Transactional Outbox** (Week 7) — write event to database table, a separate process publishes it
2. **Kafka transactions** — atomic writes to multiple topics
3. **Idempotent consumers** — accept that events may be published multiple times

### Q6: What's the difference between a saga and a distributed transaction (2PC)?

| Aspect | Saga | 2PC (Two-Phase Commit) |
|---|---|---|
| **Locking** | No locks (eventual consistency) | Pessimistic locks |
| **Duration** | Can be long-running (hours) | Must be short (seconds) |
| **Failure handling** | Compensating transactions | Rollback coordinator |
| **Throughput** | High | Low (due to locks) |
| **Isolation** | No isolation guarantees | Serializable |
| **Used in** | Microservices, cloud-native | Monoliths, databases |

---

## Troubleshooting

### Services won't connect to Redpanda

```bash
docker compose logs redpanda
docker compose exec order-service node -e "
  const {Kafka} = require('kafkajs');
  const k = new Kafka({brokers:['redpanda:29092'], clientId:'test'});
  k.admin().connect().then(a=>a.listTopics()).then(console.log);
"
```

### High failure rate

```bash
# Set payment fail rate to 0%
curl -X POST http://localhost:3002/fail-rate \
  -H "Content-Type: application/json" \
  -d '{"rate": 0}'
```

### Reset everything

```bash
docker compose down -v
docker compose up -d --build
```

---

## License

MIT — built for learning purposes as part of the System Design Mastery Roadmap.
