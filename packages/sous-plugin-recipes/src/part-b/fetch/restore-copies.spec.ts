/**
 * Restoring a pinned recipe whose index entry records `copies`: the copied files come into their
 * own store entry (`<version>+copies`), checked against the index's copies hash, with a real store
 * and index cache, and a host that serves a repository from a temporary directory.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ConfigError, nullReporter } from "@sous-io/sous-plugin-api";
import { copySourceMatches, hashDirectory, hashesEqual, hashFiles, indexFileFormat, stableJsonStringify, storeEntryFormat } from "@sous-io/sous-plugin-formats";
import type { CopySource, IndexCopies, IndexFile } from "@sous-io/sous-plugin-formats/types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RepositoryHostContext, RepositoryHostEntity, StoreKey } from "../../types.js";
import { copiesStoreKey, RecipeStore } from "../../part-a/store.js";
import { IndexCacheCore } from "../index-cache/index-cache.js";
import { ensureInStore, findCopiesInStore, findInStore, storeKeyOf, type RestoreDeps, type RestoreTarget } from "./restore.js";
import { readFormats } from "../../../test/part-b/helpers.js";

const URL = "https://github.com/acme/recipes";
const IDENTITY = "github.com/acme/recipes";
const KEY = "acme/widget";
const VERSION = "1.2.0";
const TAG = `${KEY}@${VERSION}`;
const RECIPE_PATH = "recipes/acme/widget";
const SOURCES: CopySource[] = [{ include: ["docs/**"], exclude: ["docs/adrs/**"] }];
const context = { reporter: nullReporter } as unknown as RepositoryHostContext;
const MANIFEST_WITHOUT_COPIES = "formatVersion: 1\nnamespace: acme\nname: widget\nversion: 1.2.0\ncontents: []\n";
const MANIFEST_WITH_COPIES = `${MANIFEST_WITHOUT_COPIES}copies:\n  - include: [docs/**]\n    exclude: [docs/adrs/**]\n    destination: references\n`;

let dir: string;
/** The repository the host serves, as its tag holds it. */
let repo: string;
let recipeHash: string;
let copies: IndexCopies;
let store: RecipeStore;
let cache: IndexCacheCore;
/** What the host is asked to do, in order. */
let calls: string[];
/** When true, every read and download fails as with no network. */
let offline: boolean;
/** How many times the host was asked to read a file of the repository (its index among them). */
let reads: number;

/** Writes a file under a folder, making its parents. */
function write(root: string, relative: string, text: string): void {
    const file = path.join(root, ...relative.split("/"));

    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
}

/** Every file under a folder, posix and relative, sorted; the store's marker left out. */
function filesUnder(root: string): string[] {
    return fs
        .readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name !== ".sous.entry.json")
        .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
        .sort();
}

/** The index the repository publishes: the pinned version, with `copies` unless told otherwise. */
function index(options: { copies?: IndexCopies | null; version?: string } = {}): IndexFile {
    const recorded = options.copies === undefined ? copies : options.copies;
    const version = options.version ?? VERSION;

    return {
        formatVersion: 1,
        name: "acme",
        generatedAt: "2026-12-01T00:00:00.000Z",
        generator: "1.8.0",
        namespaces: { acme: {} },
        recipes: {
            [KEY]: {
                path: RECIPE_PATH,
                versions: { [version]: { hash: recipeHash as never, tag: `${KEY}@${version}`, prerelease: false, ...(recorded === null ? {} : { copies: recorded }) } },
            },
        },
    };
}

/** The error a host's download gives with no network: a ConfigError with one attempt per URL. */
function downloadError(what: string): Error {
    return Object.assign(new ConfigError(`Could not fetch ${what} at the tag '${TAG}'.`), { attempts: [{ url: URL, host: "github.com", problem: "network", reason: "Could not resolve host: github.com" }] });
}

/** A host serving `published` over HTTP and the repository folder as git would, recording each download. */
function host(published: () => IndexFile, options: { copies?: boolean } = {}): RepositoryHostEntity {
    const entity = {
        id: "fake",
        features: ["fetch"],
        matches: (url: string) => url.startsWith("https://github.com/"),
        canonicalize: () => ({ host: "github.com", owner: "acme", name: "recipes", httpsUrl: URL, sshUrl: "git@github.com:acme/recipes.git" }),
        readLocation: () => [],
        formatLocator: () => "",
        readStrategies: [
            {
                id: "http",
                label: "HTTP",
                read: async (request: { path: string }) => {
                    reads += 1;

                    return offline
                        ? { ok: false, reason: "Could not resolve host: github.com" }
                        : request.path === "sous.index.json"
                          ? { ok: true, text: JSON.stringify(published()), ref: "HEAD" }
                          : { ok: false, reason: `404: ${request.path}`, status: 404 };
                },
            },
        ],
        fetchRecipeTree: async (_repository: unknown, recipePath: string, tag: string, destination: string) => {
            calls.push(`recipe ${recipePath} at ${tag}`);

            if (offline) {
                throw downloadError(`'${recipePath}'`);
            }

            fs.cpSync(path.join(repo, recipePath), destination, { recursive: true });
        },
        ...(options.copies === false
            ? {}
            : {
                  fetchCopiedFiles: async (_repository: unknown, tag: string, sources: readonly CopySource[], destination: string) => {
                      calls.push(`copies at ${tag}`);

                      if (offline) {
                          throw downloadError("the files the recipe copies from its repository");
                      }

                      for (const file of filesUnder(repo).filter((one) => sources.some((source) => copySourceMatches(source, one)))) {
                          write(destination, file, fs.readFileSync(path.join(repo, file), "utf8"));
                      }
                  },
              }),
    };

    return entity as unknown as RepositoryHostEntity;
}

/** The pinned recipe to restore. */
const target: RestoreTarget = {
    key: KEY,
    entry: { repo: "acme", version: VERSION, hash: "" as never, requestedBy: ["project"], kind: "subscribes" },
    repo: "acme",
    url: URL,
    identity: IDENTITY,
};

/** The target with the recipe hash the index records. */
function pinned(): RestoreTarget {
    return { ...target, entry: { ...target.entry, hash: recipeHash as never } };
}

/** What restoring needs, over the host given. */
function deps(withHost: RepositoryHostEntity): RestoreDeps {
    return { store, cache, hosts: [withHost], context };
}

const recipeKey: StoreKey = storeKeyOf(KEY, IDENTITY, VERSION);
const copiesKey: StoreKey = copiesStoreKey(recipeKey);

beforeEach(async () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sous-restore-copies-")));
    repo = path.join(dir, "repo");
    calls = [];
    offline = false;
    reads = 0;
    write(repo, `${RECIPE_PATH}/sous.recipe.yaml`, MANIFEST_WITH_COPIES);
    write(repo, `${RECIPE_PATH}/SKILL.md`, "# widget");
    write(repo, "docs/install.md", "install");
    write(repo, "docs/guides/setup.md", "setup");
    write(repo, "docs/adrs/0001.md", "adr");
    write(repo, "src/index.ts", "code");
    recipeHash = await hashDirectory(path.join(repo, RECIPE_PATH));
    copies = {
        hash: await hashFiles(["docs/guides/setup.md", "docs/install.md"].map((file) => ({ path: file, file: path.join(repo, file) }))),
        sources: SOURCES,
    };
    store = new RecipeStore({
        root: path.join(dir, "store"),
        hashDirectory,
        hashesEqual,
        parseEntry: (value, source) => storeEntryFormat.parse(value, source),
        stringifyEntry: (entry, previous, source) => storeEntryFormat.stringify(entry, previous, source),
    });
    cache = new IndexCacheCore({
        directory: path.join(dir, "store", "_indexes"),
        strategiesFile: path.join(dir, "read-strategies.json"),
        parser: indexFileFormat,
        formats: readFormats(),
        hosts: () => [],
        hostContext: () => context,
    });
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("ensureInStore() and copied files", () => {
    /**
     * The first restore downloads the recipe, then its copied files, into a second store entry at
     * their repository paths, and returns that entry with the recipe's path in its repository.
     *
     * ensureInStore(acme/widget@1.2.0)
     * // -> copies: { dir: <store>/.../widget/1.2.0+copies, recipePath: "recipes/acme/widget", downloaded: true }
     */
    it("should download the recipe and its copied files on the first restore", async () => {
        const ensured = await ensureInStore(pinned(), deps(host(() => index())));

        expect(calls).toEqual([`recipe ${RECIPE_PATH} at ${TAG}`, `copies at ${TAG}`]);
        expect(ensured.downloaded).toBe(true);
        expect(ensured.dir).toBe(store.entryDir(recipeKey));
        expect(ensured.copies).toEqual({ dir: store.entryDir(copiesKey), recipePath: RECIPE_PATH, downloaded: true });
        expect(ensured.copiesUnavailable).toBeUndefined();
        expect(filesUnder(ensured.copies!.dir)).toEqual(["docs/guides/setup.md", "docs/install.md"]);
        expect(filesUnder(ensured.dir)).toEqual(["SKILL.md", "sous.recipe.yaml"]);
        expect((await store.list()).map((entry) => entry.version).sort()).toEqual(["1.2.0", "1.2.0+copies"]);
    });

    /**
     * A second restore finds both entries in the store and downloads nothing.
     *
     * ensureInStore(...); ensureInStore(...);  // the host is asked once for each
     */
    it("should download nothing when both entries are in the store", async () => {
        const fake = host(() => index());

        await ensureInStore(pinned(), deps(fake));
        const again = await ensureInStore(pinned(), deps(fake));

        expect(calls).toEqual([`recipe ${RECIPE_PATH} at ${TAG}`, `copies at ${TAG}`]);
        expect(again.downloaded).toBe(false);
        expect(again.copies).toEqual({ dir: store.entryDir(copiesKey), recipePath: RECIPE_PATH, downloaded: false });
    });

    /**
     * When the recipe is in the store but its copies entry is not (an older Sous collected it),
     * only the copied files are downloaded, the index read from the cache.
     *
     * store.remove(1.2.0+copies); ensureInStore(...);  // -> one more call: "copies at acme/widget@1.2.0"
     */
    it("should download only the copied files when the recipe is in the store without them", async () => {
        const fake = host(() => index());

        await ensureInStore(pinned(), deps(fake));
        await store.remove(copiesKey);
        const again = await ensureInStore(pinned(), deps(fake));

        expect(calls).toEqual([`recipe ${RECIPE_PATH} at ${TAG}`, `copies at ${TAG}`, `copies at ${TAG}`]);
        expect(again.downloaded).toBe(true);
        expect(again.copies?.downloaded).toBe(true);
        expect(filesUnder(again.copies!.dir)).toEqual(["docs/guides/setup.md", "docs/install.md"]);
    });

    /**
     * Offline, with both entries in the store, the restore uses them and asks the host nothing.
     *
     * // offline: ensureInStore(...) -> copies from the store, no calls
     */
    it("should use both entries offline", async () => {
        const fake = host(() => index());

        await ensureInStore(pinned(), deps(fake));
        offline = true;
        const again = await ensureInStore(pinned(), deps(fake));

        expect(calls).toHaveLength(2);
        expect(again.copies?.dir).toBe(store.entryDir(copiesKey));
    });

    /**
     * When no index on this machine lists the version, a copies entry already in the store is
     * used: it was checked when it was put.
     *
     * // the cached index lists acme/widget at 1.3.0 only; 1.2.0+copies is in the store -> used
     */
    it("should use a copies entry in the store when the cached index does not list the version", async () => {
        const fake = host(() => index());

        await ensureInStore(pinned(), deps(fake));
        const without = index({ version: "1.3.0" });

        cache.writeIndex(IDENTITY, without, stableJsonStringify(without));
        offline = true;
        const again = await ensureInStore(pinned(), deps(fake));

        expect(again.copies).toEqual({ dir: store.entryDir(copiesKey), recipePath: RECIPE_PATH, downloaded: false });
        expect(calls).toHaveLength(2);
    });

    /**
     * Offline, when the index says the version copies files and the store does not have them, the
     * restore fails with the host's download error, which names the version's tag and the copied
     * files, as a recipe missing offline does.
     *
     * // offline, 1.2.0 in the store, 1.2.0+copies not
     * // -> throws "Could not fetch the files the recipe copies from its repository at the tag 'acme/widget@1.2.0'."
     */
    it("should fail with the download error offline when the copied files are missing", async () => {
        const fake = host(() => index());

        await ensureInStore(pinned(), deps(fake));
        await store.remove(copiesKey);
        offline = true;

        const error = await ensureInStore(pinned(), deps(fake)).then(
            () => expect.unreachable() as never,
            (caught: Error) => caught,
        );

        expect(error).toBeInstanceOf(ConfigError);
        expect(error.message).toBe(`Could not fetch the files the recipe copies from its repository at the tag '${TAG}'.`);
        expect("attempts" in error).toBe(true);
        expect(await store.has(copiesKey)).toBe(false);
    });

    /**
     * Copied files whose hash is not the one the index records are refused, and nothing is put.
     *
     * // the index records another copies hash -> throws "does not match the hash it is pinned to"
     */
    it("should refuse copied files that do not match the index's copies hash", async () => {
        const wrong = { ...copies, hash: `sha256-${"0".repeat(64)}` as never };

        await expect(ensureInStore(pinned(), deps(host(() => index({ copies: wrong }))))).rejects.toThrow("does not match the hash it is pinned to");
        expect(await store.has(copiesKey)).toBe(false);
    });

    /**
     * A version whose index entry records no copies (none, or released by an older Sous) is
     * restored exactly as before: one download, one store entry, no copies and no reason.
     *
     * ensureInStore(...)  // calls: ["recipe recipes/acme/widget at acme/widget@1.2.0"]
     */
    it("should restore a version without copies exactly as before", async () => {
        const fake = host(() => index({ copies: null }));
        const ensured = await ensureInStore(pinned(), deps(fake));
        const again = await ensureInStore(pinned(), deps(fake));

        expect(calls).toEqual([`recipe ${RECIPE_PATH} at ${TAG}`]);
        expect(ensured).toEqual({ entry: expect.objectContaining({ version: VERSION }), dir: store.entryDir(recipeKey), downloaded: true });
        expect(again).toEqual({ entry: expect.objectContaining({ version: VERSION }), dir: store.entryDir(recipeKey), downloaded: false });
        expect((await store.list()).map((entry) => entry.version)).toEqual([VERSION]);
    });

    /**
     * A host with no `fetchCopiedFiles` (a host plugin from before Sous 1.8.0) cannot fetch them:
     * the recipe is restored without them, and the reason is returned as data.
     *
     * ensureInStore(...)  // -> copiesUnavailable: { reason: "host-cannot-fetch", host: "fake" }
     */
    it("should report a host that cannot fetch copied files, as data", async () => {
        const ensured = await ensureInStore(pinned(), deps(host(() => index(), { copies: false })));

        expect(calls).toEqual([`recipe ${RECIPE_PATH} at ${TAG}`]);
        expect(ensured.copies).toBeUndefined();
        expect(ensured.copiesUnavailable).toEqual({ reason: "host-cannot-fetch", host: "fake" });
        expect(await store.has(copiesKey)).toBe(false);
    });

    /**
     * A recipe in the store whose repository no cached index lists (an index built from tags while
     * the config is built is never cached) has its index read as a download reads it, and gets its
     * copied files.
     *
     * // 1.2.0 in the store, no cached index -> the index is read; copies downloaded
     */
    it("should read the index for a recipe in the store with no cached index, and get its copies", async () => {
        const source = path.join(dir, "recipe-copy");

        fs.cpSync(path.join(repo, RECIPE_PATH), source, { recursive: true });
        await store.put(recipeKey, source, recipeHash as never);

        const ensured = await ensureInStore(pinned(), deps(host(() => index())));

        expect(calls).toEqual([`copies at ${TAG}`]);
        expect(ensured.copies).toEqual({ dir: store.entryDir(copiesKey), recipePath: RECIPE_PATH, downloaded: true });
    });

    /**
     * When that index cannot be read either (offline), whether the recipe copies files is unknown,
     * so none are returned and the reason is returned as data.
     *
     * // offline, 1.2.0 in the store, no cached index -> copiesUnavailable: { reason: "index-unknown" }
     */
    it("should report that the index is unknown for a recipe in the store when no index can be read", async () => {
        const source = path.join(dir, "recipe-copy");

        fs.cpSync(path.join(repo, RECIPE_PATH), source, { recursive: true });
        await store.put(recipeKey, source, recipeHash as never);
        offline = true;

        const ensured = await ensureInStore(pinned(), deps(host(() => index())));

        expect(calls).toEqual([]);
        expect(ensured.copiesUnavailable).toEqual({ reason: "index-unknown" });
    });

    /**
     * The cached index is read through `cachedIndex` when the caller gives one, so a caller
     * restoring many recipes reads each repository's index once.
     *
     * ensureInStore(target, { ...deps, cachedIndex })  // cachedIndex asked for github.com/acme/recipes
     */
    it("should read the cached index through cachedIndex when given", async () => {
        const fake = host(() => index());

        await ensureInStore(pinned(), deps(fake));
        const asked: string[] = [];
        const again = await ensureInStore(pinned(), { ...deps(fake), cachedIndex: (identity) => (asked.push(identity), index()) });

        expect(asked).toEqual([IDENTITY]);
        expect(again.copies?.downloaded).toBe(false);
    });
});

describe("ensureInStore() for a recipe with a copy written for a newer Sous", () => {
    /**
     * When the stored manifest has a copy this Sous cannot read and the index records no copies
     * (an index built from tags leaves them out), the recipe is restored without copied files and
     * the reason says a newer Sous is needed, on a download and on a store hit alike.
     *
     * // copies[1] has the key "later"; the index records no copies
     * ensureInStore(...)  // -> copiesUnavailable: { reason: "needs-newer-sous" }
     */
    it("should report that a newer Sous is needed", async () => {
        write(repo, `${RECIPE_PATH}/sous.recipe.yaml`, `${MANIFEST_WITH_COPIES}  - include: [notes/**]\n    destination: notes\n    later: true\n`);
        recipeHash = await hashDirectory(path.join(repo, RECIPE_PATH));
        const fake = host(() => index({ copies: null }));

        const downloaded = await ensureInStore(pinned(), deps(fake));
        const hit = await ensureInStore(pinned(), deps(fake));

        expect(downloaded.copiesUnavailable).toEqual({ reason: "needs-newer-sous" });
        expect(hit.copiesUnavailable).toEqual({ reason: "needs-newer-sous" });
        expect(calls).toEqual([`recipe ${RECIPE_PATH} at ${TAG}`]);
    });

    /**
     * When the index lists every copy (an index file a newer Sous wrote), the copied files of every
     * copy are downloaded and checked against its hash, and the build uses the copies it reads.
     *
     * // copies[1] has the key "later"; the index records copies -> downloaded, no reason
     */
    it("should download the copied files when the index records them", async () => {
        write(repo, `${RECIPE_PATH}/sous.recipe.yaml`, `${MANIFEST_WITH_COPIES}  - include: [notes/**]\n    destination: notes\n    later: true\n`);
        recipeHash = await hashDirectory(path.join(repo, RECIPE_PATH));

        const ensured = await ensureInStore(pinned(), deps(host(() => index())));

        expect(ensured.copies?.downloaded).toBe(true);
        expect(ensured.copiesUnavailable).toBeUndefined();
    });
});

describe("ensureInStore() for a recipe in the store whose manifest has no copies", () => {
    /** Puts the recipe, with a manifest that has no `copies`, straight into the store, as a seeded copy is. */
    async function seedWithoutCopies(): Promise<void> {
        write(repo, `${RECIPE_PATH}/sous.recipe.yaml`, MANIFEST_WITHOUT_COPIES);
        recipeHash = await hashDirectory(path.join(repo, RECIPE_PATH));
        const source = path.join(dir, "recipe-copy");

        fs.cpSync(path.join(repo, RECIPE_PATH), source, { recursive: true });
        await store.put(recipeKey, source, recipeHash as never);
    }

    /**
     * A store hit of a recipe whose manifest has no `copies` reads no index, cached or upstream,
     * and asks the host nothing, as before Sous 1.8.0: the result is the store entry alone.
     *
     * // 1.2.0 in the store, no cached index, online
     * ensureInStore(...)  // -> { entry, dir, downloaded: false }; no index read, no host call
     */
    it("should read no index and ask the host nothing", async () => {
        await seedWithoutCopies();
        const asked: string[] = [];

        const ensured = await ensureInStore(pinned(), { ...deps(host(() => index())), cachedIndex: (identity) => (asked.push(identity), undefined) });
        const withoutCachedIndex = await ensureInStore(pinned(), deps(host(() => index())));

        expect(ensured).toEqual({ entry: expect.objectContaining({ version: VERSION }), dir: store.entryDir(recipeKey), downloaded: false });
        expect(withoutCachedIndex).toEqual(ensured);
        expect(asked).toEqual([]);
        expect(reads).toBe(0);
        expect(calls).toEqual([]);
    });

    /**
     * Offline, the same store hit returns at once, with no reason about copied files, since the
     * recipe has none.
     *
     * // offline: ensureInStore(...)  // -> no copiesUnavailable
     */
    it("should report nothing about copied files offline", async () => {
        await seedWithoutCopies();
        offline = true;

        const ensured = await ensureInStore(pinned(), deps(host(() => index())));

        expect(ensured.copiesUnavailable).toBeUndefined();
        expect(reads).toBe(0);
    });

    /**
     * Finding copied files without downloading reads no index for such a recipe either.
     *
     * findCopiesInStore(target, { store, cache, cachedIndex })  // -> {}; cachedIndex never asked
     */
    it("should read no index when finding its copied files", async () => {
        await seedWithoutCopies();
        const asked: string[] = [];

        expect(await findCopiesInStore(pinned(), { store, cache, cachedIndex: (identity) => (asked.push(identity), index()) })).toEqual({});
        expect(asked).toEqual([]);
    });
});

describe("findCopiesInStore()", () => {
    /**
     * Without downloading, the copies entry is returned when the store has it, and
     * `not-downloaded` when it does not.
     *
     * findCopiesInStore(target, { store, cache });  // -> { copiesUnavailable: { reason: "not-downloaded" } }
     */
    it("should find the copies entry in the store, and never download it", async () => {
        const fake = host(() => index());

        await ensureInStore(pinned(), deps(fake));

        expect(await findInStore(pinned(), store)).toBeDefined();
        expect(await findCopiesInStore(pinned(), { store, cache })).toEqual({ copies: { dir: store.entryDir(copiesKey), recipePath: RECIPE_PATH, downloaded: false } });

        await store.remove(copiesKey);

        expect(await findCopiesInStore(pinned(), { store, cache })).toEqual({ copiesUnavailable: { reason: "not-downloaded" } });
        expect(calls).toHaveLength(2);
    });
});
