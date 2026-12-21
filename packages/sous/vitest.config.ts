import path from "node:path";
import { pathToFileURL } from "node:url";
import { configDefaults, defineConfig, mergeConfig } from "vitest/config";
import { sharedConfig } from "../vitest.shared.js";

export default mergeConfig(
    sharedConfig(import.meta.dirname),
    defineConfig({
        test: {
            // The integration tests run the bundled bin, so it is built before any test.
            globalSetup: ["./test/global-setup.ts"],
            // The speed tests run on their own, after everything else (vitest.timing.config.ts).
            exclude: [...configDefaults.exclude, "test/timing/**"],
            testTimeout: 60_000,
            // Time-budget warnings are off: a busy test machine runs slow, and the tests check output.
            // Every sous a test starts is offline: `fetch` throws (test/fixtures/offline-fetch.mjs),
            // git may only read local paths, and a dummy token keeps sous from asking `gh` for one.
            env: {
                SOUS_BUDGETS: "off",
                NODE_OPTIONS: `--import=${pathToFileURL(path.join(import.meta.dirname, "test", "fixtures", "offline-fetch.mjs")).href}`,
                GIT_ALLOW_PROTOCOL: "file",
                GITHUB_TOKEN: "offline-test-token",
            },
            hookTimeout: 120_000,
        },
    }),
);
