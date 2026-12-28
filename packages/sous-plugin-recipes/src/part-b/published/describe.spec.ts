import { describe, it, expect } from "vitest";
import type { RecipeManifest } from "@sous-io/sous-plugin-formats/types";
import type { PublishedRecipe } from "../../types.js";
import { describeVersion } from "./describe.js";

/** A published recipe whose manifest is the given fields over a minimal one. */
function recipe(fields: Partial<RecipeManifest>): PublishedRecipe {
    return {
        key: "tooling/lint",
        path: "recipes/tooling/lint",
        manifest: { formatVersion: 1, namespace: "tooling", name: "lint", version: "1.4.0", ...fields } as RecipeManifest & { namespace: string },
    };
}

/** Describes a recipe that declares nothing. */
function described(fields: Partial<RecipeManifest>) {
    return describeVersion(recipe(fields), { byKey: new Map(), namespaces: new Set() }, { settled: new Map() }, []);
}

describe("describeVersion()", () => {
    /**
     * describeVersion should record the manifest's format version only when it is above 1, since an
     * absent `manifestFormatVersion` means 1.
     *
     * described({ formatVersion: 2 }).manifestFormatVersion; // -> 2
     * described({ formatVersion: 1 }).manifestFormatVersion; // -> undefined
     */
    it("should record the manifest format version only above 1", () => {
        expect(described({ formatVersion: 2 }).manifestFormatVersion).toBe(2);
        expect("manifestFormatVersion" in described({ formatVersion: 1 })).toBe(false);
    });

    /**
     * describeVersion should record the manifest's `requires` block unchanged, and nothing when the
     * manifest states none.
     *
     * described({ requires: { sous: ">=1.9.0" } }).requires; // -> { sous: ">=1.9.0" }
     * described({}).requires;                                // -> undefined
     */
    it("should record the manifest's requirements unchanged, and none when it states none", () => {
        const requires = { sous: ">=1.9.0", plugins: { "@acme/sous-plugin-lint": "^2.0.0" } };

        expect(described({ requires }).requires).toEqual(requires);
        expect("requires" in described({})).toBe(false);
    });

    /**
     * describeVersion should leave out a `requires` block that states nothing (`{}`, or an empty
     * `plugins` alone), so an emptied block publishes the same entry as a manifest without one.
     *
     * described({ requires: {} }).requires;              // -> undefined
     * described({ requires: { plugins: {} } }).requires; // -> undefined
     */
    it("should leave out a requires block that states nothing", () => {
        expect(described({ requires: {} })).toEqual(described({}));
        expect(described({ requires: { plugins: {} } })).toEqual(described({}));
        expect("requires" in described({ requires: {} })).toBe(false);
    });
});
