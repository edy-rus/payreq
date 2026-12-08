import type { PaymentRequest, Status } from "../domain/payment-request.ts";
import type { IdempotencyRecord, Store } from "./store.ts";

// For tests and local runs. Single process only, and data is lost on restart.
export class MemoryStore implements Store {
  private requests = new Map<string, PaymentRequest>();
  private keys = new Map<string, IdempotencyRecord>();

  async get(id: string) {
    return this.requests.get(id);
  }

  async create(pr: PaymentRequest, idempotency?: IdempotencyRecord) {
    if (idempotency) {
      const existing = this.keys.get(idempotency.key);
      if (existing) return existing;
      this.keys.set(idempotency.key, idempotency);
    }
    this.requests.set(pr.id, pr);
    return undefined;
  }

  async update(pr: PaymentRequest, expected: Status) {
    if (this.requests.get(pr.id)?.status !== expected) return false;
    this.requests.set(pr.id, pr);
    return true;
  }

  async ping() {}
}
