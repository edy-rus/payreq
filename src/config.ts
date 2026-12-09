// The only place that reads environment variables. Fails at startup instead
// of at the first request when something required is missing.
export type StoreConfig =
  | { kind: "memory" }
  | { kind: "dynamodb"; table: string; region: string; endpoint?: string };

export interface Config {
  apiKey: string;
  port: number;
  host: string;
  logLevel: string;
  rateLimitPerMinute: number;
  store: StoreConfig;
}

export function loadStoreConfig(env: NodeJS.ProcessEnv = process.env): StoreConfig {
  const kind = env.STORE ?? "memory";
  if (kind === "memory") return { kind };
  if (kind !== "dynamodb") throw new Error("STORE must be memory or dynamodb");

  const region = env.AWS_REGION;
  if (!region) throw new Error("AWS_REGION is required when STORE is dynamodb");
  return {
    kind,
    table: env.DYNAMODB_TABLE ?? "payreq",
    region,
    ...(env.DYNAMODB_ENDPOINT && { endpoint: env.DYNAMODB_ENDPOINT }),
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const apiKey = env.API_KEY;
  if (!apiKey) throw new Error("API_KEY is required");

  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer from 1 to 65535");
  }

  const rateLimitPerMinute = Number(env.RATE_LIMIT_PER_MINUTE ?? 200);
  if (!Number.isInteger(rateLimitPerMinute) || rateLimitPerMinute < 1) {
    throw new Error("RATE_LIMIT_PER_MINUTE must be a positive integer");
  }

  return {
    apiKey,
    port,
    host: env.HOST ?? "0.0.0.0",
    logLevel: env.LOG_LEVEL ?? "info",
    rateLimitPerMinute,
    store: loadStoreConfig(env),
  };
}
