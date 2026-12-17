import type { Preset } from "../schema.ts";

/**
 * Preset for a TypeScript codebase laid out in DDD layers.
 *
 * @remarks
 * Application and domain modules are the surface, and every file of it is `pure`;
 * infrastructure, interface (HTTP / CLI) and generated code are excluded. Ports are interfaces
 * marked `@port`; the clock, randomness and the network reach application and domain code only
 * through them, which the `pure-*` rules check.
 */
export const dddTs: Preset = {
  name: "ddd-ts",
  surface: {
    include: [
      "src/application/**/*.ts",
      "src/domain/**/*.ts",
      "packages/application/src/**/*.ts",
      "packages/domain/src/**/*.ts",
    ],
    exclude: ["**/*.test.ts", "**/*.spec.ts", "**/*.d.ts", "**/index.ts", "**/*.generated.ts", "**/dtos/**"],
    mode: "referenced",
  },
  tests: {
    include: ["tests/**/*.test.ts", "test/**/*.test.ts", "packages/*/test/**/*.test.ts"],
  },
};
