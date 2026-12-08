import { describe, expect, it } from "vitest";
import { createPaymentRequest } from "../src/domain/payment-request.ts";
import { MemoryStore } from "../src/store/memory.ts";

const now = new Date("2026-01-01T00:00:00Z");
const pr = createPaymentRequest({ configId: "cfg-1", value: 500 }, "id-1", now);
const record = { key: "k1", fingerprint: "f1", response: { statusCode: 201, body: pr } };

describe("memory store", () => {
  it("returns the existing record when a key is reused and saves nothing", async () => {
    const store = new MemoryStore();
    expect(await store.create(pr, record)).toBeUndefined();
    const other = { ...pr, id: "id-2" };
    expect(await store.create(other, { ...record, fingerprint: "f2" })).toEqual(record);
    expect(await store.get("id-2")).toBeUndefined();
  });

  it("updates only when the stored status matches", async () => {
    const store = new MemoryStore();
    await store.create(pr);
    const paid = { ...pr, status: "paid" as const };
    expect(await store.update(paid, "new")).toBe(true);
    expect(await store.update(paid, "new")).toBe(false);
  });
});
