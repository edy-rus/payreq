import type { PaymentRequest, Status } from "../domain/payment-request.ts";

export interface SavedResponse {
  statusCode: number;
  body: unknown;
}

export interface IdempotencyRecord {
  key: string;
  fingerprint: string;
  response: SavedResponse;
}

export interface Store {
  get(id: string): Promise<PaymentRequest | undefined>;

  // Saves the request and its idempotency record as one step, so a crash or a
  // concurrent retry can never leave one without the other. When the key is
  // already taken nothing is saved and the existing record is returned.
  create(pr: PaymentRequest, idempotency?: IdempotencyRecord): Promise<IdempotencyRecord | undefined>;

  // Replaces the request only if its stored status is still `expected`, so two
  // concurrent payments cannot both succeed. Returns false when it was not.
  update(pr: PaymentRequest, expected: Status): Promise<boolean>;

  // Throws when the store cannot serve requests. Used by the readiness check.
  ping(): Promise<void>;
}
