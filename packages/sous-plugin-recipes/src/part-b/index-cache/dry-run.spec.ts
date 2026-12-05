import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DRY_RUN_DIRECTORY_PREFIX, DryRuns } from "./dry-run.js";

let root: string;

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "dry-runs-"));
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("DryRuns", () => {
    /**
     * No dry run is under way until one is entered, and leaving the outermost one ends it.
     *
     * dryRuns.enter(); dryRuns.enter(); dryRuns.leave(); // -> still under way
     * dryRuns.leave();                                   // -> current() is undefined
     */
    it("should keep one dry run under way until the outermost one is left", () => {
        const dryRuns = new DryRuns(() => root);

        expect(dryRuns.current()).toBeUndefined();

        const outer = dryRuns.enter();
        const inner = dryRuns.enter();

        expect(inner).toBe(outer);

        dryRuns.leave();
        expect(dryRuns.current()).toBe(outer);

        dryRuns.leave();
        expect(dryRuns.current()).toBeUndefined();
    });

    /**
     * The temporary download directory is made on first use, under the temporary root, and removed
     * when the dry run ends, with whatever was downloaded into it.
     *
     * dryRuns.enter().downloads(); // -> <root>/sous-dry-run-XXXXXX
     * dryRuns.leave();             // -> the directory is gone
     */
    it("should make the download directory on first use and remove it when the dry run ends", () => {
        const dryRuns = new DryRuns(() => root);
        const state = dryRuns.enter();

        expect(state.downloadDirectory).toBeUndefined();

        const directory = state.downloads();

        expect(path.dirname(directory)).toBe(root);
        expect(path.basename(directory).startsWith(DRY_RUN_DIRECTORY_PREFIX)).toBe(true);
        expect(state.downloads()).toBe(directory);

        fs.writeFileSync(path.join(directory, "recipe.md"), "# downloaded\n");
        dryRuns.leave();

        expect(fs.existsSync(directory)).toBe(false);
    });

    /**
     * A dry run a command line planned before its intent ran is taken over by the intent's own dry
     * run, so what the config build read is still seen, and ended with it.
     *
     * dryRuns.plan(); dryRuns.enter(); // -> the same dry run
     * dryRuns.leave();                 // -> ended
     */
    it("should let an intent's dry run take over the one its command line planned", () => {
        const dryRuns = new DryRuns(() => root);
        const planned = dryRuns.plan();
        const directory = planned.downloads();

        planned.indexes.set("fake.test/acme/recipes", { formatVersion: 1, name: "acme", generatedAt: "", generator: "", namespaces: {}, recipes: {} });

        expect(dryRuns.enter()).toBe(planned);
        expect(dryRuns.current()?.indexes.has("fake.test/acme/recipes")).toBe(true);

        dryRuns.leave();

        expect(dryRuns.current()).toBeUndefined();
        expect(fs.existsSync(directory)).toBe(false);
    });

    /**
     * Leaving when no dry run was entered changes nothing.
     *
     * dryRuns.leave(); // -> no error, nothing under way
     */
    it("should ignore a leave with no dry run entered", () => {
        const dryRuns = new DryRuns(() => root);

        dryRuns.leave();

        expect(dryRuns.current()).toBeUndefined();
    });
});
