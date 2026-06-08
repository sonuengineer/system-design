# Week 2: Load Balancing — Mini Amazon

> **Act as a Staff Engineer. Build. Load Test. Break. Observe. Fix. Repeat.**

---

## Table of Contents

1. [Why Load Balancing Exists](#1-why-load-balancing-exists)
2. [Real-World Problem](#2-real-world-problem)
3. [Architecture Diagram](#3-architecture-diagram)
4. [How Round Robin Works](#4-how-round-robin-works)
5. [Load Balancing Algorithms](#5-load-balancing-algorithms)
6. [Health Checks — Active vs Passive](#6-health-checks--active-vs-passive)
7. [System Design Deep Dive](#7-system-design-deep-dive)
8. [Project Structure](#8-project-structure)
9. [How to Run](#9-how-to-run)
10. [Verifying Traffic Distribution](#10-verifying-traffic-distribution)
11. [Failure Scenarios](#11-failure-scenarios)
12. [Monitoring & Observability](#12-monitoring--observability)
13. [Interview Questions](#13-interview-questions)

---

## 1. Why Load Balancing Exists

### The Problem

A single server can only handle so much traffic. As your user base grows, that one server becomes a bottleneck:

- **CPU saturation** — requests queue up, latency spikes
- **Memory exhaustion** — OOM kills your process
- **Network bandwidth** — pipe fills up, connections drop
- **Single point of failure** — server goes down → site goes down

### The Solution

A **Load Balancer** sits in front of your servers and distributes incoming traffic across multiple backend instances.

**Benefits at a glance:**

| Benefit | Why it matters |
|---|---|
| **Scalability** | Add/remove servers on the fly without downtime |
| **High Availability** | If one server dies, traffic routes to the rest |
| **Fault Tolerance** | Health checks detect failures automatically |
| **Maintenance** | Take servers down for updates with zero downtime |
| **SSL Termination** | Offload TLS handshake from app servers |
| **Rate Limiting** | Protect backends from traffic spikes |

### Where it sits in the stack

```
User
  ↓
 DNS (round-robin across LB IPs)
  ↓
 CDN (cached static assets)
  ↓
 LOAD BALANCER  ←── YOU ARE HERE
  ↓
 App Servers (Node 1, Node 2, Node 3, Node 4, Node 5)
  ↓
 Cache (Redis)
  ↓
 Database (PostgreSQL Primary/Replica)
```

---

## 2. Real-World Problem

### Scenario: Amazon Checkout During Prime Day

Imagine Amazon's checkout service during Prime Day:

- **10,000 requests/second** hitting the checkout API
- A single server can handle **500 req/s**
- You need **20 servers** minimum
- If one server dies, you **cannot** drop 5% of orders
- You need **zero-downtime deployments** to push fixes

**A load balancer (like Nginx, AWS ALB, or HAProxy) solves this by:**

1. Spreading traffic across all 20 servers evenly
2. Detecting failed servers and routing around them
3. Draining connections from servers being deployed to
4. SSL termination so app servers don't do crypto work

### In this project:

We simulate **5 Node.js servers** behind an Nginx load balancer with passive health checks and slow-start recovery. Each server returns its identity so we can **prove** traffic is being distributed evenly.

---

## 3. Architecture Diagram

```
┌─────────────────────────────────────────────────────────┐
│                        User                             │
│              curl http://localhost                       │
└────────────────────┬────────────────────────────────────┘
                     │
                     ▼
┌─────────────────────────────────────────────────────────┐
│                      DNS                                │
│              (localhost → 127.0.0.1)                    │
└────────────────────┬────────────────────────────────────┘
                     │
                     ▼
┌─────────────────────────────────────────────────────────┐
│                   NGINX (Port 80)                       │
│              Load Balancer - Round Robin                │
│    Passive Health Checks: max_fails=3 fail_timeout=10s  │
│              Slow Start: 5s on recovery                 │
│                                                        │
│              upstream backend {                         │
│                  server node1:3000 max_fails=3 ...      │
│                  server node2:3000 max_fails=3 ...      │
│                  server node3:3000 max_fails=3 ...      │
│                  server node4:3000 max_fails=3 ...      │
│                  server node5:3000 max_fails=3 ...      │
│              }                                          │
└────────┬──────────┬──────────┬──────────┬───────────────┘
         │          │          │          │
         ▼          ▼          ▼          ▼          ▼
┌────────┐ ┌────────┐ ┌────────┐ ┌────────┐ ┌────────┐
│ Node 1 │ │ Node 2 │ │ Node 3 │ │ Node 4 │ │ Node 5 │
│ :3000  │ │ :3000  │ │ :3000  │ │ :3000  │ │ :3000  │
│ Express│ │ Express│ │ Express│ │ Express│ │ Express│
│ Returns│ │ Returns│ │ Returns│ │ Returns│ │ Returns│
│"inst-1"│ │"inst-2"│ │"inst-3"│ │"inst-4"│ │"inst-5"│
└────────┘ └────────┘ └────────┘ └────────┘ └────────┘          │
          ▼
                            ┌──────────────┐       ┌─────────────────┐
                            │  k6 Load     │       │  Frontend UI    │
                            │  Tester      │       │  Dashboard      │
                            │  (Dockerized)│       │  (HTML/CSS/JS)  │
                            │  1000 VUs    │       │  Open in browser│
                            │  30s         │       │  to see viz     │
                            └──────────────┘       └─────────────────┘
```

### Traffic Flow

```
Request #1   →  Nginx  →  Node 1  →  {"server": "instance-1"}
Request #2   →  Nginx  →  Node 2  →  {"server": "instance-2"}
Request #3   →  Nginx  →  Node 3  →  {"server": "instance-3"}
Request #4   →  Nginx  →  Node 4  →  {"server": "instance-4"}
Request #5   →  Nginx  →  Node 5  →  {"server": "instance-5"}
Request #6   →  Nginx  →  Node 1  →  {"server": "instance-1"}
...
```

---

## 4. How Round Robin Works

### Algorithm

Round Robin is the simplest load balancing algorithm:

```
servers = [Node1, Node2, Node3, Node4, Node5]
counter = 0

function getNextServer():
    server = servers[counter % len(servers)]
    counter += 1
    return server
```

**Step by step (5 nodes):**

| Request # | counter % 5 | Selected Server |
|---|---|---|
| 1 | 0 % 5 = 0 | Node 1 |
| 2 | 1 % 5 = 1 | Node 2 |
| 3 | 2 % 5 = 2 | Node 3 |
| 4 | 3 % 5 = 3 | Node 4 |
| 5 | 4 % 5 = 4 | Node 5 |
| 6 | 5 % 5 = 0 | Node 1 |
| 7 | 6 % 5 = 1 | Node 2 |
| ... | ... | ... |

### Characteristics

| Aspect | Description |
|---|---|
| **Distribution** | Perfectly even (when all servers are healthy) |
| **State** | Stateless — no memory of past requests needed |
| **Cost** | O(1) per request — essentially free |
| **Fairness** | Each server gets exactly the same number of requests |
| **Caveat** | Doesn't account for server load or response time |

### Nginx Round Robin Configuration

Nginx uses Round Robin by default. This configuration:

```nginx
upstream backend {
    server node1:3000 max_fails=3 fail_timeout=10s slow_start=5s;
    server node2:3000 max_fails=3 fail_timeout=10s slow_start=5s;
    server node3:3000 max_fails=3 fail_timeout=10s slow_start=5s;
    server node4:3000 max_fails=3 fail_timeout=10s slow_start=5s;
    server node5:3000 max_fails=3 fail_timeout=10s slow_start=5s;
}
```

---

## 5. Load Balancing Algorithms

| Algorithm | How it works | Best for |
|---|---|---|
| **Round Robin** | Sequential distribution | Equal-capacity servers, stateless apps |
| **Least Connections** | Sends to server with fewest active connections | Uneven request processing times |
| **IP Hash** | Hash of client IP determines server | Session stickiness (sticky sessions) |
| **Weighted Round Robin** | Servers with higher weight get more traffic | Heterogeneous server capacities |
| **Least Time** | Fastest response time + fewest connections | Performance-sensitive apps |
| **Random** | Randomly picks a server | Testing, very large server pools |

---

## 6. Health Checks — Active vs Passive

### Passive Health Checks (What Nginx Open Source Does)

Nginx open-source uses **passive health checks** — it monitors real traffic to determine server health.

**How it works:**

```
Request → Nginx → Node 2 → ❌ (connection refused / timeout)
Request → Nginx → Node 2 → ❌ (fails again)
Request → Nginx → Node 2 → ❌ (3rd failure)

→ Nginx marks Node 2 as "down" for fail_timeout (10s)
→ Traffic goes to Node 1, 3, 4, 5 only
→ After 10s, Nginx tries Node 2 again with 1 request
→ If it succeeds, Node 2 rejoins the pool with slow_start (5s ramp-up)
```

**Directives in our config:**

| Directive | Value | What it does |
|---|---|---|
| `max_fails` | 3 | Number of consecutive failures before marking server down |
| `fail_timeout` | 10s | Time window for max_fails AND how long to keep server marked down |
| `slow_start` | 5s | Gradually ramp up traffic to a recovering server (avoids thundering herd) |
| `proxy_next_upstream` | error timeout http_500... | Which failure types trigger a retry on the next server |

### Docker Healthchecks (Container Level)

We also add Docker-level healthchecks on each Node container using `wget`:

```yaml
healthcheck:
  test: ["CMD", "wget", "--no-verbose", "--tries=1", "--spider", "http://localhost:3000/health"]
  interval: 5s
  timeout: 3s
  retries: 3
  start_period: 5s
```

This allows `docker compose ps` to show health status:

```
NAME     SERVICE   HEALTH     STATUS
node1    node1     healthy    Up 2 minutes
node2    node2     unhealthy  Up 2 minutes  ← Detected by Docker, visible to Nginx via passive checks
```

### Active Health Checks (Nginx Plus / Commercial)

Nginx Plus supports **active health checks** — it pings backends on a schedule regardless of traffic:

```nginx
upstream backend {
    server node1:3000;
    server node2:3000;
    
    health_check interval=5s fails=3 passes=2;
}
```

For this project, passive checks are sufficient and free. In production, you'd use Nginx Plus, HAProxy, or a cloud LB (AWS ALB, GCP LB) for active checks.

---

## 7. System Design Deep Dive

### Nginx as a Load Balancer

Nginx is chosen because:

1. **High performance** — event-driven, non-blocking, handles 10K+ concurrent connections
2. **Zero-copy** data path for static files
3. **Passive health checks** — if a backend fails N times within a window, it's marked unhealthy
4. **Slow start** — gradually reintroduces recovered servers to avoid thundering herd
5. **Connection draining** — allows in-flight requests to complete before removing a server

### Why Docker Compose?

1. **Reproducible environment** — works the same on every machine
2. **No manual installation** — no need to install Node.js, Nginx locally
3. **Network isolation** — services communicate over Docker's internal network
4. **Orchestration** — `docker compose up` starts everything with one command
5. **Scalability** — add/remove instances by editing one file

### Container Architecture

```
┌─────────────┐    ┌─────────────┐    ┌─────────────┐
│   nginx     │    │   node1-5   │    │  k6 (opt.)  │
│  alpine     │    │  node:18    │    │  grafana/k6 │
│  port 80    │    │  express    │    │  1000 VUs   │
│  LB + HC    │    │  health chk │    │  30s test   │
└─────────────┘    └─────────────┘    └─────────────┘
       │                  │                  │
       └──────────────────┴──────────────────┘
                       │
                   lb-net
              (bridge network)
```

### Node.js App Design

```javascript
const express = require("express");
const app = express();
const instanceId = process.env.INSTANCE_ID || "unknown";  // Injected by Docker Compose

app.get("/", (req, res) => {
    res.json({
        server: `instance-${instanceId}`,
        timestamp: new Date().toISOString(),
        pid: process.pid,
    });
});

app.get("/health", (req, res) => {
    res.json({ status: "healthy", server: `instance-${instanceId}` });
});

app.listen(3000);
```

Each instance is **stateless** — no stored session data. This is crucial for horizontal scaling.

### k6 Load Testing

k6 is chosen because:

1. **Scriptable in JavaScript** — familiar syntax
2. **High performance** — written in Go, can generate massive load from a single container
3. **Built-in metrics** — request rate, latency (p50, p90, p99), errors
4. **Thresholds** — can fail the test if SLAs are violated
5. **Docker support** — `grafana/k6` image integrates into Docker Compose
6. **Configurable** — `K6_BASE_URL` env var works both locally and dockerized

---

## 8. Interactive UI Dashboard

We've built a **real-time visual dashboard**  (`frontend/index.html`) that brings load balancing to life.

### How to use it

1. Start Docker: `docker compose up -d --build`
2. Open `frontend/index.html` in your browser (double-click the file)
3. Click **"Send Request"** — watch which server Nginx picks
4. Click **"Auto-Fire"** — see live Round Robin distribution in the bar chart
5. Click **"Burst 50"** — fire 50 requests instantly and watch the bars fill
6. Open your terminal and run `docker compose stop node3` — watch the dashboard react
7. Run `docker compose start node3` — see Node 3 come back

### Dashboard features

| Feature | What it shows |
|---|---|
| **Architecture Diagram** | Visual 5-node layout with live request animation (dots fly to the selected server) |
| **Distribution Bar Chart** | Real-time request counts per node with gradient bars |
| **Request Log** | Every request logged with server tag, response time, and status |
| **Stats Bar** | Total requests, avg response time, last server, distribution quality |
| **Health Indicator** | Shows if Nginx LB is reachable |
| **Theory Cards** | Explains Round Robin, health checks, failover, and k6 testing |

### What you'll see in real-time

- **Round Robin pattern**: `instance-1 → instance-2 → instance-3 → instance-4 → instance-5 → repeat`
- **Failover**: stop a node → its bar stops growing → remaining bars split the load
- **Recovery**: restart a node → its bar starts growing again
- **Perfect distribution**: after 50+ requests, all 5 bars should be within a few counts of each other

> **Note**: The dashboard communicates directly with Nginx on `http://localhost`. The Node.js servers now include CORS headers so the browser can make requests from the file:// protocol.

---

## 9. Project Structure

```
Week 2_Load Balancing/
├── README.md              ← You are here — theory + architecture + docs
├── goal.md                ← High-level learning goals
├── prompt.md              ← Task description
├── docker-compose.yml     ← Orchestrates: nginx + 5 nodes + k6 (profile)
├── test.js                ← k6 load test script (local + Docker)
├── frontend/
│   └── index.html         ← Interactive UI dashboard (open in browser)
├── nginx/
│   └── nginx.conf         ← Nginx Round Robin + passive health checks
└── app/
    ├── package.json       ← Express dependency
    ├── server.js          ← Express server (/, /health) + CORS
    └── Dockerfile         ← node:18-alpine image
```

---

## 10. How to Run

### Prerequisites

- [Docker Desktop](https://www.docker.com/products/docker-desktop/) (with Docker Compose)
- [k6](https://k6.io/docs/getting-started/installation/) (optional — for local testing)

### Step 1: Start the system

```bash
docker compose up -d --build
```

This builds the Node.js images and starts:
- `nginx` on port **80**
- `node1`, `node2`, `node3`, `node4`, `node5` on internal Docker network
- Each node has a Docker healthcheck running every 5s

### Step 2: Verify all services are running

```bash
docker compose ps
```

Expected output:
```
NAME     IMAGE          COMMAND                  SERVICE   HEALTH     STATUS
nginx    nginx:alpine   "/docker-entrypoint.…"   nginx                Up
node1    app            "docker-entrypoint.s…"   node1     healthy    Up
node2    app            "docker-entrypoint.s…"   node2     healthy    Up
node3    app            "docker-entrypoint.s…"   node3     healthy    Up
node4    app            "docker-entrypoint.s…"   node4     healthy    Up
node5    app            "docker-entrypoint.s…"   node5     healthy    Up
```

### Step 3: Test the load balancer manually

```bash
# Make 10 requests and observe distribution
for i in $(seq 1 10); do
  curl -s http://localhost | python3 -c "import sys,json; d=json.load(sys.stdin); print(f'Request {i:2d} → {d[\"server\"]}')"
done
```

### Step 4a: Run k6 locally

```bash
k6 run --vus 1000 --duration 30s test.js
```

### Step 4b: Run k6 via Docker (no local install needed)

```bash
docker compose --profile load-test run k6
```

This spins up a `grafana/k6` container that runs the same test against `http://nginx` (Docker's internal network). The k6 service is behind a **profile** so it doesn't start by default.

---

## 11. Verifying Traffic Distribution

### Manual verification with curl

```bash
for i in $(seq 1 25); do
  curl -s http://localhost | python3 -c "import sys,json; print(json.load(sys.stdin)['server'])"
done
```

**Expected output (5 nodes Round Robin):**

```
instance-1
instance-2
instance-3
instance-4
instance-5
instance-1
instance-2
...
```

Each server gets exactly **1 of every 5** requests.

### k6 distribution summary

The test.js now includes a `handleSummary` function that outputs the distribution:

```json
{
  "distribution": {
    "instance-1": 2000,
    "instance-2": 2000,
    "instance-3": 2000,
    "instance-4": 2000,
    "instance-5": 2000
  },
  "total_requests": 10000,
  "avg_duration": "8.42ms",
  "error_rate": "0.00%"
}
```

Each server should receive ~20% of all requests.

### Using Docker logs

```bash
# Watch Nginx access logs in real-time
docker compose logs -f nginx
```

---

## 12. Failure Scenarios

### Scenario 1: Kill Node 3

```bash
# Kill node3
docker compose stop node3
```

**Expected behavior:**
- Nginx detects failure within 3 failed requests (max_fails=3)
- Node 3 is removed from the pool for 10s (fail_timeout)
- Traffic distributes across Node 1, 2, 4, 5 (~25% each)
- Distribution becomes uneven (5→4 servers)

**Verify:**
```bash
for i in $(seq 1 20); do
  curl -s http://localhost | python3 -c "import sys,json; print(json.load(sys.stdin)['server'])"
done | sort | uniq -c
```

Expected:
```
# instance-3 should not appear
      5 instance-1
      5 instance-2
      5 instance-4
      5 instance-5
```

### Scenario 2: Restart Node 3

```bash
docker compose start node3
```

**Expected behavior:**
- After fail_timeout (10s), Nginx tries Node 3 again
- If it responds, Node 3 rejoins the pool
- `slow_start=5s` gradually ramps traffic: 0% → 20% over 5 seconds
- Distribution returns to even (20% each)

### Scenario 3: Kill Nginx itself

```bash
docker compose stop nginx
```

**Expected behavior:**
- All backend servers are healthy but unreachable
- Users get "Connection refused"
- This is why you need **multiple load balancers** (active-passive or active-active)

### Scenario 4: All nodes down

```bash
docker compose stop node1 node2 node3 node4 node5
curl http://localhost
```

**Expected behavior:**
- Nginx returns `502 Bad Gateway`
- Nginx's `proxy_next_upstream` tries each server, all fail
- Nginx logs: `no live upstreams while connecting to upstream`

### Scenario 5: Health check failure (simulate app crash)

```bash
# Make Node 2 unhealthy by killing its process inside the container
docker compose exec node2 sh -c "kill 1"
```

**Expected behavior:**
- Docker healthcheck detects the failure (3 retries × 5s = 15s)
- Container shows `unhealthy` in `docker compose ps`
- Nginx's passive check removes Node 2 from rotation
- Node 2 container stays up but doesn't serve traffic — Nginx routes around it

### Scenario 6: Slow start — prevent thundering herd

When a server recovers after being down:

```
Time 0s:  Server marked healthy       Traffic: 0%
Time 1s:  Ramp started                Traffic: ~5%
Time 2s:  Gradual increase            Traffic: ~10%
Time 3s:  More traffic                Traffic: ~15%
Time 4s:  Nearly full                 Traffic: ~18%
Time 5s:  Full capacity restored      Traffic: 20%
```

Without `slow_start`, a recovering server would get hit with 20% of traffic instantly — potentially overwhelming it and causing it to crash again. This cascade is called a **thundering herd** problem.

---

## 13. Monitoring & Observability

### What to watch during the load test

| Metric | What it tells you |
|---|---|
| **Response time (p50)** | Typical user experience |
| **Response time (p99)** | Worst-case user experience — outliers matter |
| **Requests per second** | Throughput capacity |
| **Error rate** | Are requests failing? |
| **Distribution per node** | Is Round Robin working? |
| **Health check status** | Are all nodes healthy? |

### Commands to monitor the system

```bash
# Watch Nginx access logs
docker compose logs -f nginx

# Watch Node logs
docker compose logs -f node1 node2 node3 node4 node5

# Resource usage per container
docker stats

# Health check status
docker compose ps

# Check Nginx config from inside container
docker compose exec nginx cat /etc/nginx/nginx.conf
```

### Prometheus + Grafana (future weeks)

In later weeks, we'll add:
- **Prometheus** to collect metrics from Node.js and Nginx
- **Grafana** to visualize latency, throughput, error rates
- **Jaeger** for distributed tracing across the request chain

---

## 14. Interview Questions

### Basic Level

1. **What is load balancing and why do we need it?**
   > Load balancing distributes incoming network traffic across multiple servers. It prevents any single server from becoming overloaded, ensures high availability, and enables horizontal scaling.

2. **How does Round Robin load balancing work?**
   > Requests are distributed sequentially across the server pool. The first request goes to server 1, the second to server 2, and so on, wrapping around after reaching the last server.

3. **What's the difference between Round Robin and Least Connections?**
   > Round Robin distributes equally regardless of server load. Least Connections sends requests to the server with the fewest active connections, which is better when requests have variable processing times.

### Intermediate Level

4. **How does Nginx handle a failed backend server?**
   > Nginx uses passive health checks — if a backend fails `max_fails` times within `fail_timeout`, Nginx marks it as "down" and stops sending traffic. After `fail_timeout` expires, Nginx retries the server with a single request. If it succeeds, the server rejoins the pool.

5. **What is `slow_start` and why is it important?**
   > `slow_start` gradually ramps up traffic to a recovering server over a configured time period. Without it, a recovered server could be hit with full traffic immediately and crash again (thundering herd problem).

6. **What is the difference between active and passive health checks?**
   > Passive health checks monitor real traffic to detect failures — they only "notice" a down server when someone tries to reach it. Active health checks proactively ping backends on a schedule, detecting failures even during low traffic. Active checks require Nginx Plus.

7. **How does `proxy_next_upstream` enable transparent failover?**
   > When a backend fails (error, timeout, http_500, etc.), `proxy_next_upstream` tells Nginx to retry the request on the next server. The client never sees the failure because Nginx handles it internally.

### Advanced Level

8. **How would you implement a weighted load balancing strategy?**
   > ```nginx
   > upstream backend {
   >     server node1:3000 weight=3;  # Gets 3x traffic
   >     server node2:3000 weight=2;
   >     server node3:3000 weight=1;
   > }
   > ```
   > This is useful when servers have different hardware (e.g., Node 1 has 8 vCPUs, Node 3 has 2 vCPUs).

9. **What happens during a "cascade failure" and how do you prevent it?**
   > When one server dies, the remaining servers handle more traffic, which can overload them and cause them to die too. Prevention: circuit breakers, bulkheads, graceful degradation, auto-scaling, `slow_start` on recovery.

10. **Design a zero-downtime deployment strategy using this architecture.**
    > 1. Take Node 1 out of the pool (Nginx detects failures or you use Nginx Plus API)
    > 2. Wait for in-flight requests to drain (connection draining)
    > 3. Deploy new code to Node 1 and restart
    > 4. Wait for health check to pass + slow_start to ramp traffic
    > 5. Repeat for Node 2, 3, 4, 5
    > This is a **rolling deployment** — no downtime, no traffic loss.

---

## Quick Reference

```bash
# ─── Start ───────────────────────────────────────
docker compose up -d --build

# ─── Status ──────────────────────────────────────
docker compose ps
docker compose logs -f nginx

# ─── Manual Test ─────────────────────────────────
for i in $(seq 1 25); do
  curl -s http://localhost | python3 -c "import sys,json; print(json.load(sys.stdin)['server'])"
done

# ─── Load Test (Local k6) ────────────────────────
k6 run --vus 1000 --duration 30s test.js

# ─── Load Test (Dockerized k6) ───────────────────
docker compose --profile load-test run k6

# ─── Failure Scenarios ───────────────────────────
docker compose stop node3              # Kill a node
docker compose start node3             # Restart it
docker compose stop nginx              # Kill the LB
docker compose stop node1 node2 node3 node4 node5  # Kill all

# ─── Stop ────────────────────────────────────────
docker compose down
```

---

> **Next Steps:** Add Redis caching (Week 3), PostgreSQL replication (Week 4), then Kafka, distributed tracing, monitoring, and Kubernetes.
