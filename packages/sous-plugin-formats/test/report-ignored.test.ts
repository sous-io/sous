/**
 * What the parsers left out is reported once the command has run: through the chain's reporter,
 * after the intent the chain was started with, never after an intent it ran inside it, and each
 * item once per process.
 */

import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BufferedReporter, definePlugin, IntentOutputs } from "@sous-io/sous-plugin-api";
import { createEngine } from "@sous-io/sous-lib-core";
import formatsPlugin from "../src/index.js";
import packageJson from "../package.json" with { type: "json" };
import "../src/types.js";
import { makeTmpDir, type TmpDir } from "./tmp.js";

/** Stands in for sous-plugin-refs, which the formats plugin depends on and these reads never use. */
const refsPlugin = definePlugin({ name: "@sous-io/sous-plugin-refs", version: packageJson.version, register() {} });

let tmp: TmpDir;
let root: string;

beforeEach(() => {
    tmp = makeTmpDir("sous-report-ignored-engine-");
    root = path.join(tmp.path, "app");
});

afterEach(() => {
    tmp.cleanup();
});

/** An engine whose `test.outer` command runs `test.inner`; each reads a file through the formats' parsers. */
async function engineReading() {
    const reporter = new BufferedReporter();
    const manifest = path.join(root, ".sous/recipes/local/lint/sous.recipe.yaml");
    const lockfile = path.join(root, ".sous/sous.lock.json");
    const testPlugin = definePlugin({
        name: "test-reader",
        register(sous) {
            sous.intents.add({
                intent: "test.inner" as never,
                handle: (_input, ctx) => {
                    ctx.services.get("formats.lockfile").parse({ formatVersion: 1, repos: {}, recipes: {}, later: 1 }, lockfile);

                    return IntentOutputs.of({});
                },
            });
            sous.intents.add({
                intent: "test.outer" as never,
                handle: async (_input, ctx) => {
                    ctx.services.get("formats.recipe-manifest").parse({ formatVersion: 1, name: "lint", exlude: true, "x-mine": 1 }, manifest);
                    await ctx.run("test.inner" as never, {} as never);

                    return IntentOutputs.of({});
                },
            });
        },
    });
    const engine = createEngine({
        builtIns: [refsPlugin, formatsPlugin, testPlugin],
        app: { name: "sous", version: "1.8.3" },
        project: { root, sousDir: path.join(root, ".sous"), configPath: path.join(root, ".sous/sous.config.json"), confDir: path.join(root, ".sous/conf.d") },
        reporter,
    });

    await engine.buildConfig();

    return { reporter, submit: () => engine.handle.submit({ intent: "test.outer" as never, input: {} }, { reporter }) };
}

describe("reporting what was left out after a command", () => {
    /**
     * A project recipe's unknown key is one warning after the command; the lockfile's is one debug
     * line; an `x-` key is never reported. A second run of the command in the same process repeats
     * nothing.
     *
     * // warning: The recipe manifest at .sous/recipes/local/lint/sous.recipe.yaml has the key "exlude", ...
     * // debug:   The lockfile at .sous/sous.lock.json has the key "later", ...
     */
    it("should report each item once, after the command, by who can fix the file", async () => {
        const { reporter, submit } = await engineReading();

        await submit();

        expect(reporter.at("warning")).toEqual([
            'The recipe manifest at .sous/recipes/local/lint/sous.recipe.yaml has the key "exlude", which this version of Sous (1.8.3) does not know, so it was ignored. ' +
                "It is a typo, or a key a newer Sous reads.",
        ]);
        expect(reporter.at("debug").filter((line) => line.includes("this version of Sous"))).toEqual([
            'The lockfile at .sous/sous.lock.json has the key "later", which this version of Sous (1.8.3) does not know, so it was ignored. It is a typo, or a key a newer Sous reads.',
        ]);
        expect(reporter.messages.map((entry) => String(entry.message)).join("\n")).not.toContain("x-mine");

        await submit();

        expect(reporter.at("warning")).toHaveLength(1);
    });
});
