import { describe, expect, it } from "vitest";
import { createPaymentRequest, currentStatus, pay } from "../src/domain/payment-request.ts";
import { fingerprint } from "../src/domain/idempotency.ts";

const t0 = new Date("2026-01-01T00:00:00Z");
const later = (seconds: number) => new Date(t0.getTime() + seconds * 1000);

describe("payment request state", () => {
  const pr = createPaymentRequest({ configId: "cfg-1", value: 500, expirySeconds: 60 }, "id-1", t0);

  it("starts as new with an expiry", () => {
    expect(pr.status).toBe("new");
    expect(pr.expiresAt).toBe(later(60).toISOString());
  });

  it("reads as expired once past expiresAt", () => {
    expect(currentStatus(pr, later(59))).toBe("new");
    expect(currentStatus(pr, later(60))).toBe("expired");
  });

  it("moves from new to paid", () => {
    const result = pay(pr, later(10));
    expect(result.ok && result.paid.status).toBe("paid");
  });

  it("refuses to pay a paid request", () => {
    const first = pay(pr, later(10));
    if (!first.ok) throw new Error("first payment failed");
    expect(pay(first.paid, later(11))).toEqual({ ok: false, code: "INVALID_STATE_TRANSITION", status: "paid" });
  });

  it("refuses to pay an expired request", () => {
    expect(pay(pr, later(60))).toEqual({ ok: false, code: "INVALID_STATE_TRANSITION", status: "expired" });
  });

  it("keeps a paid request paid after its expiry time", () => {
    const result = pay(pr, later(10));
    if (!result.ok) throw new Error("payment failed");
    expect(currentStatus(result.paid, later(3600))).toBe("paid");
  });
});

describe("fingerprint", () => {
  it("ignores field order", () => {
    expect(fingerprint({ configId: "a", value: 1 })).toBe(fingerprint({ value: 1, configId: "a" }));
  });

  it("changes when a field changes", () => {
    expect(fingerprint({ configId: "a", value: 1 })).not.toBe(fingerprint({ configId: "a", value: 2 }));
  });
});
