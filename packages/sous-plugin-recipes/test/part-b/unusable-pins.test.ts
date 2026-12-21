/**
 * Building the config of a project whose lockfile pins a recipe version this Sous cannot use: the
 * build stops with the pinned-version message, whatever the plugin option `fetch.missing` says,
 * whether the index entry says so before any download or the manifest says so once the files are
 * here. `sous update` and `sous build --update` leave such a recipe out instead, since the update
 * moves the pin itself. `--skip-sous-version-checks` gets past a `requires.sous`, never past a
 * newer manifest format. The engine
 * here runs as Sous 0.0.0, so `requires.sous: ">=1.9.0"` excludes it.
 */

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { IntentDefinition, JsonObject } from "@sous-io/sous-plugin-api";
import { PinnedFormatError, PinnedRequirementError } from "../../src/part-b/resolver/usability.js";
import { cleanTemp, fakeHost, fakeUrl, hashOf, indexFile, startEngine, tempDir, writeLockfile, writeRecipe, type FakeHostCalls, type FakeRepo } from "./helpers.js";

const URL = fakeUrl("acme", "recipes");
const IDENTITY = "fake.test/acme/recipes";

let home: string;
let root: string;
let repo: FakeRepo;
let calls: FakeHostCalls;

/** The config the user's files would give, with `fetch.missing` set to `skip`. */
function config(): JsonObject {
    return {
        repos: { acme: { url: URL }, "the-pantry": { enabled: false } },
        subscriptions: { core: { enabled: false }, "workflow/alpha": {} },
        plugins: { options: { "@sous-io/sous-plugin-recipes": { fetch: { missing: "skip" } } } },
    };
}

/** Pins workflow/alpha 1.0.0, published from a manifest with the given extra fields. */
function publish(manifest: JsonObject = {}): void {
    const source = writeRecipe(path.join(tempDir(), "alpha"), { namespace: "workflow", name: "alpha", version: "1.0.0", ...manifest }, { "skills/alpha/SKILL.md": "# alpha\n" });

    repo = { url: URL, index: indexFile("acme", { "workflow/alpha": { versions: { "1.0.0": { hash: hashOf(source) } } } }), trees: { "recipes/workflow/alpha@workflow/alpha@1.0.0": source } };
    writeLockfile(
        { root, sousDir: path.join(root, ".sous"), configPath: undefined, confDir: "" },
        {
            formatVersion: 1,
            repos: { acme: { url: URL, identity: IDENTITY } },
            recipes: { "workflow/alpha": { repo: "acme", version: "1.0.0", hash: hashOf(source), requestedBy: ["project"], kind: "subscribes" } },
        },
    );
}

/** Every file under a directory, recursively. */
function filesUnder(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
}

beforeEach(() => {
    home = tempDir();
    root = tempDir();
    calls = { reads: [], fetches: [] };
});

afterEach(() => cleanTemp());

describe("building the config with a pinned version this Sous cannot use", () => {
    /**
     * A pinned version whose manifest requires a newer Sous stops the build once its files are
     * here, with the pinned-version message, though `fetch.missing` is `skip`.
     *
     * workflow/alpha 1.0.0 requires Sous >=1.9.0, running 0.0.0
     * // -> PinnedRequirementError: "workflow/alpha is pinned at 1.0.0 for this project, via the project lockfile. ..."
     */
    it("should stop at a pinned manifest that requires a newer Sous, whatever fetch.missing says", async () => {
        publish({ requires: { sous: ">=1.9.0" } });

        const started = startEngine({ root, home, data: config, hosts: [fakeHost([repo], calls)] });

        await expect(started).rejects.toBeInstanceOf(PinnedRequirementError);
        await expect(startEngine({ root, home, data: config, hosts: [fakeHost([repo], calls)] })).rejects.toThrow(
            "workflow/alpha is pinned at 1.0.0 for this project, via the project lockfile. That recipe requires Sous >=1.9.0; your current version of Sous (0.0.0) does not meet the requirement.",
        );
    });

    /**
     * A pinned version whose index entry requires a newer Sous stops the build before anything is
     * downloaded: the cached index says so.
     *
     * the cached index records requires.sous >=1.9.0 for 1.0.0 // -> stops, nothing fetched
     */
    it("should stop at a pinned index entry that requires a newer Sous, before any download", async () => {
        publish();
        await startEngine({ root, home, data: config, hosts: [fakeHost([repo], calls)] });

        const cached = filesUnder(home).find((file) => file.endsWith(path.join("acme", "recipes.json")))!;
        const index = JSON.parse(fs.readFileSync(cached, "utf8"));

        index.recipes["workflow/alpha"].versions["1.0.0"].requires = { sous: ">=1.9.0" };
        fs.writeFileSync(cached, JSON.stringify(index), "utf8");
        fs.rmSync(path.join(home, "store"), { recursive: true, force: true });
        calls.fetches.length = 0;

        await expect(startEngine({ root, home, data: config, hosts: [fakeHost([repo], calls)] })).rejects.toBeInstanceOf(PinnedRequirementError);
        expect(calls.fetches).toEqual([]);
    });

    /**
     * `sous update` builds its config without stopping at such a pin: the recipe is left out, and
     * the update moves the pin up itself or stops with its own message.
     */
    it("should leave the pinned recipe out, without stopping, for sous update", async () => {
        publish({ requires: { sous: ">=1.9.0" } });

        const update = { intent: "update", needsRecipeFiles: true } as IntentDefinition;
        const { engine } = await startEngine({ root, home, data: config, hosts: [fakeHost([repo], calls)], plan: { intent: update } });

        expect(engine.config.entities.list("active-recipe")).toEqual([]);
    });

    /**
     * `sous build --update` runs the same update first, so its config build leaves such a pin out
     * too, and the update can move it; a plain `sous build` stops.
     *
     * plan { intent: build, input: { update: true } } // -> builds, workflow/alpha left out
     * plan { intent: build, input: {} }               // -> PinnedRequirementError
     */
    it("should leave the pinned recipe out for sous build --update, and stop for a plain sous build", async () => {
        publish({ requires: { sous: ">=1.9.0" } });

        const build = { intent: "build", needsRecipeFiles: true } as IntentDefinition;
        const { engine } = await startEngine({ root, home, data: config, hosts: [fakeHost([repo], calls)], plan: { intent: build, input: { update: true } } });

        expect(engine.config.entities.list("active-recipe")).toEqual([]);
        await expect(startEngine({ root, home, data: config, hosts: [fakeHost([repo], calls)], plan: { intent: build, input: {} } })).rejects.toBeInstanceOf(PinnedRequirementError);
    });

    /**
     * `--skip-sous-version-checks` (read from the front end's plan while the config builds) gets
     * past a pinned manifest's `requires.sous`: the recipe is built as if the requirement were met.
     *
     * workflow/alpha 1.0.0 requires Sous >=1.9.0, running 0.0.0, --skip-sous-version-checks
     * // -> builds, workflow/alpha is active
     */
    it("should build a pinned recipe that requires a newer Sous when the flag skips Sous version checks", async () => {
        publish({ requires: { sous: ">=1.9.0" } });

        const plan = { intent: { intent: "build", needsRecipeFiles: true } as IntentDefinition, globals: { "skip-sous-version-checks": true } };
        const { engine } = await startEngine({ root, home, data: config, hosts: [fakeHost([repo], calls)], plan });

        expect(engine.config.entities.list("active-recipe").map((recipe) => recipe.id)).toEqual(["workflow/alpha"]);
    });

    /**
     * `SOUS_SKIP_SOUS_VERSION_CHECKS` means the same as the flag, for a pinned index entry too: the
     * cached index's `requires.sous` no longer stops the build before the download.
     *
     * the cached index records requires.sous >=1.9.0 for 1.0.0, SOUS_SKIP_SOUS_VERSION_CHECKS=1
     * // -> downloads and builds
     */
    it("should get past a pinned index entry's requirement when the environment skips Sous version checks", async () => {
        publish();
        await startEngine({ root, home, data: config, hosts: [fakeHost([repo], calls)] });

        const cached = filesUnder(home).find((file) => file.endsWith(path.join("acme", "recipes.json")))!;
        const index = JSON.parse(fs.readFileSync(cached, "utf8"));

        index.recipes["workflow/alpha"].versions["1.0.0"].requires = { sous: ">=1.9.0" };
        fs.writeFileSync(cached, JSON.stringify(index), "utf8");
        fs.rmSync(path.join(home, "store"), { recursive: true, force: true });

        const { engine } = await startEngine({ root, home, data: config, hosts: [fakeHost([repo], calls)], env: { SOUS_SKIP_SOUS_VERSION_CHECKS: "1" } });

        expect(engine.config.entities.list("active-recipe").map((recipe) => recipe.id)).toEqual(["workflow/alpha"]);
    });

    /**
     * Skipping Sous version checks does not make a newer Recipe Manifest Format readable: the
     * build still stops at it.
     *
     * the cached index records manifestFormatVersion 99 for 1.0.0, --skip-sous-version-checks
     * // -> PinnedFormatError
     */
    it("should still stop at a pinned index entry in a newer manifest format when Sous version checks are skipped", async () => {
        publish();
        await startEngine({ root, home, data: config, hosts: [fakeHost([repo], calls)] });

        const cached = filesUnder(home).find((file) => file.endsWith(path.join("acme", "recipes.json")))!;
        const index = JSON.parse(fs.readFileSync(cached, "utf8"));

        index.recipes["workflow/alpha"].versions["1.0.0"].manifestFormatVersion = 99;
        fs.writeFileSync(cached, JSON.stringify(index), "utf8");
        fs.rmSync(path.join(home, "store"), { recursive: true, force: true });

        const plan = { intent: { intent: "build", needsRecipeFiles: true } as IntentDefinition, globals: { "skip-sous-version-checks": true } };

        await expect(startEngine({ root, home, data: config, hosts: [fakeHost([repo], calls)], plan })).rejects.toBeInstanceOf(PinnedFormatError);
    });
});

describe("resolving with versions this Sous cannot use", () => {
    /** Publishes workflow/alpha 1.0.0, and 1.1.0 whose index entry requires Sous >=1.9.0; nothing is pinned. */
    function publishTwo(): void {
        const older = writeRecipe(path.join(tempDir(), "alpha-1.0.0"), { namespace: "workflow", name: "alpha", version: "1.0.0" }, { "skills/alpha/SKILL.md": "# alpha\n" });
        const newer = writeRecipe(path.join(tempDir(), "alpha-1.1.0"), { namespace: "workflow", name: "alpha", version: "1.1.0", requires: { sous: ">=1.9.0" } }, { "skills/alpha/SKILL.md": "# alpha\n" });

        repo = {
            url: URL,
            index: indexFile("acme", { "workflow/alpha": { versions: { "1.0.0": { hash: hashOf(older) }, "1.1.0": { hash: hashOf(newer), requires: { sous: ">=1.9.0" } } } } }),
            trees: { "recipes/workflow/alpha@workflow/alpha@1.0.0": older, "recipes/workflow/alpha@workflow/alpha@1.1.0": newer },
        };
    }

    /**
     * `recipes.resolver` holds back a version whose `requires.sous` excludes the running Sous,
     * unless `ResolveOptions.checks` (the calling chain's `ctx`) says Sous version checks are
     * skipped.
     *
     * resolveSubscriptions({})                                                   // -> 1.0.0, 1.1.0 held back
     * resolveSubscriptions({ checks: { globals: { "skip-sous-version-checks": true } } }) // -> 1.1.0
     */
    it("should take the newest version when the caller's checks skip Sous version checks", async () => {
        publishTwo();

        const { engine } = await startEngine({ root, home, data: config, hosts: [fakeHost([repo], calls)] });
        const resolver = engine.config.services.get("recipes.resolver");
        const held = await resolver.resolveSubscriptions({ quiet: true });
        const skipping = await resolver.resolveSubscriptions({ quiet: true, checks: { env: {}, globals: { "skip-sous-version-checks": true } } });

        expect(held.resolved.map((recipe) => recipe.version)).toEqual(["1.0.0"]);
        expect(held.heldBack?.map((entry) => entry.version)).toEqual(["1.1.0"]);
        expect(skipping.resolved.map((recipe) => recipe.version)).toEqual(["1.1.0"]);
        expect(skipping.heldBack ?? []).toEqual([]);
    });
});
