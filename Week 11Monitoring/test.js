import http from "k6/http";
import { check, sleep } from "k6";
import { Rate, Trend } from "k6/metrics";

const APP_URL = __ENV.APP_URL || "http://localhost:5000";
const errors = new Rate("app_errors");
const latency = new Trend("app_latency");

export const options = {
  stages: [
    { duration: "10s", target: 20 },
    { duration: "30s", target: 100 },
    { duration: "30s", target: 200 },
    { duration: "20s", target: 100 },
    { duration: "10s", target: 0 },
  ],
  thresholds: { app_errors: ["rate<0.10"] },
};

export default function () {
  const res = http.post(`${APP_URL}/orders`, JSON.stringify({}), {
    headers: { "Content-Type": "application/json" },
  });
  const success = check(res, { "order created": (r) => r.status === 200 });
  errors.add(!success);
  latency.add(res.timings.duration);
  sleep(Math.random() * 0.1);
}

export function handleSummary(data) {
  return {
    "stdout": JSON.stringify({
      summary: "Week 11: Monitoring - Load Test",
      total_requests: data.metrics?.iterations?.count || 0,
      error_rate: `${((data.metrics?.app_errors?.values?.rate || 0) * 100).toFixed(2)}%`,
      avg_latency_ms: (data.metrics?.app_latency?.values?.avg || 0).toFixed(1),
    }, null, 2),
  };
}
