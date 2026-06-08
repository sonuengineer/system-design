# Week 6: Kafka — Event-Driven Messaging Between Services

> Build, break, observe, fix, repeat. This is the System Design Mastery methodology.

---

## 📋 Table of Contents

- [Why Kafka Exists](#why-kafka-exists)
- [Real-World Problem](#real-world-problem)
- [Architecture](#architecture)
- [How It Works](#how-it-works)
- [Project Structure](#project-structure)
- [Prerequisites](#prerequisites)
- [Quick Start](#quick-start)
- [Running the Demo](#running-the-demo)
- [Services](#services)
- [Load Testing](#load-testing)
- [Failure Scenarios](#failure-scenarios)
- [Interview Questions](#interview-questions)
- [Key Concepts](#key-concepts)
- [Troubleshooting](#troubleshooting)

---

## Why Kafka Exists

### The Problem
In a monolithic application, services communicate through direct function calls. When you scale to microservices, you need **asynchronous, reliable communication** between services. Without a message broker:

- Services are **tightly coupled** — if the email service is down, the order service can't complete
- **Traffic spikes** overwhelm downstream services
- There's no **durable record** of events
- **Scaling consumers** requires complex coordination

### Kafka's Solution
Apache Kafka is a distributed **event streaming platform** that:

- **Decouples** producers from consumers
- Provides **durable, ordered** event storage
- Supports **multiple consumers** reading the same events (fan-out)
- Enables **independent scaling** of producers and consumers
- Achieves **high throughput** (+1M events/sec on modest hardware)

---

## Real-World Problem

### Mini Amazon Order Flow

When a customer places an order on Amazon:

1. **Order Service** records the order
2. **Email Service** sends a confirmation email
3. **Inventory Service** reserves items in the warehouse
4. **Analytics Service** tracks revenue, popular items, and trends

Without Kafka, these are synchronous calls — slow and fragile.
With Kafka, the Order Service publishes a single `order-created` event, and all three downstream services consume it **independently and in parallel**.

---

## Architecture

```
┌─────────────────┐
│  Order Service   │  Producer (port 3001)
│  (Express)       │
└────────┬────────┘
         │ publishes "order-created" events
         ▼
┌─────────────────────────────────────┐
│  Kafka / Redpanda (broker)          │
│  Topic: order-created (3 partitions)│
└──────┬──────────┬──────────┬────────┘
       │          │          │
       ▼          ▼          ▼
┌──────────┐ ┌──────────┐ ┌──────────┐
│  Email   │ │Inventory │ │Analytics │
│ Service  │ │ Service  │ │ Service  │
│ port3002 │ │ port3003 │ │ port3004 │
│ Consumer │ │ Consumer │ │ Consumer │
└──────────┘ └──────────┘ └──────────┘
```

### Data Flow

1. **Order Service** receives `POST /orders` with order details
2. It publishes a JSON event to the `order-created` topic
3. **Redpanda** (Kafka-compatible) stores the event across 3 partitions
4. **Email Service** (consumer group `email-service-group`) reads the event and sends an email
5. **Inventory Service** (consumer group `inventory-service-group`) reads the event and reserves stock
6. **Analytics Service** (consumer group `analytics-service-group`) reads the event and updates metrics

Each consumer group gets **every event** (fan-out). Within a group, partitions are **load-balanced** across consumers.

---

## Project Structure

```
Week 6Kafka/
├── docker-compose.yml          # Orchestrates all services + Redpanda
├── test.js                     # k6 load test (100K events)
├── README.md                   # This file
├── prompt.md                   # Exercise prompt
│
├── app/
│   ├── shared/
│   │   └── kafka.js            # Shared KafkaJS client config
│   │
│   ├── order-service/          # Producer (port 3001)
│   │   ├── server.js
│   │   ├── package.json
│   │   └── Dockerfile
│   │
│   ├── email-service/          # Consumer (port 3002)
│   │   ├── server.js
│   │   ├── package.json
│   │   └── Dockerfile
│   │
│   ├── inventory-service/      # Consumer (port 3003)
│   │   ├── server.js
│   │   ├── package.json
│   │   └── Dockerfile
│   │
│   └── analytics-service/      # Consumer (port 3004)
│       ├── server.js
│       ├── package.json
│       └── Dockerfile
│
└── frontend/
    └── index.html              # Interactive dashboard
```

---

## Prerequisites

- **Docker** + **Docker Compose** (v2.20+)
- **Node.js 18+** (for local development without Docker)
- **k6** (optional, for load testing)

---

## Quick Start

### 1. Start all services

```bash
cd "Week 6Kafka"
docker compose up -d --build
```

This starts:
- Redpanda (Kafka broker) on ports `9092`, `29092`, `8081`, `8082`
- Redpanda Console (Kafka UI) on `http://localhost:8080`
- Order Service on `http://localhost:3001`
- Email Service on `http://localhost:3002`
- Inventory Service on `http://localhost:3003`
- Analytics Service on `http://localhost:3004`

### 2. Open the Dashboard

Open `frontend/index.html` in a browser.

### 3. Generate orders

- Click **Create Order** to generate a single order
- Click **Batch (100)** to generate 100 orders
- Use **Auto-Fire** to generate orders continuously at a set rate

### 4. Run Load Test (100K events)

```bash
docker compose --profile load-test run k6
```

---

## Services

### Order Service (Producer — port 3001)

The **producer** that accepts orders and publishes events to Kafka.

| Endpoint | Method | Description |
|---|---|---|
| `/health` | GET | Health check |
| `/stats` | GET | Producer metrics (produced, rate, failed) |
| `/orders` | POST | Create an order (auto-generates random order if no body) |
| `/orders/batch` | POST | Create N orders in batch (`{"count": 500}`) |
| `/orders` | GET | Recent orders list |
| `/items` | GET | Available catalog items |
| `/auto-fire` | POST | Auto-generate orders (`{"perSecond": 10, "duration": 30}`) |

Each order contains: `orderId`, `userId`, `item`, `itemId`, `category`, `quantity`, `total`, `city`, `timestamp`.

### Email Service (Consumer — port 3002)

Simulates sending order confirmation emails. Each email takes 1-10ms to "send".

| Endpoint | Method | Description |
|---|---|---|
| `/health` | GET | Health check |
| `/stats` | GET | Consumer metrics (processed, rate, lag, avgProcessingTime) |
| `/emails` | GET | Recent emails sent |

### Inventory Service (Consumer — port 3003)

Reserves stock for ordered items. Tracks available vs. reserved inventory.

| Endpoint | Method | Description |
|---|---|---|
| `/health` | GET | Health check |
| `/stats` | GET | Consumer metrics (processed, rate, lag, lowStockAlerts) |
| `/inventory` | GET | Current inventory levels |
| `/reservations` | GET | Recent inventory reservations |

### Analytics Service (Consumer — port 3004)

Aggregates order data: total revenue, orders by category/city, top items, hourly distribution.

| Endpoint | Method | Description |
|---|---|---|
| `/health` | GET | Health check |
| `/stats` | GET | Consumer metrics (processed, rate, lag) |
| `/analytics` | GET | Aggregated analytics data |
| `/recent` | GET | Recent analytics events |

### Redpanda Console (port 8080)

Kafka management UI at `http://localhost:8080`:

- View topics and partitions
- Monitor consumer groups and lag
- Browse messages
- View cluster health

---

## Load Testing

### k6 Load Test

The `test.js` script generates orders at scale:

```bash
docker compose --profile load-test run k6
```

**Test Parameters:**
- 5 stages: ramp up 50→100→200 VUs, then scale down
- Each VU generates random orders with realistic data
- Threshold: <10% error rate
- Reports: total orders, error rate, avg/p95 latency

**Expected Output:**
```
{
  "summary": "Week 6: Kafka Event-Driven Architecture - Load Test Results",
  "total_orders": 85000,
  "error_rate": "0.05%",
  "avg_duration_ms": 12.3,
  "p95_duration_ms": 45.1
}
```

### Manual Load Testing

```bash
# Generate 5000 orders
curl -X POST http://localhost:3001/orders/batch \
  -H "Content-Type: application/json" \
  -d '{"count": 5000}'

# Check consumer stats
curl http://localhost:3002/stats
curl http://localhost:3003/stats
curl http://localhost:3004/stats

# Check analytics
curl http://localhost:3004/analytics
```

---

## Failure Scenarios

### 1. Consumer Crash

**Scenario:** The Email Service crashes mid-processing.

**What happens:**
- Kafka detects the consumer is offline via session timeout (30s)
- The partition is **reassigned** to another consumer in the same group
- Messages are **reprocessed from the last committed offset**
- No data is lost — at-least-once delivery guarantees this

**Test it:**
```bash
docker compose stop email-service
# Wait 30 seconds — check if messages accumulate
# Check consumer lag: curl http://localhost:3002/stats
docker compose start email-service
# The Email Service catches up from where it left off
```

### 2. Broker Failure

**Scenario:** Redpanda goes down.

**What happens:**
- Producers can't publish — orders fail with connection errors
- Consumers lose their connection — processing stops
- With replication factor > 1, other brokers take over
- Without replication, data is unavailable until restart

**Recovery:**
```bash
docker compose restart redpanda
# Services reconnect automatically (KafkaJS retries)
```

### 3. Consumer Lag Spike

**Scenario:** A burst of 100,000 orders overwhelms consumers.

**What happens:**
- Consumer lag grows rapidly
- Memory usage on services increases
- Eventually consumers catch up during lower traffic

**Monitoring:**
- Check `lag` field in consumer `/stats` endpoints
- View lag in Redpanda Console at `http://localhost:8080`

### 4. Network Partition

**Scenario:** A network issue isolates a consumer from the broker.

**What happens:**
- The consumer's session times out (30s)
- The group coordinator triggers a **rebalance**
- Remaining consumers take over the orphaned partitions
- When the isolated consumer reconnects, it rejoins the group

---

## Interview Questions

### Q1: How does Kafka achieve high throughput?
Kafka achieves high throughput through:
1. **Sequential I/O** — messages are appended to the end of partitions (no random seeks)
2. **Zero-copy** — data is sent from disk to network without copying through userspace
3. **Batching** — producers batch messages, consumers fetch in batches
4. **Partitioning** — parallel reads/writes across partitions
5. **Compression** — messages can be compressed (gzip, snappy, lz4, zstd)

### Q2: What's the difference between a topic and a partition?
- **Topic** is a logical channel for related events (e.g., `order-created`)
- **Partition** is a physical shard of a topic. Partitions are ordered and replicated. They enable parallel processing — each partition can be consumed by one consumer in a group.

### Q3: Explain consumer groups and rebalancing.
A **consumer group** is a set of consumers that cooperate to consume a topic. Each partition is assigned to exactly one consumer in the group. When a consumer joins or leaves, Kafka triggers a **rebalance** to reassign partitions. This enables:
- **Elastic scaling** — add/remove consumers dynamically
- **Fault tolerance** — if one consumer dies, others take its partitions

### Q4: What is consumer lag and why does it matter?
Consumer lag is the difference between the latest produced offset and the last committed offset for a consumer group. High lag means:
- Consumers can't keep up with producers
- Processing is delayed
- Memory pressure increases
- For time-sensitive operations (e.g., fraud detection), lag is critical

### Q5: At-least-once vs exactly-once delivery semantics?
- **At-least-once**: Messages may be reprocessed if a consumer crashes before committing. Safe for idempotent operations.
- **Exactly-once**: Each message is processed exactly once. Requires idempotent producers, transactional producers, and idempotent consumers.
- For our Mini Amazon: at-least-once is appropriate since email sending is idempotent (sending a duplicate email is safer than missing one).

### Q6: How many partitions should a topic have?
Rule of thumb:
- More partitions = more parallelism, but more overhead
- At least as many as the max number of consumers you'll run
- Consider throughput: each partition can handle ~10MB/s
- Too many partitions increase leader election time and ZooKeeper load
- For Mini Amazon: 3 partitions with 3 consumer services is appropriate

### Q7: What's the difference between Kafka and a message queue (e.g., RabbitMQ)?
- **Kafka**: Pull-based, persistent log, replayable, high throughput, ideal for event streaming
- **RabbitMQ**: Push-based, smart broker, complex routing, lower latency per message, ideal for task queues
- Kafka keeps messages for a retention period (days/weeks) — consumers can replay from any offset
- RabbitMQ deletes messages after acknowledgment

### Q8: How would you handle duplicate events in Kafka?
Since Kafka provides at-least-once delivery, duplicates are possible:
1. **Idempotent consumers** — use the event's `orderId` as a unique key in the database
2. **Deduplication table** — maintain a table of processed event IDs
3. **Idempotent producer** — KafkaJS supports idempotent producers to avoid producer-side duplicates
4. **Exactly-once semantics** — use Kafka transactions and atomic writes

---

## Key Concepts

| Concept | Description |
|---|---|
| **Producer** | Service that publishes events to a topic |
| **Consumer** | Service that subscribes to and processes events |
| **Topic** | Logical channel for events (like a table in a database) |
| **Partition** | Physical shard of a topic — ordered, immutable sequence of events |
| **Offset** | Unique ID for each event within a partition |
| **Consumer Group** | Set of consumers that share the workload of a topic |
| **Broker** | Kafka/Redpanda server that stores and serves events |
| **Replication** | Copying partitions across brokers for fault tolerance |
| **Retention** | How long Kafka keeps events before deleting them |
| **Lag** | How far behind a consumer is from the latest event |

### Partition Assignment

```
Topic: order-created (3 partitions)
  Partition 0 ───→ Email Service (consumer)
  Partition 1 ───→ Email Service (consumer)
  Partition 2 ───→ Email Service (consumer)

Each consumer group gets ALL partitions.
Within a group, partitions are load-balanced across consumers.
```

### Event Structure

```json
{
  "orderId": "ord-1712345678901-abc123",
  "userId": "user-42",
  "item": "Mechanical Keyboard",
  "itemId": "item-2",
  "category": "electronics",
  "quantity": 2,
  "total": 179.98,
  "city": "San Francisco",
  "timestamp": "2024-04-05T10:30:00.123Z"
}
```

---

## Troubleshooting

### Redpanda won't start
```bash
# Check logs
docker compose logs redpanda

# Ensure ports are available
netstat -an | findstr "9092"

# Reset Redpanda data
docker compose down -v
docker compose up -d
```

### Services can't connect to Redpanda
```bash
# Verify Redpanda is healthy
docker compose ps

# Test connectivity from a service
docker compose exec order-service node -e "require('kafkajs').Kafka({brokers:['redpanda:29092']}).admin().connect().then(a=>a.listTopics()).then(console.log).catch(console.error)"
```

### k6 load test fails
```bash
# Ensure Order Service is running
curl http://localhost:3001/health

# Run with verbose output
docker compose --profile load-test run k6 run /test.js --verbose
```

### High consumer lag
```bash
# Check which service is lagging
curl http://localhost:3002/stats
curl http://localhost:3003/stats
curl http://localhost:3004/stats

# Restart the lagging service
docker compose restart email-service
```

### Need to reset everything
```bash
docker compose down -v    # Removes all volumes including Redpanda data
docker compose up -d --build
```

---

## License

MIT — built for learning purposes as part of the System Design Mastery Roadmap.
