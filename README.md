# payreq - Payment Requests Service

A small payment requests API. The code stays thin on purpose, most of the effort goes into running it well.

For the story of why it is built this way, see [Payreq - A Payment Requests API Built and Tested in Four Hours](https://edy.tarbide.com/projects/payment-requests-api-in-four-hours/).

## The API

All `/api` routes need an `X-Api-Key` header. Errors come back as `{ "code", "message" }`.

| Method and path | Does |
|---|---|
| `POST /api/payment-requests` | Create. Body: `configId`, `value` (integer cents), optional `externalRef`, `expirySeconds`, `idempotencyKey` |
| `GET /api/payment-requests/{id}` | Read, with the status worked out at read time |
| `POST /api/payment-requests/{id}/pay` | Mark as `paid`. Only allowed while `new` |
| `POST /api/payment-requests/{id}/void` | Mark as `cancelled`. Allowed while `new` or `paid`, within 24 hours of creation |
| `GET /healthz` | Liveness: the process is up. No key needed |
| `GET /readyz` | Readiness: the store answers. No key needed |

| Code | Status | When |
|---|---|---|
| `VALIDATION_ERROR` | 400 | The body or path does not match the schema |
| `UNAUTHORIZED` | 401 | Missing or wrong `X-Api-Key` |
| `PAYMENT_REQUEST_NOT_FOUND` | 404 | Unknown id |
| `INVALID_STATE_TRANSITION` | 409 | Paying a request that is not `new`, or voiding one that is `expired` or `cancelled`. The current `status` is in the body |
| `VOID_WINDOW_EXCEEDED` | 409 | Voiding more than 24 hours after creation |
| `IDEMPOTENCY_KEY_REUSED` | 409 | The same `idempotencyKey` with a different body |
| `RATE_LIMIT_EXCEEDED` | 429 | Over the limit for this API key. `Retry-After` says how many seconds to wait |
| `NOT_READY` | 503 | From `/readyz` when the store does not answer |

## How to Run It

Needs Node.js 26 or later.

```sh
npm install
API_KEY=dev-key npm run dev
```

```sh
curl -X POST localhost:3000/api/payment-requests \
  -H 'x-api-key: dev-key' -H 'content-type: application/json' \
  -d '{"configId":"cfg-1","value":1250,"idempotencyKey":"order-1"}'
```

| Setting | Default | |
|---|---|---|
| `API_KEY` | none, required | The key clients send in `X-Api-Key` |
| `PORT`, `HOST` | `3000`, `0.0.0.0` | |
| `LOG_LEVEL` | `info` | |
| `RATE_LIMIT_PER_MINUTE` | `200` | Per API key, per pod |
| `STORE` | `memory` | `memory` or `dynamodb` |
| `AWS_REGION` | none | Required with `dynamodb` |
| `DYNAMODB_TABLE` | `payreq` | |
| `DYNAMODB_ENDPOINT` | none | Only for DynamoDB Local |

Checks: `npm run lint` (ESLint and the type check) and `npm test`.

### With DynamoDB Local

```sh
docker run -d --name dynamodb -p 8000:8000 amazon/dynamodb-local:3.3.2
export STORE=dynamodb AWS_REGION=us-east-1 DYNAMODB_ENDPOINT=http://localhost:8000
export AWS_ACCESS_KEY_ID=local AWS_SECRET_ACCESS_KEY=local
npm run db:create
API_KEY=dev-key npm run dev
```

With `DYNAMODB_ENDPOINT` set, `npm test` also runs the store tests against DynamoDB Local.

### In Docker

```sh
docker build -t payreq:dev .
docker run -p 3000:3000 -e API_KEY=dev-key payreq:dev
```

### On Kubernetes

`deploy/base` holds the manifests for a real cluster, using the image CI pushes and real DynamoDB. `deploy/kind` adds DynamoDB Local and a Job that creates the table, and swaps in a local image:

```sh
kind create cluster --name payreq
docker build -t payreq:dev . && kind load docker-image payreq:dev --name payreq
kubectl apply -f deploy/base/namespace.yaml
kubectl -n payreq create secret generic payreq --from-literal=API_KEY=dev-key
kubectl apply -k deploy/kind
kubectl -n payreq rollout status deploy/payreq
```

The Secret is created by command before the pods, and never committed.

Traces and metrics go to a single Grafana container (`grafana/otel-lgtm`) in its own namespace:

```sh
kubectl apply -f deploy/kind/otel-lgtm.yaml
kubectl -n observability port-forward svc/otel-lgtm 3000:3000
```

Grafana is then at `localhost:3000`, user `admin`, password `admin`. Traces are under Tempo, metrics such as `http_server_request_duration_seconds` under Prometheus.

### Terraform

`infra/` creates the DynamoDB table in a real AWS account: `tofu init`, then `tofu apply -var region=<region>`. CI checks it with `tofu validate` but does not apply it.

## Decisions and Trade-offs

### The Service

- **TypeScript without a build step.** Node 26 runs `.ts` files directly by removing the types. `tsc` only checks types. This keeps one less moving part in the image and in CI. The cost is that only syntax that can be erased is allowed, so no enums or parameter properties.
- **Money is integer cents.** Floats cannot hold most decimal amounts exactly. The schema accepts integers from 1 to 100,000,000 (one million in the main unit). A string such as `"100"` is rejected, type coercion is turned off.
- **Unknown fields are rejected, not dropped.** A typo such as `expiry` instead of `expirySeconds` should fail loudly, not create a request with the default expiry.
- **Expiry is worked out at read time.** A `new` request past `expiresAt` reads as `expired`. No background job is needed for the answer to be right. The stored status stays `new` until something writes it.
- **Idempotency saves the whole response with the key.** A retry gets exactly what the first call returned, even if the request has been paid since. The key also stores a SHA-256 fingerprint of the body, so the same key with a different body is refused with 409 instead of quietly returning the wrong request.
- **The request and its key are saved in one step.** The store interface has a single `create` that writes both or neither, so a crash or two concurrent retries cannot leave a request without its key.
- **Pay is a conditional update.** The store only writes `paid` if the stored status is still `new`, so two concurrent payments cannot both succeed.
- **The API key is compared in constant time.** Both sides are hashed with SHA-256 and compared with `timingSafeEqual`, so length and content leak nothing through timing. The key is never logged.
- **Void records the status only.** A void moves `new` or `paid` to `cancelled` within 24 hours of `createdAt`, using the same conditional update as pay, so a pay and a void of the same request cannot both succeed. Voiding a paid request would refund it, but this service has no payment backend, so no money moves. A repeated void returns `409`, the same as a repeated pay. A client that lost its connection reads the request to find out what happened.
- **Rate limiting per API key, counted in each pod.** `@fastify/rate-limit` with its memory store answers `429` with `RATE_LIMIT_EXCEEDED` and a `Retry-After` header. It covers `/api` only, so probes are never limited. Auth runs first, so a request with a bad key gets `401` and is never counted. Two limits follow from the choices: each pod keeps its own count, so the real limit is about 200 times the replica count, 400 with two pods. And there is one static key today, so "per key" works as one shared limit for every client. An exact limit across pods needs a shared counter such as Redis, one more service to run, not worth it for a limit that only has to stop abuse.
- **Graceful shutdown.** On `SIGTERM` the server finishes requests in flight before it exits.

### The Store

- **DynamoDB with one table.** Payment requests and idempotency keys share one table, told apart by a key prefix (`request#` and `idempotency#`). That lets one `TransactWriteItems` call write both with an `attribute_not_exists` condition on each. Reads use strong consistency, so a pay straight after a create always finds the request.
- **The same tests for every store.** The store tests run against the memory store always and against DynamoDB Local when an endpoint is set, as in CI. That keeps the two behaving the same.
- **Short SDK timeouts.** One second to connect and three to answer, so a missing database fails a request quickly instead of holding it open.
- **What DynamoDB Local does not prove.** It checks the API calls, conditions and transactions. It does not show throttling, IAM permissions, latency or capacity limits.

### Terraform

- **Terraform targets real AWS only.** Since version 5.80 the AWS provider waits after creating a table for a warm throughput status that DynamoDB Local never returns, so `apply` against Local hangs until it times out. The options were to pin an old provider or keep a current one and create the local table another way. I kept the current provider. `npm run db:create` creates the same key schema in DynamoDB Local with the SDK. The cost is that the table shape is written down twice, `infra/main.tf` and `src/store/dynamodb.ts` point at each other so they are changed together.
- **Point-in-time recovery and deletion protection are on.** Losing a payments table by accident should take more than one command.
- **No remote state yet.** For a shared setup the state would go in an S3 bucket with locking.

### Container and CI

- **Small attack surface over small size.** The final image has no npm, which removed every high and critical finding (all in npm's bundled `tar`). The image is 66 MB compressed and 220 MB unpacked. The Node base layer is 177 MB of that, so there is little left to cut. A distroless base would be another moving part for a small gain.
- **Runs as the `node` user.** The app files stay owned by root, so the process cannot change its own code.
- **CI fails on high and critical findings that have a fix** (`ignore-unfixed`). When no patched version exists yet, failing the build would block every deploy, fixes included, until someone else ships a patch. The finding is still in the image though, so it should stay visible (see below).
- **Actions are pinned to commit SHAs.** A moved or hijacked tag cannot change what runs in CI.
- **Images go to ghcr.io only from `main`.** Pull requests build and scan but do not push. Each push is tagged with the commit SHA and the branch name.

### Kubernetes

- **Liveness waits three seconds, three times.** It should only restart a process that is stuck. The load test showed the one second default restarting pods that were only busy, see Load and Failure Tests.
- **Separate liveness and readiness.** Liveness only checks the process. Readiness also checks the store, so a database outage takes pods out of the Service instead of restarting them in a loop.
- **Rolling updates drop nothing.** `maxUnavailable: 0`, a five second `preStop` sleep so the Service stops sending traffic before `SIGTERM`, and graceful shutdown in the app. Tested on kind: 607 requests during a rolling restart, none failed.
- **Restricted pod security.** The namespace enforces the `restricted` level. The pod runs as a non-root user with a read-only root filesystem, no capabilities and no service account token.
- **A memory request and limit, no CPU limit.** A CPU limit throttles a Node process without protecting anything else. The memory limit restarts a pod that leaks.
- **Two replicas on a shared store.** With the memory store each pod held its own data, so a request created on one pod was not found on the other. Moving to DynamoDB made the pods stateless. The conditional writes already in the store keep two pods from paying the same request or reusing an idempotency key twice.
- **DynamoDB Local keeps its data on a volume.** In memory, a restart of the store pod lost the table, and every payreq pod stayed unready until someone recreated it. On a volume the table and its items survive a restart, as they would in real DynamoDB. Tested on kind: a request created before the restart was still there after it, and its idempotency key still worked.
- **The local table is created by a Job with the AWS CLI image,** so no dev script ships in the production image, which holds only what production runs. Running it again changes nothing. The cost is that the key schema is now written in three places: `infra/main.tf`, the local development script and the Job. It is one string key, and each copy points at `infra/` as the one to follow.

### Observability

- **OpenTelemetry is switched on by configuration, not code.** The standard Node package `@opentelemetry/auto-instrumentations-node` is loaded with `NODE_OPTIONS=--import ...` in the kind overlay. Only the `http` and `aws-sdk` instrumentations are enabled, the package loads dozens by default. The base manifests do not set it, so a cluster without a collector sends nothing.
- **An exception to one rule.** `src/config.ts` is otherwise the only place that reads environment variables. The OpenTelemetry SDK reads its own `OTEL_*` variables. Routing them through `config.ts` would mean writing custom SDK setup code, the worse trade.
- **Grafana runs in its own namespace.** The `grafana/otel-lgtm` image runs as root, so it cannot run in the `payreq` namespace, which enforces the `restricted` level. It is a local tool, production would send to a managed backend.
- **Route names come from `@fastify/otel`,** the Fastify team's own plugin, registered in `src/server.ts` with its documented `registerOnInitialization` option. The general package dropped its Fastify instrumentation in March 2026. Without it the metrics could not say which endpoint is slow or failing, and probe checks were counted with real reads. Now every trace and the `http_server_request_duration_seconds` metric carry `http_route`, so `/readyz` and `/healthz` can be filtered out. Without an SDK loaded, as in the tests, the plugin records nothing.
- **Metrics arrive without extra settings.** The SDK exports metrics over OTLP by default, so `OTEL_METRICS_EXPORTER` is not set.

## Load and Failure Tests

Run on kind on one laptop (12 cores, 15 GB), with two payreq pods and DynamoDB Local. The numbers show where this setup breaks, not what production would do. `scripts/dev/load-test.js` is a k6 script run from the `grafana/k6` container inside the cluster, so traffic reaches both pods through the Service. Each iteration creates, pays and reads a request, three HTTP calls. A create that fails is retried with the same `idempotencyKey`. The rate limit was raised for the tests with `kubectl set env` and removed afterwards.

```sh
kubectl run k6 -i --rm --restart=Never --image=grafana/k6:1.8.3 \
  --env=RATE=50 --env=DURATION=30s --env=API_KEY=dev-key -- run - < scripts/dev/load-test.js
```

### Load

30 seconds at each rate. Rate is iterations a second, so three times as many HTTP calls.

| Rate | DynamoDB Local on its volume | DynamoDB Local in memory |
|---|---|---|
| 10 (10 seconds) | p95 51 ms, no failures | |
| 25 | p95 2,368 ms, no failures | p95 7 ms, no failures |
| 50 | p95 4,309 ms, 48% failed | p95 4 ms, no failures |
| 100 | 76% failed | p95 4 ms, no failures |
| 200 | 88% failed | p95 6 ms, no failures |
| 400 | 93% failed | p95 497 ms, no failures, 1,118 calls a second |
| 800 | | p95 1,544 ms, 2% failed |
| 1,600 | | p95 1,256 ms, 2% failed. Both pods restarted twice during the 800 and 1,600 runs |

- **The store breaks first.** On its volume DynamoDB Local answers in about two seconds from 75 calls a second. The SDK keeps 50 connections to it, so calls queue for a connection and fail at the one second connection timeout. In memory the same service carries 1,100 calls a second. Real DynamoDB scales by itself, so this is a limit of the emulator, not of the design.
- **Overload restarted the pods, and the probe was the cause.** At 800 and 1,600 iterations a second the event loop answered `/healthz` slower than the probe's one second default timeout, so Kubernetes restarted both pods while they were busy, which made the overload worse. The liveness probe now waits three seconds, three times. The same two runs again:

  | | Liveness timeout 1 s | Liveness timeout 3 s |
  |---|---|---|
  | 800 a second | 2% failed | no failures, no restarts |
  | 1,600 a second | 2% failed | 0.14% failed |
  | Restarts over both runs | both pods, twice each | one pod, once |

  Better, not solved. Measured during a 1,600 run, each pod used about 1.5 cores, its main thread fully busy, with 30 to 260 connections waiting in the kernel's accept queue. A probe connection waits at the back of that queue, so `/healthz` never reached Node before the kill. Each pod tops out at about 500 calls a second on this laptop.

  Load shedding with `@fastify/under-pressure` on event loop delay was tried and dropped. It made no difference, because the waiting happens in the kernel queue, where the event loop delay does not show it. The answer here is capacity, not more code: the rate limit keeps any one client well below that ceiling, and in production a HorizontalPodAutoscaler adds pods before they reach it. Serving the probes on their own port would stop them queueing behind traffic, at the cost of a second listener.

### Kill a Pod Under Load

90 seconds at 10 iterations a second (2,703 calls). One pod force killed with no grace period, a second one deleted normally 30 seconds later.

- One call failed (0.04%), a pay or read cut off by the kill.
- No duplicates. A scan of the table found 901 idempotency keys and 901 payment requests, every key pointing at its own request, all 901 `paid`.

### Take the Store Away

Two minutes at 5 iterations a second. DynamoDB Local scaled to 0 at 20 seconds and back to 1 at 60 seconds.

- Both pods went unready 9 to 11 seconds after the store went (two failed checks five seconds apart) and left the Service.
- No restarts. Liveness kept passing, so nothing looped.
- Both pods were ready again 4 to 6 seconds after the store came back, with no help. The data was still there, it lives on the volume.
- Until readiness dropped, calls waited out the one second SDK timeout and returned 500. After that they failed at once. All failures (40% of the calls in the run) fell inside the 40 seconds without a store.

## How I Would Run It in Production

- **Rollouts.** CI builds and scans an image per commit. Deploys pin the `sha-` tag, never `main`, through a GitOps tool such as Argo CD, so the cluster always matches the repo and a rollback is a revert.
- **Secrets.** The API key comes from a secrets manager through External Secrets, not from a command. AWS access uses a role for the service account, so no long-lived AWS keys exist.
- **Scaling.** With DynamoDB the pods hold no state, so two or more replicas behind a PodDisruptionBudget, with a HorizontalPodAutoscaler on CPU or request rate. DynamoDB on demand scales by itself.
- **When the store goes down.** Readiness fails, the pods leave the Service and clients get a fast error instead of a hang. Liveness keeps passing, so nothing restarts in a loop. When the store answers again the pods come back by themselves. Clients retry with the same `idempotencyKey`, so no payment request is created twice.
- **Watching it.** Structured JSON logs already include a request id. OpenTelemetry traces and metrics with route names already go to Grafana on kind. In production they would go to a managed backend, with alerts on error rate and latency per route rather than on pod restarts.

## What I Would Do With More Time

- Refunds, line items, currency, and webhooks.
- Return 503 instead of 500 when the store is down, so clients know a retry is safe.
- An expiry time on idempotency keys (DynamoDB TTL) so the table does not grow forever.
- Remote Terraform state, and Terraform for the IAM role the service uses.
- Dependabot or Renovate to keep the pinned actions, the base image and npm packages current.
- A kind cluster in CI that deploys the manifests and runs a smoke test.
- A report-only Trivy scan that lists every finding, unfixed ones included, uploaded to the GitHub Security tab without failing the build.
- A weekly scheduled rebuild and scan, so a fix released for a finding that is unfixed today gets picked up without waiting for the next push.
