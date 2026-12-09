import { FastifyOtelInstrumentation } from "@fastify/otel";
import { loadConfig } from "./config.ts";
import { buildApp } from "./http/app.ts";
import { DynamoDBStore } from "./store/dynamodb.ts";
import { MemoryStore } from "./store/memory.ts";

const config = loadConfig();

// Adds route names to traces and to the HTTP metrics, so they can say which
// endpoint is slow or failing. It hooks into every Fastify instance created
// after this line. Without an OpenTelemetry SDK loaded it records nothing.
new FastifyOtelInstrumentation({ registerOnInitialization: true });

const app = buildApp({
  store: config.store.kind === "dynamodb" ? new DynamoDBStore(config.store) : new MemoryStore(),
  apiKey: config.apiKey,
  rateLimitPerMinute: config.rateLimitPerMinute,
  logger: { level: config.logLevel },
});

// Finish requests in flight before exiting, so a rolling update drops nothing.
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => {
    app.close().then(() => process.exit(0));
  });
}

await app.listen({ port: config.port, host: config.host });
