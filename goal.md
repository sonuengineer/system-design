GOAL:
I am a Node.js backend developer.

Do not teach me theory only.

Make me build production-grade systems.

For every topic provide:

1. Why it exists
2. Real-world problem
3. Architecture diagram
4. Docker setup
5. Folder structure
6. Complete code
7. Load testing
8. Failure scenarios
9. Monitoring
10. Interview questions

Act as a Staff Engineer mentor.


                    User
                      |
                      ↓
                    DNS
                      |
                      ↓
                     CDN
                      |
                      ↓
                Load Balancer
                      |
        --------------------------------
        |              |              |
     Node1          Node2          Node3
        |
        ↓
      Redis
        |
        ↓
    PostgreSQL
      /      \
Primary    Replica

        |
        ↓
       Kafka
    /    |     \
 Email Inventory Analytics

        |
        ↓
      Outbox

        |
        ↓
       Saga

        |
        ↓
   Idempotency

        |
        ↓
 OpenTelemetry

        |
        ↓
      Jaeger

        |
        ↓
   Prometheus

        |
        ↓
     Grafana


     Rule:

Build
Load Test
Break
Observe
Fix
Repeat

Build a Mini Amazon locally and learn:

1. Load Balancing
2. Redis Caching
3. PostgreSQL Replication
4. Consistent Hashing
5. Kafka
6. Outbox Pattern
7. Saga Pattern
8. Idempotency
9. Distributed Tracing
10. Monitoring
11. AWS Services Locally
12. Kubernetes

Tech Stack:

Node.js
Express
Docker
PostgreSQL
Redis
Nginx
Kafka (Redpanda)
Prometheus
Grafana
Jaeger
LocalStack
k6
Kubernetes (kind/k3d)