import { beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/http/app.ts";
import { MemoryStore } from "../src/store/memory.ts";

const API_KEY = "test-key";
let clock: Date;
let app: ReturnType<typeof buildApp>;

beforeEach(() => {
  clock = new Date("2026-01-01T00:00:00Z");
  app = buildApp({ store: new MemoryStore(), apiKey: API_KEY, now: () => clock });
});

const create = (payload: object, apiKey = API_KEY) =>
  app.inject({ method: "POST", url: "/api/payment-requests", headers: { "x-api-key": apiKey }, payload });

const get = (id: string) =>
  app.inject({ method: "GET", url: `/api/payment-requests/${id}`, headers: { "x-api-key": API_KEY } });

const payFor = (id: string) =>
  app.inject({ method: "POST", url: `/api/payment-requests/${id}/pay`, headers: { "x-api-key": API_KEY } });

const voidFor = (id: string) =>
  app.inject({ method: "POST", url: `/api/payment-requests/${id}/void`, headers: { "x-api-key": API_KEY } });

describe("health and auth", () => {
  it("answers health checks without a key", async () => {
    const res = await app.inject({ method: "GET", url: "/healthz" });
    expect(res.statusCode).toBe(200);
  });

  it("reports ready when the store answers and not ready when it fails", async () => {
    expect((await app.inject({ method: "GET", url: "/readyz" })).statusCode).toBe(200);

    const broken = new MemoryStore();
    broken.ping = async () => {
      throw new Error("down");
    };
    const res = await buildApp({ store: broken, apiKey: API_KEY }).inject({ method: "GET", url: "/readyz" });
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe("NOT_READY");
  });

  it("rejects a missing or wrong key", async () => {
    const missing = await app.inject({ method: "GET", url: "/api/payment-requests/x" });
    expect(missing.statusCode).toBe(401);
    const wrong = await create({ configId: "cfg", value: 100 }, "nope");
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json().code).toBe("UNAUTHORIZED");
  });
});

describe("rate limit", () => {
  it("returns 429 with Retry-After over the limit and counts only valid keys", async () => {
    app = buildApp({ store: new MemoryStore(), apiKey: API_KEY, now: () => clock, rateLimitPerMinute: 2 });

    // The plugin adds these headers to every request it counts, so their
    // absence shows the auth check ran first and the request was not counted.
    const unauthorized = await create({ configId: "cfg", value: 100 }, "wrong");
    expect(unauthorized.statusCode).toBe(401);
    expect(unauthorized.headers["x-ratelimit-limit"]).toBeUndefined();

    expect((await get("x")).statusCode).toBe(404);
    expect((await get("x")).statusCode).toBe(404);

    const limited = await get("x");
    expect(limited.statusCode).toBe(429);
    expect(limited.json().code).toBe("RATE_LIMIT_EXCEEDED");
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    expect((await app.inject({ method: "GET", url: "/healthz" })).statusCode).toBe(200);
  });
});

describe("create and read", () => {
  it("creates a request and reads it back", async () => {
    const res = await create({ configId: "cfg", value: 1250, externalRef: "order-1" });
    expect(res.statusCode).toBe(201);
    const pr = res.json();
    expect(pr).toMatchObject({ configId: "cfg", value: 1250, externalRef: "order-1", status: "new" });
    expect((await get(pr.id)).json()).toEqual(pr);
  });

  it.each([
    ["zero", { configId: "cfg", value: 0 }],
    ["negative", { configId: "cfg", value: -5 }],
    ["fractional", { configId: "cfg", value: 10.5 }],
    ["string", { configId: "cfg", value: "100" }],
    ["absurd", { configId: "cfg", value: 1e12 }],
    ["missing configId", { value: 100 }],
    ["unknown field", { configId: "cfg", value: 100, currency: "NZD" }],
  ])("rejects a %s body", async (_name, body) => {
    const res = await create(body);
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("VALIDATION_ERROR");
  });

  it("returns 404 for an unknown id", async () => {
    const res = await get("does-not-exist");
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe("PAYMENT_REQUEST_NOT_FOUND");
  });
});

describe("idempotency", () => {
  it("returns the saved response for a repeated key", async () => {
    const body = { configId: "cfg", value: 100, idempotencyKey: "k1" };
    const first = await create(body);
    const second = await create(body);
    expect(second.statusCode).toBe(201);
    expect(second.json()).toEqual(first.json());
  });

  it("rejects the same key with a different body", async () => {
    await create({ configId: "cfg", value: 100, idempotencyKey: "k1" });
    const res = await create({ configId: "cfg", value: 200, idempotencyKey: "k1" });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("IDEMPOTENCY_KEY_REUSED");
  });
});

describe("pay and expiry", () => {
  it("pays a new request once", async () => {
    const { id } = (await create({ configId: "cfg", value: 100 })).json();
    const paid = await payFor(id);
    expect(paid.statusCode).toBe(200);
    expect(paid.json().status).toBe("paid");

    const again = await payFor(id);
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ code: "INVALID_STATE_TRANSITION", status: "paid" });
  });

  it("expires at read time and cannot be paid after", async () => {
    const { id } = (await create({ configId: "cfg", value: 100, expirySeconds: 60 })).json();
    clock = new Date(clock.getTime() + 60_000);
    expect((await get(id)).json().status).toBe("expired");

    const res = await payFor(id);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "INVALID_STATE_TRANSITION", status: "expired" });
  });
});

describe("void", () => {
  it("voids a paid request once, and it cannot be paid again", async () => {
    const { id } = (await create({ configId: "cfg", value: 100 })).json();
    await payFor(id);

    const voided = await voidFor(id);
    expect(voided.statusCode).toBe(200);
    expect(voided.json().status).toBe("cancelled");
    expect((await get(id)).json().status).toBe("cancelled");

    const again = await voidFor(id);
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ code: "INVALID_STATE_TRANSITION", status: "cancelled" });
    expect((await payFor(id)).json()).toMatchObject({ code: "INVALID_STATE_TRANSITION", status: "cancelled" });
  });

  it("refuses a void after 24 hours", async () => {
    const { id } = (await create({ configId: "cfg", value: 100 })).json();
    await payFor(id);
    clock = new Date(clock.getTime() + 24 * 60 * 60 * 1000);

    const res = await voidFor(id);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "VOID_WINDOW_EXCEEDED", status: "paid" });
  });
});
