import http from "k6/http";
import { check, sleep } from "k6";
import { Rate, Trend } from "k6/metrics";

const ORDER_URL = __ENV.ORDER_SERVICE_URL || "http://host.docker.internal:3001";

const orderErrorRate = new Rate("order_errors");
const orderDuration = new Trend("order_duration");

export const options = {
  stages: [
    { duration: "10s", target: 50 },   // Ramp up to 50 VUs
    { duration: "20s", target: 100 },  // Ramp up to 100 VUs
    { duration: "20s", target: 200 },  // Peak at 200 VUs
    { duration: "20s", target: 100 },  // Scale down
    { duration: "10s", target: 0 },    // Cool down
  ],
  thresholds: {
    order_errors: ["rate<0.10"], // <10% errors
  },
};

const items = [
  { id: "item-1", price: 29.99 },
  { id: "item-2", price: 89.99 },
  { id: "item-3", price: 34.99 },
  { id: "item-4", price: 399.99 },
  { id: "item-5", price: 59.99 },
  { id: "item-6", price: 249.99 },
  { id: "item-7", price: 129.99 },
  { id: "item-8", price: 44.99 },
  { id: "item-9", price: 39.99 },
  { id: "item-10", price: 19.99 },
];

const cities = ["New York", "San Francisco", "London", "Tokyo", "Berlin", "Sydney", "Toronto", "Singapore"];
const categories = ["electronics", "furniture", "audio", "accessories"];

function randomOrder() {
  const item = items[Math.floor(Math.random() * items.length)];
  const qty = Math.floor(Math.random() * 3) + 1;
  return JSON.stringify({
    orderId: `k6-${__VU}-${__ITER}-${Date.now()}`,
    userId: `user-${Math.floor(Math.random() * 1000) + 1}`,
    item: item.id,
    itemId: item.id,
    category: categories[Math.floor(Math.random() * categories.length)],
    quantity: qty,
    total: +(item.price * qty).toFixed(2),
    city: cities[Math.floor(Math.random() * cities.length)],
    timestamp: new Date().toISOString(),
  });
}

export default function () {
  const payload = randomOrder();
  const headers = { "Content-Type": "application/json" };

  const res = http.post(`${ORDER_URL}/orders`, payload, { headers });

  const success = check(res, {
    "order created": (r) => r.status === 200,
  });

  orderErrorRate.add(!success);
  orderDuration.add(res.timings.duration);

  sleep(Math.random() * 0.1); // 0-100ms between requests
}

export function handleSummary(data) {
  const es = data.metrics?.order_errors?.values || {};
  const dur = data.metrics?.order_duration?.values || {};

  return {
    "stdout": JSON.stringify({
      summary: "Week 6: Kafka Event-Driven Architecture - Load Test Results",
      total_orders: data.metrics?.iterations?.count || 0,
      error_rate: `${((es.rate || 0) * 100).toFixed(2)}%`,
      avg_duration_ms: (dur.avg || 0).toFixed(1),
      p95_duration_ms: (dur["p(95)"] || 0).toFixed(1),
    }, null, 2),
  };
}
