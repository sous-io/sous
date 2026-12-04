/**
 * Reading the project's repositories and subscriptions from the built config, and writing the
 * managed `conf.d/500` and `conf.d/510` files key by key.
 *
 * Sous always reads the merged config: no code here
 * re-reads a managed file to learn what is subscribed. A managed file is read only to know whether
 * sous wrote an entry, and so may remove it.
 */

import type { BuiltConfig, ConfigReader } from "@sous-io/sous-plugin-api";
import type { ConfdManaged, ManagedEditResult } from "@sous-io/sous-plugin-confd/types";
import type { RepoEntry, SubscriptionEntry } from "../types.js";
import { withoutDisabled } from "./defaults.js";
import { entryMap } from "./util.js";

/** The managed file of repositories. */
export const REPOS_LAYER = "500-repos.jsonc";

/** The managed file of subscriptions. */
export const SUBSCRIPTIONS_LAYER = "510-subscriptions.jsonc";

const REPOS_HEADER = [
    "The recipe repositories this project trusts, written by `sous repo add`.",
    "Sous edits this file key by key; your own edits outside the keys it touches are kept.",
];

const SUBSCRIPTIONS_HEADER = [
    "What this project subscribes to, written by `sous subscription add`, and the recommendations it declined.",
    "Sous edits this file key by key; your own edits outside the keys it touches are kept.",
];

/** Every repository the config names, switched-off ones included. */
export function configuredRepos(config: ConfigReader): Record<string, RepoEntry> {
    return entryMap<RepoEntry>(config.get("repos"));
}

/** Every repository the project trusts: those not switched off. */
export function trustedRepos(config: ConfigReader): Record<string, RepoEntry> {
    return withoutDisabled<RepoEntry>(config.get("repos"));
}

/** Every subscription the config declares, switched-off ones included. */
export function configuredSubscriptions(config: ConfigReader): Record<string, SubscriptionEntry> {
    return entryMap<SubscriptionEntry>(config.get("subscriptions"));
}

/** The recommendations the project declined, from every file that lists them. */
export function declinedRecommendations(config: ConfigReader): string[] {
    const value = config.get("declinedRecommendations");

    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

/** Every subscription switched on on this machine. */
export function enabledSubscriptions(config: ConfigReader): Record<string, SubscriptionEntry> {
    return withoutDisabled<SubscriptionEntry>(config.get("subscriptions"));
}

/**
 * The file that last set a value, as a person names it (`conf.d/610-mac.jsonc`), or the contributor
 * when it is not a file.
 */
export function setBy(config: BuiltConfig, path: readonly string[]): string | undefined {
    const layers = config.layers([...path]);
    const last = layers[layers.length - 1];

    return last === undefined ? undefined : contributorLabel(last.contributor);
}

/** A contributor id as a person reads it: `confd/610-mac.jsonc` → `conf.d/610-mac.jsonc`. */
export function contributorLabel(contributor: string): string {
    return contributor.startsWith("confd/") ? `conf.d/${contributor.slice("confd/".length)}` : contributor;
}

/** The contributor that applies a managed file. */
export function managedContributor(file: string): string {
    return `confd/${file}`;
}

/** The managed file's entries under one top-level key, as written. */
export async function managedEntries<T>(managed: ConfdManaged, file: string, key: string): Promise<Record<string, T>> {
    const data = await managed.read(file);

    return entryMap<T>(data?.[key]);
}

/** Writes one repository entry whole into `conf.d/500-repos.jsonc`. */
export function writeRepoEntry(managed: ConfdManaged, name: string, entry: RepoEntry | { enabled: false }, dryRun = false): Promise<ManagedEditResult> {
    return managed.edit(REPOS_LAYER, (root) => root.atPath(["repos", name]).set(entry), { description: REPOS_HEADER, dryRun });
}

/** Deletes one repository entry from `conf.d/500-repos.jsonc`. */
export function deleteRepoEntry(managed: ConfdManaged, name: string, dryRun = false): Promise<ManagedEditResult> {
    return managed.edit(REPOS_LAYER, (root) => root.atPath(["repos", name]).delete(), { description: REPOS_HEADER, dryRun });
}

/** Writes one subscription entry whole into `conf.d/510-subscriptions.jsonc`. */
export function writeSubscriptionEntry(managed: ConfdManaged, key: string, entry: SubscriptionEntry, dryRun = false): Promise<ManagedEditResult> {
    return managed.edit(SUBSCRIPTIONS_LAYER, (root) => root.atPath(["subscriptions", key]).set(entry), {
        description: SUBSCRIPTIONS_HEADER,
        dryRun,
    });
}

/** Deletes one subscription entry from `conf.d/510-subscriptions.jsonc`. */
export function deleteSubscriptionEntry(managed: ConfdManaged, key: string, dryRun = false): Promise<ManagedEditResult> {
    return managed.edit(SUBSCRIPTIONS_LAYER, (root) => root.atPath(["subscriptions", key]).delete(), {
        description: SUBSCRIPTIONS_HEADER,
        dryRun,
    });
}

/**
 * Removes `enabled` from one subscription in `conf.d/510-subscriptions.jsonc`, so switching it back
 * on leaves the file as it was before it was switched off. With `dropEmpty`, an entry left with no
 * fields is removed too (`disable` wrote it only to hold `enabled`, and another file defines the
 * subscription). Changes nothing when the entry holds no `enabled`.
 *
 * ```ts
 * // 510: { "workflow/a": { "addedBy": "user", "enabled": false }, "core": { "enabled": false } }
 * await clearSubscriptionEnabled(managed, "workflow/a"); // -> { "addedBy": "user" }
 * await clearSubscriptionEnabled(managed, "core", { dropEmpty: true }); // -> "core" removed
 * ```
 */
export async function clearSubscriptionEnabled(managed: ConfdManaged, key: string, options: { dropEmpty?: boolean; dryRun?: boolean } = {}): Promise<ManagedEditResult> {
    const entry = (await managedEntries<Record<string, unknown>>(managed, SUBSCRIPTIONS_LAYER, "subscriptions"))[key];
    const holdsEnabled = entry !== null && typeof entry === "object" && Object.hasOwn(entry, "enabled");
    const nothingElse = holdsEnabled && Object.keys(entry).every((field) => field === "enabled");

    return managed.edit(
        SUBSCRIPTIONS_LAYER,
        (root) => {
            if (!holdsEnabled) {
                return;
            }

            root.atPath(nothingElse && options.dropEmpty === true ? ["subscriptions", key] : ["subscriptions", key, "enabled"]).delete();
        },
        { description: SUBSCRIPTIONS_HEADER, dryRun: options.dryRun === true },
    );
}

/** Overwrites only `enabled` of one subscription, keeping every other field. */
export function setSubscriptionEnabled(managed: ConfdManaged, key: string, enabled: boolean, dryRun = false): Promise<ManagedEditResult> {
    return managed.edit(SUBSCRIPTIONS_LAYER, (root) => root.atPath(["subscriptions", key, "enabled"]).set(enabled), {
        description: SUBSCRIPTIONS_HEADER,
        dryRun,
    });
}

/**
 * Adds a declined recommendation to `declinedRecommendations` in `conf.d/510-subscriptions.jsonc`,
 * or removes one (`declined: false`), keeping the rest of the list as written. Changes nothing when
 * the file already says so.
 */
export async function setRecommendationDeclined(managed: ConfdManaged, target: string, declined: boolean, dryRun = false): Promise<ManagedEditResult> {
    const data = await managed.read(SUBSCRIPTIONS_LAYER);
    const raw = data?.declinedRecommendations;
    const list = Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === "string") : [];
    const has = list.includes(target);

    return managed.edit(
        SUBSCRIPTIONS_LAYER,
        (root) => {
            if (declined && !has) {
                root.atPath(["declinedRecommendations"]).set([...list, target]);
            } else if (!declined && has) {
                const rest = list.filter((entry) => entry !== target);

                if (rest.length === 0) {
                    root.atPath(["declinedRecommendations"]).delete();
                } else {
                    root.atPath(["declinedRecommendations"]).set(rest);
                }
            }
        },
        { description: SUBSCRIPTIONS_HEADER, dryRun },
    );
}
