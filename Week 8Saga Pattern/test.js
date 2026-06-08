import http from "k6/http";
import { check, sleep } from "k6";
import { Rate, Trend } from "k6/metrics";

const ORDER_URL = __ENV.ORDER_SERVICE_URL || "http://localhost:3001";

const sagaErrors = new Rate("saga_errors");
const sagaDuration = new Trend("saga_duration");

export const options = {
  stages: [
    { duration: "10s", target: 10 },
    { duration: "20s", target: 30 },
    { duration: "20s", target: 50 },
    { duration: "20s", target: 30 },
    { duration: "10s", target: 0 },
  ],
  thresholds: {
    saga_errors: ["rate<0.50"],
  },
};

const items = [
  { id: "item-1", price: 29.99 },
  { id: "item-2", price: 89.99 },
  { id: "item-3", price: 34.99 },
  { id: "item-4", price: 399.99 },
  { id: "item-5", price: 59.99 },
];

export default function () {
  const item = items[Math.floor(Math.random() * items.length)];
  const qty = Math.floor(Math.random() * 3) + 1;
  const payload = JSON.stringify({
    itemId: item.id,
    quantity: qty,
    total: +(item.price * qty).toFixed(2),
  });
  const headers = { "Content-Type": "application/json" };

  const res = http.post(`${ORDER_URL}/orders`, payload, { headers });
  const success = check(res, { "order created": (r) => r.status === 200 });
  sagaErrors.add(!success);
  sagaDuration.add(res.timings.duration);

  sleep(Math.random() * 0.2);
}

export function handleSummary(data) {
  return {
    "stdout": JSON.stringify({
      summary: "Week 8: Saga Pattern - Load Test Results",
      total_sagas: data.metrics?.iterations?.count || 0,
      error_rate: `${((data.metrics?.saga_errors?.values?.rate || 0) * 100).toFixed(2)}%`,
      avg_duration_ms: (data.metrics?.saga_duration?.values?.avg || 0).toFixed(1),
    }, null, 2),
  };
}
