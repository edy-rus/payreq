import { loadConfig } from "./config.ts";
import { buildApp } from "./http/app.ts";
import { DynamoDBStore } from "./store/dynamodb.ts";
import { MemoryStore } from "./store/memory.ts";

const config = loadConfig();
const app = buildApp({
  store: config.store.kind === "dynamodb" ? new DynamoDBStore(config.store) : new MemoryStore(),
  apiKey: config.apiKey,
  logger: { level: config.logLevel },
});

// Finish requests in flight before exiting, so a rolling update drops nothing.
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => {
    app.close().then(() => process.exit(0));
  });
}

await app.listen({ port: config.port, host: config.host });
