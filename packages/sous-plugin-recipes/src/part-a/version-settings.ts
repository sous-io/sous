/**
 * The version settings in effect for a recipe (`alwaysPull`, `range`, `prerelease`), and where each
 * came from. The `recipes.versions` service is built on these functions.
 *
 * A setting can be written in four places: a subscription entry, a `versions` entry (for a
 * namespace or recipe the project does not subscribe to directly), a repository entry, or nowhere.
 * The most specific one decides:
 *
 * - always-pull: the recipe's own entry, its namespace's entry, a recipe that brings it in (through
 *   `subscribes` or `depends`, directly or further up) and itself always pulls, its repository's
 *   entry. A `false` at any level stops the levels below it (ADR 0049, decision 9).
 * - range: the recipe's own entry, its namespace's entry, its repository's entry (ADR 0049,
 *   decision 12). The ranges declared by the recipes that bring it in apply on top, in the resolver.
 * - prerelease: the recipe's own entry, then its namespace's entry.
 *
 * Where a subscription entry and a `versions` entry for the same key both set a field, the
 * subscription entry wins (ADR 0049, decision 10), and `disagreements` lists the pair when the two
 * values differ, so a build can warn about it.
 */

import type { Lockfile } from "@sous-io/sous-plugin-formats/types";
import type { ConfigReader } from "@sous-io/sous-plugin-api";
import type {
    EffectiveVersionSetting,
    RecipesVersions,
    RepoEntry,
    SubscriptionEntry,
    VersionSettingDisagreement,
    VersionSettingField,
    VersionSettingOptions,
    VersionSettingSource,
    VersionsEntry,
} from "../types.js";
import { configuredRepos, configuredSubscriptions, configuredVersions } from "./project.js";
import { PROJECT_HOLDER } from "../part-b/constants.js";
import { namespaceOfKey } from "./catalog.js";
import { sortBytewise } from "./util.js";

/** The config values the settings are read from. */
export interface VersionSettingsInput {
    readonly subscriptions: Readonly<Record<string, SubscriptionEntry>>;
    readonly versions: Readonly<Record<string, VersionsEntry>>;
    readonly repos: Readonly<Record<string, RepoEntry>>;
}

/** What a question about one recipe may also need: its holders, and its repository. */
export interface VersionSettingContext {
    /** The lockfile whose holder lists say what brings each recipe in. */
    readonly lockfile?: Pick<Lockfile, "recipes">;
    /** The recipe's repository, when the lockfile does not pin it. */
    readonly repo?: string;
}

/** The default of each field. */
const DEFAULTS = { alwaysPull: false, range: "*", prerelease: false } as const;

/** The value of one field set by the entries for one key, subscription entry first. */
function entryValue<F extends VersionSettingField>(
    input: VersionSettingsInput,
    key: string,
    field: F,
    level: "recipe" | "namespace",
): EffectiveVersionSetting<NonNullable<VersionsEntry[F]>> | undefined {
    const subscribed = input.subscriptions[key]?.[field];

    if (subscribed !== undefined) {
        return { value: subscribed as NonNullable<VersionsEntry[F]>, source: { level, key, entry: "subscription" } };
    }

    const versioned = input.versions[key]?.[field];

    return versioned === undefined ? undefined : { value: versioned as NonNullable<VersionsEntry[F]>, source: { level, key, entry: "versions" } };
}

/** The repository a recipe comes from: the lockfile's record, else the one given. */
function repoOf(key: string, context: VersionSettingContext): string | undefined {
    return context.lockfile?.recipes[key]?.repo ?? context.repo;
}

/**
 * The always-pull setting in effect for a recipe, and where it came from.
 *
 * ```ts
 * // subscriptions: { "omakase/house": { alwaysPull: true } }; the lockfile has omakase/house holding agent-conduct
 * effectiveAlwaysPull(input, "communication/agent-conduct", { lockfile });
 * // -> { value: true, source: { level: "holder", key: "omakase/house", via: { level: "recipe", ... } } }
 * ```
 */
export function effectiveAlwaysPull(input: VersionSettingsInput, key: string, context: VersionSettingContext = {}): EffectiveVersionSetting<boolean> {
    return alwaysPullOf(input, key, context, new Set());
}

function alwaysPullOf(input: VersionSettingsInput, key: string, context: VersionSettingContext, visiting: Set<string>): EffectiveVersionSetting<boolean> {
    const own = entryValue(input, key, "alwaysPull", "recipe") ?? entryValue(input, namespaceOfKey(key), "alwaysPull", "namespace");

    if (own !== undefined) {
        return own;
    }

    // A recipe that brings this one in and always pulls carries its setting down; a cycle of
    // holders is walked once.
    visiting.add(key);

    for (const holder of sortBytewise(context.lockfile?.recipes[key]?.requestedBy ?? [])) {
        if (holder === PROJECT_HOLDER || visiting.has(holder)) {
            continue;
        }

        const held = alwaysPullOf(input, holder, { ...context, repo: undefined }, visiting);

        if (held.value) {
            visiting.delete(key);

            return { value: true, source: { level: "holder", key: holder, via: held.source } };
        }
    }

    visiting.delete(key);

    const repo = repoOf(key, context);
    const repoValue = repo === undefined ? undefined : input.repos[repo]?.alwaysPull;

    return repoValue === undefined ? { value: DEFAULTS.alwaysPull, source: { level: "default" } } : { value: repoValue, source: { level: "repository", key: repo! } };
}

/**
 * The project's version range in effect for a recipe (the ranges of the recipes that bring it in
 * apply on top, in the resolver), and where it came from; `*` by default.
 *
 * ```ts
 * // repos: { "the-pantry": { range: "<2.0.0" } }; versions: { workflow: { range: "^1.2.0" } }
 * effectiveRange(input, "workflow/task-files", { repo: "the-pantry" }); // -> { value: "^1.2.0", source: { level: "namespace", ... } }
 * ```
 */
export function effectiveRange(input: VersionSettingsInput, key: string, context: VersionSettingContext = {}): EffectiveVersionSetting<string> {
    const own = entryValue(input, key, "range", "recipe") ?? entryValue(input, namespaceOfKey(key), "range", "namespace");

    if (own !== undefined) {
        return own;
    }

    const repo = repoOf(key, context);
    const repoValue = repo === undefined ? undefined : input.repos[repo]?.range;

    return repoValue === undefined ? { value: DEFAULTS.range, source: { level: "default" } } : { value: repoValue, source: { level: "repository", key: repo! } };
}

/** Whether prerelease versions take part for a recipe, and where that came from; `false` by default. */
export function effectivePrerelease(input: VersionSettingsInput, key: string): EffectiveVersionSetting<boolean> {
    return entryValue(input, key, "prerelease", "recipe") ?? entryValue(input, namespaceOfKey(key), "prerelease", "namespace") ?? { value: DEFAULTS.prerelease, source: { level: "default" } };
}

/**
 * Every key whose subscription entry and `versions` entry set one field to different values. The
 * subscription entry's value is the one in effect.
 *
 * ```ts
 * disagreements({ subscriptions: { workflow: { alwaysPull: true } }, versions: { workflow: { alwaysPull: false } }, repos: {} });
 * // -> [{ key: "workflow", field: "alwaysPull", subscription: true, versions: false }]
 * ```
 */
export function disagreements(input: VersionSettingsInput): VersionSettingDisagreement[] {
    const found: VersionSettingDisagreement[] = [];

    for (const key of sortBytewise(Object.keys(input.versions))) {
        const subscription = input.subscriptions[key];

        if (subscription === undefined) {
            continue;
        }

        for (const field of ["alwaysPull", "range", "prerelease"] as const) {
            const fromSubscription = subscription[field];
            const fromVersions = input.versions[key]?.[field];

            if (fromSubscription !== undefined && fromVersions !== undefined && fromSubscription !== fromVersions) {
                found.push({ key, field, subscription: fromSubscription, versions: fromVersions });
            }
        }
    }

    return found;
}

/**
 * Where a setting came from, as a noun phrase a sentence can hold.
 *
 * ```ts
 * describeVersionSettingSource({ level: "namespace", key: "workflow", entry: "subscription" }); // "the subscription to the namespace 'workflow'"
 * describeVersionSettingSource({ level: "holder", key: "omakase/house", via });                // "'omakase/house', which brings it in"
 * ```
 */
export function describeVersionSettingSource(source: VersionSettingSource): string {
    switch (source.level) {
        case "recipe":
            return source.entry === "subscription" ? `the subscription to '${source.key}'` : `the 'versions' entry for '${source.key}'`;
        case "namespace":
            return source.entry === "subscription" ? `the subscription to the namespace '${source.key}'` : `the 'versions' entry for the namespace '${source.key}'`;
        case "holder":
            return `'${source.key}', which brings it in`;
        case "repository":
            return `the repository '${source.key}'`;
        case "default":
            return "the default";
    }
}

/**
 * `recipes.versions`, over one built config. The lockfile is read when a question needs the
 * holders and none was given.
 */
export class RecipesVersionsService implements RecipesVersions {
    constructor(
        private readonly input: () => VersionSettingsInput,
        private readonly lockfile: () => Pick<Lockfile, "recipes"> | undefined,
    ) {}

    alwaysPull(key: string, options: VersionSettingOptions = {}): EffectiveVersionSetting<boolean> {
        return effectiveAlwaysPull(this.input(), key, this.contextOf(options));
    }

    shouldAlwaysPull(key: string, options: VersionSettingOptions = {}): boolean {
        return this.alwaysPull(key, options).value;
    }

    range(key: string, options: VersionSettingOptions = {}): EffectiveVersionSetting<string> {
        return effectiveRange(this.input(), key, this.contextOf(options));
    }

    prerelease(key: string): EffectiveVersionSetting<boolean> {
        return effectivePrerelease(this.input(), key);
    }

    disagreements(): VersionSettingDisagreement[] {
        return disagreements(this.input());
    }

    describeSource(source: VersionSettingSource): string {
        return describeVersionSettingSource(source);
    }

    private contextOf(options: VersionSettingOptions): VersionSettingContext {
        const lockfile = options.lockfile ?? this.safeLockfile();

        return { ...(lockfile === undefined ? {} : { lockfile }), ...(options.repo === undefined ? {} : { repo: options.repo }) };
    }

    private safeLockfile(): Pick<Lockfile, "recipes"> | undefined {
        try {
            return this.lockfile();
        } catch {
            return undefined;
        }
    }
}

/** The settings input from a config. */
export function versionSettingsInputOf(config: ConfigReader): VersionSettingsInput {
    return { subscriptions: configuredSubscriptions(config), versions: configuredVersions(config), repos: configuredRepos(config) };
}
