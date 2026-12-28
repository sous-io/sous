import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

// This file runs in the `sous-timing` project (vitest.timing.config.ts), after every other test has
// finished, so nothing else loads the machine while it measures.

const packageDir = path.resolve(import.meta.dirname, "..", "..");
const bin = inject("sousBin");
const samplePlugin = path.join(packageDir, "test", "fixtures", "diagrams-plugin.mjs");
let project: string;

/** Runs the bundled bin in a temp project, with the sample plugin loaded through SOUS_PLUGINS. */
function sous(args: string[]) {
    return spawnSync(process.execPath, [bin, ...args], {
        cwd: project,
        encoding: "utf8",
        env: { PATH: process.env.PATH ?? "", SOUS_PLUGINS: samplePlugin },
    });
}

beforeAll(() => {
    project = mkdtempSync(path.join(tmpdir(), "sous-help-speed-"));
    mkdirSync(path.join(project, ".sous"));
});

afterAll(() => {
    rmSync(project, { recursive: true, force: true });
});

describe("the sous bin's speed", () => {
    /**
     * `sous --help` takes under 150ms. The test allows more, since test machines vary;
     * the measured time is printed for the record.
     *
     * sous --help   // five runs after a warm-up, the best under 600ms
     */
    it("should answer --help quickly", () => {
        sous(["--help"]);

        const times: number[] = [];

        for (let i = 0; i < 5; i++) {
            const start = performance.now();

            sous(["--help"]);
            times.push(performance.now() - start);
        }

        const best = Math.min(...times);

        console.log(`sous --help: best ${best.toFixed(0)}ms of 5 (${times.map((t) => t.toFixed(0)).join(", ")})`);
        expect(best).toBeLessThan(600);
    });
});
