# Week 10: Distributed Tracing — OpenTelemetry + Jaeger

> **Trace requests across Gateway → Order → Payment → Inventory services. Find bottlenecks visually with Jaeger.**

---

## Architecture

```text
┌─────────┐     ┌─────────┐     ┌─────────┐     ┌────────────┐
│ Gateway  │────▶│  Order  │────▶│ Payment │────▶│ Inventory  │
│ port4000 │     │ port3001│     │ port3002│     │ port3003   │
│ Root Span│     │ Child   │     │ Child   │     │ Child      │
└────┬─────┘     └─────────┘     └─────────┘     └────────────┘
     │                                                    │
     └───────────────────┐   ┌────────────────────────────┘
                        ▼   ▼
                   ┌──────────────┐
                   │  Jaeger UI   │
                   │ port 16686   │
                   └──────────────┘
```

---

## Quick Start

```bash
cd "Week 10Distributed Tracing"
docker compose up -d --build
```

Access:
- **Jaeger UI**: http://localhost:16686
- **Gateway**: http://localhost:4000
- Open `frontend/index.html` for the dashboard

### Create traced requests

```bash
curl -X POST http://localhost:4000/orders
```

Then open Jaeger UI → Search → Service: "gateway" → Find Traces.

---

## Project Structure

```
Week 10Distributed Tracing/
├── docker-compose.yml       # Jaeger + 4 services
├── test.js                  # k6 load test
├── README.md
├── prompt.md
├── app/
│   ├── shared/
│   │   └── tracer.js        # OpenTelemetry setup (Jaeger exporter)
│   ├── gateway/             # port 4000 — root span
│   ├── order-service/       # port 3001
│   ├── payment-service/     # port 3002
│   └── inventory-service/   # port 3003
└── frontend/index.html
```

---

## Tracing Concepts

| Concept | Description |
|---|---|
| **Trace** | The complete path of a request across services |
| **Span** | A single unit of work within a trace |
| **Context Propagation** | Trace context travels via HTTP headers |
| **Jaeger** | UI for visualizing traces as waterfall diagrams |
