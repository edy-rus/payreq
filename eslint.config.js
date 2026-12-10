import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["node_modules"] },
  js.configs.recommended,
  tseslint.configs.recommended,
  // k6 scripts run in k6, not Node, and get their settings from __ENV.
  { files: ["scripts/dev/load-test.js"], languageOptions: { globals: { __ENV: "readonly" } } },
);
