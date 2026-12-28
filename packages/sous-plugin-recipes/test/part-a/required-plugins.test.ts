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
import { checkRequiredPlugins, ensureRequiredPlugins, unmetPluginRequirements, type RequirementFlags } from "../../src/part-a/required-plugins.js";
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
            "workflow/alpha 1.0.0 requires the Sous plugin sous-plugin-extra ^1.2.0, which is not installed in this project.",
        );
        expect(installs).toEqual([]);
    });

    /** `--skip-plugin-checks` gets past the check: nothing is refused and nothing installed. */
    it("should check nothing under --skip-plugin-checks", async () => {
        const { engine } = await engineWith();
        const outputs = await engine.handle.submit({ intent: "test.requirements" as never, input: {} as never }, { globals: { "skip-plugin-checks": true } });

        expect(outputs.toPlain()).toEqual({});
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

describe("checkRequiredPlugins()", () => {
    /** A stand-in for what the check reads from `ctx`: the finished config, the loaded plugins and the switches. */
    function ctxWith(values: Record<string, unknown>, plugins: Array<{ name: string; version: string | undefined }> = [], globals: Record<string, unknown> = {}) {
        return {
            config: {
                get: (key: string) => key.split(".").reduce<unknown>((value, part) => (value as Record<string, unknown> | undefined)?.[part], values),
                setBy: (key: string) => (key === "requires.plugins" ? ".sous/sous.config.yaml" : undefined),
            },
            engine: { plugins: () => plugins, app: { name: "sous", version: "1.8.3" } },
            env: {},
            globals,
        } as never;
    }

    const lint = { recipes: { requirements: [{ recipe: "tooling/lint", version: "1.4.0", file: "tooling/lint/sous.recipe.yaml", plugins: { "@acme/sous-plugin-lint": "^2.0.0" } }] } };

    /** The error a call throws, or `undefined`. */
    function thrown(call: () => void): SousError | undefined {
        try {
            call();

            return undefined;
        } catch (error) {
            return error as SousError;
        }
    }

    /**
     * A recipe's missing plugin stops the command with the maintainer's message and its choices.
     *
     * tooling/lint 1.4.0 requires the Sous plugin @acme/sous-plugin-lint ^2.0.0, which is not installed in this project.
     */
    it("should stop on a missing plugin a recipe requires", () => {
        const error = thrown(() => checkRequiredPlugins(ctxWith(lint)));

        expect(error?.message).toBe("tooling/lint 1.4.0 requires the Sous plugin @acme/sous-plugin-lint ^2.0.0, which is not installed in this project.");
        expect(error?.details).toEqual([
            "Before Sous can build configs for this project, you must do one of the following:",
            "",
            "  1. Install it with `sous plugin install @acme/sous-plugin-lint@^2.0.0` (recommended)",
            "  2. Disable plugin requirement checks by adding `--skip-plugin-checks`",
            "  3. Remove the recipe from the project or via an override config.",
        ]);
    });

    /** A plugin outside its range ends the sentence with the version installed. */
    it("should name the installed version of a plugin outside its range", () => {
        const error = thrown(() => checkRequiredPlugins(ctxWith(lint, [{ name: "@acme/sous-plugin-lint", version: "1.3.0" }])));

        expect(error?.message).toBe("tooling/lint 1.4.0 requires the Sous plugin @acme/sous-plugin-lint ^2.0.0, and version 1.3.0 is installed.");
    });

    /** The project config's own requires.plugins is checked too, naming the file that set it. */
    it("should check the project's own requires.plugins", () => {
        const error = thrown(() => checkRequiredPlugins(ctxWith({ requires: { plugins: { "@acme/sous-plugin-x": "^1.0.0" } } })));

        expect(error?.message).toBe("This project requires the Sous plugin @acme/sous-plugin-x ^1.0.0, via .sous/sous.config.yaml, which is not installed in this project.");
        expect(error?.details.at(-1)).toBe("  3. Change or remove `requires.plugins` in .sous/sous.config.yaml");
    });

    /** Met requirements, and `--skip-plugin-checks`, let the command go on. */
    it("should let the command go on when every requirement is met, or under --skip-plugin-checks", () => {
        expect(thrown(() => checkRequiredPlugins(ctxWith(lint, [{ name: "@acme/sous-plugin-lint", version: "2.1.0" }])))).toBeUndefined();
        expect(thrown(() => checkRequiredPlugins(ctxWith(lint, [], { "skip-plugin-checks": true })))).toBeUndefined();
        expect(thrown(() => checkRequiredPlugins(ctxWith({})))).toBeUndefined();
    });
});
