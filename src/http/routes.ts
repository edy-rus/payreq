import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import { fingerprint } from "../domain/idempotency.ts";
import {
  MAX_EXPIRY_SECONDS,
  MAX_VALUE_CENTS,
  MIN_EXPIRY_SECONDS,
  MIN_VALUE_CENTS,
  createPaymentRequest,
  currentStatus,
  pay,
  view,
  voidRequest,
  type CreateInput,
  type Status,
} from "../domain/payment-request.ts";
import type { Store } from "../store/store.ts";

interface CreateBody extends CreateInput {
  idempotencyKey?: string;
}

interface IdParams {
  id: string;
}

const shortString = { type: "string", minLength: 1, maxLength: 128 } as const;

const createSchema = {
  body: {
    type: "object",
    required: ["configId", "value"],
    additionalProperties: false,
    properties: {
      configId: shortString,
      value: { type: "integer", minimum: MIN_VALUE_CENTS, maximum: MAX_VALUE_CENTS },
      externalRef: shortString,
      expirySeconds: { type: "integer", minimum: MIN_EXPIRY_SECONDS, maximum: MAX_EXPIRY_SECONDS },
      idempotencyKey: shortString,
    },
  },
} as const;

const idSchema = {
  params: {
    type: "object",
    required: ["id"],
    properties: { id: shortString },
  },
} as const;

const notFound = (reply: FastifyReply) =>
  reply.code(404).send({ code: "PAYMENT_REQUEST_NOT_FOUND", message: "Payment request not found" });

const invalidTransition = (reply: FastifyReply, action: string, status: Status) =>
  reply.code(409).send({
    code: "INVALID_STATE_TRANSITION",
    message: `Cannot ${action} a payment request that is ${status}`,
    status,
  });

export function paymentRequestRoutes(api: FastifyInstance, store: Store, now: () => Date) {
  api.post<{ Body: CreateBody }>("/payment-requests", { schema: createSchema }, async (request, reply) => {
    const { idempotencyKey, ...input } = request.body;
    const pr = createPaymentRequest(input, randomUUID(), now());
    const print = fingerprint(input);

    // The whole response is saved with the key, so a retry gets exactly what
    // the first call returned, even if the request has changed since.
    const existing = await store.create(
      pr,
      idempotencyKey ? { key: idempotencyKey, fingerprint: print, response: { statusCode: 201, body: pr } } : undefined,
    );
    if (!existing) return reply.code(201).send(pr);
    if (existing.fingerprint !== print) {
      return reply.code(409).send({
        code: "IDEMPOTENCY_KEY_REUSED",
        message: "This idempotencyKey was already used with a different request body",
      });
    }
    return reply.code(existing.response.statusCode).send(existing.response.body);
  });

  api.get<{ Params: IdParams }>("/payment-requests/:id", { schema: idSchema }, async (request, reply) => {
    const pr = await store.get(request.params.id);
    if (!pr) return notFound(reply);
    return view(pr, now());
  });

  api.post<{ Params: IdParams }>("/payment-requests/:id/pay", { schema: idSchema }, async (request, reply) => {
    const pr = await store.get(request.params.id);
    if (!pr) return notFound(reply);

    const at = now();
    const result = pay(pr, at);
    if (!result.ok) return invalidTransition(reply, "pay", result.status);

    // Lost a race with another payment of the same request.
    if (!(await store.update(result.paid, pr.status))) {
      const latest = await store.get(pr.id);
      return invalidTransition(reply, "pay", latest ? currentStatus(latest, at) : pr.status);
    }
    return result.paid;
  });

  api.post<{ Params: IdParams }>("/payment-requests/:id/void", { schema: idSchema }, async (request, reply) => {
    const pr = await store.get(request.params.id);
    if (!pr) return notFound(reply);

    const at = now();
    const result = voidRequest(pr, at);
    if (!result.ok && result.code === "VOID_WINDOW_EXCEEDED") {
      return reply.code(409).send({
        code: "VOID_WINDOW_EXCEEDED",
        message: "A payment request can only be voided within 24 hours of creation",
        status: result.status,
      });
    }
    if (!result.ok) return invalidTransition(reply, "void", result.status);

    // Lost a race with a payment or another void of the same request.
    if (!(await store.update(result.cancelled, pr.status))) {
      const latest = await store.get(pr.id);
      return invalidTransition(reply, "void", latest ? currentStatus(latest, at) : pr.status);
    }
    return result.cancelled;
  });
}
