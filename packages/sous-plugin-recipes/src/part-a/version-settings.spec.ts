import { describe, expect, it } from "vitest";
import { describeVersionSettingSource, disagreements, effectiveAlwaysPull, effectivePrerelease, effectiveRange, RecipesVersionsService, type VersionSettingsInput } from "./version-settings.js";

/** A lockfile's recipes: each key with its repository and holders. */
function lockOf(recipes: Record<string, { repo?: string; requestedBy: string[] }>) {
    return {
        recipes: Object.fromEntries(
            Object.entries(recipes).map(([key, entry]) => [key, { repo: entry.repo ?? "the-pantry", version: "1.0.0", hash: "h", requestedBy: entry.requestedBy }]),
        ),
    } as never;
}

function input(partial: Partial<VersionSettingsInput>): VersionSettingsInput {
    return { subscriptions: {}, versions: {}, repos: {}, ...partial };
}

/** omakase/house subscribes to two members; one of them depends on a recipe from another repository. */
const lockfile = lockOf({
    "omakase/house": { requestedBy: ["project"] },
    "communication/agent-conduct": { requestedBy: ["omakase/house"] },
    "workflow/task-files": { requestedBy: ["omakase/house"] },
    "cli/command-design": { repo: "other", requestedBy: ["workflow/task-files"] },
    "lone/recipe": { requestedBy: ["project"] },
});

describe("effectiveAlwaysPull()", () => {
    /**
     * effectiveAlwaysPull should default to false, from no setting at all.
     *
     * effectiveAlwaysPull(input({}), "lone/recipe", { lockfile });
     * // -> { value: false, source: { level: "default" } }
     */
    it("should default to false when nothing sets it", () => {
        expect(effectiveAlwaysPull(input({}), "lone/recipe", { lockfile })).toEqual({ value: false, source: { level: "default" } });
    });

    /**
     * effectiveAlwaysPull should carry an always-pull holder's setting down to every recipe it brings
     * in, directly or further up, from any repository.
     *
     * // subscriptions: { "omakase/house": { alwaysPull: true } }
     * effectiveAlwaysPull(settings, "cli/command-design", { lockfile }).value; // -> true, through workflow/task-files
     */
    it("should carry always-pull down through every recipe that brings a recipe in", () => {
        const settings = input({ subscriptions: { "omakase/house": { alwaysPull: true } } });
        const result = effectiveAlwaysPull(settings, "cli/command-design", { lockfile });

        expect(result.value).toBe(true);
        expect(result.source).toEqual({
            level: "holder",
            key: "workflow/task-files",
            via: { level: "holder", key: "omakase/house", via: { level: "recipe", key: "omakase/house", entry: "subscription" } },
        });
        expect(effectiveAlwaysPull(settings, "lone/recipe", { lockfile }).value).toBe(false);
    });

    /**
     * effectiveAlwaysPull should let a recipe's own false stop a holder's always-pull, and the
     * stop should reach what that recipe brings in.
     *
     * // omakase/house always pulls; workflow/task-files says false
     * effectiveAlwaysPull(settings, "workflow/task-files").value; // -> false
     */
    it("should stop pulling below a false on the recipe itself", () => {
        const settings = input({ subscriptions: { "omakase/house": { alwaysPull: true } }, versions: { "workflow/task-files": { alwaysPull: false } } });

        expect(effectiveAlwaysPull(settings, "workflow/task-files", { lockfile })).toEqual({
            value: false,
            source: { level: "recipe", key: "workflow/task-files", entry: "versions" },
        });
        expect(effectiveAlwaysPull(settings, "cli/command-design", { lockfile }).value).toBe(false);
        expect(effectiveAlwaysPull(settings, "communication/agent-conduct", { lockfile }).value).toBe(true);
    });

    /**
     * effectiveAlwaysPull should read the namespace's entry before any holder, so a false namespace
     * keeps its recipes pinned under an always-pull holder.
     *
     * // omakase/house always pulls; versions: { communication: { alwaysPull: false } }
     * effectiveAlwaysPull(settings, "communication/agent-conduct").value; // -> false
     */
    it("should read the namespace before the holders", () => {
        const settings = input({ subscriptions: { "omakase/house": { alwaysPull: true } }, versions: { communication: { alwaysPull: false } } });

        expect(effectiveAlwaysPull(settings, "communication/agent-conduct", { lockfile }).source).toEqual({ level: "namespace", key: "communication", entry: "versions" });
    });

    /**
     * effectiveAlwaysPull should read the repository last, and a holder's always-pull before it.
     *
     * // repos: { other: { alwaysPull: false } }; omakase/house always pulls
     * effectiveAlwaysPull(settings, "cli/command-design").value; // -> true, from the holder
     */
    it("should read the repository only when no other level sets it", () => {
        const pulling = input({ repos: { "the-pantry": { url: "https://x", alwaysPull: true } } });

        expect(effectiveAlwaysPull(pulling, "lone/recipe", { lockfile })).toEqual({ value: true, source: { level: "repository", key: "the-pantry" } });

        const held = input({ subscriptions: { "omakase/house": { alwaysPull: true } }, repos: { other: { url: "https://y", alwaysPull: false } } });

        expect(effectiveAlwaysPull(held, "cli/command-design", { lockfile }).value).toBe(true);
    });

    /**
     * effectiveAlwaysPull should prefer the subscription entry when it and a `versions` entry for
     * the same key both set it.
     *
     * effectiveAlwaysPull(input({ subscriptions: { "lone/recipe": { alwaysPull: true } }, versions: { "lone/recipe": { alwaysPull: false } } }), "lone/recipe").value;
     * // -> true
     */
    it("should prefer the subscription entry over the versions entry", () => {
        const settings = input({ subscriptions: { "lone/recipe": { alwaysPull: true } }, versions: { "lone/recipe": { alwaysPull: false } } });

        expect(effectiveAlwaysPull(settings, "lone/recipe", { lockfile }).source).toEqual({ level: "recipe", key: "lone/recipe", entry: "subscription" });
    });

    /**
     * effectiveAlwaysPull should end on a cycle of holders instead of walking it forever.
     *
     * // a/one holds a/two, a/two holds a/one
     * effectiveAlwaysPull(input({}), "a/one", { lockfile }).value; // -> false
     */
    it("should end on a cycle of holders", () => {
        const cycle = lockOf({ "a/one": { requestedBy: ["a/two", "project"] }, "a/two": { requestedBy: ["a/one"] } });

        expect(effectiveAlwaysPull(input({}), "a/one", { lockfile: cycle }).value).toBe(false);
    });
});

describe("effectiveRange()", () => {
    /**
     * effectiveRange should take the most specific of the recipe, its namespace and its repository.
     *
     * // repos: { "the-pantry": { range: "<2.0.0" } }, versions: { workflow: { range: "^1.2.0" } }
     * effectiveRange(settings, "workflow/task-files", { lockfile }).value; // -> "^1.2.0"
     */
    it("should take the most specific setting", () => {
        const settings = input({ repos: { "the-pantry": { url: "https://x", range: "<2.0.0" } }, versions: { workflow: { range: "^1.2.0" } } });

        expect(effectiveRange(settings, "workflow/task-files", { lockfile })).toEqual({ value: "^1.2.0", source: { level: "namespace", key: "workflow", entry: "versions" } });
        expect(effectiveRange(settings, "lone/recipe", { lockfile })).toEqual({ value: "<2.0.0", source: { level: "repository", key: "the-pantry" } });
        expect(effectiveRange(settings, "unknown/recipe")).toEqual({ value: "*", source: { level: "default" } });
        expect(effectiveRange(settings, "unknown/recipe", { repo: "the-pantry" }).value).toBe("<2.0.0");
    });
});

describe("effectivePrerelease()", () => {
    /**
     * effectivePrerelease should read the recipe, then its namespace, and default to false.
     *
     * effectivePrerelease(input({ versions: { workflow: { prerelease: true } } }), "workflow/task-files").value; // -> true
     */
    it("should read the recipe, then its namespace", () => {
        expect(effectivePrerelease(input({ versions: { workflow: { prerelease: true } } }), "workflow/task-files").value).toBe(true);
        expect(effectivePrerelease(input({}), "workflow/task-files").value).toBe(false);
    });
});

describe("disagreements()", () => {
    /**
     * disagreements should list each field a subscription entry and a versions entry for the same
     * key set differently, and nothing they agree on.
     *
     * disagreements(input({ subscriptions: { workflow: { alwaysPull: true, range: "^1" } }, versions: { workflow: { alwaysPull: false, range: "^1" } } }));
     * // -> [{ key: "workflow", field: "alwaysPull", subscription: true, versions: false }]
     */
    it("should list only the fields that differ", () => {
        const settings = input({ subscriptions: { workflow: { alwaysPull: true, range: "^1" } }, versions: { workflow: { alwaysPull: false, range: "^1" }, other: { alwaysPull: true } } });

        expect(disagreements(settings)).toEqual([{ key: "workflow", field: "alwaysPull", subscription: true, versions: false }]);
    });
});

describe("describeVersionSettingSource()", () => {
    /**
     * describeVersionSettingSource should name every kind of source as a noun phrase.
     *
     * describeVersionSettingSource({ level: "repository", key: "the-pantry" }); // -> "the repository 'the-pantry'"
     */
    it("should name each kind of source", () => {
        expect(describeVersionSettingSource({ level: "recipe", key: "a/b", entry: "subscription" })).toBe("the subscription to 'a/b'");
        expect(describeVersionSettingSource({ level: "recipe", key: "a/b", entry: "versions" })).toBe("the 'versions' entry for 'a/b'");
        expect(describeVersionSettingSource({ level: "namespace", key: "a", entry: "subscription" })).toBe("the subscription to the namespace 'a'");
        expect(describeVersionSettingSource({ level: "namespace", key: "a", entry: "versions" })).toBe("the 'versions' entry for the namespace 'a'");
        expect(describeVersionSettingSource({ level: "holder", key: "a/b", via: { level: "default" } })).toBe("'a/b', which brings it in");
        expect(describeVersionSettingSource({ level: "repository", key: "r" })).toBe("the repository 'r'");
        expect(describeVersionSettingSource({ level: "default" })).toBe("the default");
    });
});

describe("RecipesVersionsService", () => {
    /**
     * RecipesVersionsService should read the project's lockfile when no lockfile is given, and
     * answer without holders when the lockfile cannot be read.
     *
     * new RecipesVersionsService(() => settings, () => lockfile).shouldAlwaysPull("workflow/task-files"); // -> true
     */
    it("should read the lockfile itself when none is given", () => {
        const settings = input({ subscriptions: { "omakase/house": { alwaysPull: true } } });
        const service = new RecipesVersionsService(() => settings, () => lockfile);
        const failing = new RecipesVersionsService(
            () => settings,
            () => {
                throw new Error("no lockfile");
            },
        );

        expect(service.shouldAlwaysPull("workflow/task-files")).toBe(true);
        expect(failing.shouldAlwaysPull("workflow/task-files")).toBe(false);
    });
});
