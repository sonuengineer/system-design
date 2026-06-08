import http from "k6/http";
import { check, sleep } from "k6";
import { Rate, Trend } from "k6/metrics";

const GATEWAY_URL = __ENV.GATEWAY_URL || "http://localhost:4000";
const traceErrors = new Rate("trace_errors");
const traceDuration = new Trend("trace_duration");

export const options = {
  stages: [
    { duration: "10s", target: 10 },
    { duration: "20s", target: 30 },
    { duration: "20s", target: 50 },
    { duration: "20s", target: 30 },
    { duration: "10s", target: 0 },
  ],
  thresholds: { trace_errors: ["rate<0.10"] },
};

export default function () {
  const res = http.post(`${GATEWAY_URL}/orders`, JSON.stringify({}), {
    headers: { "Content-Type": "application/json" },
  });
  const success = check(res, { "order traced": (r) => r.status === 200 });
  traceErrors.add(!success);
  traceDuration.add(res.timings.duration);
  sleep(Math.random() * 0.2);
}

export function handleSummary(data) {
  return {
    "stdout": JSON.stringify({
      summary: "Week 10: Distributed Tracing - Load Test",
      total_requests: data.metrics?.iterations?.count || 0,
      error_rate: `${((data.metrics?.trace_errors?.values?.rate || 0) * 100).toFixed(2)}%`,
      avg_duration_ms: (data.metrics?.trace_duration?.values?.avg || 0).toFixed(1),
    }, null, 2),
  };
}
