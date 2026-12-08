# payreq - Payment Requests Service

A small payment requests API. The code stays thin on purpose, most of the effort goes into running it well.

## The API

All `/api` routes need an `X-Api-Key` header. Errors come back as `{ "code", "message" }`.

| Method and path | Does |
|---|---|
| `POST /api/payment-requests` | Create. Body: `configId`, `value` (integer cents), optional `externalRef`, `expirySeconds`, `idempotencyKey` |
| `GET /api/payment-requests/{id}` | Read, with the status worked out at read time |
| `POST /api/payment-requests/{id}/pay` | Mark as `paid`. Only allowed while `new` |
| `GET /healthz` | Health check, no key needed |

| Code | Status | When |
|---|---|---|
| `VALIDATION_ERROR` | 400 | The body or path does not match the schema |
| `UNAUTHORIZED` | 401 | Missing or wrong `X-Api-Key` |
| `PAYMENT_REQUEST_NOT_FOUND` | 404 | Unknown id |
| `INVALID_STATE_TRANSITION` | 409 | Paying a request that is `paid` or `expired`. The current `status` is in the body |
| `IDEMPOTENCY_KEY_REUSED` | 409 | The same `idempotencyKey` with a different body |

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

Settings: `API_KEY` (required), `PORT` (default 3000), `HOST` (default 0.0.0.0), `LOG_LEVEL` (default info).

Checks: `npm run lint` (ESLint and the type check) and `npm test`.

## Decisions and Trade-offs

- **TypeScript without a build step.** Node 26 runs `.ts` files directly by removing the types. `tsc` only checks types. This keeps one less moving part in the image and in CI. The cost is that only syntax that can be erased is allowed, so no enums or parameter properties.
- **Money is integer cents.** Floats cannot hold most decimal amounts exactly. The schema accepts integers from 1 to 100,000,000 (one million in the main unit). A string such as `"100"` is rejected, type coercion is turned off.
- **Unknown fields are rejected, not dropped.** A typo such as `expiry` instead of `expirySeconds` should fail loudly, not create a request with the default expiry.
- **Expiry is worked out at read time.** A `new` request past `expiresAt` reads as `expired`. No background job is needed for the answer to be right. The stored status stays `new` until something writes it.
- **Idempotency saves the whole response with the key.** A retry gets exactly what the first call returned, even if the request has been paid since. The key also stores a SHA-256 fingerprint of the body, so the same key with a different body is refused with 409 instead of quietly returning the wrong request.
- **The request and its key are saved in one step.** The store interface has a single `create` that writes both or neither, so a crash or two concurrent retries cannot leave a request without its key. In DynamoDB this becomes a conditional transaction.
- **Pay is a conditional update.** The store only writes `paid` if the stored status is still `new`, so two concurrent payments cannot both succeed.
- **The API key is compared in constant time.** Both sides are hashed with SHA-256 and compared with `timingSafeEqual`, so length and content leak nothing through timing. The key is never logged.
- **The store is in memory for now.** It sits behind an interface so the DynamoDB version can replace it without touching the rules or the routes. Memory data is lost on restart and works for one process only.
- **Graceful shutdown.** On `SIGTERM` the server finishes requests in flight before it exits, so a rolling update drops nothing.

## Not Built Yet

Void with its 24 hour window, refunds, line items, currency, rate limiting and webhooks are outside this part. The health check does not check the store yet, that comes with the DynamoDB store.
