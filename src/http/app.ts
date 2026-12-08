import Fastify, { type FastifyError, type FastifyServerOptions } from "fastify";
import type { Store } from "../store/store.ts";
import { requireApiKey } from "./auth.ts";
import { paymentRequestRoutes } from "./routes.ts";

export interface AppOptions {
  store: Store;
  apiKey: string;
  now?: () => Date;
  logger?: FastifyServerOptions["logger"];
}

export function buildApp({ store, apiKey, now = () => new Date(), logger = false }: AppOptions) {
  const app = Fastify({
    logger,
    // Strict validation: "100" is not a number and unknown fields are an
    // error, not silently dropped.
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  });

  app.setErrorHandler<FastifyError>((error, request, reply) => {
    if (error.validation) {
      return reply.code(400).send({ code: "VALIDATION_ERROR", message: error.message });
    }
    if (error.statusCode && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ code: "BAD_REQUEST", message: error.message });
    }
    request.log.error(error);
    return reply.code(500).send({ code: "INTERNAL_ERROR", message: "Internal server error" });
  });

  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({ code: "NOT_FOUND", message: "Route not found" }),
  );

  // Liveness says the process is up. Readiness also checks the store, so a
  // database outage takes pods out of the Service instead of restarting them.
  app.get("/healthz", async () => ({ status: "ok" }));

  app.get("/readyz", async (request, reply) => {
    try {
      await store.ping();
      return { status: "ok" };
    } catch (error) {
      request.log.warn({ err: error }, "store not ready");
      return reply.code(503).send({ code: "NOT_READY", message: "Store is not reachable" });
    }
  });

  app.register(
    async (api) => {
      api.addHook("onRequest", requireApiKey(apiKey));
      paymentRequestRoutes(api, store, now);
    },
    { prefix: "/api" },
  );

  return app;
}
