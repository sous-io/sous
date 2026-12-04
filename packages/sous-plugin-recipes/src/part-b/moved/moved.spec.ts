import type { ContentHash, Lockfile, LockedRecipe } from "@sous-io/sous-plugin-formats/types";
import { describe, expect, it } from "vitest";
import { indexFile } from "../../../test/part-b/helpers.js";
import type { RepoEntry } from "../../types.js";
import { PANTRY_REPO_IDENTITY, PANTRY_REPO_URL, RETIRED_OFFICIAL_REPO_IDENTITY, RETIRED_OFFICIAL_REPO_URL } from "../constants.js";
import { MOVED_REPOSITORIES, movedLockRepos, movedMappingTarget, moveLockfile, newestPublished, notInForceAfterMove, raisedRange, trustedWithMoved } from "./moved.js";

const OLD_HASH = `sha256-${"a".repeat(64)}` as ContentHash;
const NEW_HASH = `sha256-${"b".repeat(64)}` as ContentHash;
const OTHER_HASH = `sha256-${"c".repeat(64)}` as ContentHash;

/** One pinned entry. */
function pin(repo: string, version: string, extra: Partial<LockedRecipe> = {}): LockedRecipe {
    return { repo, version, hash: OLD_HASH, requestedBy: ["project"], kind: "subscribes", ...extra };
}

/** A lockfile the migration has not rewritten: core and one other recipe pinned from sous-recipes, one from acme. */
function unmigrated(): Lockfile {
    return {
        formatVersion: 1,
        repos: {
            "sous-recipes": { url: RETIRED_OFFICIAL_REPO_URL, identity: RETIRED_OFFICIAL_REPO_IDENTITY },
            acme: { url: "https://github.com/acme/recipes", identity: "github.com/acme/recipes" },
        },
        recipes: {
            "core/sous-skills": pin("sous-recipes", "1.1.13"),
            "workflow/task-files": pin("sous-recipes", "1.2.0", { pins: { "workflow/other": { version: "1.0.0", hash: OTHER_HASH } }, requestedBy: ["project", "workflow/other"] }),
            "tools/helper": pin("acme", "0.1.0"),
        },
    };
}

/** The index the-pantry publishes: workflow/task-files at the patch after sous-recipes' latest. */
function pantryIndex() {
    return indexFile("the-pantry", { "workflow/task-files": { versions: { "1.2.1": { hash: NEW_HASH } } } });
}

describe("movedLockRepos()", () => {
    /**
     * A lockfile repository is matched to the table by its recorded identity.
     *
     * movedLockRepos({ repos: { "sous-recipes": { identity: "github.com/sous-io/sous-recipes" } } }); // -> Map { "sous-recipes" => ... }
     */
    it("should find a moved repository by its recorded identity", () => {
        const found = movedLockRepos(unmigrated());

        expect([...found.keys()]).toEqual(["sous-recipes"]);
        expect(found.get("sous-recipes")).toBe(MOVED_REPOSITORIES[0]);
    });

    /**
     * An older entry with no identity is matched by URL, ignoring case, a trailing `.git` and a
     * trailing slash, under whatever name the lockfile gave it.
     *
     * movedLockRepos({ repos: { official: { url: "https://GitHub.com/sous-io/sous-recipes.git/" } } }); // -> Map { "official" => ... }
     */
    it("should find a moved repository by its URL when no identity is recorded", () => {
        const lockfile: Lockfile = { formatVersion: 1, repos: { official: { url: "https://GitHub.com/sous-io/sous-recipes.git/" } }, recipes: {} };

        expect([...movedLockRepos(lockfile).keys()]).toEqual(["official"]);
    });

    /**
     * A lockfile naming no moved repository gives an empty map.
     *
     * movedLockRepos({ repos: { acme: {...} } }); // -> Map {}
     */
    it("should find nothing in a lockfile that names no moved repository", () => {
        const lockfile: Lockfile = { formatVersion: 1, repos: { acme: { url: "https://github.com/acme/recipes" } }, recipes: {} };

        expect(movedLockRepos(lockfile).size).toBe(0);
    });
});

describe("trustedWithMoved()", () => {
    /**
     * A moved repository the lockfile still pins from, and the config does not name, is trusted
     * as it was while built in.
     *
     * trustedWithMoved({ "the-pantry": {...} }, unmigrated);
     * // -> { "the-pantry": {...}, "sous-recipes": { url: "https://github.com/sous-io/sous-recipes", addedBy: "sous" } }
     */
    it("should trust a moved repository the lockfile still pins from", () => {
        const repos = { "the-pantry": { url: PANTRY_REPO_URL, addedBy: "sous" } };

        expect(trustedWithMoved(repos, unmigrated())).toEqual({ ...repos, "sous-recipes": { url: RETIRED_OFFICIAL_REPO_URL, addedBy: "sous" } });
    });

    /**
     * A config entry for the old name wins, so a project that switched it off keeps it off.
     *
     * trustedWithMoved({ "sous-recipes": { enabled: false } }, unmigrated); // -> { "sous-recipes": { enabled: false } }
     */
    it("should let a config entry for the old name win", () => {
        // `RepoEntry` still types `url` as required, though the config key accepts an entry that only switches a repository off.
        const repos = { "sous-recipes": { enabled: false } } as unknown as Record<string, RepoEntry>;

        expect(trustedWithMoved(repos, unmigrated())).toEqual(repos);
    });

    /**
     * A moved repository recorded in the lockfile with no entry pinned from it adds nothing.
     *
     * trustedWithMoved({}, { repos: { "sous-recipes": {...} }, recipes: {} }); // -> {}
     */
    it("should add nothing when no entry is pinned from the moved repository", () => {
        const lockfile: Lockfile = { ...unmigrated(), recipes: { "tools/helper": pin("acme", "0.1.0") } };

        expect(trustedWithMoved({}, lockfile)).toEqual({});
    });
});

describe("notInForceAfterMove()", () => {
    /**
     * The core recipe pinned from sous-recipes moved somewhere other than the-pantry, so its old
     * pin is kept out of force; every other entry stays.
     *
     * notInForceAfterMove(unmigrated); // -> Set { "core/sous-skills" }
     */
    it("should name only the core recipe pinned from the old repository", () => {
        expect([...notInForceAfterMove(unmigrated())]).toEqual(["core/sous-skills"]);
    });

    /**
     * A core pin from any other repository is left in force.
     *
     * notInForceAfterMove({ recipes: { "core/sous-skills": { repo: "sous" } } }); // -> Set {}
     */
    it("should leave a core pin from the sous repository in force", () => {
        const lockfile: Lockfile = { formatVersion: 1, repos: { sous: { url: "https://github.com/sous-io/sous", identity: "github.com/sous-io/sous" } }, recipes: { "core/sous-skills": pin("sous", "1.2.0") } };

        expect(notInForceAfterMove(lockfile).size).toBe(0);
    });
});

describe("newestPublished()", () => {
    /**
     * The newest stable version wins over a newer prerelease, with its hash.
     *
     * newestPublished(index with 1.2.1 and 1.3.0-beta.1, "a/b"); // -> { version: "1.2.1", hash }
     */
    it("should pick the newest stable version, leaving prereleases out", () => {
        const index = indexFile("x", { "a/b": { versions: { "1.0.0": { hash: OLD_HASH }, "1.2.1": { hash: NEW_HASH }, "1.3.0-beta.1": { hash: OTHER_HASH, prerelease: true } } } });

        expect(newestPublished(index, "a/b")).toEqual({ version: "1.2.1", hash: NEW_HASH });
    });

    /**
     * When only prereleases are published, the newest prerelease is picked.
     *
     * newestPublished(index with 2.0.0-beta.1 and 2.0.0-beta.2, "a/b"); // -> { version: "2.0.0-beta.2", hash }
     */
    it("should pick the newest prerelease when nothing else is published", () => {
        const index = indexFile("x", { "a/b": { versions: { "2.0.0-beta.1": { hash: OLD_HASH, prerelease: true }, "2.0.0-beta.2": { hash: NEW_HASH, prerelease: true } } } });

        expect(newestPublished(index, "a/b")).toEqual({ version: "2.0.0-beta.2", hash: NEW_HASH });
    });

    /**
     * A recipe the index does not publish gives `undefined`.
     *
     * newestPublished(index, "missing/recipe"); // -> undefined
     */
    it("should give undefined for a recipe the index does not publish", () => {
        expect(newestPublished(pantryIndex(), "missing/recipe")).toBeUndefined();
    });
});

describe("moveLockfile()", () => {
    /**
     * Each entry pinned from sous-recipes is pinned from the-pantry at its newest version, with
     * its hash, and its per-holder `pins` dropped; core is dropped; the-pantry is recorded and the
     * old repository's record removed; an entry from another repository is untouched.
     *
     * moveLockfile(unmigrated, { "the-pantry": index publishing workflow/task-files 1.2.1 });
     * // -> workflow/task-files: { repo: "the-pantry", version: "1.2.1", hash: NEW_HASH }, no core/sous-skills
     */
    it("should move pantry entries with their new hash and drop core", () => {
        const before = unmigrated();
        const result = moveLockfile(before, { "the-pantry": pantryIndex() });

        expect(result.lockfile.recipes).toEqual({
            "workflow/task-files": { repo: "the-pantry", version: "1.2.1", hash: NEW_HASH, requestedBy: ["project", "workflow/other"], kind: "subscribes" },
            "tools/helper": before.recipes["tools/helper"],
        });
        expect(result.lockfile.repos).toEqual({
            acme: before.repos.acme,
            "the-pantry": { url: PANTRY_REPO_URL, identity: PANTRY_REPO_IDENTITY },
        });
        expect(result.versions).toEqual({ "workflow/task-files": "1.2.1" });
        expect(result.moved).toEqual([
            "core/sous-skills: no longer pinned from sous-recipes; the next build pins it from sous, at the running version of sous.",
            "workflow/task-files: sous-recipes 1.2.0 becomes the-pantry 1.2.1.",
        ]);
        expect(result.leftAlone).toEqual([]);
        // The input is not changed.
        expect(before.recipes["core/sous-skills"]).toBeDefined();
    });

    /**
     * An entry whose key the-pantry does not publish stays where it was and is reported; the old
     * repository's record stays because that entry still names it.
     *
     * moveLockfile(lockfile with misc/gone from sous-recipes, { "the-pantry": index without it });
     * // -> leftAlone: ["misc/gone: left on sous-recipes, because the-pantry does not publish it."]
     */
    it("should leave an entry the-pantry does not publish alone, and report it", () => {
        const lockfile: Lockfile = { ...unmigrated(), recipes: { "misc/gone": pin("sous-recipes", "0.3.0") } };
        const result = moveLockfile(lockfile, { "the-pantry": pantryIndex() });

        expect(result.lockfile.recipes["misc/gone"]).toEqual(lockfile.recipes["misc/gone"]);
        expect(result.lockfile.repos["sous-recipes"]).toEqual(lockfile.repos["sous-recipes"]);
        expect(result.leftAlone).toEqual(["misc/gone: left on sous-recipes, because the-pantry does not publish it."]);
        expect(result.moved).toEqual([]);
    });

    /**
     * With no index for the-pantry (it could not be read), every entry bound for it is left alone
     * and reported; core is still dropped, since it needs no index.
     *
     * moveLockfile(unmigrated, {}); // -> leftAlone: ["workflow/task-files: left on sous-recipes, because the-pantry could not be read."]
     */
    it("should leave every entry bound for an unreadable index alone", () => {
        const result = moveLockfile(unmigrated(), {});

        expect(result.lockfile.recipes["workflow/task-files"]).toEqual(unmigrated().recipes["workflow/task-files"]);
        expect(result.lockfile.recipes["core/sous-skills"]).toBeUndefined();
        expect(result.leftAlone).toEqual(["workflow/task-files: left on sous-recipes, because the-pantry could not be read."]);
        expect(result.lockfile.repos["sous-recipes"]).toBeDefined();
    });

    /**
     * `homes` overrides where the destination is recorded as read from (a project that points
     * the-pantry at a mirror or a local copy).
     *
     * moveLockfile(unmigrated, indexes, { "the-pantry": { url: "/srv/the-pantry", identity: "local/srv/the-pantry" } });
     * // -> repos["the-pantry"]: { url: "/srv/the-pantry", identity: "local/srv/the-pantry" }
     */
    it("should record the destination where homes says it was read from", () => {
        const home = { url: "/srv/the-pantry", identity: "local/srv/the-pantry" };
        const result = moveLockfile(unmigrated(), { "the-pantry": pantryIndex() }, { "the-pantry": home });

        expect(result.lockfile.repos["the-pantry"]).toEqual(home);
    });

    /**
     * A lockfile with nothing from a moved repository comes back with the same entries and
     * nothing reported.
     *
     * moveLockfile({ recipes: { "tools/helper": acme pin } }, {}); // -> unchanged, moved: [], leftAlone: []
     */
    it("should change nothing in a lockfile with nothing from a moved repository", () => {
        const lockfile: Lockfile = { formatVersion: 1, repos: { acme: unmigrated().repos.acme }, recipes: { "tools/helper": pin("acme", "0.1.0") } };
        const result = moveLockfile(lockfile, {});

        expect(result.lockfile).toEqual(lockfile);
        expect(result.moved).toEqual([]);
        expect(result.leftAlone).toEqual([]);
    });
});

describe("raisedRange()", () => {
    /**
     * An exact pin that does not allow the new version becomes the new version; a range that
     * still allows it, an empty range, `*` and no range are left alone (`undefined`).
     *
     * raisedRange("1.2.0", "1.2.1");  // -> "1.2.1"
     * raisedRange("^1.2.0", "1.2.1"); // -> undefined
     */
    it("should raise only a range that allows no new version", () => {
        expect(raisedRange("1.2.0", "1.2.1")).toBe("1.2.1");
        expect(raisedRange("~1.1.0", "1.2.1")).toBe("1.2.1");
        expect(raisedRange("^1.2.0", "1.2.1")).toBeUndefined();
        expect(raisedRange(undefined, "1.2.1")).toBeUndefined();
        expect(raisedRange("", "1.2.1")).toBeUndefined();
        expect(raisedRange("*", "1.2.1")).toBeUndefined();
    });

    /**
     * A prerelease version satisfies a range only when the subscription allows prereleases.
     *
     * raisedRange(">=2.0.0-0", "2.0.1-beta.1", true); // -> undefined
     */
    it("should honor the prerelease switch", () => {
        expect(raisedRange("^2.0.0", "2.0.1-beta.1")).toBe("2.0.1-beta.1");
        expect(raisedRange("^2.0.0", "2.0.1-beta.1", true)).toBeUndefined();
    });
});

describe("movedMappingTarget()", () => {
    /**
     * A `varMappings` target naming sous-recipes names the-pantry, or sous for the core recipe;
     * any other target gives `undefined`.
     *
     * movedMappingTarget("sous-recipes:misc/stuff/apiUrl");          // -> "the-pantry:misc/stuff/apiUrl"
     * movedMappingTarget("sous-recipes:core/sous-skills/skillsRoot"); // -> "sous:core/sous-skills/skillsRoot"
     */
    it("should rewrite targets naming the old repository", () => {
        expect(movedMappingTarget("sous-recipes:misc/stuff/apiUrl")).toBe("the-pantry:misc/stuff/apiUrl");
        expect(movedMappingTarget("sous-recipes:core/sous-skills/skillsRoot")).toBe("sous:core/sous-skills/skillsRoot");
        expect(movedMappingTarget("sous-recipes:misc")).toBe("the-pantry:misc");
    });

    /**
     * A target naming another repository, or none, is left alone.
     *
     * movedMappingTarget("acme:misc/stuff/apiUrl"); // -> undefined
     */
    it("should leave other targets alone", () => {
        expect(movedMappingTarget("acme:misc/stuff/apiUrl")).toBeUndefined();
        expect(movedMappingTarget("misc/stuff/apiUrl")).toBeUndefined();
        expect(movedMappingTarget("the-pantry:misc/stuff/apiUrl")).toBeUndefined();
    });
});
