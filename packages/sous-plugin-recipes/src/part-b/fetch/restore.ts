/**
 * Downloading one pinned recipe into the store: exactly the locked version, at its tag, checked
 * against the locked hash. Nothing here decides a version or asks a question, which is what makes
 * a fresh clone reproducible.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { ConfigError } from "@sous-io/sous-plugin-api";
import type { LockedRecipe, StoreEntry } from "@sous-io/sous-plugin-formats/types";
import type { EnsureInStoreTarget, EnsuredRecipe, RecipesStore, RepositoryHostEntity, StoreKey, RepositoryHostContext } from "../../types.js";
import type { IndexCacheCore } from "../index-cache/index-cache.js";
import { sweepAbandonedWork } from "../../part-a/store.js";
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
}

/** The store key of a pinned recipe. */
export function storeKeyOf(key: string, identity: string, version: string): StoreKey {
    const { namespace, name } = splitStoredKey(key);

    return { identity, namespace, name, version };
}

/**
 * The store entry of a pinned recipe: the one already there when its hash matches, else a fresh
 * download. Returns the entry and whether it was downloaded.
 */
export async function ensureInStore(target: RestoreTarget, deps: RestoreDeps): Promise<EnsuredRecipe> {
    const storeKey = storeKeyOf(target.key, target.identity, target.entry.version);
    const hit = await findInStore(target, deps.store);

    if (hit !== undefined) {
        return hit;
    }

    const entry = await download(target, storeKey, deps);

    return { entry, dir: deps.store.entryDir(storeKey), downloaded: true };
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

/** Fetches the recipe's subtree at its tag and puts it in the store under the locked hash. */
async function download(target: RestoreTarget, storeKey: StoreKey, deps: RestoreDeps): Promise<StoreEntry> {
    const indexTarget = { name: target.repo, url: target.url, identity: target.identity, ...(target.provider === undefined ? {} : { provider: target.provider }) };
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

    await fs.mkdir(deps.store.root, { recursive: true });
    // A build interrupted with Ctrl-C skips the cleanup below and leaves its work directory.
    await sweepAbandonedWork(deps.store.root);
    const work = await fs.mkdtemp(path.join(deps.store.root, ".sous-restore-"));
    const fetchDir = path.join(work, storeKey.name || "recipe");

    try {
        const repository = host.canonicalize(target.url);
        // The clone URL that worked last goes first, and the token sous found goes to an HTTPS clone (#213).
        const first = deps.cache.downloadFirst(target.identity);
        const token = host.tokenSources === undefined || host.tokenSources.length === 0 ? undefined : await deps.cache.downloadToken(target.identity, host, repository, deps.context);
        let fetched;

        try {
            fetched = await host.fetchRecipeTree(repository, recipe.path, version.tag, fetchDir, deps.context, {
                ...(first === undefined ? {} : { first }),
                ...(token === undefined ? {} : { token }),
            });
        } catch (error) {
            if (error instanceof Error && "attempts" in error) {
                deps.cache.noteDownload(target.identity, undefined, first);
            }

            throw error;
        }

        if (fetched) {
            deps.cache.noteDownload(target.identity, fetched.url, first);
        }

        await dropSeededCoreCopy(storeKey, target.entry.hash, deps.store);

        return await deps.store.put(storeKey, fetchDir, target.entry.hash);
    } finally {
        await fs.rm(work, { recursive: true, force: true });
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
