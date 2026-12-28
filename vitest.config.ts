import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Every workspace package has its own vitest config (see packages/vitest.shared.ts). The speed
    // tests are a project of their own that runs after all the others (packages/sous/vitest.timing.config.ts).
    projects: ["packages/*/vitest.config.ts", "packages/sous/vitest.timing.config.ts"],
    coverage: {
      provider: "v8",
      include: ["packages/*/src/**/*.ts"],
      exclude: ["packages/*/src/**/*.spec.ts"],
    },
  },
});
