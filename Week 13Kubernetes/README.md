# Week 13: Kubernetes — Running Mini Amazon on Kubernetes

> **Build. Load Test. Break. Observe. Fix. Repeat.** — Now in a Kubernetes cluster.

---

## 📋 Table of Contents

- [Why Kubernetes Exists](#why-kubernetes-exists)
- [Real-World Problem](#real-world-problem)
- [Architecture](#architecture)
- [Prerequisites](#prerequisites)
- [Quick Start](#quick-start)
- [Project Structure](#project-structure)
- [Kubernetes Concepts](#kubernetes-concepts)
- [Deployments & Services](#deployments--services)
- [Horizontal Pod Autoscaler](#horizontal-pod-autoscaler)
- [Ingress](#ingress)
- [Failure Scenarios](#failure-scenarios)
- [Chaos Engineering](#chaos-engineering)
- [Commands Cheat Sheet](#commands-cheat-sheet)
- [Interview Questions](#interview-questions)
- [Troubleshooting](#troubleshooting)

---

## Why Kubernetes Exists

### The Problem
Running microservices on individual machines (or Docker Compose) works for development, but in production you need:
- **Self-healing** — if a service crashes, it should restart automatically
- **Scaling** — handle traffic spikes by adding/removing instances
- **Load balancing** — distribute traffic across instances
- **Rolling updates** — update software without downtime
- **Service discovery** — services need to find each other
- **Configuration management** — manage config across environments

### Kubernetes' Solution
Kubernetes (K8s) is a **container orchestration platform** that automates deployment, scaling, and management of containerized applications. It provides:
- **Declarative configuration** — you describe the desired state, Kubernetes makes it happen
- **Self-healing** — crashed containers restart, unhealthy containers get replaced
- **Auto-scaling** — Horizontal Pod Autoscaler (HPA) scales based on CPU/memory/custom metrics
- **Service discovery & load balancing** — Services provide stable endpoints
- **Rolling updates & rollbacks** — zero-downtime deployments
- **Resource management** — requests and limits ensure fair resource allocation

---

## Real-World Problem

### Mini Amazon on Kubernetes

Previously, we ran Mini Amazon with `docker compose up`. For a real production system:

**Without Kubernetes:**
```bash
docker compose up -d                    # All on one machine
docker compose scale order-service=5    # Manual scaling
# If order-service crashes: manual restart
# If traffic spikes: manual intervention
```

**With Kubernetes:**
```bash
kubectl apply -f k8s/apps/              # Deploy all services
# If order-service crashes: automatic restart (self-healing)
# If traffic spikes: automatic scaling (HPA)
# Rolling update: kubectl rollout
# Service discovery: built-in DNS
```

---

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                    kind Cluster: mini-amazon                  │
│  ┌──────────────────────────────────────────────────────┐   │
│  │                 Control Plane Node                    │   │
│  │  ┌─────────┐ ┌──────────┐ ┌──────────┐               │   │
│  │  │ Ingress │ │ Metrics  │ │   etcd   │               │   │
│  │  │Controller│ │  Server  │ │          │               │   │
│  │  └────┬────┘ └──────────┘ └──────────┘               │   │
│  └───────┼──────────────────────────────────────────────┘   │
│          │                                                   │
│  ┌───────┼──────────────────────────────────────────────┐   │
│  │       │              Worker Node 1                    │   │
│  │  ┌────┴────┐  ┌──────────┐  ┌──────────┐             │   │
│  │  │  Order  │  │  Email   │  │Redpanda  │             │   │
│  │  │ Service │  │ Service  │  │ (Kafka)  │             │   │
│  │  │  Pod 1  │  │  Pod 1   │  │  Pod     │             │   │
│  │  └─────────┘  └──────────┘  └──────────┘             │   │
│  └──────────────────────────────────────────────────────┘   │
│                                                              │
│  ┌──────────────────────────────────────────────────────┐   │
│  │                  Worker Node 2                        │   │
│  │  ┌──────────┐  ┌──────────┐  ┌──────────┐            │   │
│  │  │  Order   │  │Inventory │  │Analytics │            │   │
│  │  │ Service  │  │ Service  │  │ Service  │            │   │
│  │  │  Pod 2   │  │  Pod 1   │  │  Pod 1   │            │   │
│  │  └──────────┘  └──────────┘  └──────────┘            │   │
│  └──────────────────────────────────────────────────────┘   │
│                                                              │
│  ┌──────────────────────────────────────────────────────┐   │
│  │                  Worker Node 3                        │   │
│  │  ┌──────────┐  ┌──────────┐  ┌──────────┐            │   │
│  │  │  Email   │  │Inventory │  │Analytics │            │   │
│  │  │ Service  │  │ Service  │  │ Service  │            │   │
│  │  │  Pod 2   │  │  Pod 2   │  │  Pod 2   │            │   │
│  │  └──────────┘  └──────────┘  └──────────┘            │   │
│  └──────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────┘
```

### Component Overview

| Component | Kubernetes Resource | Purpose |
|---|---|---|
| **kind cluster** | Cluster | Local Kubernetes with 1 control-plane + 2 worker nodes |
| **Order Service** | Deployment + Service (port 3001) | Producer — creates orders, publishes to Kafka |
| **Email Service** | Deployment + Service (port 3002) | Consumer — sends order confirmation emails |
| **Inventory Service** | Deployment + Service (port 3003) | Consumer — reserves stock |
| **Analytics Service** | Deployment + Service (port 3004) | Consumer — aggregates order data |
| **Redpanda** | StatefulSet + Service | Kafka-compatible message broker |
| **Redpanda Console** | Deployment + Service | Kafka management UI on port 8080 |
| **Ingress** | Ingress (nginx) | Route external traffic to services |
| **HPA** | HorizontalPodAutoscaler | Auto-scale based on CPU/memory |
| **Metrics Server** | Deployment | Provide resource metrics for HPA |
| **ConfigMap** | ConfigMap | Shared configuration across services |
| **PDB** | PodDisruptionBudget | Ensure minimum availability during maintenance |

---

## Prerequisites

- **Docker** (Desktop with Kubernetes enabled, or standalone)
- **kind** — Kubernetes in Docker (`brew install kind`)
- **kubectl** — Kubernetes CLI
- **k6** (optional, for load testing)
- **k9s** (optional, terminal UI — `brew install k9s`)

---

## Quick Start

### 1. Create the kind cluster

```bash
cd "Week 13Kubernetes"
kind create cluster --config kind.yaml --wait 120s
```

### 2. Build Docker images and load into cluster

```bash
docker build -t mini-amazon/order-service:latest ./app/order-service/
docker build -t mini-amazon/email-service:latest ./app/email-service/
docker build -t mini-amazon/inventory-service:latest ./app/inventory-service/
docker build -t mini-amazon/analytics-service:latest ./app/analytics-service/

kind load docker-image mini-amazon/order-service:latest --name mini-amazon
kind load docker-image mini-amazon/email-service:latest --name mini-amazon
kind load docker-image mini-amazon/inventory-service:latest --name mini-amazon
kind load docker-image mini-amazon/analytics-service:latest --name mini-amazon
```

### 3. Deploy everything

```bash
# Install NGINX Ingress Controller
kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/main/deploy/static/provider/kind/deploy.yaml

# Deploy Mini Amazon
kubectl apply -f k8s/base/namespace.yaml
kubectl apply -f k8s/base/configmap.yaml
kubectl apply -f k8s/base/redpanda.yaml
kubectl apply -f k8s/apps/
kubectl apply -f k8s/base/hpa.yaml
kubectl apply -f k8s/base/pdb.yaml
kubectl apply -f k8s/base/ingress.yaml
kubectl apply -f k8s/monitoring/metrics-server.yaml
```

### 4. Or use the setup script

```bash
chmod +x scripts/setup.sh
./scripts/setup.sh
```

### 5. Verify

```bash
kubectl get pods -n mini-amazon
kubectl get svc -n mini-amazon
kubectl get hpa -n mini-amazon

# Test an order
curl http://localhost:3001/orders

# Check stats
curl http://localhost:3002/stats
curl http://localhost:3004/analytics
```

---

## Project Structure

```
Week 13Kubernetes/
├── kind.yaml                        # kind cluster configuration
├── README.md                        # This file
├── test.js                          # k6 load test
├── k9s-config.md                    # K9s terminal UI reference
│
├── k8s/
│   ├── base/
│   │   ├── namespace.yaml           # mini-amazon namespace
│   │   ├── configmap.yaml           # Shared configuration
│   │   ├── redpanda.yaml            # Redpanda StatefulSet + Console
│   │   ├── ingress.yaml             # NGINX Ingress rules
│   │   ├── hpa.yaml                 # Horizontal Pod Autoscalers
│   │   └── pdb.yaml                 # Pod Disruption Budgets
│   │
│   ├── apps/
│   │   ├── order-service.yaml       # Order Service Deployment + Service
│   │   ├── email-service.yaml       # Email Service Deployment + Service
│   │   ├── inventory-service.yaml   # Inventory Service Deployment + Service
│   │   └── analytics-service.yaml   # Analytics Service Deployment + Service
│   │
│   └── monitoring/
│       └── metrics-server.yaml      # Metrics Server for HPA
│
├── app/
│   ├── shared/
│   │   └── kafka.js                 # Shared KafkaJS config
│   │
│   ├── order-service/
│   │   ├── server.js                # Producer (port 3001)
│   │   ├── package.json
│   │   └── Dockerfile
│   │
│   ├── email-service/
│   │   ├── server.js                # Consumer (port 3002)
│   │   ├── package.json
│   │   └── Dockerfile
│   │
│   ├── inventory-service/
│   │   ├── server.js                # Consumer (port 3003)
│   │   ├── package.json
│   │   └── Dockerfile
│   │
│   └── analytics-service/
│       ├── server.js                # Consumer (port 3004)
│       ├── package.json
│       └── Dockerfile
│
├── scripts/
│   ├── setup.sh                     # One-click cluster setup
│   └── chaos.sh                     # Failure scenario demonstrations
│
└── frontend/
    └── index.html                   # Kubernetes dashboard
```

---

## Kubernetes Concepts

### Pods

The smallest deployable unit in Kubernetes. A pod wraps one or more containers.

```bash
kubectl get pods -n mini-amazon
kubectl describe pod -n mini-amazon order-service-xxxxx
kubectl logs -n mini-amazon order-service-xxxxx
```

### Deployments

Declarative updates for Pods and ReplicaSets. Desired state = 2 replicas.

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: order-service
  namespace: mini-amazon
spec:
  replicas: 2
  selector:
    matchLabels:
      app: order-service
  template:
    metadata:
      labels:
        app: order-service
    spec:
      containers:
        - name: order-service
          image: mini-amazon/order-service:latest
          ports:
            - containerPort: 3001
```

### Services

An abstract way to expose an application running on a set of pods as a network service.

```yaml
apiVersion: v1
kind: Service
metadata:
  name: order-service
  namespace: mini-amazon
spec:
  ports:
    - port: 3001
      targetPort: 3001
  selector:
    app: order-service
```

### ConfigMaps

Decouple configuration from container images.

```bash
kubectl get configmaps -n mini-amazon
kubectl describe configmap mini-amazon-config -n mini-amazon
```

### Horizontal Pod Autoscaler (HPA)

Automatically scales the number of pods based on CPU/memory utilization.

```bash
kubectl get hpa -n mini-amazon
kubectl describe hpa order-service-hpa -n mini-amazon
```

---

## Deployments & Services

| Service | Image | Port | Replicas | CPU Request | Memory Request |
|---|---|---|---|---|---|
| order-service | mini-amazon/order-service:latest | 3001 | 2 | 100m | 128M |
| email-service | mini-amazon/email-service:latest | 3002 | 2 | 100m | 128M |
| inventory-service | mini-amazon/inventory-service:latest | 3003 | 2 | 100m | 128M |
| analytics-service | mini-amazon/analytics-service:latest | 3004 | 2 | 150m | 256M |
| redpanda | redpandadata/redpanda:v23.2.17 | 9092 | 1 | 200m | 512M |

---

## Horizontal Pod Autoscaler

| HPA | Min | Max | CPU Target | Memory Target |
|---|---|---|---|---|
| order-service-hpa | 2 | 10 | 50% | 70% |
| email-service-hpa | 2 | 8 | 60% | — |
| inventory-service-hpa | 2 | 8 | 60% | — |
| analytics-service-hpa | 2 | 6 | 65% | — |

### How HPA Works

1. **Metrics Server** collects CPU/memory from pods every 15s
2. **HPA controller** queries metrics every 15s
3. **Calculates desired replicas**: `ceil(current_utilization / target_utilization * current_replicas)`
4. **Scales up/down** the deployment's replica count
5. **Cool-down period**: 3-5 min before scaling down to avoid thrashing

### Trigger HPA with Load

```bash
# Run k6 load test
k6 run test.js

# Watch HPA react
kubectl get hpa -n mini-amazon -w
kubectl get pods -n mini-amazon -w
```

---

## Ingress

External traffic enters the cluster through the **Ingress Controller** (NGINX).

```bash
# Add to /etc/hosts:
# 127.0.0.1 mini-amazon.local

# Access via Ingress
curl http://mini-amazon.local/health

# Or direct via NodePort
curl http://localhost:3001/health
```

---

## Failure Scenarios

### 1. Pod Crash — Self-Healing

**Scenario:** A pod crashes due to an application error.

**What happens:**
1. The pod's status changes to `CrashLoopBackOff` or `Error`
2. The **ReplicaSet** controller detects the mismatch between desired (2) and actual (1) pods
3. It creates a new pod immediately
4. The new pod is scheduled onto an available node

**Test it:**
```bash
# Find a pod
kubectl get pods -n mini-amazon

# Delete a pod (simulates crash)
kubectl delete pod -n mini-amazon order-service-xxxxx

# Watch it come back
kubectl get pods -n mini-amazon -w
```

### 2. Node Failure

**Scenario:** A worker node goes down.

**What happens:**
1. Kubernetes detects the node as `NotReady` after a timeout (~40s)
2. Pods on that node are marked as `Terminating`
3. The **ReplicaSet** creates replacement pods on remaining nodes
4. The **Control Plane** continues to operate normally

### 3. Rolling Update

**Scenario:** Deploy a new version of the order service.

**What happens:**
1. Kubernetes creates a new ReplicaSet with the new image
2. Scales up the new ReplicaSet (1 pod at a time by default)
3. Scales down the old ReplicaSet
4. Zero downtime — traffic flows throughout

**Test it:**
```bash
kubectl set image deployment/order-service -n mini-amazon     order-service=mini-amazon/order-service:v2

# Watch rollout
kubectl rollout status deployment/order-service -n mini-amazon
```

### 4. Resource Exhaustion

**Scenario:** Traffic spike causes high CPU usage.

**What happens:**
1. CPU utilization exceeds the 50% HPA target
2. HPA calculates needed replicas
3. Scales up gradually (to avoid instability)
4. When traffic subsides, scales back down (with cool-down)

### 5. Service Isolation (Network Policy)

**Scenario:** Isolate a compromised service.

**What happens:**
1. A NetworkPolicy denies all ingress traffic to the service
2. Other services can no longer reach it
3. The service can still send outbound messages (if not restricted)

---

## Chaos Engineering

Run failure scenarios interactively:

```bash
chmod +x scripts/chaos.sh
./scripts/chaos.sh
```

Available scenarios:
- **1) Pod Crash** — delete a pod, watch self-healing
- **2) Scale Down** — reduce replicas to 0, observe isolation
- **3) Resource Exhaustion** — generate load, trigger HPA
- **4) Network Partition** — isolate a service with NetworkPolicy
- **5) Rolling Update** — trigger zero-downtime deployment

---

## Commands Cheat Sheet

### Cluster Management
```bash
kind create cluster --config kind.yaml           # Create cluster
kind get clusters                                 # List clusters
kind delete cluster --name mini-amazon             # Delete cluster
kubectl cluster-info --context kind-mini-amazon    # Cluster info
```

### Pods
```bash
kubectl get pods -n mini-amazon                    # List pods
kubectl get pods -n mini-amazon -w                 # Watch pods
kubectl describe pod -n mini-amazon <pod>          # Pod details
kubectl logs -n mini-amazon <pod>                  # Pod logs
kubectl logs -n mini-amazon -l app=order-service   # All service logs
kubectl exec -it -n mini-amazon <pod> -- sh        # Shell into pod
```

### Deployments
```bash
kubectl get deployments -n mini-amazon              # List deployments
kubectl scale deployment order-service --replicas=5  # Scale
kubectl rollout status deployment/order-service      # Rollout status
kubectl rollout history deployment/order-service     # Rollout history
kubectl rollout undo deployment/order-service        # Rollback
```

### Services
```bash
kubectl get svc -n mini-amazon               # List services
kubectl describe svc order-service -n mini-amazon  # Service details
```

### ConfigMap & Secrets
```bash
kubectl get configmaps -n mini-amazon
kubectl describe configmap mini-amazon-config -n mini-amazon
```

### HPA
```bash
kubectl get hpa -n mini-amazon               # List HPAs
kubectl describe hpa order-service-hpa -n mini-amazon  # HPA details
```

### Debugging
```bash
kubectl get events -n mini-amazon --sort-by='.lastTimestamp'  # Recent events
kubectl top pods -n mini-amazon              # Resource usage
kubectl top nodes                            # Node resource usage
```

### Clean Up
```bash
kind delete cluster --name mini-amazon        # Delete everything
```

---

## Interview Questions

### Q1: What's the difference between a Deployment and a StatefulSet?
- **Deployment**: For stateless applications. Pods are interchangeable, can be scaled up/down arbitrarily, have random names (e.g., `order-service-7d4f8b9c6-abcde`).
- **StatefulSet**: For stateful applications (databases, message brokers). Pods have stable identities (e.g., `redpanda-0`), stable network identities, and persistent storage per pod.

### Q2: How does the Horizontal Pod Autoscaler work?
1. **Metrics Server** collects CPU/memory utilization from each pod
2. **HPA controller** calculates the desired replica count
3. Formula: `desiredReplicas = ceil(currentReplicas × (currentMetricValue / targetMetricValue))`
4. The HPA updates the Deployment's `replicas` field
5. The Deployment controller creates/removes pods accordingly

### Q3: Explain a rolling update strategy.
A rolling update replaces pods incrementally to ensure zero downtime:
1. Creates a new ReplicaSet with the new image
2. Scales up the new ReplicaSet (one pod at a time)
3. Scales down the old ReplicaSet
4. **MaxSurge**: How many extra pods can be created (default 25%)
5. **MaxUnavailable**: How many pods can be down (default 25%)

### Q4: What is the difference between a Readiness and Liveness probe?
- **Readiness probe**: Checks if the pod is ready to serve traffic. If it fails, the pod is removed from the Service's endpoints (no traffic routed).
- **Liveness probe**: Checks if the pod is healthy. If it fails, the pod is restarted.
- Use case: A pod may be alive but not ready (e.g., still loading data). Readiness probe prevents traffic during warmup.

### Q5: How does service discovery work in Kubernetes?
Kubernetes uses **DNS-based service discovery** via CoreDNS:
1. Each Service gets a DNS name: `<service>.<namespace>.svc.cluster.local`
2. Example: `order-service.mini-amazon.svc.cluster.local:3001`
3. Pods within the same namespace can use the short name: `order-service:3001`
4. The Service load-balances across all healthy pods matching its selector

### Q6: Explain resource requests vs limits.
- **Requests**: Guaranteed minimum. Used for scheduling decisions. Pods are placed on nodes with enough capacity.
- **Limits**: Maximum allowed. If a pod exceeds its limit, it's throttled (CPU) or killed (memory, OOMKill).
- Quality of Service classes:
  - **Guaranteed**: requests == limits (highest priority)
  - **Burstable**: requests < limits (medium priority)
  - **BestEffort**: no requests or limits (lowest priority)

### Q7: What happens when a node fails?
1. **Node controller** detects the node hasn't reported for `node-monitor-period` (default 5s) + `node-monitor-grace-period` (default 40s)
2. Node status changes to `NotReady` then `Unknown`
3. After `pod-eviction-timeout` (default 5min), pods on the failed node are terminated
4. **ReplicaSet** creates replacement pods on healthy nodes
5. Pods with certain tolerations may survive longer

### Q8: What is a PodDisruptionBudget?
A **PodDisruptionBudget (PDB)** ensures a minimum number of pods are available during voluntary disruptions (e.g., node maintenance, rolling updates):
```yaml
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: order-service-pdb
spec:
  minAvailable: 1         # At least 1 pod must be available
  selector:
    matchLabels:
      app: order-service
```
- `minAvailable`: Absolute minimum pods (or percentage)
- `maxUnavailable`: Maximum pods that can be unavailable

### Q9: How do you handle secrets in Kubernetes?
- **Secrets**: Base64-encoded, mounted as files or env vars
- **External secrets**: Use operators (External Secrets Operator, HashiCorp Vault)
- **Best practice**: Never commit secrets to git. Use sealed-secrets or SOPS for GitOps.
- **Encryption**: Enable encryption at rest for etcd

### Q10: What's the difference between kind, k3d, minikube, and kubeadm?
- **kind**: Kubernetes in Docker — runs full K8s in Docker containers. Fastest startup (~1min). Best for CI/CD and local testing.
- **k3d**: Rancher's K3s in Docker. Lighter than kind. Supports multi-node.
- **minikube**: Runs a VM with a single-node cluster. Heavier but supports more features (addons, dashboard).
- **kubeadm**: Production-grade tool to bootstrap real clusters on VMs/bare metal.

---

## Troubleshooting

### Pod stuck in Pending
```bash
kubectl describe pod -n mini-amazon <pod>
# Check for insufficient resources, node selector issues, or PVC binding
```

### Pod stuck in CrashLoopBackOff
```bash
kubectl logs -n mini-amazon <pod> --previous
# Check application errors
kubectl describe pod -n mini-amazon <pod>
# Check for OOMKill, probe failures
```

### ImagePullBackOff / ErrImagePull
```bash
# For kind: ensure image is loaded
kind load docker-image mini-amazon/order-service:latest --name mini-amazon
```

### Service not accessible
```bash
# Verify endpoints exist
kubectl get endpoints -n mini-amazon order-service

# Verify pod labels match selector
kubectl get pods -n mini-amazon --show-labels

# Port-forward for direct access
kubectl port-forward -n mini-amazon service/order-service 3001:3001
```

### HPA not scaling
```bash
# Ensure Metrics Server is running
kubectl get pods -n kube-system | grep metrics-server

# Check HPA events
kubectl describe hpa order-service-hpa -n mini-amazon

# Verify pods have resource requests set
kubectl describe pod -n mini-amazon order-service-xxxxx
```

### Ingress not working
```bash
# Ensure NGINX Ingress Controller is running
kubectl get pods -n ingress-nginx

# Check Ingress resource
kubectl describe ingress -n mini-amazon

# For kind: verify port mappings
# kind.yaml must have extraPortMappings for ports 80 and 443
```

### Reset everything
```bash
kind delete cluster --name mini-amazon
kind create cluster --config kind.yaml --wait 120s
```

---

## Reference

- [kind Documentation](https://kind.sigs.k8s.io/)
- [Kubernetes Documentation](https://kubernetes.io/docs/)
- [k9s - Terminal UI](https://k9scli.io/)
- [NGINX Ingress Controller](https://kubernetes.github.io/ingress-nginx/)
- [Redpanda Documentation](https://docs.redpanda.com/)

---

## License

MIT — built for learning purposes as part of the System Design Mastery Roadmap.
