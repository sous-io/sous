/**
 * The npm plugins a recipe requires, on a real engine: the
 * recipe is put in the store, its manifest's `requires` read, and an unmet requirement refused or
 * installed through `plugins.install` (`--install-plugins`, or a yes at the prompt).
 */

import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { definePlugin, IntentOutputs, jsonSchema, scriptedPrompter, type Context, type SousError } from "@sous-io/sous-plugin-api";
import type { PluginsInstallInput } from "@sous-io/sous-plugin-update/types";
import { cleanTemp, fakeHost, fakeUrl, hashOf, indexFile, startEngine, tempDir, writeRecipe, type FakeRepo } from "../part-b/helpers.js";
import { ensureRequiredPlugins, unmetPluginRequirements, type RequirementFlags } from "../../src/part-a/required-plugins.js";
import type { ResolvedRecipe } from "../../src/types.js";

const URL = fakeUrl("acme", "recipes");
const IDENTITY = "fake.test/acme/recipes";

let home: string;
let root: string;
let repo: FakeRepo;
let resolved: ResolvedRecipe;
let installs: PluginsInstallInput[];

beforeEach(() => {
    home = tempDir();
    root = tempDir();
    installs = [];

    const source = writeRecipe(path.join(tempDir(), "alpha"), { namespace: "workflow", name: "alpha", version: "1.0.0", requires: { plugins: { "sous-plugin-extra": "^1.2.0" } } });
    const hash = hashOf(source);

    repo = { url: URL, index: indexFile("acme", { "workflow/alpha": { versions: { "1.0.0": { hash } } } }), trees: { "recipes/workflow/alpha@workflow/alpha@1.0.0": source } };
    resolved = {
        key: "workflow/alpha",
        namespace: "workflow",
        name: "alpha",
        repo: "acme",
        identity: IDENTITY,
        version: "1.0.0",
        hash,
        tag: "workflow/alpha@1.0.0",
        path: "recipes/workflow/alpha",
        kind: "subscribes",
        requestedBy: ["project"],
        ranges: [],
        prerelease: false,
    };
});

afterEach(() => cleanTemp());

/** An engine with a test intent that runs the check, and a stand-in `plugins.install`. */
async function engineWith(extraPlugins: Array<{ name: string; version: string }> = [], installExitCode = 0) {
    const harness = definePlugin({
        name: "test-requirements",
        register(sous) {
            sous.intents.add({
                intent: "test.requirements",
                summary: "Runs the requirement check",
                input: jsonSchema({ type: "object", additionalProperties: true }),
                handle: async (input: unknown, ctx: Context) => IntentOutputs.of({ followUp: await ensureRequiredPlugins(ctx, [resolved], input as RequirementFlags, "workflow/alpha") }),
            } as never);
            sous.intents.add({
                intent: "plugins.install",
                summary: "Stand-in for sous-plugin-update",
                input: jsonSchema({ type: "object", additionalProperties: true }),
                handle: async (input: unknown) => {
                    installs.push(input as PluginsInstallInput);

                    return IntentOutputs.of({
                        manager: "npm",
                        command: { command: "npm", args: ["install"] },
                        installed: [],
                        declined: false,
                        dryRun: false,
                        ...(installExitCode === 0 ? {} : { exitCode: installExitCode }),
                    });
                },
            } as never);
        },
    });
    const extras = extraPlugins.map((plugin) => definePlugin({ name: plugin.name, version: plugin.version, register() {} }));

    return startEngine({
        root,
        home,
        data: () => ({ repos: { acme: { url: URL }, "the-pantry": { enabled: false } }, subscriptions: { core: { enabled: false } } }),
        hosts: [fakeHost([repo])],
        plugins: [harness, ...extras],
    });
}

describe("ensureRequiredPlugins()", () => {
    it("should refuse a recipe whose required plugin is not installed, naming it and --install-plugins", async () => {
        const { engine } = await engineWith();

        await expect(engine.handle.submit({ intent: "test.requirements" as never, input: {} as never })).rejects.toThrow(
            /'workflow\/alpha' requires the plugin sous-plugin-extra \^1\.2\.0, which is not installed/,
        );
        expect(installs).toEqual([]);
    });

    it("should install the plugin through plugins.install with --install-plugins", async () => {
        const { engine } = await engineWith();
        const result = ((await engine.handle.submit({ intent: "test.requirements" as never, input: { installPlugins: true } as never })).toPlain() as { followUp: { intent: string } }).followUp;

        expect(installs).toEqual([{ plugins: ["sous-plugin-extra@^1.2.0"], yes: true }]);
        expect(result.intent).toBe("plugins.install");
    });

    /** A failed npm install adds the hint: the plugin may ship inside a recipe, which has no npm name. */
    it("should say the plugin may ship as part of a recipe when installing it fails", async () => {
        const { engine } = await engineWith([], 1);
        const failure = await engine.handle.submit({ intent: "test.requirements" as never, input: { installPlugins: true } as never }).catch((error: unknown) => error as SousError);

        expect((failure as SousError).message).toContain("Sous could not install sous-plugin-extra@^1.2.0");
        expect((failure as SousError).details).toContain("Perhaps the required plugin ships as part of a recipe?");
    });

    it("should offer to install when run interactively", async () => {
        const { engine } = await engineWith();
        const prompter = scriptedPrompter([true]);

        await engine.handle.submit({ intent: "test.requirements" as never, input: {} as never }, { prompter });

        expect(prompter.asked).toEqual(["Install sous-plugin-extra@^1.2.0 now?"]);
        expect(installs).toHaveLength(1);
    });

    it("should do nothing when the plugin is loaded in range", async () => {
        const { engine } = await engineWith([{ name: "sous-plugin-extra", version: "1.4.0" }]);

        expect((await engine.handle.submit({ intent: "test.requirements" as never, input: {} as never })).toPlain()).toEqual({});
        expect(installs).toEqual([]);
    });
});

describe("unmetPluginRequirements()", () => {
    /**
     * Each plugin requirement the loaded plugins do not meet is returned with its recipe; whether
     * one is met is decided in sous-plugin-formats.
     *
     * unmetPluginRequirements([{ recipe: "a/b", plugins: { x: "^2.0.0" } }], [{ name: "x", version: "1.0.0" }], "1.7.0");
     * // -> [{ recipe: "a/b", plugin: "x", range: "^2.0.0", installed: "1.0.0" }]
     */
    it("should report a plugin outside its range with the version loaded", () => {
        expect(unmetPluginRequirements([{ recipe: "a/b", plugins: { x: "^2.0.0" } }], [{ name: "x", version: "1.0.0" }], "1.7.0")).toEqual([
            { recipe: "a/b", plugin: "x", range: "^2.0.0", installed: "1.0.0" },
        ]);
    });
});
