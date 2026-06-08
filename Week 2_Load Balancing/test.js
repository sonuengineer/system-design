import http from "k6/http";
import { check, sleep } from "k6";
import { Rate } from "k6/metrics";

// ── Configuration ────────────────────────────────────────
// Use K6_BASE_URL env var when running inside Docker, fallback to localhost
const BASE_URL = __ENV.K6_BASE_URL || "http://localhost";

const errorRate = new Rate("errors");

export const options = {
  vus: 1000,
  duration: "30s",
  thresholds: {
    errors: ["rate<0.05"],            // Error rate must be < 5%
    http_req_duration: ["p(95)<200"], // 95% of requests under 200ms
  },
};

export default function () {
  const res = http.get(BASE_URL);

  const isOk = check(res, {
    "status is 200": (r) => r.status === 200,
    "has server field": (r) => {
      try {
        return JSON.parse(r.body).hasOwnProperty("server");
      } catch (_) {
        return false;
      }
    },
  });

  errorRate.add(!isOk);
  sleep(0.1); // 100ms think time between iterations
}

export function handleSummary(data) {
  return {
    stdout: JSON.stringify(
      {
        summary: {
          total_requests: data.metrics?.http_reqs?.values?.count || 0,
          avg_duration: `${(data.metrics?.http_req_duration?.values?.avg || 0).toFixed(2)}ms`,
          p95_duration: `${(data.metrics?.http_req_duration?.values?.["p(95)"] || 0).toFixed(2)}ms`,
          error_rate: `${((data.metrics?.errors?.values?.rate || 0) * 100).toFixed(2)}%`,
        },
        // Check per-server distribution via Nginx access logs:
        //   docker compose logs -f nginx | grep 'GET /'
      },
      null,
      2
    ),
  };
}
