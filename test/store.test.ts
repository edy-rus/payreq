import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { createPaymentRequest } from "../src/domain/payment-request.ts";
import { DynamoDBStore } from "../src/store/dynamodb.ts";
import { MemoryStore } from "../src/store/memory.ts";
import type { Store } from "../src/store/store.ts";

// The same contract runs against every store. DynamoDB runs only when a
// DynamoDB Local endpoint is given, as it is in CI.
const stores: [string, () => Store][] = [["memory", () => new MemoryStore()]];
const endpoint = process.env.DYNAMODB_ENDPOINT;
if (endpoint) {
  const dynamo = new DynamoDBStore({ table: "payreq-test", region: "us-east-1", endpoint });
  beforeAll(() => dynamo.createTable(), 60_000);
  stores.push(["dynamodb", () => dynamo]);
}

const now = new Date("2026-01-01T00:00:00Z");
const newRequest = () => createPaymentRequest({ configId: "cfg-1", value: 500 }, randomUUID(), now);

describe.each(stores)("%s store", (_name, makeStore) => {
  it("saves and reads a request", async () => {
    const store = makeStore();
    const pr = newRequest();
    expect(await store.create(pr)).toBeUndefined();
    expect(await store.get(pr.id)).toEqual(pr);
  });

  it("returns undefined for an unknown id", async () => {
    expect(await makeStore().get(randomUUID())).toBeUndefined();
  });

  it("returns the existing record when a key is reused and saves nothing", async () => {
    const store = makeStore();
    const pr = newRequest();
    const record = { key: randomUUID(), fingerprint: "f1", response: { statusCode: 201, body: pr } };
    expect(await store.create(pr, record)).toBeUndefined();

    const other = newRequest();
    expect(await store.create(other, { ...record, fingerprint: "f2" })).toEqual(record);
    expect(await store.get(other.id)).toBeUndefined();
  });

  it("updates only when the stored status matches", async () => {
    const store = makeStore();
    const pr = newRequest();
    await store.create(pr);
    const paid = { ...pr, status: "paid" as const, paidAt: now.toISOString() };
    expect(await store.update(paid, "new")).toBe(true);
    expect(await store.update(paid, "new")).toBe(false);
    expect(await store.get(pr.id)).toEqual(paid);
  });

  it("answers a ping", async () => {
    await expect(makeStore().ping()).resolves.toBeUndefined();
  });
});
