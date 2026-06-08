import http from "k6/http";
import { check, sleep } from "k6";
import { Rate, Trend } from "k6/metrics";

const PAYMENT_URL = __ENV.PAYMENT_URL || "http://localhost:4000";
const UNIQUE_KEY = __ENV.UNIQUE_KEY || "k6-test-key";

const paymentErrors = new Rate("payment_errors");
const paymentDuration = new Trend("payment_duration");

export const options = {
  stages: [
    { duration: "5s", target: 5 },
    { duration: "10s", target: 20 },
    { duration: "15s", target: 50 },
    { duration: "10s", target: 20 },
    { duration: "5s", target: 0 },
  ],
  thresholds: {
    payment_errors: ["rate<0.05"],
  },
};

export default function () {
  // Each VU uses a unique key for the first request, then reuses it
  const key = `${UNIQUE_KEY}-vu-${__VU}-iter-${__ITER}`;
  const headers = {
    "Content-Type": "application/json",
    "Idempotency-Key": key,
  };
  const payload = JSON.stringify({
    amount: 29.99 + Math.random() * 100,
    currency: "USD",
    description: `Load test payment VU=${__VU}`,
  });

  const res = http.post(`${PAYMENT_URL}/payments`, payload, { headers });
  const success = check(res, {
    "payment processed": (r) => r.status === 201 || r.status === 200,
  });
  paymentErrors.add(!success);
  paymentDuration.add(res.timings.duration);

  sleep(Math.random() * 0.1);
}

export function handleSummary(data) {
  return {
    "stdout": JSON.stringify({
      summary: "Week 9: Idempotency - Load Test Results",
      total_requests: data.metrics?.iterations?.count || 0,
      error_rate: `${((data.metrics?.payment_errors?.values?.rate || 0) * 100).toFixed(2)}%`,
      avg_duration_ms: (data.metrics?.payment_duration?.values?.avg || 0).toFixed(1),
      p95_duration_ms: (data.metrics?.payment_duration?.values?.["p(95)"] || 0).toFixed(1),
      note: "Each VU uses unique Idempotency-Key — all should be 201 Created.",
    }, null, 2),
  };
}
