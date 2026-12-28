/**
 * What the active recipes require, as config: the `recipes.manifests` contributor lists each
 * pinned recipe's `requires` under `recipes.requirements`, and `sous update` stops before writing
 * anything when a required plugin is missing, unless `--skip-plugin-checks` is on.
 */

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JsonObject } from "@sous-io/sous-plugin-api";
import { cleanTemp, fakeHost, fakeUrl, hashOf, indexFile, startEngine, tempDir, writeLockfile, writeRecipe, type FakeRepo } from "../part-b/helpers.js";

const URL = fakeUrl("acme", "recipes");
const IDENTITY = "fake.test/acme/recipes";

let home: string;
let root: string;
let repo: FakeRepo;

/** The config the user's files would give: workflow/alpha subscribed from acme. */
function config(): JsonObject {
    return { repos: { acme: { url: URL }, "the-pantry": { enabled: false } }, subscriptions: { core: { enabled: false }, "workflow/alpha": {} } };
}

beforeEach(() => {
    home = tempDir();
    root = tempDir();

    const source = writeRecipe(
        path.join(tempDir(), "alpha"),
        { namespace: "workflow", name: "alpha", version: "1.0.0", requires: { plugins: { "@acme/sous-plugin-lint": "^2.0.0" } } },
        { "skills/alpha/SKILL.md": "# alpha\n" },
    );

    repo = { url: URL, index: indexFile("acme", { "workflow/alpha": { versions: { "1.0.0": { hash: hashOf(source) } } } }), trees: { "recipes/workflow/alpha@workflow/alpha@1.0.0": source } };
    writeLockfile(
        { root, sousDir: path.join(root, ".sous"), configPath: undefined, confDir: "" },
        {
            formatVersion: 1,
            repos: { acme: { url: URL, identity: IDENTITY } },
            recipes: { "workflow/alpha": { repo: "acme", version: "1.0.0", hash: hashOf(source), requestedBy: ["project"], kind: "subscribes" } },
        },
    );
});

afterEach(() => cleanTemp());

describe("the plugins the active recipes require", () => {
    /**
     * A pinned recipe that requires a plugin is listed in recipes.requirements, with its version and
     * manifest.
     *
     * // recipes.requirements -> [{ recipe: "workflow/alpha", version: "1.0.0", file: "workflow/alpha/sous.recipe.yaml", plugins: { ... } }]
     */
    it("should list what each active recipe requires in recipes.requirements", async () => {
        const { engine } = await startEngine({ root, home, data: config, hosts: [fakeHost([repo])] });

        expect(engine.config.get("recipes.requirements")).toEqual([
            { recipe: "workflow/alpha", version: "1.0.0", file: "workflow/alpha/sous.recipe.yaml", plugins: { "@acme/sous-plugin-lint": "^2.0.0" } },
        ]);
    });

    /**
     * `sous update` stops before writing anything when a plugin an active recipe requires is not
     * installed; the lockfile is left as it was.
     */
    it("should stop sous update before writing, naming the plugin", async () => {
        const { engine } = await startEngine({ root, home, data: config, hosts: [fakeHost([repo])] });
        const lockfile = path.join(root, ".sous", "sous.lock.json");
        const before = fs.readFileSync(lockfile, "utf8");

        await expect(engine.handle.submit({ intent: "update", input: { noBuild: true, yes: true } })).rejects.toThrow(
            "workflow/alpha 1.0.0 requires the Sous plugin @acme/sous-plugin-lint ^2.0.0, which is not installed in this project.",
        );
        expect(fs.readFileSync(lockfile, "utf8")).toBe(before);
    });

    /** `--skip-plugin-checks` gets `sous update` past the check. */
    it("should let sous update run under --skip-plugin-checks", async () => {
        const { engine } = await startEngine({ root, home, data: config, hosts: [fakeHost([repo])] });
        const outputs = await engine.handle.submit({ intent: "update", input: { noBuild: true, yes: true } }, { globals: { "skip-plugin-checks": true } });

        expect(outputs.toPlain()).toMatchObject({ dryRun: false });
    });
});
