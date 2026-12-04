import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { indexFileFormat } from "@sous-io/sous-plugin-formats";
import type { IndexFile } from "@sous-io/sous-plugin-formats/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { CORE_RECIPE_KEY, CORE_RECIPE_PATH, PANTRY_REPO_IDENTITY, PANTRY_REPO_URL, SOUS_REPO_IDENTITY, SOUS_REPO_URL } from "../constants.js";
import { builtInCoreSubscription, builtInPantryRepoEntry, builtInSousRepoEntry, coreIndexOverlay, isBuiltInEntry, packagedCoreRecipeDir } from "./core-recipe.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../../..");
const PACKAGED = path.join(REPO_ROOT, ".sous", "recipes", "core", "sous-skills");
const HASH = `sha256-${"b".repeat(64)}` as const;
const made: string[] = [];

afterEach(() => {
    for (const dir of made.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

/** The sous repository's index, publishing these core versions. */
function sousIndex(versions: Record<string, string> = {}): IndexFile {
    return {
        formatVersion: 1,
        name: "sous",
        generatedAt: "2026-10-01T00:00:00.000Z",
        generator: "0.2.33",
        namespaces: {},
        recipes:
            Object.keys(versions).length === 0
                ? {}
                : {
                      [CORE_RECIPE_KEY]: {
                          path: CORE_RECIPE_PATH,
                          versions: Object.fromEntries(Object.entries(versions).map(([version, hash]) => [version, { hash: hash as typeof HASH, tag: `${CORE_RECIPE_KEY}@${version}`, prerelease: false }])),
                      },
                  },
    };
}

describe("the packaged core recipe", () => {
    const manifest = parse(fs.readFileSync(path.join(PACKAGED, "sous.recipe.yaml"), "utf8")) as Record<string, unknown>;

    it("should ship at exactly the version of the sous package", () => {
        const version = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "../../../package.json"), "utf8")).version;

        expect(manifest.version).toBe(version);
    });

    it("should be core/sous-skills, with no dependencies, contributing skills", () => {
        expect(`${manifest.namespace}/${manifest.name}`).toBe(CORE_RECIPE_KEY);
        expect(manifest.depends ?? []).toEqual([]);
        expect(manifest.subscribes ?? []).toEqual([]);
        expect((manifest.contents as Array<{ kind: string }>).some((content) => content.kind === "skills")).toBe(true);
    });
});

describe("packagedCoreRecipeDir", () => {
    /**
     * In this checkout the recipe lives at `.sous/recipes/core/sous-skills` beside the repository
     * root, which is found from the repository root itself.
     *
     * packagedCoreRecipeDir("/src/sous"); // -> "/src/sous/.sous/recipes/core/sous-skills"
     */
    it("should find the recipe at .sous/recipes/core/sous-skills under the repository root", () => {
        expect(packagedCoreRecipeDir(REPO_ROOT)).toBe(PACKAGED);
    });

    /**
     * From `packages/sous` in this checkout, the parents are tried until the repository root,
     * whose `.sous/recipes/core/sous-skills` holds the recipe.
     *
     * packagedCoreRecipeDir("/src/sous/packages/sous"); // -> "/src/sous/.sous/recipes/core/sous-skills"
     */
    it("should find the checkout's .sous/recipes/core/sous-skills from packages/sous", () => {
        expect(packagedCoreRecipeDir(path.join(REPO_ROOT, "packages", "sous"))).toBe(PACKAGED);
    });

    /**
     * In an installed package the recipe is copied to `recipes/core/sous-skills` under the
     * package root.
     *
     * packagedCoreRecipeDir("/usr/lib/node_modules/@sous-io/sous"); // -> ".../@sous-io/sous/recipes/core/sous-skills"
     */
    it("should find recipes/core/sous-skills in an installed package layout", () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), "packaged-core-"));

        made.push(root);
        const dir = path.join(root, "node_modules", "@sous-io", "sous", "recipes", "core", "sous-skills");

        fs.mkdirSync(dir, { recursive: true });

        expect(packagedCoreRecipeDir(path.join(root, "node_modules", "@sous-io", "sous"))).toBe(dir);
    });

    it("should give undefined when no parent holds it", () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "no-core-"));

        made.push(dir);

        expect(packagedCoreRecipeDir(path.join(dir, "a", "b", "c", "d", "e"))).toBeUndefined();
    });
});

describe("the built-in entries", () => {
    /**
     * The two built-in repositories carry only their URL and `addedBy: "sous"`; no `provider`, so
     * a project that points one elsewhere by its URL alone gets the host that URL needs.
     *
     * builtInSousRepoEntry();   // -> { url: "https://github.com/sous-io/sous", addedBy: "sous" }
     * builtInPantryRepoEntry(); // -> { url: "https://github.com/sous-io/the-pantry", addedBy: "sous" }
     */
    it("should point the built-in entries at sous and the-pantry, with no provider, marked as sous's own", () => {
        expect(builtInSousRepoEntry()).toEqual({ url: SOUS_REPO_URL, addedBy: "sous" });
        expect(builtInPantryRepoEntry()).toEqual({ url: PANTRY_REPO_URL, addedBy: "sous" });
        expect(isBuiltInEntry(builtInSousRepoEntry())).toBe(true);
        expect(isBuiltInEntry(builtInPantryRepoEntry())).toBe(true);
        expect(isBuiltInEntry({ addedBy: "user" })).toBe(false);
    });

    it("should pin the core subscription to exactly the running version", () => {
        expect(builtInCoreSubscription("0.2.34")).toEqual({ range: "0.2.34", addedBy: "sous" });
    });
});

describe("coreIndexOverlay", () => {
    it("should add the packaged version, marked seeded, when the published index lacks it, and the result still validates", () => {
        const overlaid = coreIndexOverlay({ version: "0.2.34", hash: HASH, description: "Core." })(SOUS_REPO_IDENTITY, sousIndex({ "0.2.33": HASH }));

        expect(overlaid.recipes[CORE_RECIPE_KEY].versions["0.2.34"]).toEqual({ hash: HASH, tag: `${CORE_RECIPE_KEY}@0.2.34`, prerelease: false, seeded: true });
        expect(overlaid.recipes[CORE_RECIPE_KEY].versions["0.2.33"]).toBeDefined();
        expect(overlaid.namespaces.core).toBeDefined();
        expect(() => indexFileFormat.parse(overlaid, "overlaid")).not.toThrow();
    });

    it("should add the recipe to an index that publishes none of it", () => {
        const overlaid = coreIndexOverlay({ version: "0.2.34", hash: HASH, description: "Core." })(SOUS_REPO_IDENTITY, sousIndex());

        expect(overlaid.recipes[CORE_RECIPE_KEY]).toMatchObject({ path: CORE_RECIPE_PATH, description: "Core." });
    });

    it("should mark a prerelease version as one", () => {
        const overlaid = coreIndexOverlay({ version: "1.0.0-beta.1", hash: HASH })(SOUS_REPO_IDENTITY, sousIndex());

        expect(overlaid.recipes[CORE_RECIPE_KEY].versions["1.0.0-beta.1"].prerelease).toBe(true);
    });

    it("should leave a published version with the same hash alone", () => {
        const index = sousIndex({ "0.2.34": HASH });

        expect(coreIndexOverlay({ version: "0.2.34", hash: HASH })(SOUS_REPO_IDENTITY, index)).toBe(index);
    });

    it("should prefer the published version and say so once when the hashes differ", () => {
        const onMismatch = vi.fn();
        const other = `sha256-${"c".repeat(64)}`;
        const overlay = coreIndexOverlay({ version: "0.2.34", hash: HASH, onMismatch });
        const index = sousIndex({ "0.2.34": other });

        expect(overlay(SOUS_REPO_IDENTITY, index)).toBe(index);
        overlay(SOUS_REPO_IDENTITY, index);

        expect(onMismatch).toHaveBeenCalledTimes(1);
        expect(onMismatch).toHaveBeenCalledWith(other, HASH);
    });

    it("should leave every other repository's index alone, and add nothing while the hash is unknown", () => {
        const index = sousIndex();

        expect(coreIndexOverlay({ version: "0.2.34", hash: HASH })("github.com/acme/other", index)).toBe(index);
        expect(coreIndexOverlay({ version: "0.2.34", hash: HASH })(PANTRY_REPO_IDENTITY, index)).toBe(index);
        expect(coreIndexOverlay({ version: "0.2.34", hash: () => undefined })(SOUS_REPO_IDENTITY, index)).toBe(index);
    });
});
