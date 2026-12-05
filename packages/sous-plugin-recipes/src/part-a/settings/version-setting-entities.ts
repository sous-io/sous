/**
 * The settings this plugin offers to `sous set`, `sous get` and `sous unset`, as `setting`
 * entities: `always-pull`, `range` (also `max-version` and `version`), `prerelease` and
 * `enabled`. Each says what it accepts, how a change is made and where the value in effect comes
 * from (`recipes.versions`).
 */

import semver from "semver";
import { SousError, type Context, type Sous } from "@sous-io/sous-plugin-api";
import type { SettingChangeRequest, SettingEntity, SettingShowRequest, SettingShown } from "@sous-io/sous-plugin-settings/types";
import type { EffectiveVersionSetting, VersionSettingField } from "../../types.js";
import { namespaceOfKey } from "../catalog.js";
import { configuredRepos, configuredSubscriptions, configuredVersions } from "../project.js";
import { sortBytewise } from "../util.js";
import { ACCEPTED_BOOLEAN_SPELLINGS, indicatesEnabled } from "./indicates-enabled.js";
import { changeEnabled, changeVersionSetting, describeStored, resolveTargets, settingChangeOutputs, type SettingTarget } from "./version-settings-change.js";

/** The words that clear a setting, as `sous set` reads them. */
const CLEARING = "default, inherit, null and unset";

/** Reads a boolean as typed, or an error listing every spelling accepted. */
export function parseBoolean(setting: string, written: string): boolean {
    const value = indicatesEnabled(written);

    if (typeof value !== "boolean") {
        throw new SousError(`'${written}' is not a value the ${setting} setting accepts.`, {
            details: [`It accepts ${ACCEPTED_BOOLEAN_SPELLINGS}, in any case; the words ${CLEARING} clear it.`],
        });
    }

    return value;
}

/**
 * Reads a range as typed: any npm range, or the word `any`, which is stored as `*`.
 *
 * ```ts
 * parseRange("^1.2");   // "^1.2"
 * parseRange("any");    // "*"
 * parseRange("latest"); // throws: "'latest' is not a version range."
 * ```
 */
export function parseRange(written: string): string {
    const trimmed = written.trim();

    if (trimmed.toLowerCase() === "any") {
        return "*";
    }

    if (trimmed === "" || semver.validRange(trimmed) === null) {
        throw new SousError(`'${written}' is not a version range.`, {
            details: [`The range setting accepts any npm version range, such as ^1.2.0, ~2.1, >=1.0.0 <2.0.0 or *, and the word any; the words ${CLEARING} clear it.`],
        });
    }

    return trimmed;
}

/**
 * Splits a word holding a ref and a range at its last `@` (`workflow/task-files@^1.2`), when what
 * follows is a range; `undefined` otherwise.
 */
export function splitRangeRef(word: string): { ref: string; value: string } | undefined {
    const at = word.lastIndexOf("@");

    if (at <= 0 || at === word.length - 1) {
        return undefined;
    }

    const value = word.slice(at + 1);

    return value.toLowerCase() === "any" || semver.validRange(value) !== null ? { ref: word.slice(0, at), value } : undefined;
}

/** The value in effect for one target, and where it comes from. */
export function settingInEffect(ctx: Pick<Context, "config" | "services">, target: SettingTarget, field: VersionSettingField): SettingShown {
    const versions = ctx.services.get("recipes.versions");
    let effective: EffectiveVersionSetting<unknown>;

    if (target.kind === "recipe") {
        const options = target.repo === undefined ? {} : { repo: target.repo };

        effective = field === "alwaysPull" ? versions.alwaysPull(target.key, options) : field === "range" ? versions.range(target.key, options) : versions.prerelease(target.key);
    } else {
        effective = levelValue(ctx, target, field);
    }

    return {
        target: target.key,
        kind: target.kind,
        value: describeStored(field, effective.value),
        data: effective.value,
        from: versions.describeSource(effective.source),
    };
}

/**
 * The value in effect for a namespace or a repository as a whole: a namespace's own entry, else
 * its repository's (for always-pull and range); a repository's entry; else the default.
 */
function levelValue(ctx: Pick<Context, "config">, target: SettingTarget, field: VersionSettingField): EffectiveVersionSetting<unknown> {
    const defaults: Record<VersionSettingField, unknown> = { alwaysPull: false, range: "*", prerelease: false };

    if (target.kind === "namespace") {
        const subscribed = configuredSubscriptions(ctx.config)[target.key]?.[field];

        if (subscribed !== undefined) {
            return { value: subscribed, source: { level: "namespace", key: target.key, entry: "subscription" } };
        }

        const versioned = configuredVersions(ctx.config)[target.key]?.[field];

        if (versioned !== undefined) {
            return { value: versioned, source: { level: "namespace", key: target.key, entry: "versions" } };
        }
    }

    const repo = target.kind === "repository" ? target.key : target.repo;
    const repoValue = repo === undefined || field === "prerelease" ? undefined : configuredRepos(ctx.config)[repo]?.[field];

    return repoValue === undefined ? { value: defaults[field], source: { level: "default" } } : { value: repoValue, source: { level: "repository", key: repo! } };
}

/** The targets a `get` asks about: the refs named, or every recipe the lockfile pins. */
async function targetsOf(ctx: Context, request: SettingShowRequest): Promise<SettingTarget[]> {
    if (request.refs !== undefined && request.refs.length > 0) {
        return resolveTargets(ctx, request.refs, request.acceptFirst);
    }

    const lock = ctx.services.get("recipes.lock").read();

    return sortBytewise(Object.keys(lock.recipes)).map((key) => ({ kind: "recipe", key, repo: lock.recipes[key]!.repo }));
}

/** One version setting as an entity. */
function versionSetting(id: string, field: VersionSettingField, description: string, accepts: string, parse: (written: string) => unknown, extra: Partial<SettingEntity> = {}): SettingEntity {
    return {
        id,
        description,
        accepts,
        parse,
        ...extra,
        change: async (request: SettingChangeRequest, ctx: Context) => settingChangeOutputs(ctx, await changeVersionSetting(id, field, request, ctx)),
        // prerelease does not apply to a repository, so a repository shows none.
        show: async (request: SettingShowRequest, ctx: Context) =>
            (await targetsOf(ctx, request)).filter((target) => field !== "prerelease" || target.kind !== "repository").map((target) => settingInEffect(ctx, target, field)),
    };
}

/** What `enabled` shows for a target: its subscription's or repository's switch, or that it has none. */
function enabledShown(ctx: Context, target: SettingTarget): SettingShown {
    if (target.kind === "repository") {
        const entry = configuredRepos(ctx.config)[target.key];

        return { target: target.key, kind: target.kind, value: entry?.enabled === false ? "off" : "on", data: entry?.enabled !== false, from: entry?.enabled === undefined ? "the default" : `the repository '${target.key}'` };
    }

    const subscriptions = configuredSubscriptions(ctx.config);
    const own = subscriptions[target.key] !== undefined ? target.key : subscriptions[namespaceOfKey(target.key)] !== undefined ? namespaceOfKey(target.key) : undefined;

    if (own === undefined) {
        return { target: target.key, kind: target.kind, value: "not subscribed directly", data: null, from: "the recipes that bring it in" };
    }

    const enabled = subscriptions[own]!.enabled !== false;

    return {
        target: target.key,
        kind: target.kind,
        value: enabled ? "on" : "off",
        data: enabled,
        from: subscriptions[own]!.enabled === undefined ? "the default" : `the subscription to ${own === target.key ? `'${own}'` : `the namespace '${own}'`}`,
    };
}

/** The `setting` entities. */
export function versionSettingEntities(): SettingEntity[] {
    const booleans = `${ACCEPTED_BOOLEAN_SPELLINGS}`;

    return [
        versionSetting(
            "always-pull",
            "alwaysPull",
            "Whether a build installs the newest version in range whenever one is published, for a repository, a namespace or a recipe and every recipe it brings in.",
            booleans,
            (written) => parseBoolean("always-pull", written),
        ),
        versionSetting(
            "range",
            "range",
            "The versions a repository, a namespace or a recipe may be locked at; the ranges of the recipes that bring a recipe in apply on top.",
            "any npm version range, such as ^1.2.0 or <2.0.0, and the word any",
            parseRange,
            { aliases: ["max-version", "version"], splitRef: splitRangeRef },
        ),
        versionSetting("prerelease", "prerelease", "Whether prerelease versions take part in range matching, for a namespace or a recipe.", booleans, (written) => parseBoolean("prerelease", written)),
        {
            id: "enabled",
            description: "Whether a subscription or a repository is switched on.",
            accepts: booleans,
            parse: (written) => parseBoolean("enabled", written),
            change: async (request: SettingChangeRequest, ctx: Context) => settingChangeOutputs(ctx, await changeEnabled(request, ctx)),
            show: async (request: SettingShowRequest, ctx: Context) => {
                const targets =
                    request.refs !== undefined && request.refs.length > 0
                        ? await resolveTargets(ctx, request.refs, request.acceptFirst)
                        : [
                              ...sortBytewise(Object.keys(configuredSubscriptions(ctx.config))).map((key): SettingTarget => ({ kind: key.includes("/") ? "recipe" : "namespace", key })),
                              ...sortBytewise(Object.keys(configuredRepos(ctx.config))).map((key): SettingTarget => ({ kind: "repository", key })),
                          ];

                return targets.map((target) => enabledShown(ctx, target));
            },
        },
    ];
}

/** Adds the setting entities. */
export function registerVersionSettings(sous: Pick<Sous, "entities">): void {
    for (const setting of versionSettingEntities()) {
        sous.entities.add("setting", setting);
    }
}
