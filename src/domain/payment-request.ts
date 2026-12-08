// Money is always integer cents. The limits live here so the HTTP schema and
// the domain agree on what a valid amount is.
export const MIN_VALUE_CENTS = 1;
export const MAX_VALUE_CENTS = 100_000_000;
export const MIN_EXPIRY_SECONDS = 1;
export const MAX_EXPIRY_SECONDS = 7 * 24 * 60 * 60;
export const DEFAULT_EXPIRY_SECONDS = 60 * 60;

export type Status = "new" | "paid" | "expired";

export interface PaymentRequest {
  id: string;
  configId: string;
  value: number;
  externalRef?: string;
  status: Status;
  createdAt: string;
  expiresAt: string;
  paidAt?: string;
}

export interface CreateInput {
  configId: string;
  value: number;
  externalRef?: string;
  expirySeconds?: number;
}

export function createPaymentRequest(input: CreateInput, id: string, now: Date): PaymentRequest {
  const expirySeconds = input.expirySeconds ?? DEFAULT_EXPIRY_SECONDS;
  return {
    id,
    configId: input.configId,
    value: input.value,
    ...(input.externalRef !== undefined && { externalRef: input.externalRef }),
    status: "new",
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + expirySeconds * 1000).toISOString(),
  };
}

// Expiry is worked out at read time, so no background job has to flip the
// stored status for the answer to be right.
export function currentStatus(pr: PaymentRequest, now: Date): Status {
  if (pr.status === "new" && now.getTime() >= Date.parse(pr.expiresAt)) {
    return "expired";
  }
  return pr.status;
}

export function view(pr: PaymentRequest, now: Date): PaymentRequest {
  return { ...pr, status: currentStatus(pr, now) };
}

export type PayResult =
  | { ok: true; paid: PaymentRequest }
  | { ok: false; code: "INVALID_STATE_TRANSITION"; status: Status };

// The only allowed move here is new to paid. Anything else is refused with
// the status the request is really in.
export function pay(pr: PaymentRequest, now: Date): PayResult {
  const status = currentStatus(pr, now);
  if (status !== "new") {
    return { ok: false, code: "INVALID_STATE_TRANSITION", status };
  }
  return { ok: true, paid: { ...pr, status: "paid", paidAt: now.toISOString() } };
}
