// Load test for payreq, run from the grafana/k6 container inside the cluster.
// Each iteration creates a payment request, pays it and reads it back. A
// create that fails is retried with the same idempotencyKey, the way a real
// client should, so a retry can never create a second request.
// Usage: kubectl run k6 -i --rm --restart=Never --image=grafana/k6:1.8.3 \
//   --env=RATE=50 --env=DURATION=30s --env=API_KEY=dev-key -- run - < scripts/dev/load-test.js
import http from "k6/http";
import { check } from "k6";
import exec from "k6/execution";

const BASE = __ENV.BASE_URL || "http://payreq.payreq.svc";
const RUN = __ENV.RUN_ID || `${Date.now()}`;
const headers = { "x-api-key": __ENV.API_KEY, "content-type": "application/json" };

export const options = {
  scenarios: {
    load: {
      executor: "constant-arrival-rate",
      rate: Number(__ENV.RATE || 50),
      timeUnit: "1s",
      duration: __ENV.DURATION || "30s",
      preAllocatedVUs: 50,
      maxVUs: 1000,
    },
  },
};

function createWithRetry(body) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    const res = http.post(`${BASE}/api/payment-requests`, body, { headers, tags: { name: "create" } });
    if (res.status === 200 || res.status === 201) return res;
  }
  return null;
}

export default function () {
  const key = `${RUN}-${exec.scenario.iterationInTest}`;
  const created = createWithRetry(JSON.stringify({ configId: "load", value: 1000, idempotencyKey: key }));
  if (!check(created, { "created after retries": (r) => r !== null })) return;

  const id = created.json("id");
  const paid = http.post(`${BASE}/api/payment-requests/${id}/pay`, "{}", { headers, tags: { name: "pay" } });
  check(paid, { "paid": (r) => r.status === 200 });
  const read = http.get(`${BASE}/api/payment-requests/${id}`, { headers, tags: { name: "read" } });
  check(read, { "reads as paid": (r) => r.status === 200 && r.json("status") === "paid" });
}

// One line of numbers per run, easy to collect into a table.
export function handleSummary(data) {
  const d = data.metrics.http_req_duration.values;
  const line = {
    rate: Number(__ENV.RATE || 50),
    requests: data.metrics.http_reqs.values.count,
    reqPerSec: Math.round(data.metrics.http_reqs.values.rate),
    p50ms: Math.round(d.med),
    p95ms: Math.round(d["p(95)"]),
    maxMs: Math.round(d.max),
    failedPct: Number((data.metrics.http_req_failed.values.rate * 100).toFixed(2)),
    droppedIterations: data.metrics.dropped_iterations ? data.metrics.dropped_iterations.values.count : 0,
    checksFailed: data.metrics.checks.values.fails,
  };
  return { stdout: JSON.stringify(line) + "\n" };
}
