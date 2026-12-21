import { defineConfig } from "vitest/config";
import base from "./vitest.config.js";

/**
 * The tests that measure how fast sous is (`test/timing/`). They run as their own project, one file
 * at a time, in a group that starts only once every other project has finished, so the rest of the
 * suite never loads the machine while they measure. The root `pnpm test` and this package's
 * `pnpm test` both run them.
 */
export default defineConfig({
    ...base,
    test: {
        ...base.test,
        name: "sous-timing",
        include: ["test/timing/**/*.test.ts"],
        exclude: [],
        fileParallelism: false,
        maxWorkers: 1,
        sequence: { groupOrder: 1 },
    },
});
