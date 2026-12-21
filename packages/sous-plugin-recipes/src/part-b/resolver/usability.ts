/**
 * The one owner of the question "can this Sous use this published version of a recipe, and if not,
 * why". A version is unusable when its manifest is in a newer Recipe Manifest Format than this Sous
 * reads, when its `requires.sous` excludes the running Sous (unless Sous version checks are
 * skipped), or when its index entry could not be read at all and was left out of the index.
 *
 * Every place that picks a version asks here, and this module also words what is said about it:
 * the sentence for a version held back, the error when no version is usable, the error for a
 * pinned version this Sous cannot use, and the debug line for a version left out of an index.
 * Nothing here prints.
 */

import semver from "semver";
import { ConfigError, NeedsNewerSousError, SousRequirementError, sousRequirementChoices, type ConfigBuilder, type ConfigReader } from "@sous-io/sous-plugin-api";
import { RECIPE_MANIFEST_FORMAT_VERSION, satisfiesRequirement } from "@sous-io/sous-plugin-formats";
import type { IgnoredInFile, IndexVersion } from "@sous-io/sous-plugin-formats/types";
import type { HeldBackVersion, LeftOutVersion, UnusableReason } from "../../types.js";

/** The name of the recipe manifest's format in messages. */
const MANIFEST_FORMAT = "Recipe Manifest Format";

/**
 * Whether Sous version checks are skipped for this run (`--skip-sous-version-checks`). While it is
 * true, a recipe version's `requires.sous` never makes it unusable; an unreadable manifest format or
 * index entry still does.
 *
 * It returns `false` for now: the requirements layer, which owns the flag, supplies the real value
 * here, and every version check reads it through this one function.
 */
export function sousVersionChecksSkipped(_config: ConfigReader | ConfigBuilder): boolean {
    return false;
}

/** What deciding whether a published version entry is usable reads about this run. */
export interface SousVersionFacts {
    /** The running Sous's version. */
    readonly sousVersion: string;
    /** `sousVersionChecksSkipped` for this run. */
    readonly skipSousVersionChecks: boolean;
}

/**
 * The running Sous's version (the engine's `app.version`; `0.0.0` for an engine that names none)
 * and whether Sous version checks are skipped in this run.
 */
export function sousVersionFacts(engine: { readonly app?: { readonly version: string } } | undefined, config: ConfigReader | ConfigBuilder): SousVersionFacts {
    return { sousVersion: engine?.app?.version ?? "0.0.0", skipSousVersionChecks: sousVersionChecksSkipped(config) };
}

/** What deciding whether a version is usable reads, the versions each index left out included. */
export interface VersionUsability extends SousVersionFacts {
    /** The versions of a recipe a repository publishes that its index left out as unreadable. */
    leftOut(repo: string, key: string): readonly string[];
    /** Every version the indexes of these repositories left out as unreadable. */
    allLeftOut(repos: Iterable<string>): LeftOutVersion[];
}

/** What a version entry says about whether it can be used: its manifest's format version and `requires`. */
export type UsabilityFacts = Pick<IndexVersion, "manifestFormatVersion" | "requires">;

/**
 * Why this Sous cannot use a version, or `undefined` when it can. `undefined` as the entry means
 * the version's index entry was left out as unreadable.
 *
 * ```ts
 * whyUnusable({ requires: { sous: ">=1.9.0" } }, { sousVersion: "1.8.3", skipSousVersionChecks: false, ... });
 * // -> { kind: "requires-sous", range: ">=1.9.0" }
 * whyUnusable({ manifestFormatVersion: 3 }, usability); // -> { kind: "manifest-format", found: 3 }
 * whyUnusable(undefined, usability);                    // -> { kind: "unreadable-entry" }
 * ```
 */
export function whyUnusable(entry: UsabilityFacts | undefined, usability: SousVersionFacts): UnusableReason | undefined {
    if (entry === undefined) {
        return { kind: "unreadable-entry" };
    }

    const format = entry.manifestFormatVersion ?? 1;

    if (format > RECIPE_MANIFEST_FORMAT_VERSION) {
        return { kind: "manifest-format", found: format };
    }

    const range = entry.requires?.sous;

    if (range !== undefined && !usability.skipSousVersionChecks && !satisfiesRequirement(usability.sousVersion, range)) {
        return { kind: "requires-sous", range };
    }

    return undefined;
}

/** A recipe's versions, split into those this Sous can use and those it cannot, with why. */
export interface SplitVersions<Entry> {
    /** The usable versions, as the index publishes them. */
    readonly usable: Record<string, Entry>;
    /** Every unusable version, the left-out ones included, with why. */
    readonly unusable: ReadonlyMap<string, UnusableReason>;
}

/**
 * Splits a recipe's published versions, and the versions its index left out, into those this Sous
 * can use and those it cannot.
 *
 * ```ts
 * splitByUsability({ "1.3.2": {...}, "1.4.0": { requires: { sous: ">=1.9.0" } } }, ["1.5.0"], usability);
 * // -> { usable: { "1.3.2": ... }, unusable: Map { "1.4.0" => requires-sous, "1.5.0" => unreadable-entry } }
 * ```
 */
export function splitByUsability<Entry extends UsabilityFacts>(
    versions: Readonly<Record<string, Entry>>,
    leftOut: readonly string[],
    usability: SousVersionFacts,
): SplitVersions<Entry> {
    const usable: Record<string, Entry> = {};
    const unusable = new Map<string, UnusableReason>();

    for (const [version, entry] of Object.entries(versions)) {
        const reason = whyUnusable(entry, usability);

        if (reason === undefined) {
            usable[version] = entry;
        } else {
            unusable.set(version, reason);
        }
    }

    for (const version of leftOut) {
        if (!Object.hasOwn(versions, version)) {
            unusable.set(version, { kind: "unreadable-entry" });
        }
    }

    return { usable, unusable };
}

/**
 * The newest unusable version that every range allows and that is newer than `than` (any, when
 * `than` is `undefined`), or `undefined`. Prereleases count only when opted into.
 *
 * ```ts
 * newestUnusable(Map { "1.4.0" => ..., "2.0.0" => ... }, ["^1.0.0"], false, "1.3.2"); // -> "1.4.0"
 * ```
 */
export function newestUnusable(unusable: ReadonlyMap<string, UnusableReason>, ranges: readonly string[], prerelease: boolean, than?: string): string | undefined {
    const candidates = [...unusable.keys()].filter(
        (version) =>
            semver.valid(version) !== null &&
            (prerelease || semver.prerelease(version) === null) &&
            ranges.every((range) => semver.satisfies(version, range, { includePrerelease: prerelease })) &&
            (than === undefined || semver.gt(version, than)),
    );

    return semver.maxSatisfying(candidates, "*", { includePrerelease: true }) ?? undefined;
}

// ------------------------------------------------------------------------- versions left out

/** A repository as the labels of its index reads name it. */
export interface IndexSource {
    /** The repository's short name. */
    readonly name: string;
    readonly url: string;
    readonly identity: string;
    /** The file its index is cached in. */
    readonly cacheFile?: string;
}

/** A left-out version entry's path in an index, or in a repository manifest's `published:` block. */
const VERSION_ENTRY_PATH = /^(?:published\.)?(?:recipes|retired)\.([a-z][a-z0-9-]*\/[a-z][a-z0-9-]*)\.versions\.(.+)$/;

/** The repository manifest names a read of `<url>/<path>` may carry. */
const MANIFEST_PATH = /^\/(?:\.sous\/)?sous\.repo\.[a-z]+$/;

/**
 * Whether an item left out was read from this repository's index: its cached copy, a read of it
 * upstream (`<url> (<file>)`, `<url>/sous.repo.yaml`), or an index built from its tags.
 */
function readFrom(item: IgnoredInFile, source: IndexSource): boolean {
    const file = item.file;

    if (file === source.cacheFile || file === source.url || file === `the index built from the tags of ${source.identity}`) {
        return true;
    }

    if (!file.startsWith(source.url)) {
        return false;
    }

    const rest = file.slice(source.url.length);

    return rest.startsWith(" (") || MANIFEST_PATH.test(rest);
}

/**
 * Every version the items left out name for one repository's index: entries of kind `entry` at a
 * version's path. Each repository, key and version appears once.
 *
 * ```ts
 * leftOutVersionsOf([{ file: "https://github.com/acme/pantry (sous.index.json)", path: "recipes.tooling/lint.versions.1.5.0", kind: "entry", ... }], source);
 * // -> [{ repo: "the-pantry", key: "tooling/lint", version: "1.5.0" }]
 * ```
 */
export function leftOutVersionsOf(items: readonly IgnoredInFile[], source: IndexSource): LeftOutVersion[] {
    const found = new Map<string, LeftOutVersion>();

    for (const item of items) {
        if (item.kind !== "entry" || !readFrom(item, source)) {
            continue;
        }

        const match = VERSION_ENTRY_PATH.exec(item.path);

        if (match === null || semver.valid(match[2]!) === null) {
            continue;
        }

        found.set(`${match[1]}@${match[2]}`, { repo: source.name, key: match[1]!, version: match[2]! });
    }

    return [...found.values()];
}

/** What `createVersionUsability` reads. */
export interface VersionUsabilityInput extends SousVersionFacts {
    /** The repositories whose indexes may be read, by short name. */
    readonly sources: Readonly<Record<string, IndexSource>>;
    /** What the parsers left out so far in this process (`formats.ignored`); read on every question. */
    readonly ignored: () => readonly IgnoredInFile[];
}

/** A `VersionUsability` over what the parsers left out so far in this process. */
export function createVersionUsability(input: VersionUsabilityInput): VersionUsability {
    const of = (repo: string): LeftOutVersion[] => {
        const source = input.sources[repo];

        return source === undefined ? [] : leftOutVersionsOf(input.ignored(), source);
    };

    return {
        sousVersion: input.sousVersion,
        skipSousVersionChecks: input.skipSousVersionChecks,
        leftOut: (repo, key) => of(repo).filter((entry) => entry.key === key).map((entry) => entry.version),
        allLeftOut: (repos) => [...repos].flatMap(of),
    };
}

// ---------------------------------------------------------------------------------- messages

/** What a reason says the version needs, in the words of a held-back sentence's opening. */
function needs(key: string, version: string, reason: UnusableReason, sousVersion: string): string {
    switch (reason.kind) {
        case "requires-sous":
            return `${key} ${version} requires Sous ${reason.range}`;
        case "manifest-format":
            return (
                `${key} ${version} uses Recipe Manifest Format Version ${reason.found}. The version of Sous you're running (${sousVersion}) ` +
                `only supports ${MANIFEST_FORMAT} up to Version ${RECIPE_MANIFEST_FORMAT_VERSION}`
            );
        case "unreadable-entry":
            return `${key} ${version} is published in a form this version of Sous (${sousVersion}) cannot read`;
    }
}

/**
 * The sentence printed when a resolve took an older version because this Sous cannot use the newest
 * one in range.
 *
 * ```text
 * tooling/lint 1.4.0 requires Sous >=1.9.0; using tooling/lint 1.3.2, instead. Run "sous upgrade" to use tooling/lint 1.4.0.
 * ```
 */
export function heldBackMessage(held: HeldBackVersion): string {
    const upgrade = `Run "sous upgrade" to use ${held.key} ${held.version}.`;
    const opening = needs(held.key, held.version, held.reason, held.sousVersion);

    if (held.reason.kind === "manifest-format") {
        return (
            `${opening}. Using ${held.key} ${held.using}, instead; it is the most recent version of that recipe that this Sous can read ` +
            `(Recipe Manifest Format Version ${held.usingFormat}). ${upgrade}`
        );
    }

    return `${opening}; using ${held.key} ${held.using}, instead. ${upgrade}`;
}

/**
 * The message when no version this Sous can use is in range: it names the newest version in range
 * and what that version needs.
 *
 * ```text
 * tooling/lint 1.4.0 requires Sous >=1.9.0, and no version of tooling/lint that this version of Sous (1.8.3) can use satisfies what was asked for. Run "sous upgrade" to use tooling/lint 1.4.0.
 * ```
 */
export function noUsableVersionMessage(key: string, version: string, reason: UnusableReason, sousVersion: string): string {
    const upgrade = `Run "sous upgrade" to use ${key} ${version}.`;

    if (reason.kind === "manifest-format") {
        return `${needs(key, version, reason, sousVersion)}, and no version of ${key} that it can read satisfies what was asked for. ${upgrade}`;
    }

    return `${needs(key, version, reason, sousVersion)}, and no version of ${key} that this version of Sous (${sousVersion}) can use satisfies what was asked for. ${upgrade}`;
}

/**
 * The debug line for a version an index left out because this Sous cannot read it.
 *
 * ```text
 * the-pantry publishes tooling/lint 1.5.0 in a form this version of Sous cannot read.
 * ```
 */
export function leftOutMessage(entry: LeftOutVersion): string {
    return `${entry.repo} publishes ${entry.key} ${entry.version} in a form this version of Sous cannot read.`;
}

/** What stops a command because the lockfile pins a version this Sous cannot use. */
export interface PinnedUnusableFacts {
    /** `namespace/recipe`. */
    readonly key: string;
    /** The pinned version. */
    readonly version: string;
    readonly reason: UnusableReason;
    /** The running Sous's version. */
    readonly sousVersion: string;
    /** Where the format version was read, when it was read from a file: the manifest's path. */
    readonly file?: string;
}

/** Which command a pinned version this Sous cannot use stops: a build, or `sous update`. */
export type PinnedUnusablePurpose = "build" | "update";

/**
 * The message that stops a command whose lockfile pins a version this Sous cannot use, and the
 * choices under it (`sousRequirementChoices`). A version whose manifest or index entry cannot be
 * read gets no choice to skip the Sous version checks: no flag makes it readable.
 *
 * ```text
 * tooling/lint is pinned at 1.4.0 for this project, via the project lockfile. That recipe requires Sous >=1.9.0; your current version of Sous (1.8.3) does not meet the requirement.
 * Before Sous can build configs for this project, you must do one of the following:
 *
 *   1. Update Sous to >=1.9.0 using the `sous upgrade` command (recommended)
 *   2. Disable Sous version dependency checks by adding `--skip-sous-version-checks`
 *   3. Remove the recipe from the project or via an override config.
 * ```
 */
export function pinnedUnusableMessage(facts: PinnedUnusableFacts, purpose: PinnedUnusablePurpose): { message: string; details: string[] } {
    const opening = `${facts.key} is pinned at ${facts.version} for this project, via the project lockfile.`;
    const reason = facts.reason;
    const choices = {
        blocked: purpose === "update" ? "update this project" : "build configs for this project",
        otherwise: "Remove the recipe from the project or via an override config.",
    };

    if (reason.kind === "requires-sous") {
        const runningIsNewer = semver.validRange(reason.range) !== null && semver.gtr(facts.sousVersion, reason.range, { includePrerelease: true });

        return {
            message: `${opening} That recipe requires Sous ${reason.range}; your current version of Sous (${facts.sousVersion}) does not meet the requirement.`,
            details: sousRequirementChoices({ range: reason.range, runningIsNewer, ...choices }),
        };
    }

    const unreadable =
        reason.kind === "manifest-format"
            ? `That version uses Recipe Manifest Format Version ${reason.found}, and your current version of Sous (${facts.sousVersion}) only supports ${MANIFEST_FORMAT} up to Version ${RECIPE_MANIFEST_FORMAT_VERSION}.`
            : `That version is published in a form your current version of Sous (${facts.sousVersion}) cannot read.`;

    return { message: `${opening} ${unreadable}`, details: sousRequirementChoices({ range: "a newer version", skippable: false, ...choices }) };
}

/** The lockfile pins a version whose `requires.sous` excludes this Sous. */
export class PinnedRequirementError extends SousRequirementError {
    constructor(
        readonly pinned: PinnedUnusableFacts & { readonly reason: { readonly kind: "requires-sous"; readonly range: string } },
        readonly purpose: PinnedUnusablePurpose,
    ) {
        const { message, details } = pinnedUnusableMessage(pinned, purpose);

        super(message, { subject: pinned.key, range: pinned.reason.range, running: pinned.sousVersion }, { details });
    }
}

/** The lockfile pins a version whose manifest is in a newer Recipe Manifest Format than this Sous reads. */
export class PinnedFormatError extends NeedsNewerSousError {
    constructor(
        readonly pinned: PinnedUnusableFacts & { readonly reason: { readonly kind: "manifest-format"; readonly found: number } },
        readonly purpose: PinnedUnusablePurpose,
    ) {
        const { message, details } = pinnedUnusableMessage(pinned, purpose);

        super(
            {
                file: pinned.file ?? `the index entry of ${pinned.key} ${pinned.version}`,
                format: "Recipe Manifest",
                found: pinned.reason.found,
                newest: RECIPE_MANIFEST_FORMAT_VERSION,
                running: pinned.sousVersion,
            },
            { details },
        );
        this.message = message;
    }
}

/** The lockfile pins a version whose index entry, or whose files, this Sous cannot read at all. */
export class PinnedUnreadableError extends ConfigError {
    constructor(
        readonly pinned: PinnedUnusableFacts,
        readonly purpose: PinnedUnusablePurpose,
    ) {
        const { message, details } = pinnedUnusableMessage(pinned, purpose);

        super(message, { details });
    }
}

/** Any of the errors for a pinned version this Sous cannot use. */
export type PinnedUnusableError = PinnedRequirementError | PinnedFormatError | PinnedUnreadableError;

/**
 * The error that stops a command whose lockfile pins a version this Sous cannot use, as the class
 * that fits the reason.
 */
export function pinnedUnusableError(facts: PinnedUnusableFacts, purpose: PinnedUnusablePurpose): PinnedUnusableError {
    const reason = facts.reason;

    if (reason.kind === "requires-sous") {
        return new PinnedRequirementError({ ...facts, reason }, purpose);
    }

    if (reason.kind === "manifest-format") {
        return new PinnedFormatError({ ...facts, reason }, purpose);
    }

    return new PinnedUnreadableError(facts, purpose);
}

/** The facts of an error for a pinned version this Sous cannot use, or `undefined` for any other error. */
export function pinnedUnusableFactsOf(error: unknown): PinnedUnusableFacts | undefined {
    return error instanceof PinnedRequirementError || error instanceof PinnedFormatError || error instanceof PinnedUnreadableError ? error.pinned : undefined;
}
