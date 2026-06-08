import http from "k6/http";
import { check, sleep } from "k6";
import { Rate } from "k6/metrics";

const LS_URL = __ENV.LS_URL || "http://localhost:4566";
const errors = new Rate("localstack_errors");

export const options = {
  stages: [
    { duration: "10s", target: 5 },
    { duration: "10s", target: 10 },
    { duration: "10s", target: 0 },
  ],
};

export default function () {
  const res = http.get(`${LS_URL}/_localstack/health`);
  const success = check(res, { "localstack healthy": (r) => r.status === 200 });
  errors.add(!success);
  sleep(1);
}

export function handleSummary(data) {
  return {
    "stdout": JSON.stringify({
      summary: "Week 12: AWS Local - Health Check",
      iterations: data.metrics?.iterations?.count || 0,
      error_rate: `${((data.metrics?.localstack_errors?.values?.rate || 0) * 100).toFixed(2)}%`,
    }, null, 2),
  };
}
