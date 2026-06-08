import http from "k6/http";
import { check, sleep } from "k6";
import { Rate, Trend } from "k6/metrics";

const ORDER_URL = __ENV.ORDER_SERVICE_URL || "http://localhost:3001";

const orderErrorRate = new Rate("order_errors");
const orderDuration = new Trend("order_duration");

export const options = {
  stages: [
    { duration: "10s", target: 20 },
    { duration: "20s", target: 50 },
    { duration: "30s", target: 100 },
    { duration: "20s", target: 50 },
    { duration: "10s", target: 0 },
  ],
  thresholds: {
    order_errors: ["rate<0.05"],
  },
};

export default function () {
  const res = http.get(`${ORDER_URL}/health`);
  const success = check(res, {
    "health check passed": (r) => r.status === 200,
  });
  orderErrorRate.add(!success);
  orderDuration.add(res.timings.duration);
  sleep(1);
}

export function handleSummary(data) {
  return {
    "stdout": JSON.stringify({
      summary: "Week 13: Kubernetes - Load Test Results",
      total_requests: data.metrics?.iterations?.count || 0,
      error_rate: `${((data.metrics?.order_errors?.values?.rate || 0) * 100).toFixed(2)}%`,
      avg_duration_ms: (data.metrics?.order_duration?.values?.avg || 0).toFixed(1),
      p95_duration_ms: (data.metrics?.order_duration?.values?.["p(95)"] || 0).toFixed(1),
    }, null, 2),
  };
}
