import fs from "node:fs";
import path from "node:path";
import type { Context, JsonObject } from "@sous-io/sous-plugin-api";
import type { ContentHash, IndexFile, Lockfile, LockedRecipe } from "@sous-io/sous-plugin-formats/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { builtConfig, context, memoryLock } from "../../../test/part-a/helpers.js";
import { cleanTemp, indexFile, tempDir } from "../../../test/part-b/helpers.js";
import { PANTRY_REPO_IDENTITY, PANTRY_REPO_URL, RETIRED_OFFICIAL_REPO_IDENTITY, RETIRED_OFFICIAL_REPO_URL } from "../constants.js";
import { moveOffRetiredRepositories } from "./migration.js";

const OLD_HASH = `sha256-${"a".repeat(64)}` as ContentHash;
const NEW_HASH = `sha256-${"b".repeat(64)}` as ContentHash;

/** The main config file: comments, an exact pin, a range that still matches, and two varMappings. */
const MAIN_CONFIG = `{
    // The recipes this project uses.
    "subscriptions": {
        "workflow/task-files": { "range": "1.2.0" }, // pinned on purpose
        "workflow/reviews": { "range": "^1.0.0" }
    },
    "varMappings": {
        "skillsRoot": "sous-recipes:core/sous-skills/skillsRoot",
        "apiUrl": "sous-recipes:workflow/task-files/apiUrl"
    }
}
`;

/** A conf.d layer switching off both the sous repository and the retired one. */
const LAYER = `{
    // Switched off by hand.
    "repos": {
        "sous": { "enabled": false },
        "sous-recipes": { "enabled": false }
    }
}
`;

let root: string;
let mainFile: string;
let layerFile: string;

beforeEach(() => {
    root = tempDir("sous-move-");
    mainFile = path.join(root, ".sous", "sous.config.jsonc");
    layerFile = path.join(root, ".sous", "conf.d", "500-repos.jsonc");
    fs.mkdirSync(path.dirname(layerFile), { recursive: true });
});

afterEach(() => cleanTemp());

/** One pinned entry. */
function pin(repo: string, version: string): LockedRecipe {
    return { repo, version, hash: OLD_HASH, requestedBy: ["project"], kind: "subscribes" };
}

/** A lockfile pinning core and two recipes from sous-recipes. */
function unmigrated(): Lockfile {
    return {
        formatVersion: 1,
        repos: { "sous-recipes": { url: RETIRED_OFFICIAL_REPO_URL, identity: RETIRED_OFFICIAL_REPO_IDENTITY } },
        recipes: {
            "core/sous-skills": pin("sous-recipes", "1.1.13"),
            "workflow/task-files": pin("sous-recipes", "1.2.0"),
            "workflow/reviews": pin("sous-recipes", "1.0.0"),
        },
    };
}

/** What the-pantry publishes: each recipe at the patch after sous-recipes' latest. */
function pantryIndex(): IndexFile {
    return indexFile("the-pantry", {
        "workflow/task-files": { versions: { "1.2.1": { hash: NEW_HASH } } },
        "workflow/reviews": { versions: { "1.0.1": { hash: NEW_HASH } } },
    });
}

/** What {@link setup} is given. */
interface Setup {
    /** The main config file's text; `undefined` writes none. */
    main?: string;
    /** The conf.d layer's text; `undefined` writes none. */
    layer?: string;
    /** The lockfile; `undefined` means the project has none. */
    lockfile?: Lockfile;
    /** The built config's data, for `repos.the-pantry`. */
    data?: JsonObject;
    /** What reading the-pantry upstream does. */
    fetchUpstream?: (target: { name: string; url: string; identity: string }) => Promise<IndexFile>;
}

/** A context over a temporary project, with stand-ins for the services the migration reads. */
function setup(options: Setup = {}) {
    if (options.main !== undefined) {
        fs.writeFileSync(mainFile, options.main, "utf8");
    }

    if (options.layer !== undefined) {
        fs.writeFileSync(layerFile, options.layer, "utf8");
    }

    const lock = memoryLock(options.lockfile ?? { formatVersion: 1, repos: {}, recipes: {} });

    lock.exists = () => options.lockfile !== undefined;

    const fetchUpstream = vi.fn(options.fetchUpstream ?? (async () => pantryIndex()));
    const services = {
        "recipes.lock": lock,
        "recipes.index-cache": { fetchUpstream },
        "config-files.loader": { findMain: () => (fs.existsSync(mainFile) ? mainFile : undefined) },
        "confd.files": { list: () => (fs.existsSync(layerFile) ? [{ path: layerFile }] : []) },
        "refs.locations": { identity: (url: string) => (url === PANTRY_REPO_URL ? PANTRY_REPO_IDENTITY : `local${url}`) },
    };
    const ctx: Context = {
        ...context(builtConfig(options.data ?? { repos: { "the-pantry": { url: PANTRY_REPO_URL, addedBy: "sous" } } }, { services })),
        project: { root, sousDir: path.join(root, ".sous"), configPath: undefined, confDir: path.join(root, ".sous", "conf.d") },
    };

    return { ctx, lock, fetchUpstream };
}

/** A file's parsed JSONC, comments stripped. */
function read(file: string): JsonObject {
    return JSON.parse(
        fs
            .readFileSync(file, "utf8")
            .replace(/\/\/.*$/gm, "")
            .replace(/,(\s*[}\]])/g, "$1"),
    ) as JsonObject;
}

describe("moveOffRetiredRepositories()", () => {
    /**
     * A project pinned from sous-recipes moves: its pins go to the-pantry at the new version with
     * the new hash, core's pin is dropped, an exact pin is raised to the new version, a range that
     * still matches is left alone, and varMappings name the new homes. Comments stay.
     *
     * "workflow/task-files": { "range": "1.2.0" }   // -> "1.2.1"
     * "workflow/reviews": { "range": "^1.0.0" }     // -> unchanged
     * "sous-recipes:core/sous-skills/skillsRoot"    // -> "sous:core/sous-skills/skillsRoot"
     */
    it("should move the lockfile, raise an exact pin, keep a matching range and rewrite varMappings", async () => {
        const { ctx, lock, fetchUpstream } = setup({ main: MAIN_CONFIG, lockfile: unmigrated() });
        const outcome = await moveOffRetiredRepositories(ctx);

        expect(fetchUpstream).toHaveBeenCalledTimes(1);
        expect(fetchUpstream).toHaveBeenCalledWith({ name: "the-pantry", url: PANTRY_REPO_URL, identity: PANTRY_REPO_IDENTITY });
        expect(lock.current.recipes).toEqual({
            "workflow/task-files": { ...pin("the-pantry", "1.2.1"), hash: NEW_HASH },
            "workflow/reviews": { ...pin("the-pantry", "1.0.1"), hash: NEW_HASH },
        });
        expect(lock.current.repos).toEqual({ "the-pantry": { url: PANTRY_REPO_URL, identity: PANTRY_REPO_IDENTITY } });

        const text = fs.readFileSync(mainFile, "utf8");

        expect(text).toContain("// The recipes this project uses.");
        expect(text).toContain("// pinned on purpose");
        expect(read(mainFile)).toEqual({
            subscriptions: { "workflow/task-files": { range: "1.2.1" }, "workflow/reviews": { range: "^1.0.0" } },
            varMappings: { skillsRoot: "sous:core/sous-skills/skillsRoot", apiUrl: "the-pantry:workflow/task-files/apiUrl" },
        });
        expect(outcome.summary).toBe("Moved this project off 'sous-recipes': its recipes now come from 'the-pantry', and the core recipe from 'sous'.");
        expect(outcome.details).toContain("workflow/task-files: sous-recipes 1.2.0 becomes the-pantry 1.2.1.");
        expect(outcome.details).toContain("sous.config.jsonc: subscriptions.workflow/task-files.range 1.2.0 became 1.2.1, the version the-pantry publishes.");
    });

    /**
     * `repos.sous.enabled: false` is removed (the entry with it, once empty), and `the-pantry`
     * is switched off beside a switched-off `sous-recipes`. With nothing pinned from sous-recipes,
     * the-pantry is not read.
     *
     * { "repos": { "sous": { "enabled": false }, "sous-recipes": { "enabled": false } } }
     * // -> { "repos": { "sous-recipes": { "enabled": false }, "the-pantry": { "enabled": false } } }
     */
    it("should remove repos.sous.enabled: false and switch the-pantry off beside a switched-off sous-recipes", async () => {
        const { ctx, fetchUpstream } = setup({ layer: LAYER });
        const outcome = await moveOffRetiredRepositories(ctx);

        expect(fetchUpstream).not.toHaveBeenCalled();
        expect(read(layerFile)).toEqual({ repos: { "sous-recipes": { enabled: false }, "the-pantry": { enabled: false } } });
        expect(fs.readFileSync(layerFile, "utf8")).toContain("// Switched off by hand.");
        expect(outcome.details).toEqual([
            "500-repos.jsonc: removed repos.sous.enabled: false; the sous repository cannot be switched off (to drop the core recipe, set subscriptions.core.enabled to false).",
            "500-repos.jsonc: added repos.the-pantry.enabled: false beside repos.sous-recipes.enabled: false, so the official recipe repository stays switched off.",
        ]);
    });

    /**
     * A project with nothing from sous-recipes, in its lockfile or its config, reads nothing and
     * changes nothing.
     *
     * moveOffRetiredRepositories(ctx); // -> { summary: "Nothing in this project names 'sous-recipes'." }
     */
    it("should read nothing and change nothing when nothing names sous-recipes", async () => {
        const main = `{\n    "repos": { "acme": { "url": "https://github.com/acme/recipes" } },\n    "subscriptions": { "tools": {} }\n}\n`;
        const lockfile: Lockfile = { formatVersion: 1, repos: { acme: { url: "https://github.com/acme/recipes", identity: "github.com/acme/recipes" } }, recipes: { "tools/helper": pin("acme", "0.1.0") } };
        const { ctx, lock, fetchUpstream } = setup({ main, lockfile });
        const outcome = await moveOffRetiredRepositories(ctx);

        expect(outcome).toEqual({ summary: "Nothing in this project names 'sous-recipes'." });
        expect(fetchUpstream).not.toHaveBeenCalled();
        expect(lock.current).toBe(lockfile);
        expect(fs.readFileSync(mainFile, "utf8")).toBe(main);
    });

    /**
     * Offline, the migration fails with a message naming the-pantry, its URL, the reason and what
     * to do, and writes nothing.
     *
     * // -> "Sous could not read the recipe repository 'the-pantry' (https://github.com/sous-io/the-pantry), ... Run 'sous migrate' again once it can be reached."
     */
    it("should fail with a clear message, writing nothing, when the-pantry cannot be read", async () => {
        const lockfile = unmigrated();
        const { ctx, lock } = setup({
            main: MAIN_CONFIG,
            lockfile,
            fetchUpstream: async () => {
                throw new Error("git: Could not resolve host: github.com");
            },
        });

        await expect(moveOffRetiredRepositories(ctx)).rejects.toThrow(
            "Sous could not read the recipe repository 'the-pantry' (https://github.com/sous-io/the-pantry), which replaces 'sous-recipes', and moving this project's pins needs it once. git: Could not resolve host: github.com. Run 'sous migrate' again once it can be reached.",
        );
        expect(lock.current).toBe(lockfile);
        expect(fs.readFileSync(mainFile, "utf8")).toBe(MAIN_CONFIG);
    });

    /**
     * The-pantry is read from the URL the config gives it, so a project pointing it at a local
     * copy is read there, and the lockfile records that home.
     *
     * repos: { "the-pantry": { url: "/srv/the-pantry" } } // -> fetchUpstream({ url: "/srv/the-pantry", identity: "local/srv/the-pantry" })
     */
    it("should read the-pantry from the URL the config gives it", async () => {
        const { ctx, lock, fetchUpstream } = setup({ lockfile: unmigrated(), data: { repos: { "the-pantry": { url: "/srv/the-pantry", addedBy: "sous" } } } });

        await moveOffRetiredRepositories(ctx);

        expect(fetchUpstream).toHaveBeenCalledWith({ name: "the-pantry", url: "/srv/the-pantry", identity: "local/srv/the-pantry" });
        expect(lock.current.repos["the-pantry"]).toEqual({ url: "/srv/the-pantry", identity: "local/srv/the-pantry" });
    });

    /**
     * Running the migration a second time finds nothing to change: no read, no write.
     *
     * await moveOffRetiredRepositories(ctx); await moveOffRetiredRepositories(ctx);
     * // -> second: { summary: "Nothing in this project needed moving off 'sous-recipes'." }
     */
    it("should change nothing when run a second time", async () => {
        const { ctx, lock, fetchUpstream } = setup({ main: MAIN_CONFIG, layer: LAYER, lockfile: unmigrated() });

        await moveOffRetiredRepositories(ctx);

        const lockfile = lock.current;
        const main = fs.readFileSync(mainFile, "utf8");
        const layer = fs.readFileSync(layerFile, "utf8");
        const write = vi.spyOn(lock, "write");
        const again = await moveOffRetiredRepositories(ctx);

        expect(again).toEqual({ summary: "Nothing in this project needed moving off 'sous-recipes'." });
        expect(fetchUpstream).toHaveBeenCalledTimes(1);
        expect(write).not.toHaveBeenCalled();
        expect(lock.current).toBe(lockfile);
        expect(fs.readFileSync(mainFile, "utf8")).toBe(main);
        expect(fs.readFileSync(layerFile, "utf8")).toBe(layer);
    });
});
