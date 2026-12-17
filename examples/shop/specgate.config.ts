import { defineConfig } from "@marbull-x-inc/specgate";

export default defineConfig({
  surface: { include: ["src/**/*.ts"] },
  tests: { include: ["tests/**/*.test.ts"], adapter: "jest" },
  files: { composition: ["src/main.ts"] },
  sideEffects: { transactions: ["TransactionRunner.run"] },
});
