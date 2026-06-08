# Week 5: Consistent Hashing — Mini Amazon

> **Build. Load Test. Break. Observe. Fix. Repeat.**

---

## Table of Contents

1. [Why Consistent Hashing Exists](#1-why-consistent-hashing-exists)
2. [Real-World Problem](#2-real-world-problem)
3. [Architecture Diagram](#3-architecture-diagram)
4. [How Consistent Hashing Works](#4-how-consistent-hashing-works)
5. [Virtual Nodes](#5-virtual-nodes)
6. [Hash Ring Details](#6-hash-ring-details)
7. [Project Structure](#7-project-structure)
8. [How to Run](#8-how-to-run)
9. [Verifying Key Distribution](#9-verifying-key-distribution)
10. [Failure Scenarios](#10-failure-scenarios)
11. [Interview Questions](#11-interview-questions)

---

## 1. Why Consistent Hashing Exists

### The Problem

Imagine you have 3 Redis cache nodes and want to distribute data across them. The naive approach is `hash(key) % N`:

| Key | hash % 3 | Node |
|---|---|---|
| User1 | hash("User1") % 3 | Node 2 |
| User2 | hash("User2") % 3 | Node 0 |
| User3 | hash("User3") % 3 | Node 1 |

This works fine... until you add or remove a node.

**When Node 2 goes down (N=3 -> N=2):**

| Key | Old Node | New (hash % 2) | Moved? |
|---|---|---|---|
| User1 | Node 2 | hash % 2 = Node 0 | YES |
| User2 | Node 0 | hash % 2 = Node 0 | No |
| User3 | Node 1 | hash % 2 = Node 1 | No |

That's **33% of keys moved** with 3 nodes. With 100 nodes, removing one would move **99% of keys**!

### The Solution

**Consistent Hashing** solves this by placing both nodes and keys onto a circular ring. When a node is added or removed, only the keys in the immediate vicinity of the change need to be remapped.

| Scenario | Naive hash % N | Consistent Hashing |
|---|---|---|
| Add 1 node to 3 | 66% of keys move | ~25% of keys move |
| Remove 1 of 3 | 33% of keys move | ~33% of keys move |
| Remove 1 of 100 | 99% of keys move | ~1% of keys move |

Consistent hashing shines at **scale** — the more nodes you have, the *less* impact each change has.

---

## 2. Real-World Problem

### Scenario: Amazon's DynamoDB Scaling

Amazon DynamoDB (and its predecessor Dynamo) uses consistent hashing for data partitioning:

- **200+ storage nodes** in a production ring
- **4TB+ of data** distributed across nodes
- **Node failures happen daily** at scale
- **Adding capacity** is a routine operation

Without consistent hashing:
- Adding a single node would require **resharding 99.5% of data**
- This means moving **~4TB across the network**
- Hours of I/O saturation, increased latency, potential cascading failures

With consistent hashing:
- Adding a node moves only **~0.5% of data (~20GB)**
- Happens incrementally in the background
- Zero impact on p99 latency

### In This Project

We simulate **3 Redis cache nodes** behind a consistent hashing proxy. You can:
1. Map users to nodes via consistent hashing
2. Remove a node and see only ~1/3 of keys move
3. Visualize the hash ring and virtual nodes

---

## 3. Architecture Diagram

```
                         User
                           |
                           v
              PROXY (Port 4000)
         Consistent Hashing Router
              Hash Ring (30 vnodes)
         redis1 -- redis2 -- redis3
         (10)      (10)      (10)
        /          |          \
       v           v           v
    redis1       redis2       redis3
    :3000        :3000        :3000
   Express      Express      Express
   In-Mem       In-Mem       In-Mem
   Cache        Cache        Cache
```

### Data Flow

```
Client:  SET User1 = "alice@example.com"
              |
              v
Proxy:   hash("User1") -> find on ring -> redis2
              |
              v
redis2:  store.set("User1", "alice@example.com")
         return { server: "redis2", stored: true }
              |
              v
Proxy:   return { key: "User1", routedTo: "redis2" }
              |
              v
Client:  User1 -> redis2
```

---

## 4. How Consistent Hashing Works

### The Hash Ring

The core idea: create a circular space of positions (0 to 2^48-1) and hash both nodes and keys into this space.

### Key lookup algorithm:

1. Hash the key with SHA-256 -> get a position on the ring
2. Walk clockwise from that position
3. The first virtual node you encounter owns the key
4. If you wrap all the way around, the first node on the ring owns it

### With Virtual Nodes (10 per physical node)

Each physical node places 10 virtual nodes at random positions on the ring. This ensures:

- **Even distribution** — no single node gets stuck with a huge gap
- **Gradual rebalancing** — when a node leaves, its 10 vnodes distribute across remaining nodes
- **Better load balancing** — statistically, each node covers ~10 equal segments

---

## 5. Virtual Nodes

### Why Virtual Nodes Matter

Without virtual nodes (1 vnode per physical node), if a node's single hash falls in a dense area, it gets overloaded. If it leaves, all its keys go to ONE neighbor.

With virtual nodes (10 per physical node), when a node leaves, its 10 vnodes distribute across both remaining nodes evenly.

### Number of Virtual Nodes

| VNodes per Node | Distribution Quality | CPU Cost |
|---|---|---|
| 1 | Poor — high variance | Minimal |
| 10 | Good — ~20% variance | Low |
| 100 | Excellent — ~5% variance | Moderate |
| 1000 | Near-perfect | Higher |

We use **10 virtual nodes** as a good balance for this demonstration.

---

## 6. Hash Ring Details

### Binary Search on the Ring

```javascript
getNode(key) {
  const hash = this._hash(key);
  let lo = 0, hi = this.ring.length - 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (this.ring[mid].hash < hash) lo = mid + 1;
    else hi = mid;
  }
  if (this.ring[lo].hash >= hash) return this.ring[lo].node;
  return this.ring[0].node;  // wrap around
}
```

**Time Complexity:**
- **Lookup:** O(log V) where V = total virtual nodes
- **Add/Remove:** O(V log V) for sorting
- **Memory:** O(V) for the ring array

### Hash Function

We use SHA-256 truncated to 48 bits (first 12 hex chars), giving us 281 trillion possible positions.

---

## 7. Project Structure

```
Week 5 Consistent Hashing/
+-- README.md                   Theory + architecture + docs
+-- prompt.md                   Task description
+-- docker-compose.yml          3 redis nodes + proxy + k6
+-- test.js                     k6 load test
+-- app/
|   +-- package.json            Express dependency
|   +-- Dockerfile              Node 18 Alpine image
|   +-- consistent-hash.js      Core consistent hashing library
|   +-- server.js               Redis node (in-memory store)
|   +-- proxy.js                Consistent hashing proxy/router
|   +-- demo.js                 CLI demo of mapping + redistribution
+-- frontend/
    +-- index.html              Interactive dashboard (open in browser)
```

---

## 8. How to Run

### Prerequisites

- [Docker Desktop](https://www.docker.com/products/docker-desktop/)
- Node.js 18+ (for local demo)
- [k6](https://k6.io/docs/getting-started/installation/) (optional)

### Step 1: Run the CLI Demo (No Docker needed)

```bash
cd app && npm install && node demo.js
```

**Sample output:**
```
=== Consistent Hashing Demo ===
Nodes on ring: redis1, redis2, redis3
Total ring positions: 30

=== Initial Mapping (3 nodes) ===
  redis1 -> User3, User4, User8
  redis2 -> User1, User6
  redis3 -> User2, User5, User7

=== Simulating Removal of redis2 ===
  Total keys: 8
  Keys that need to move: 2 (25.0%)

=== New Mapping (2 nodes) ===
Stayed: 6 | Moved: 2 (only 25%)
Naive hash % N would move ~67%. Consistent hashing moved only 25%!
```

### Step 2: Start with Docker

```bash
docker compose up -d --build
```

### Step 3: Test Manually

```bash
# Set keys
curl -X POST http://localhost:4000/set \
  -H "Content-Type: application/json" \
  -d '{"key":"User1","value":"alice"}'

# Get a key
curl http://localhost:4000/get/User1

# View ring state
curl http://localhost:4000/ring

# Map demo keys
curl -X POST http://localhost:4000/map-keys \
  -H "Content-Type: application/json" \
  -d '{"keys":["User1","User2","User3","User4","User5","User6","User7","User8"]}'

# Remove redis2
curl -X POST http://localhost:4000/remove-node/redis2

# Add redis4
curl -X POST http://localhost:4000/add-node \
  -H "Content-Type: application/json" \
  -d '{"nodeId":"redis4","host":"redis4","port":3000}'
```

### Step 4: Open the Dashboard

Open `frontend/index.html` in your browser. Click buttons to map keys, remove nodes, and watch the ring update.

### Step 5: Load Test with k6

```bash
# Run k6 locally
k6 run --vus 100 --duration 20s test.js

# Run k6 via Docker
docker compose --profile load-test run k6
```

---

## 9. Verifying Key Distribution

### Manual Verification

```bash
curl -X POST http://localhost:4000/map-keys \
  -H "Content-Type: application/json" \
  -d '{"keys":["User1","User2","User3","User4","User5","User6","User7","User8"]}'
```

### Simulate Node Removal

```bash
curl -X POST http://localhost:4000/simulate-removal/redis2
```

Expected: 25-30% of keys move. With naive hashing, it would be 67%.

---

## 10. Failure Scenarios

### Kill redis2

```bash
docker compose stop redis2
```

- Proxy routes keys to next node on the ring
- Only ~1/3 of keys are affected
- Remaining nodes handle the extra load

### Restart redis2

```bash
docker compose start redis2
# Re-add to ring:
curl -X POST http://localhost:4000/add-node \
  -d '{"nodeId":"redis2","host":"redis2","port":3000}'
```

### Kill ALL Redis Nodes

```bash
docker compose stop redis1 redis2 redis3
```

- Proxy returns 500 errors — nodes unreachable
- Ring still exists in memory
- Once nodes are back, ring works again

---

## 11. Interview Questions

### Basic Level

1. **What is consistent hashing and why is it needed?**
   > Consistent hashing distributes data across nodes using a hash ring so that when nodes change, only minimal keys need remapping.

2. **How does consistent hashing differ from naive hash % N?**
   > With hash % N, changing N remaps almost all keys. Consistent hashing uses a ring so only keys in the affected region need remapping.

3. **What is a hash ring?**
   > A circular data structure where nodes and keys are assigned positions via a hash function. Keys are stored on the nearest node clockwise.

### Intermediate Level

4. **What are virtual nodes and why are they important?**
   > Virtual nodes are multiple hash positions per physical node. They improve distribution uniformity and spread load across multiple nodes when one fails.

5. **How does consistent hashing handle node failures?**
   > When a node fails, only its keys need reassignment. They get reassigned to the next clockwise virtual nodes.

6. **How many virtual nodes should you use?**
   > 100-1000 per physical node is typical in production. More vnodes = better distribution but more memory/computation.

### Advanced Level

7. **How would you implement weighted consistent hashing?**
   > Give higher-capacity nodes more virtual nodes. A 2x capacity node gets 2x the vnodes and thus 2x the keys.

8. **Design a distributed cache using consistent hashing.**
   > N Redis nodes with 100 vnodes each. Client library performs consistent hashing to route reads/writes. Add replication by storing each key on the next K nodes clockwise.

9. **What is the hot spot problem?**
   > Uneven hash distribution can cause some regions to get more keys. Solution: increase virtual nodes, use a well-distributed hash, or add replication.

---

## Quick Reference

```bash
# CLI Demo
cd app && npm install && node demo.js

# Docker
docker compose up -d --build

# Set keys
curl -X POST http://localhost:4000/set -d '{"key":"User1","value":"alice"}'

# View ring
curl http://localhost:4000/ring

# Remove node
curl -X POST http://localhost:4000/remove-node/redis2

# Add node
curl -X POST http://localhost:4000/add-node -d '{"nodeId":"redis4","host":"redis4","port":3000}'

# Load test
docker compose --profile load-test run k6

# Dashboard: open frontend/index.html in browser
```

---

> **Next Steps:** Kafka (Week 6) for event-driven messaging between services.