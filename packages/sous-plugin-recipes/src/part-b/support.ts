/**
 * Small helpers part B's modules share.
 */

import type { IndexFile, IndexRecipe, IndexRetiredRecipe } from "@sous-io/sous-plugin-formats/types";
import type { RepoEntry, RepositoryHostEntity, SubscriptionEntry } from "../types.js";

/**
 * The entry an index holds for a recipe key: the published one, else the retired one, whose
 * versions are kept so a pin to one still restores. `undefined` when the index holds neither.
 *
 * ```ts
 * publishedOrRetired(index, "acme/widget"); // { entry: { path, versions, replacements }, retired: true }
 * ```
 */
export function publishedOrRetired(index: IndexFile, key: string): { entry: IndexRecipe | IndexRetiredRecipe; retired: boolean } | undefined {
    if (Object.hasOwn(index.recipes, key)) {
        return { entry: index.recipes[key]!, retired: false };
    }

    const retired = index.retired;

    return retired !== undefined && Object.hasOwn(retired, key) ? { entry: retired[key]!, retired: true } : undefined;
}

/**
 * How a project subscribes to a recipe or namespace an index names by key, from the repository a
 * recipe of that index came from (`home`): `<repository>:<key>` when the project has added the
 * repository publishing it, else the ref the index records as declared (a locator). The one
 * mapping for every entry an index points at: a retired recipe's replacements and a version's
 * recommendations.
 *
 * ```ts
 * subscribableRef({ key: "acme/b", declared: "acme/b" }, { name: "acme", identity: "github.com/acme/r" }, new Map());
 * // { ref: "acme:acme/b", repo: "acme", identity: "github.com/acme/r" }
 * subscribableRef({ key: "x/y", repo: "github.com/x/r", declared: "github://x/r/x/y@^1" }, home, new Map());
 * // { ref: "github://x/r/x/y@^1", identity: "github.com/x/r" }
 * ```
 *
 * @param entry - The index entry: its key, the identity of another repository (absent for the same one), and what was declared.
 * @param home - The short name and identity of the repository whose index holds the entry.
 * @param byIdentity - The short name this project gives each repository it added, by identity.
 */
export function subscribableRef(
    entry: { readonly key: string; readonly repo?: string | undefined; readonly declared: string },
    home: { readonly name: string; readonly identity: string },
    byIdentity: ReadonlyMap<string, string>,
): { ref: string; repo?: string; identity: string } {
    const identity = entry.repo ?? home.identity;
    const added = entry.repo === undefined ? home.name : byIdentity.get(identity);

    return added === undefined ? { ref: entry.declared, identity } : { ref: `${added}:${entry.key}`, repo: added, identity };
}

/**
 * Splits a stored `namespace/recipe` key, as the lockfile and the index write it, at its first `/`.
 *
 * ```ts
 * splitStoredKey("workflow/task-files"); // { namespace: "workflow", name: "task-files" }
 * ```
 */
export function splitStoredKey(key: string): { namespace: string; name: string } {
    const slash = key.indexOf("/");

    return slash === -1 ? { namespace: key, name: "" } : { namespace: key.slice(0, slash), name: key.slice(slash + 1) };
}

/** The segments of a repository identity, as directories: `github.com/sous-io/sous-recipes` gives three. */
export function identitySegments(identity: string): string[] {
    return identity.split("/").filter((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

/** The entries of a config map not switched off with `enabled: false`. */
export function enabledEntries<T extends { enabled?: boolean }>(entries: Record<string, T> | undefined): Record<string, T> {
    const kept: Record<string, T> = {};

    for (const [key, entry] of Object.entries(entries ?? {})) {
        if (entry && typeof entry === "object" && entry.enabled !== false) {
            kept[key] = entry;
        }
    }

    return kept;
}

/**
 * The repositories trusted while the config is still being built, when `recipes.trust` (a
 * `config` service) does not exist yet: every `repos` entry not switched off. After the build,
 * part B asks `recipes.trust`.
 */
export function trustedWhileBuilding(repos: Record<string, RepoEntry> | undefined): Record<string, RepoEntry> {
    const kept: Record<string, RepoEntry> = {};

    for (const [name, entry] of Object.entries(enabledEntries(repos))) {
        if (typeof entry.url === "string") {
            kept[name] = entry;
        }
    }

    return kept;
}

/** The subscriptions switched on, by key. */
export function enabledSubscriptions(subscriptions: Record<string, SubscriptionEntry> | undefined): Record<string, SubscriptionEntry> {
    return enabledEntries(subscriptions);
}

/** The `repository-host` that reads a repository: the one its entry names, else the first that matches the URL. */
export function hostFor(hosts: readonly RepositoryHostEntity[], url: string, provider?: string): RepositoryHostEntity | undefined {
    if (provider !== undefined) {
        const named = hosts.find((host) => host.id === provider);

        if (named) {
            return named;
        }
    }

    return hosts.find((host) => {
        try {
            return host.matches(url);
        } catch {
            return false;
        }
    });
}

/** An error's message, whatever was thrown. */
export function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Sorts strings by their UTF-16 code units, the order every listing here uses. */
export function sortKeys(keys: Iterable<string>): string[] {
    return [...keys].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

/** "1 recipe", "2 recipes". */
export function plural(count: number, one: string, many = `${one}s`): string {
    return `${count} ${count === 1 ? one : many}`;
}
