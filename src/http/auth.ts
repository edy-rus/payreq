import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";

// Both sides are hashed first so they always have the same length, which
// timingSafeEqual needs, and the comparison time says nothing about the key.
const digest = (value: string) => createHash("sha256").update(value).digest();

export function requireApiKey(apiKey: string) {
  const expected = digest(apiKey);
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const given = request.headers["x-api-key"];
    if (typeof given !== "string" || !timingSafeEqual(digest(given), expected)) {
      return reply.code(401).send({ code: "UNAUTHORIZED", message: "Missing or invalid X-Api-Key header" });
    }
  };
}
