import { createHash } from "node:crypto";
import type { CreateInput } from "./payment-request.ts";

// A fingerprint of the fields that define the request. Keys are sorted so the
// same body in a different field order gives the same fingerprint.
export function fingerprint(input: CreateInput): string {
  const canonical = JSON.stringify(input, Object.keys(input).sort());
  return createHash("sha256").update(canonical).digest("hex");
}
