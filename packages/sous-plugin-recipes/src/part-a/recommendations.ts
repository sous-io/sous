/**
 * Which recommendations are outstanding (ADR 0044): the one owner of that question.
 *
 * A recipe the project holds through a subscription or through `subscribes` may recommend other
 * recipes or whole namespaces. Its recommendations come from the index entry of its pinned version,
 * or, when the index records none (a version released before recommendations were recorded, or a
 * linked checkout), from the active recipe's manifest. A recipe held only through `depends` is a
 * library and recommends nothing to the project. A recommendation is outstanding until the project
 * subscribes to its target, holds it, or declines it in `declinedRecommendations`.
 */

import { recommendationsOf } from "@sous-io/sous-plugin-formats";
import type { IndexFile, IndexRecommendation, LockedRecipe, Lockfile } from "@sous-io/sous-plugin-formats/types";
import type { NamedRef } from "@sous-io/sous-plugin-refs/types";
import type { Context } from "@sous-io/sous-plugin-api";
import type { OutstandingRecommendation } from "../types.js";
import { reachableKeys } from "./active.js";
import { displayReason } from "./catalog.js";
import { identityOf } from "./catalog-context.js";
import { covers } from "./lock-holds.js";
import { configuredSubscriptions, declinedRecommendations, trustedRepos } from "./project.js";
import { publishedOrRetired, subscribableRef } from "../part-b/support.js";
import { compareBytewise } from "./util.js";

/** What {@link outstandingRecommendations} reads besides the config. */
export interface OutstandingOptions {
    /** The lockfile the project holds, or would hold after the change being planned. */
    readonly lock: Lockfile;
    /** Only the recommendations of these recipes; default every recipe held through a subscription or `subscribes`. */
    readonly from?: ReadonlySet<string>;
    /** Subscription keys to count besides the config's, such as the one a dry run would add. */
    readonly subscriptions?: readonly string[];
    /** The index of a repository, by short name; default the cached index. */
    readonly indexOf?: (repo: string) => IndexFile | undefined;
}

/** One recommendation of one recipe, before the project's own state is applied. */
type Found = Omit<OutstandingRecommendation, "new">;

/**
 * The recommendations of the recipes the project holds through a subscription or `subscribes`,
 * minus every target the project subscribes to (a namespace subscription covers its recipes),
 * already holds in any way, or declined. One entry per target, the first recommender by key winning; ordered by
 * recommender, then as the recommender lists them.
 *
 * ```ts
 * // quality/review (held, subscribed) recommends quality/coverage and quality/lint-rules;
 * // declinedRecommendations: ["quality/lint-rules"]
 * outstandingRecommendations(ctx, { lock });
 * // -> [{ target: "quality/coverage", ref: "sous-recipes:quality/coverage", recommendedBy: "quality/review", ... }]
 * ```
 */
export function outstandingRecommendations(ctx: Context, options: OutstandingOptions): OutstandingRecommendation[] {
    const { lock } = options;
    const configured = configuredSubscriptions(ctx.config);
    const subscriptionKeys = [...Object.keys(configured), ...(options.subscriptions ?? [])];
    const enabled: Record<string, { enabled?: boolean }> = Object.fromEntries(subscriptionKeys.map((key) => [key, { ...(configured[key]?.enabled === false ? { enabled: false } : {}) }]));
    const reached = new Set(reachableKeys(lock, enabled));
    // Only a recipe whose files land recommends anything; a library held through `depends` does not.
    const held = new Set([...reached].filter((key) => lock.recipes[key]?.kind === "subscribes"));
    const declined = new Set(declinedRecommendations(ctx.config));
    const found: OutstandingRecommendation[] = [];
    const seen = new Set<string>();

    for (const key of [...held].sort(compareBytewise)) {
        if (options.from !== undefined && !options.from.has(key)) {
            continue;
        }

        for (const recommendation of recommendationsOfRecipe(ctx, key, lock.recipes[key]!, lock, options.indexOf)) {
            const target = recommendation.target;

            if (seen.has(target) || target === key || declined.has(target) || reached.has(target) || subscriptionKeys.some((cover) => covers(cover, target))) {
                continue;
            }

            seen.add(target);
            found.push(recommendation);
        }
    }

    return found;
}

/**
 * Whether a target is still outstanding against the config as it is now: not subscribed to, and
 * not declined. Asked again before each question, since an earlier answer may have settled it.
 */
export function stillOutstanding(ctx: Context, target: string): boolean {
    const subscriptions = Object.keys(configuredSubscriptions(ctx.config));

    return !declinedRecommendations(ctx.config).includes(target) && !subscriptions.some((cover) => covers(cover, target));
}

/**
 * Marks each recommendation a recipe's new version adds, comparing with what its pinned version in
 * `before` recommended (an update plan).
 */
export function markNew(ctx: Context, found: readonly OutstandingRecommendation[], before: Lockfile, indexOf?: (repo: string) => IndexFile | undefined): OutstandingRecommendation[] {
    const earlier = new Map<string, Set<string>>();

    return found.map((recommendation) => {
        let targets = earlier.get(recommendation.recommendedBy);

        if (targets === undefined) {
            const pinned = before.recipes[recommendation.recommendedBy];

            targets = new Set(pinned === undefined ? [] : recommendationsOfRecipe(ctx, recommendation.recommendedBy, pinned, before, indexOf).map((entry) => entry.target));
            earlier.set(recommendation.recommendedBy, targets);
        }

        return targets.has(recommendation.target) ? recommendation : { ...recommendation, new: true };
    });
}

/** What one pinned recipe recommends: its index entry's list, else its active manifest's. */
function recommendationsOfRecipe(ctx: Context, key: string, entry: LockedRecipe, lock: Lockfile, indexOf?: (repo: string) => IndexFile | undefined): Found[] {
    const repos = trustedRepos(ctx.config);
    const homeUrl = repos[entry.repo]?.url;
    const home = { name: entry.repo, identity: lock.repos[entry.repo]?.identity ?? (homeUrl === undefined ? undefined : identityOf(ctx, homeUrl)) ?? entry.repo };
    const byIdentity = projectRepoNames(ctx);
    const index = readIndex(ctx, entry.repo, indexOf);
    const recorded = index === undefined ? undefined : publishedOrRetired(index, key)?.entry.versions[entry.version]?.recommends;

    if (recorded !== undefined) {
        return recorded.map((recommendation) => fromIndex(key, recommendation, home, byIdentity));
    }

    return fromManifest(ctx, key, entry, home, byIdentity);
}

/** One index entry, as an outstanding recommendation. */
function fromIndex(recommendedBy: string, recommendation: IndexRecommendation, home: { name: string; identity: string }, byIdentity: ReadonlyMap<string, string>): Found {
    const reason = displayReason(recommendation.reason);

    return { target: recommendation.key, ...subscribableRef(recommendation, home, byIdentity), recommendedBy, ...(reason === undefined ? {} : { reason }) };
}

/**
 * The recommendations an active recipe's manifest lists, when it is the pinned version: the
 * manifest's refs read as a `subscribes` entry is read. An entry that does not name a recipe or a
 * namespace is left out.
 */
function fromManifest(ctx: Context, key: string, entry: LockedRecipe, home: { name: string; identity: string }, byIdentity: ReadonlyMap<string, string>): Found[] {
    let active;

    try {
        active = ctx.services.get("recipes.active").get(key);
    } catch {
        active = undefined;
    }

    if (active === undefined || active.version !== entry.version) {
        return [];
    }

    const declarations = ctx.services.get("recipes.declarations");
    const format = ctx.services.get("refs.format");
    const found: Found[] = [];

    for (const written of recommendationsOf(active.manifest)) {
        const ref = declarations.of({ subscribes: [written.ref] })[0]?.ref;

        if (ref === undefined) {
            continue;
        }

        const target = ref.kind === "namespace" ? ref.name : format.key(ref);
        const identity = locationOf(ref)?.identity;
        const reason = displayReason(written.reason);

        found.push({
            target,
            ...subscribableRef({ key: target, ...(identity === undefined || identity === home.identity ? {} : { repo: identity }), declared: written.ref }, home, byIdentity),
            recommendedBy: key,
            ...(reason === undefined ? {} : { reason }),
        });
    }

    return found;
}

/** Where a named ref says its repository lives. */
function locationOf(ref: NamedRef): { identity: string } | undefined {
    const repo = ref.kind === "namespace" ? ref.repo : (ref.namespace?.repo ?? ref.repo);

    return repo?.location;
}

/** The short name this project gives each repository it added, by identity. */
function projectRepoNames(ctx: Context): Map<string, string> {
    const names = new Map<string, string>();

    for (const [name, entry] of Object.entries(trustedRepos(ctx.config))) {
        const identity = identityOf(ctx, entry.url);

        if (identity !== undefined && !names.has(identity)) {
            names.set(identity, name);
        }
    }

    return names;
}

/** A repository's index: the one given, else the cached one; nothing when neither can be read. */
function readIndex(ctx: Context, repo: string, indexOf?: (repo: string) => IndexFile | undefined): IndexFile | undefined {
    const given = indexOf?.(repo);

    if (given !== undefined) {
        return given;
    }

    try {
        return ctx.services.get("recipes.index-cache").cached(repo)?.index;
    } catch {
        return undefined;
    }
}
