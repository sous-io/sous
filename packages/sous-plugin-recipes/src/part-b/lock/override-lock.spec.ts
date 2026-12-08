import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ConfigLayer, Patch } from "@sous-io/sous-plugin-api";
import type { LockedRecipe, Lockfile } from "@sous-io/sous-plugin-formats/types";
import { emptyLockfile } from "./lockfile-ops.js";
import { mergeLockfiles, overrideLockfilePath, setOnlyByOverrides, splitLockfile, type LockSides } from "./override-lock.js";

const HASH = `sha256-${"a".repeat(64)}` as const;
const REPO = { url: "https://fake.test/acme/recipes", identity: "fake.test/acme/recipes" };
const PRIVATE_REPO = { url: "https://fake.test/ada/private", identity: "fake.test/ada/private" };

function entry(requestedBy: string[], repo = "acme", extra: Partial<LockedRecipe> = {}): LockedRecipe {
    return { repo, version: "1.0.0", hash: HASH, requestedBy, kind: "subscribes", ...extra };
}

function lockOf(recipes: Record<string, LockedRecipe>, repos: Lockfile["repos"] = { acme: REPO }): Lockfile {
    return { formatVersion: 1, repos, recipes };
}

function sides(extra: Partial<LockSides> = {}): LockSides {
    return { projectSubscriptions: [], overrideSubscriptions: [], overrideRepos: [], projectRecipes: [], ...extra };
}

const NOTHING_BEFORE = { project: emptyLockfile(), override: emptyLockfile() };

describe("overrideLockfilePath()", () => {
    /**
     * One override lockfile per project root, under `$SOUS_HOME/overrides/locks/`, named by the
     * first 16 hex digits of the root's SHA-256.
     *
     * overrideLockfilePath("/home/ada/.sous", "/work/widget"); // "/home/ada/.sous/overrides/locks/<16 hex>.lock.json"
     */
    it("should give each project root its own file beside the override files", () => {
        const one = overrideLockfilePath("/home/ada/.sous", "/work/widget");

        expect(path.dirname(one)).toBe(path.join("/home/ada/.sous", "overrides", "locks"));
        expect(path.basename(one)).toMatch(/^[0-9a-f]{16}\.lock\.json$/);
        expect(overrideLockfilePath("/home/ada/.sous", "/work/widget/")).toBe(one);
        expect(overrideLockfilePath("/home/ada/.sous", "/work/widget-2")).not.toBe(one);
    });
});

describe("setOnlyByOverrides()", () => {
    const layer = (contributor: string, patch: Patch): ConfigLayer => ({ contributor, plugin: "p", patch, helpers: [], applyOrder: 0, actualApplyOrder: 0, build: "" });
    const configOf = (layers: ConfigLayer[]) => ({ layers: () => layers });
    const set: Patch = { op: "setKey", path: 'subscriptions."tools/b"', key: "enabled", value: true };

    /**
     * True only when at least one layer sets the key and every one that does is an override.
     *
     * setOnlyByOverrides(config, "subscriptions", "tools/b"); // true when only overrides/... set it
     */
    it("should be true only when every layer that sets the key is an override", () => {
        expect(setOnlyByOverrides(configOf([layer("overrides/a.jsonc", set)]), "subscriptions", "tools/b")).toBe(true);
        expect(setOnlyByOverrides(configOf([layer("confd/510-subscriptions.jsonc", set), layer("overrides/a.jsonc", set)]), "subscriptions", "tools/b")).toBe(false);
        expect(setOnlyByOverrides(configOf([]), "subscriptions", "tools/b")).toBe(false);
    });

    /**
     * A project layer that deletes the key, or sets the whole `subscriptions` object without it,
     * does not set the key.
     */
    it("should not count a delete, or a whole object without the key", () => {
        const layers = [
            layer("confd/510-subscriptions.jsonc", { op: "deleteKey", path: "subscriptions", key: "tools/b" }),
            layer("test-config.files", { op: "setKey", path: "", key: "subscriptions", value: { "workflow/a": {} } }),
            layer("overrides/a.jsonc", set),
        ];

        expect(setOnlyByOverrides(configOf(layers), "subscriptions", "tools/b")).toBe(true);
        expect(setOnlyByOverrides(configOf([layer("test-config.files", { op: "setKey", path: "", key: "subscriptions", value: { "tools/b": {} } }), ...layers]), "subscriptions", "tools/b")).toBe(false);
    });
});

describe("splitLockfile()", () => {
    /**
     * With nothing from overrides, the whole lockfile is the project's.
     *
     * splitLockfile(lock, sides({ projectSubscriptions: ["workflow/a"] }), nothingBefore);
     * // { project: lock, override: empty }
     */
    it("should give the project everything when no override subscribes to anything", () => {
        const lock = { ...lockOf({ "workflow/a": entry(["project"]) }), migratedVersion: "1.6.0" };
        const split = splitLockfile(lock, sides({ projectSubscriptions: ["workflow/a"] }), NOTHING_BEFORE);

        expect(split.project).toEqual(lock);
        expect(split.override).toEqual(emptyLockfile());
    });

    /**
     * A recipe only an override subscribes to, and what it depends on, go whole to the override
     * lockfile; the project subscription stays in the project lockfile.
     */
    it("should pin what only an override subscribes to in the override lockfile", () => {
        const lock = { ...lockOf({ "workflow/a": entry(["project"]), "tools/b": entry(["project"]), "support/c": entry(["tools/b"], "acme", { kind: "depends" }) }), migratedVersion: "1.6.0" };
        const split = splitLockfile(lock, sides({ projectSubscriptions: ["workflow/a"], overrideSubscriptions: ["tools/b"] }), NOTHING_BEFORE);

        expect(Object.keys(split.project.recipes)).toEqual(["workflow/a"]);
        expect(split.project.migratedVersion).toBe("1.6.0");
        expect(Object.keys(split.override.recipes)).toEqual(["support/c", "tools/b"]);
        expect(split.override.repos).toEqual({ acme: REPO });
        expect(split.override.migratedVersion).toBeUndefined();
    });

    /**
     * A recipe both sides hold stays in the project lockfile with only the project's holders; the
     * override lockfile lists the override's holder for it, with that holder's own pin.
     */
    it("should keep an override's holder of a shared recipe out of the project lockfile", () => {
        const shared = entry(["tools/b", "workflow/a"], "acme", { kind: "depends", pins: { "tools/b": { version: "0.9.0", hash: HASH } } });
        const lock = lockOf({ "workflow/a": entry(["project"]), "tools/b": entry(["project"]), "support/c": shared });
        const split = splitLockfile(lock, sides({ projectSubscriptions: ["workflow/a"], overrideSubscriptions: ["tools/b"] }), NOTHING_BEFORE);

        expect(split.project.recipes["support/c"]).toEqual(entry(["workflow/a"], "acme", { kind: "depends" }));
        expect(split.override.recipes["support/c"]).toEqual({ ...shared, requestedBy: ["tools/b"] });
        expect(mergeLockfiles(split.project, split.override)).toEqual(lock);
    });

    /** A recipe from a repository only an override adds is the override's, whoever subscribes to it. */
    it("should pin what comes from an override's repository in the override lockfile", () => {
        const lock = lockOf({ "workflow/a": entry(["project"]), "ada/notes": entry(["project"], "private") }, { acme: REPO, private: PRIVATE_REPO });
        const split = splitLockfile(lock, sides({ projectSubscriptions: ["workflow/a", "ada/notes"], overrideRepos: ["private"] }), NOTHING_BEFORE);

        expect(split.project).toEqual(lockOf({ "workflow/a": entry(["project"]) }));
        expect(split.override).toEqual(lockOf({ "ada/notes": entry(["project"], "private") }, { private: PRIVATE_REPO }));
    });

    /** What the config no longer accounts for stays in the file that held it. */
    it("should leave an entry nothing accounts for where it was", () => {
        const lock = lockOf({ "workflow/a": entry(["project"]), "tools/b": entry(["project"]) });
        const previous = { project: lockOf({ "workflow/a": entry(["project"]) }), override: lockOf({ "tools/b": entry(["project"]) }) };
        const split = splitLockfile(lock, sides({ projectSubscriptions: ["workflow/a"] }), previous);

        expect(Object.keys(split.project.recipes)).toEqual(["workflow/a"]);
        expect(Object.keys(split.override.recipes)).toEqual(["tools/b"]);
    });
});

describe("mergeLockfiles()", () => {
    /**
     * The merged view holds both files' pins, the project's `migratedVersion`, and never the
     * override lockfile's `project` root.
     */
    it("should give one lockfile holding both files' pins", () => {
        const project = { ...lockOf({ "workflow/a": entry(["project"]) }), migratedVersion: "1.6.0" };
        const override = { ...lockOf({ "ada/notes": entry(["project"], "private") }, { private: PRIVATE_REPO }), project: "/work/widget", migratedVersion: "0.1.0" };

        expect(mergeLockfiles(project, override)).toEqual({
            formatVersion: 1,
            repos: { acme: REPO, private: PRIVATE_REPO },
            recipes: { "ada/notes": entry(["project"], "private"), "workflow/a": entry(["project"]) },
            migratedVersion: "1.6.0",
        });
        expect(mergeLockfiles(project, emptyLockfile())).toBe(project);
    });
});
