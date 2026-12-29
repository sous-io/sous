/**
 * Downloading one pinned recipe into the store: exactly the locked version, at its tag, checked
 * against the locked hash. Nothing here decides a version or asks a question, which is what makes
 * a fresh clone reproducible.
 *
 * A version whose index entry records `copies` (files it copies from elsewhere in its repository)
 * gets them too, in a second store entry (`copiesStoreKey`), checked against the index's copies
 * hash, so every caller of `ensureInStore` has them without asking.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { ConfigError } from "@sous-io/sous-plugin-api";
import { findRecipeManifest, readManifestFile, readsEveryCopy } from "@sous-io/sous-plugin-formats";
import type { IndexCopies, IndexFile, IndexVersion, LockedRecipe, StoreEntry } from "@sous-io/sous-plugin-formats/types";
import type {
    CopiesUnavailable,
    EnsuredCopies,
    EnsureInStoreTarget,
    EnsuredRecipe,
    RecipesStore,
    RecipeTreeFetched,
    RecipeTreeOptions,
    RepositoryHostContext,
    RepositoryHostEntity,
    StoreKey,
} from "../../types.js";
import type { CanonicalRepository } from "@sous-io/sous-plugin-refs/types";
import type { IndexCacheCore } from "../index-cache/index-cache.js";
import { copiesStoreKey, sweepAbandonedWork } from "../../part-a/store.js";
import { IndexReadError } from "../index-cache/read-chain.js";
import { CORE_NAMESPACE, CORE_RECIPE_NAME, SOUS_REPO_IDENTITY } from "../constants.js";
import { hostFor, publishedOrRetired, splitStoredKey } from "../support.js";
import { pinnedUnusableError } from "../resolver/usability.js";

/** One pinned recipe to download. */
export type RestoreTarget = EnsureInStoreTarget;

/** What downloading needs. */
export interface RestoreDeps {
    readonly store: RecipesStore;
    readonly cache: IndexCacheCore;
    readonly hosts: readonly RepositoryHostEntity[];
    readonly context: RepositoryHostContext;
    /** `store.freshnessSeconds`. */
    readonly freshnessSeconds?: number;
    /**
     * The cached index of a repository, by identity, never read upstream; default the cache's
     * `readCached`. A caller restoring many recipes passes one that reads each repository once.
     */
    readonly cachedIndex?: (identity: string) => IndexFile | undefined;
}

/** What the index says about a pinned version: its recipe's folder, and its version entry when listed. */
interface PublishedVersion {
    readonly recipePath: string;
    readonly version?: IndexVersion;
}

/** What `ensureInStore` and `findCopiesInStore` say about the copied files. */
export type CopiesOutcome = Pick<EnsuredRecipe, "copies" | "copiesUnavailable">;

/** What finding copied files in the store, without downloading, reads. */
export type CopiesLookup = Pick<RestoreDeps, "store" | "cache" | "cachedIndex">;

/** The store key of a pinned recipe. */
export function storeKeyOf(key: string, identity: string, version: string): StoreKey {
    const { namespace, name } = splitStoredKey(key);

    return { identity, namespace, name, version };
}

/**
 * The store entry of a pinned recipe: the one already there when its hash matches, else a fresh
 * download. Returns the entry and whether anything was downloaded.
 *
 * When the version's index entry records `copies`, its copied files are made sure of the same way,
 * in their own entry, and returned as `copies`: the entry already there, else a download checked
 * against the copies hash. A recipe already in the store whose manifest has no `copies` is
 * returned as it is, with no index read. For one whose manifest has `copies` the index is the
 * cached one, read upstream only when no cached index lists the recipe. A version no index lists keeps a copies
 * entry already in the store; one whose copies cannot be had for a reason the build can go on without says why in
 * `copiesUnavailable`.
 *
 * ```ts
 * const ensured = await ensureInStore(target, deps);
 * ensured.dir;     // <store>/github.com/acme/recipes/widget/api/1.2.0
 * ensured.copies;  // { dir: "<store>/github.com/acme/recipes/widget/api/1.2.0+copies", recipePath: "recipes/widget/api", downloaded: true }
 * ```
 *
 * @throws ConfigError (a download error from the host) when the recipe's files, or the copied
 *   files its index entry records, cannot be downloaded.
 */
export async function ensureInStore(target: RestoreTarget, deps: RestoreDeps): Promise<EnsuredRecipe> {
    const storeKey = storeKeyOf(target.key, target.identity, target.entry.version);
    const hit = await findInStore(target, deps.store);

    if (hit !== undefined) {
        if (!(await manifestHasCopies(hit.dir))) {
            return hit;
        }

        const copies = await ensureCopies(target, storeKey, cachedPublication(target, deps) ?? (await readPublication(target, deps)), deps, deps);

        return { ...hit, ...copies, downloaded: copies.copies?.downloaded === true };
    }

    const { entry, published } = await download(target, storeKey, deps);

    return { entry, dir: deps.store.entryDir(storeKey), downloaded: true, ...(await ensureCopies(target, storeKey, published, deps, deps)) };
}

/**
 * The copied files of a pinned version when the store already has them, never downloading,
 * for a command that downloads nothing: what `ensureInStore` gives as `copies`, or, when they are
 * not here, `copiesUnavailable` with the reason `not-downloaded`.
 *
 * ```ts
 * await findCopiesInStore(target, { store, cache });
 * // -> { copies: { dir: "<store>/.../1.2.0+copies", recipePath: "recipes/widget/api", downloaded: false } }
 * ```
 */
export async function findCopiesInStore(target: RestoreTarget, lookup: CopiesLookup): Promise<CopiesOutcome> {
    const storeKey = storeKeyOf(target.key, target.identity, target.entry.version);

    if (!(await manifestHasCopies(lookup.store.entryDir(storeKey)))) {
        return {};
    }

    return ensureCopies(target, storeKey, cachedPublication(target, lookup), lookup, undefined);
}

/**
 * Whether the manifest in a recipe's store folder has a `copies` key, read from disk alone, so a
 * recipe without copies needs no index and no network. A manifest that cannot be read counts as
 * having none: reading it for the build reports why, and copied files could not help.
 */
async function manifestHasCopies(dir: string): Promise<boolean> {
    const value = await storedManifest(dir);

    return typeof value === "object" && value !== null && "copies" in value;
}

/** The manifest in a recipe's store folder as parsed, unchecked; `undefined` when it cannot be read. */
async function storedManifest(dir: string): Promise<unknown> {
    try {
        const file = findRecipeManifest(dir);

        return file === undefined ? undefined : await readManifestFile(file);
    } catch {
        return undefined;
    }
}

/** What the cached index says about a pinned version, never reading upstream; `undefined` when it does not list the recipe. */
function cachedPublication(target: RestoreTarget, deps: CopiesLookup): PublishedVersion | undefined {
    return publicationIn(deps.cachedIndex === undefined ? deps.cache.readCached(target.identity) : deps.cachedIndex(target.identity), target);
}

/**
 * What the index says about a pinned version, read as a download reads it; `undefined` when it
 * cannot be read or does not list the recipe. For a recipe already in the store whose index no
 * cache on this machine holds: an index built from tags while the config is built is handed out
 * and never cached, so each later config build of the same command reads it again here.
 */
async function readPublication(target: RestoreTarget, deps: RestoreDeps): Promise<PublishedVersion | undefined> {
    const signal = deps.context.signal;

    try {
        const lookup = await deps.cache.get(indexTargetOf(target), { freshnessSeconds: deps.freshnessSeconds, hosts: deps.hosts, ...(signal ? { signal } : {}) });

        return publicationIn(lookup.index, target);
    } catch {
        // Offline, or the index cannot be read: the copies are then unknown, as with no index at all.
        return undefined;
    }
}

/** The repository whose index lists a pinned recipe, as the index cache reads it. */
function indexTargetOf(target: RestoreTarget): Parameters<IndexCacheCore["get"]>[0] {
    return { name: target.repo, url: target.url, identity: target.identity, ...(target.provider === undefined ? {} : { provider: target.provider }) };
}

/** What an index says about a pinned version; `undefined` without an index, or when it does not list the recipe. */
function publicationIn(index: IndexFile | undefined, target: RestoreTarget): PublishedVersion | undefined {
    const recipe = index === undefined ? undefined : publishedOrRetired(index, target.key)?.entry;

    if (recipe === undefined) {
        return undefined;
    }

    const version = recipe.versions[target.entry.version];

    return version === undefined ? { recipePath: recipe.path } : { recipePath: recipe.path, version };
}

/**
 * The copied files of a pinned version: nothing when its index entry records none (with the reason
 * `needs-newer-sous` when this Sous cannot read every copy of the stored manifest); the copies
 * entry in the store when it is there with the recorded hash; else a download of them (none
 * without `download`). A version the index does not list uses a copies entry already in the store.
 */
async function ensureCopies(
    target: RestoreTarget,
    storeKey: StoreKey,
    published: PublishedVersion | undefined,
    deps: CopiesLookup,
    download: RestoreDeps | undefined,
): Promise<CopiesOutcome> {
    const key = copiesStoreKey(storeKey);

    if (published === undefined) {
        return { copiesUnavailable: { reason: "index-unknown" } };
    }

    if (published.version === undefined) {
        // No index entry to check against: an entry already here was checked when it was put.
        const hit = await deps.store.get(key);

        return hit === undefined ? { copiesUnavailable: { reason: "index-unknown" } } : { copies: { dir: hit.dir, recipePath: published.recipePath, downloaded: false } };
    }

    const copies = published.version.copies;

    if (copies === undefined) {
        // An index built from tags records no copies for a version whose copies this Sous cannot read whole.
        return readsEveryCopy(await storedManifest(deps.store.entryDir(storeKey))) ? {} : { copiesUnavailable: { reason: "needs-newer-sous" } };
    }

    const hit = await deps.store.get(key);

    if (hit !== undefined && hit.entry.hash.toLowerCase() === copies.hash.toLowerCase()) {
        return { copies: { dir: hit.dir, recipePath: published.recipePath, downloaded: false } };
    }

    if (download === undefined) {
        return { copiesUnavailable: { reason: "not-downloaded" } };
    }

    const fetched = await downloadCopies(target, key, published.version.tag, copies, download);

    return "reason" in fetched ? { copiesUnavailable: fetched } : { copies: { dir: fetched.dir, recipePath: published.recipePath, downloaded: true } };
}

/** Fetches a version's copied files at its tag and puts them in the store under the copies hash; or says why the host cannot. */
async function downloadCopies(target: RestoreTarget, key: StoreKey, tag: string, copies: IndexCopies, deps: RestoreDeps): Promise<Pick<EnsuredCopies, "dir"> | CopiesUnavailable> {
    const host = hostFor(deps.hosts, target.url, target.provider);

    if (host?.fetchCopiedFiles === undefined) {
        return host === undefined ? { reason: "host-cannot-fetch" } : { reason: "host-cannot-fetch", host: host.id };
    }

    const fetchCopiedFiles = host.fetchCopiedFiles.bind(host);

    await withWorkDirectory(deps.store.root, async (work) => {
        const fetchDir = path.join(work, "copies");

        await withDownloadMemory(target, host, deps, (repository, options) => fetchCopiedFiles(repository, tag, copies.sources, fetchDir, deps.context, options));
        await deps.store.put(key, fetchDir, copies.hash);
    });

    return { dir: deps.store.entryDir(key) };
}

/**
 * The store entry of a pinned recipe when this machine already has it with the locked hash, else
 * `undefined`. Nothing is downloaded. An entry whose marker is in a newer format version with other
 * files than the lockfile pins stops here (`PinnedUnreadableError`): the store never replaces it, so
 * a download could not help.
 */
export async function findInStore(target: RestoreTarget, store: RecipesStore): Promise<EnsuredRecipe | undefined> {
    const hit = await store.get(storeKeyOf(target.key, target.identity, target.entry.version));
    const matches = hit !== undefined && hit.entry.hash.toLowerCase() === target.entry.hash.toLowerCase();

    if (hit !== undefined && matches) {
        return { entry: hit.entry, dir: hit.dir, downloaded: false };
    }

    if (hit?.newerMarker !== undefined) {
        throw pinnedUnusableError(
            { key: target.key, version: target.entry.version, reason: { kind: "unreadable-entry" }, sousVersion: hit.newerMarker.running, file: hit.newerMarker.file },
            "build",
        );
    }

    return undefined;
}

/** Fetches the recipe's subtree at its tag and puts it in the store under the locked hash; returns the entry and what the index said about the version. */
async function download(target: RestoreTarget, storeKey: StoreKey, deps: RestoreDeps): Promise<{ entry: StoreEntry; published: PublishedVersion }> {
    const indexTarget = indexTargetOf(target);
    const signal = deps.context.signal;
    let lookup = await deps.cache.get(indexTarget, { freshnessSeconds: deps.freshnessSeconds, hosts: deps.hosts, ...(signal ? { signal } : {}) });
    // A retired recipe keeps every version it published, so a pin to one restores like any other.
    let recipe = publishedOrRetired(lookup.index, target.key)?.entry;
    let version = recipe?.versions[target.entry.version];

    if (version === undefined && lookup.source === "cache") {
        // The cached index may predate the release; look upstream once.
        lookup = await deps.cache.get(indexTarget, { latest: true, hosts: deps.hosts, ...(signal ? { signal } : {}) });
        recipe = publishedOrRetired(lookup.index, target.key)?.entry;
        version = recipe?.versions[target.entry.version];
    }

    if ((recipe === undefined || version === undefined) && lookup.source === "stale") {
        // Upstream could not be read, and the copy on this machine (perhaps only the seeded one)
        // predates the pin: the failed read is the reason, not the version.
        if (lookup.failure !== undefined) {
            throw new IndexReadError(lookup.failure);
        }

        throw new ConfigError(`Sous could not read the index of '${target.repo}', so it cannot download '${target.key}' at version ${target.entry.version}: ${lookup.problem ?? "the read failed"}`);
    }

    if (recipe === undefined || version === undefined) {
        throw new ConfigError(`The lockfile pins '${target.key}' at version ${target.entry.version} from '${target.repo}', and that repository's index does not offer it.`, {
            details: ["The index was read and does not list this version: it was withdrawn upstream, or never released. Run 'sous repo list' to see what sous has."],
        });
    }

    const host = hostFor(deps.hosts, target.url, target.provider);

    if (host === undefined) {
        throw new ConfigError(`No repository host reads '${target.url}', so '${target.key}' cannot be downloaded.`);
    }

    const recipePath = recipe.path;
    const tag = version.tag;
    const entry = await withWorkDirectory(deps.store.root, async (work) => {
        const fetchDir = path.join(work, storeKey.name || "recipe");

        await withDownloadMemory(target, host, deps, (repository, options) => host.fetchRecipeTree(repository, recipePath, tag, fetchDir, deps.context, options));
        await dropSeededCoreCopy(storeKey, target.entry.hash, deps.store);

        return deps.store.put(storeKey, fetchDir, target.entry.hash);
    });

    return { entry, published: { recipePath, version } };
}

/** Runs `use` with a fresh work directory in the store root, removed afterwards; first sweeps what interrupted downloads left. */
async function withWorkDirectory<T>(storeRoot: string, use: (work: string) => Promise<T>): Promise<T> {
    await fs.mkdir(storeRoot, { recursive: true });
    // A build interrupted with Ctrl-C skips the cleanup below and leaves its work directory.
    await sweepAbandonedWork(storeRoot);
    const work = await fs.mkdtemp(path.join(storeRoot, ".sous-restore-"));

    try {
        return await use(work);
    } finally {
        await fs.rm(work, { recursive: true, force: true });
    }
}

/**
 * Runs one download from a repository host: the clone URL that worked last goes first, and the
 * token sous found goes to an HTTPS clone (#213); the URL that cloned, or that none did, is
 * remembered for the next download.
 */
async function withDownloadMemory(
    target: RestoreTarget,
    host: RepositoryHostEntity,
    deps: RestoreDeps,
    fetch: (repository: CanonicalRepository, options: RecipeTreeOptions) => Promise<RecipeTreeFetched | void>,
): Promise<void> {
    const repository = host.canonicalize(target.url);
    const first = deps.cache.downloadFirst(target.identity);
    const token = host.tokenSources === undefined || host.tokenSources.length === 0 ? undefined : await deps.cache.downloadToken(target.identity, host, repository, deps.context);
    let fetched;

    try {
        fetched = await fetch(repository, { ...(first === undefined ? {} : { first }), ...(token === undefined ? {} : { token }) });
    } catch (error) {
        if (error instanceof Error && "attempts" in error) {
            deps.cache.noteDownload(target.identity, undefined, first);
        }

        throw error;
    }

    if (fetched) {
        deps.cache.noteDownload(target.identity, fetched.url, first);
    }
}

/**
 * Removes the store's copy of the core recipe when the lockfile pins other contents for the same
 * version. That copy was seeded from the package; when the sous repository publishes this
 * version with other contents, the published one wins, and the store would otherwise refuse it as
 * a changed published version. Only the core recipe is treated this way: any other stored version
 * came from a download and stays immutable.
 */
async function dropSeededCoreCopy(storeKey: StoreKey, pinnedHash: string, store: RecipesStore): Promise<void> {
    if (storeKey.identity !== SOUS_REPO_IDENTITY || storeKey.namespace !== CORE_NAMESPACE || storeKey.name !== CORE_RECIPE_NAME) {
        return;
    }

    const hit = await store.get(storeKey);

    if (hit !== undefined && hit.entry.hash.toLowerCase() !== pinnedHash.toLowerCase()) {
        await store.remove(storeKey);
    }
}
