import http from "k6/http";
import { check, sleep } from "k6";
import { Rate, Trend } from "k6/metrics";

const BASE_URL = __ENV.K6_BASE_URL || "http://localhost:4000";

const keyFailRate = new Rate("key_errors");
const setDuration = new Trend("set_duration");
const getDuration = new Trend("get_duration");

export let options = {
  vus: 100,
  duration: "20s",
  thresholds: {
    key_errors: ["rate<0.05"],
    http_req_duration: ["p(95)<100"],
  },
};

const USERS = [
  "User1","User2","User3","User4","User5",
  "User6","User7","User8","User9","User10",
  "alice","bob","charlie","dave","eve",
  "frank","grace","henry","ivy","jack",
  "kate","leo","mia","nick","olivia",
  "peter","quinn","rose","sam","tina",
];

export default function () {
  const user = USERS[Math.floor(Math.random() * USERS.length)];
  const value = "data-" + Math.random().toString(36).substring(7);

  const setRes = http.post(BASE_URL + "/set", JSON.stringify({ key: user, value: value }), {
    headers: { "Content-Type": "application/json" },
  });
  setDuration.add(setRes.timings.duration);
  check(setRes, { "set status 200": (r) => r.status === 200 }) || keyFailRate.add(1);

  const getRes = http.get(BASE_URL + "/get/" + user);
  getDuration.add(getRes.timings.duration);
  check(getRes, { "get status 200": (r) => r.status === 200 }) || keyFailRate.add(1);

  sleep(0.1);
}

export function handleSummary(data) {
  const ringRes = http.get(BASE_URL + "/ring");
  let distribution = {};
  try { distribution = JSON.parse(ringRes.body).distribution || {}; } catch (e) {}

  const simRes = http.post(BASE_URL + "/simulate-removal/redis2");
  let simResult = {};
  try { simResult = JSON.parse(simRes.body); } catch (e) {}

  return {
    stdout: JSON.stringify({
      summary: "Consistent Hashing Load Test Results",
      total_requests: data.metrics.http_reqs && data.metrics.http_reqs.count,
      node_distribution: distribution,
      simulated_removal: {
        node: "redis2",
        keys_to_move: simResult.movedKeys || 0,
        percent_moved: simResult.percentMoved || 0,
      },
      http_req_duration: {
        avg: (data.metrics.http_req_duration && data.metrics.http_req_duration.avg.toFixed(2) + "ms"),
        p95: (data.metrics.http_req_duration && data.metrics.http_req_duration["p(95)"].toFixed(2) + "ms"),
      },
      error_rate: (data.metrics.key_errors && (data.metrics.key_errors.rate * 100).toFixed(2) + "%"),
    }, null, 2),
  };
}