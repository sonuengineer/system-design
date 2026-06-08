# Week 11: Monitoring — Prometheus + Grafana

> **Add Prometheus metrics to Node.js, visualize with Grafana.**

## Quick Start

```bash
cd "Week 11Monitoring"
docker compose up -d --build
```

Access:
- **Node App**: http://localhost:5000
- **Prometheus**: http://localhost:9090
- **Grafana**: http://localhost:3000 (admin / admin)
- **Metrics**: http://localhost:5000/metrics

## Metrics Tracked

| Metric | Type | Description |
|---|---|---|
| http_requests_total | Counter | Total requests by method/path/status |
| http_request_duration_ms | Histogram | Latency buckets (5ms to 2.5s) |
| active_orders | Gauge | Currently processing orders |
| order_failures_total | Counter | Total failed orders |
| revenue_total | Counter | Total revenue processed |
| Default metrics | Gauge | CPU, memory, event loop lag |
