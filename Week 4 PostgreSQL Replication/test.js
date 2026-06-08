import http from "k6/http";
import { check, sleep } from "k6";
import { Rate } from "k6/metrics";

const BASE_URL = __ENV.K6_BASE_URL || "http://localhost:3000";
const errorRate = new Rate("errors");

export const options = {
  stages: [
    { duration: "10s", target: 10 },  // Warm up: 10 VUs
    { duration: "20s", target: 50 },  // Ramp: 50 VUs creating orders
    { duration: "20s", target: 100 }, // Peak: 100 VUs
    { duration: "10s", target: 0 },   // Cool down
  ],
  thresholds: {
    errors: ["rate<0.10"],
    http_req_duration: ["p(95)<500"],
  },
};

export default function () {
  // Phase 1: Write an order to PRIMARY
  const productId = (Math.floor(Math.random() * 5) + 1);
  const payload = JSON.stringify({ product_id: productId, quantity: 1 });

  const writeRes = http.post(, payload, {
    headers: { "Content-Type": "application/json" },
  });

  check(writeRes, {
    "order created on primary": (r) => r.status === 201,
    "written to primary": (r) => JSON.parse(r.body).written_to === "primary",
  });

  errorRate.add(writeRes.status !== 201);

  // Phase 2: Read orders from REPLICA
  const readRes = http.get();

  check(readRes, {
    "orders read from replica": (r) => r.status === 200,
    "source is replica": (r) => JSON.parse(r.body).source === "replica",
  });

  sleep(0.5);
}
