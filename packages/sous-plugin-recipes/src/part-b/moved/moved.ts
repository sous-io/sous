/**
 * The recipe repositories that moved, in one table, and the pure work of moving a project off one.
 *
 * `sous-recipes` (https://github.com/sous-io/sous-recipes) was the built-in recipe repository. Its
 * recipes moved to two built-in repositories:
 *
 * - `core/sous-skills` to `sous` (https://github.com/sous-io/sous), which publishes it from its own
 *   checkout;
 * - every other recipe to `the-pantry` (https://github.com/sous-io/the-pantry), a fresh copy under
 *   the same key, each at the patch version after the latest one `sous-recipes` published (1.4.2
 *   becomes 1.4.3). `the-pantry` holds no older version.
 *
 * Two readers use the table:
 *
 * - the migration (`migration.ts`), which rewrites a project's lockfile and config once;
 * - `trustedWithMoved`, read wherever the lockfile is read to make recipes active, so a lockfile the
 *   migration has not rewritten yet (it was skipped, or failed offline) still resolves: its pins
 *   keep coming from the store, or from the old repository's tags, as before.
 */

import semver from "semver";
import type { IndexFile, Lockfile, LockedRecipe } from "@sous-io/sous-plugin-formats/types";
import type { RepoEntry } from "../../types.js";
import {
    BUILT_IN_ADDED_BY,
    CORE_RECIPE_KEY,
    PANTRY_REPO_IDENTITY,
    PANTRY_REPO_NAME,
    PANTRY_REPO_URL,
    RETIRED_OFFICIAL_REPO_IDENTITY,
    RETIRED_OFFICIAL_REPO_NAME,
    RETIRED_OFFICIAL_REPO_URL,
    SOUS_REPO_IDENTITY,
    SOUS_REPO_NAME,
    SOUS_REPO_URL,
} from "../constants.js";

/** One repository, as the table names it. */
export interface MovedRepositoryName {
    readonly name: string;
    readonly url: string;
    readonly identity: string;
}

/** One repository that moved: where its recipes went. */
export interface MovedRepository {
    readonly from: MovedRepositoryName;
    /** Where every recipe went, unless `recipes` names another home for it. */
    readonly to: MovedRepositoryName;
    /** Recipes that went somewhere else than `to`, by key. */
    readonly recipes: Readonly<Record<string, MovedRepositoryName>>;
}

/** The repositories that moved. */
export const MOVED_REPOSITORIES: readonly MovedRepository[] = [
    {
        from: { name: RETIRED_OFFICIAL_REPO_NAME, url: RETIRED_OFFICIAL_REPO_URL, identity: RETIRED_OFFICIAL_REPO_IDENTITY },
        to: { name: PANTRY_REPO_NAME, url: PANTRY_REPO_URL, identity: PANTRY_REPO_IDENTITY },
        recipes: { [CORE_RECIPE_KEY]: { name: SOUS_REPO_NAME, url: SOUS_REPO_URL, identity: SOUS_REPO_IDENTITY } },
    },
];

/** The moved repository with this identity, if any. */
export function movedFrom(identity: string | undefined): MovedRepository | undefined {
    return identity === undefined ? undefined : MOVED_REPOSITORIES.find((moved) => moved.from.identity === identity.toLowerCase());
}

/** Where one recipe of a moved repository went. */
export function movedTo(moved: MovedRepository, key: string): MovedRepositoryName {
    return moved.recipes[key] ?? moved.to;
}

/**
 * The lockfile's repository names whose recorded identity (or, for an older entry without one,
 * URL) is a moved repository's.
 *
 * ```ts
 * movedLockRepos({ repos: { "sous-recipes": { url: "https://github.com/sous-io/sous-recipes" } }, ... });
 * // -> Map { "sous-recipes" => <the sous-recipes row of MOVED_REPOSITORIES> }
 * ```
 */
export function movedLockRepos(lockfile: Lockfile): Map<string, MovedRepository> {
    const found = new Map<string, MovedRepository>();

    for (const [name, repo] of Object.entries(lockfile.repos)) {
        const moved = movedFrom(repo.identity) ?? MOVED_REPOSITORIES.find((one) => sameUrl(one.from.url, repo.url));

        if (moved !== undefined) {
            found.set(name, moved);
        }
    }

    return found;
}

/** Whether two repository URLs name the same place, ignoring case, a trailing `.git` and a trailing slash. */
function sameUrl(left: string, right: string): boolean {
    const plain = (url: string): string => url.trim().toLowerCase().replace(/\/+$/, "").replace(/\.git$/, "");

    return plain(left) === plain(right);
}

/**
 * The trusted repositories, plus each moved repository the lockfile still pins recipes from and
 * the config does not name: trusted as it was while it was built in, so a lockfile the migration
 * has not rewritten yet keeps working. A config entry for that name (such as
 * `repos.sous-recipes.enabled: false`) wins.
 *
 * ```ts
 * trustedWithMoved({ "the-pantry": { url: "..." } }, unmigratedLockfile);
 * // -> { "the-pantry": { url: "..." }, "sous-recipes": { url: "https://github.com/sous-io/sous-recipes", addedBy: "sous" } }
 * ```
 */
export function trustedWithMoved(repos: Readonly<Record<string, RepoEntry>>, lockfile: Lockfile): Record<string, RepoEntry> {
    const result: Record<string, RepoEntry> = { ...repos };

    for (const [name, moved] of movedLockRepos(lockfile)) {
        if (result[name] === undefined && Object.values(lockfile.recipes).some((entry) => entry.repo === name)) {
            result[name] = { url: lockfile.repos[name]?.url ?? moved.from.url, addedBy: BUILT_IN_ADDED_BY };
        }
    }

    return result;
}

/**
 * The pinned keys a lockfile the migration has not rewritten yet must not make active: each recipe
 * of a moved repository that moved somewhere other than the repository's main destination. That is
 * `core/sous-skills`, which the next resolve pins again from `sous`; its old pin would otherwise be
 * downloaded from the old repository first.
 *
 * ```ts
 * notInForceAfterMove(unmigratedLockfile); // -> Set { "core/sous-skills" }
 * ```
 */
export function notInForceAfterMove(lockfile: Lockfile): Set<string> {
    const repos = movedLockRepos(lockfile);

    return new Set(
        Object.entries(lockfile.recipes)
            .filter(([key, entry]) => {
                const moved = repos.get(entry.repo);

                return moved !== undefined && movedTo(moved, key) !== moved.to;
            })
            .map(([key]) => key),
    );
}

/**
 * The newest version an index publishes for a recipe, prereleases left out unless it has nothing
 * else, with its hash. `undefined` when the index does not publish the recipe.
 */
export function newestPublished(index: IndexFile, key: string): { version: string; hash: LockedRecipe["hash"] } | undefined {
    const versions = index.recipes[key]?.versions;

    if (versions === undefined) {
        return undefined;
    }

    const all = Object.keys(versions).filter((version) => semver.valid(version) !== null);
    const stable = all.filter((version) => semver.prerelease(version) === null);
    const newest = (stable.length > 0 ? stable : all).sort(semver.rcompare)[0];

    return newest === undefined ? undefined : { version: newest, hash: versions[newest]!.hash as LockedRecipe["hash"] };
}

/** What moving a lockfile did. */
export interface MovedLockfile {
    readonly lockfile: Lockfile;
    /** One line per entry moved: `workflow/task-files: sous-recipes 1.1.0 becomes the-pantry 1.1.1`. */
    readonly moved: readonly string[];
    /** One line per entry left where it was, with the reason. */
    readonly leftAlone: readonly string[];
    /** The new version of each recipe moved to the main destination, by key, for the subscription ranges. */
    readonly versions: Readonly<Record<string, string>>;
}

/**
 * Moves a lockfile's entries off the moved repositories:
 *
 * - `core/sous-skills` is dropped: the next build pins it again from `sous`, at the running
 *   version, from the copy the package seeds;
 * - every other entry is pinned to the newest version the destination's index publishes under the
 *   same key, with that version's hash; per-holder `pins` are dropped, since the destination holds
 *   one version;
 * - an entry the destination does not publish is left as it was, and reported;
 * - the destination is recorded under `repos`, and the old repository's record is removed once no
 *   entry names it.
 *
 * `indexes` gives the destination's index by repository name; `undefined` for one that could not be
 * read (every entry bound for it is then left alone). `homes` gives where a destination was read
 * from, by name, when the project points it somewhere other than the table says.
 */
export function moveLockfile(
    lockfile: Lockfile,
    indexes: Readonly<Record<string, IndexFile | undefined>>,
    homes: Readonly<Record<string, { url: string; identity: string }>> = {},
): MovedLockfile {
    const repos = movedLockRepos(lockfile);
    const recipes: Record<string, LockedRecipe> = { ...lockfile.recipes };
    const lockRepos: Lockfile["repos"] = { ...lockfile.repos };
    const moved: string[] = [];
    const leftAlone: string[] = [];
    const versions: Record<string, string> = {};

    for (const [key, entry] of Object.entries(lockfile.recipes)) {
        const from = repos.get(entry.repo);

        if (from === undefined) {
            continue;
        }

        const to = movedTo(from, key);

        if (to.identity === SOUS_REPO_IDENTITY && key === CORE_RECIPE_KEY) {
            delete recipes[key];
            moved.push(`${key}: no longer pinned from ${entry.repo}; the next build pins it from ${to.name}, at the running version of sous.`);
            continue;
        }

        const index = indexes[to.name];
        const newest = index === undefined ? undefined : newestPublished(index, key);

        if (newest === undefined) {
            leftAlone.push(
                index === undefined
                    ? `${key}: left on ${entry.repo}, because ${to.name} could not be read.`
                    : `${key}: left on ${entry.repo}, because ${to.name} does not publish it.`,
            );
            continue;
        }

        const { pins: _pins, ...rest } = entry;

        recipes[key] = { ...rest, repo: to.name, version: newest.version, hash: newest.hash };
        const home = homes[to.name] ?? to;

        lockRepos[to.name] = { ...lockRepos[to.name], url: home.url, identity: home.identity };
        versions[key] = newest.version;
        moved.push(`${key}: ${entry.repo} ${entry.version} becomes ${to.name} ${newest.version}.`);
    }

    for (const name of repos.keys()) {
        if (!Object.values(recipes).some((entry) => entry.repo === name)) {
            delete lockRepos[name];
        }
    }

    return { lockfile: { ...lockfile, recipes, repos: lockRepos }, moved, leftAlone, versions };
}

/**
 * The range a subscription to a moved recipe needs: `undefined` when its range still allows the new
 * version (or it has none), else the new version itself, so an exact pin such as `1.2.0` becomes
 * `1.2.1`.
 *
 * ```ts
 * raisedRange("1.2.0", "1.2.1");    // "1.2.1"
 * raisedRange("^1.2.0", "1.2.1");   // undefined
 * raisedRange(undefined, "1.2.1");  // undefined
 * ```
 */
export function raisedRange(range: string | undefined, version: string, prerelease = false): string | undefined {
    if (range === undefined || range.trim() === "" || range.trim() === "*") {
        return undefined;
    }

    return semver.satisfies(version, range, { includePrerelease: prerelease }) ? undefined : version;
}

/**
 * A `varMappings` target naming a moved repository, rewritten to name the recipe's new home.
 * `undefined` when it names none.
 *
 * ```ts
 * movedMappingTarget("sous-recipes:misc/stuff/apiUrl");   // "the-pantry:misc/stuff/apiUrl"
 * movedMappingTarget("sous-recipes:core/sous-skills/skillsRoot"); // "sous:core/sous-skills/skillsRoot"
 * movedMappingTarget("acme:misc/stuff/apiUrl");           // undefined
 * ```
 */
export function movedMappingTarget(target: string): string | undefined {
    const match = /^([a-z][a-z0-9-]*):(.*)$/.exec(target);

    if (match === null) {
        return undefined;
    }

    const moved = MOVED_REPOSITORIES.find((one) => one.from.name === match[1]);

    if (moved === undefined) {
        return undefined;
    }

    const [namespace, recipe] = match[2]!.split("/");
    const to = namespace !== undefined && recipe !== undefined ? movedTo(moved, `${namespace}/${recipe}`) : moved.to;

    return `${to.name}:${match[2]}`;
}
