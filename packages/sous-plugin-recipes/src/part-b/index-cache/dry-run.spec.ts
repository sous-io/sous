import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RunningIntent } from "@sous-io/sous-plugin-api";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { asksForDryRun, DRY_RUN_DIRECTORY_PREFIX, DryRuns } from "./dry-run.js";

let root: string;
/** The intents the code under test runs inside, outermost first, as the engine would list them. */
let running: RunningIntent[];
let dryRuns: DryRuns;

/** Starts an intent run inside the current one. */
function start(intent: string, input: unknown = {}): RunningIntent {
    const run = { intent, input };

    running.push(run);

    return run;
}

/** Ends the innermost intent run, as its `.after` listener does. */
function finish(): void {
    dryRuns.endOwned();
    running.pop();
}

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "dry-runs-"));
    running = [];
    dryRuns = new DryRuns(() => running, () => root);
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("asksForDryRun()", () => {
    /**
     * Only an input with `dryRun: true` asks for a dry run.
     *
     * asksForDryRun({ input: { dryRun: true } }) // -> true
     * asksForDryRun({ input: { dryRun: "yes" } }) // -> false
     */
    it("should be true only for dryRun: true", () => {
        expect(asksForDryRun({ input: { dryRun: true } })).toBe(true);
        expect(asksForDryRun({ input: { dryRun: "yes" } })).toBe(false);
        expect(asksForDryRun({ input: undefined })).toBe(false);
        expect(asksForDryRun({})).toBe(false);
    });
});

describe("DryRuns", () => {
    /**
     * Code runs in a dry run only inside an intent run that asked for one; a nested run shares its
     * owner's dry run, and the owner's end ends it.
     *
     * start("update", { dryRun: true }); start("recipe.plan-update") // -> one dry run
     * finish(); finish()                                             // -> none
     */
    it("should keep one dry run for an intent run and the runs nested in it", () => {
        expect(dryRuns.current()).toBeUndefined();

        start("update", { dryRun: true });
        const outer = dryRuns.current();

        start("build", { dryRun: true });
        expect(dryRuns.current()).toBe(outer);

        finish();
        expect(dryRuns.current()).toBe(outer);

        finish();
        expect(dryRuns.current()).toBeUndefined();
    });

    /**
     * An intent run that did not ask for a dry run is not in one, even while another run that did
     * is under way: each run is its own list of running intents.
     *
     * running: [build { dryRun: true }] vs running: [build {}] // -> a dry run, then none
     */
    it("should give a run that did not ask for one no dry run", () => {
        const dry: RunningIntent[] = [{ intent: "build", input: { dryRun: true } }];
        const real: RunningIntent[] = [{ intent: "build", input: {} }];
        let which = dry;
        const scoped = new DryRuns(() => which, () => root);

        expect(scoped.current()).toBeDefined();

        which = real;
        expect(scoped.current()).toBeUndefined();

        which = dry;
        expect(scoped.current()).toBeDefined();
    });

    /**
     * The temporary download directory is made on first use, under the temporary root, and removed
     * when the dry run ends, with whatever was downloaded into it.
     *
     * dryRuns.current().downloads(); // -> <root>/sous-dry-run-XXXXXX
     * finish();                      // -> the directory is gone
     */
    it("should make the download directory on first use and remove it when the dry run ends", () => {
        start("lock.rebuild", { dryRun: true });

        const state = dryRuns.current()!;

        expect(state.downloadDirectory).toBeUndefined();

        const directory = state.downloads();

        expect(path.dirname(directory)).toBe(root);
        expect(path.basename(directory).startsWith(DRY_RUN_DIRECTORY_PREFIX)).toBe(true);
        expect(state.downloads()).toBe(directory);

        fs.writeFileSync(path.join(directory, "recipe.md"), "# downloaded\n");
        finish();

        expect(fs.existsSync(directory)).toBe(false);
    });

    /**
     * A dry run a command line planned before its intent ran is seen outside any intent, and taken
     * over by the intent's own dry run, so what the config build read is still seen, and ended with it.
     *
     * dryRuns.plan(); start("build", { dryRun: true }) // -> the same dry run
     * finish()                                        // -> ended
     */
    it("should let an intent's dry run take over the one its command line planned", () => {
        const planned = dryRuns.plan();
        const directory = planned.downloads();

        expect(dryRuns.current()).toBe(planned);

        planned.indexes.set("fake.test/acme/recipes", { formatVersion: 1, name: "acme", generatedAt: "", generator: "", namespaces: {}, recipes: {} });
        start("build", { dryRun: true });

        expect(dryRuns.current()).toBe(planned);
        expect(dryRuns.current()?.indexes.has("fake.test/acme/recipes")).toBe(true);

        finish();

        expect(dryRuns.current()).toBeUndefined();
        expect(fs.existsSync(directory)).toBe(false);
    });

    /**
     * Ending a run that owns no dry run changes nothing.
     *
     * start("build"); finish() // -> no error, nothing under way
     */
    it("should end nothing for a run that owns no dry run", () => {
        start("update", { dryRun: true });
        const outer = dryRuns.current();

        start("recipe.plan-update");
        finish();

        expect(dryRuns.current()).toBe(outer);
    });
});
