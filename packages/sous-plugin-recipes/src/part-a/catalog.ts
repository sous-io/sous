/**
 * Browsing what a project trusts (ported from `src/lib/repos/catalog.ts`).
 *
 * Every trusted repository publishes an index, and the lockfile records what is pinned. Put
 * together, they answer four questions without downloading anything: which namespaces exist, what
 * is in one, which recipes exist, and everything about one recipe. Everything here is a pure
 * function over data the caller hands it.
 *
 * Refs are matched against the indexes here: `namespace`, `namespace/recipe`, a bare recipe name,
 * and any of those qualified with `repo:` or written as a location. The readings of what was typed
 * come from `refs.resolver`; the caller passes them in.
 */

import { SousError } from "@sous-io/sous-plugin-api";
import type { IndexDependency, IndexFile, IndexRecommendation, Lockfile, RecipeManifest } from "@sous-io/sous-plugin-formats/types";
import type { NamedRef, NamespaceRef, RecipeRef, SousRef } from "@sous-io/sous-plugin-refs/types";
import { isManifestExpression, RECOMMENDATION_REASON_MAX_LENGTH, recommendationsOf } from "@sous-io/sous-plugin-formats";
import semver from "semver";
import { isInline } from "./contents.js";
import type { NamespaceCoverage, NamespaceDetail, NamespaceListing, NamespaceSource, RecipeDetail, RecipeListing, RecipeRecommendationListing, VersionStatus } from "../types.js";
import type { DependencySource } from "./declarations.js";
import { compareBytewise } from "./util.js";
import { whyUnusable, type SousVersionFacts, type UsabilityFacts } from "../part-b/resolver/usability.js";

/** One trusted repository whose index sous has. */
export interface CatalogRepo {
    readonly name: string;
    readonly url?: string;
    /** Its canonical identity, so a ref written as a location finds it. */
    readonly identity?: string;
    readonly index: IndexFile;
    /**
     * Set only for the project's own recipes (repository `project`): its index lists them with no
     * published versions, and this says where each one is and where its namespace came from.
     */
    readonly project?: ProjectCatalog;
}

/** The project's own recipes, as the catalog shows them. */
export interface ProjectCatalog {
    /** Each recipe, by key. */
    readonly recipes: Readonly<Record<string, { readonly dir: string; readonly path: string; readonly namespaceFrom: NamespaceSource; readonly manifest: RecipeManifest }>>;
    /** Each namespace, with every way one of its recipes' namespace was worked out. */
    readonly namespaceFrom: Readonly<Record<string, readonly NamespaceSource[]>>;
}

/** Where one published recipe's files would be read from. */
export interface RecipeLocation {
    readonly key: string;
    readonly namespace: string;
    readonly name: string;
    readonly repo: string;
    readonly version: string;
    readonly path: string;
}

/** Everything the catalog functions read. */
export interface CatalogInputs {
    /** The repositories, in the order a one-word ref searches them: the built-in first, then config order. */
    readonly repos: readonly CatalogRepo[];
    readonly lock: Lockfile;
    /** The running Sous's version and whether its version checks are skipped: a recipe's latest version is the newest this Sous can use. */
    readonly usability: SousVersionFacts;
    /** The subscription keys the project declares. */
    readonly subscriptions: readonly string[];
    /** Linked repositories, by short name, with the checkout's path. */
    readonly linked?: Readonly<Record<string, string>>;
    /** Where one content kind's files land in this project. */
    readonly destinationsFor?: (kind: string) => string[];
    /** How a recipe's manifest entries cover a key (`recipes.declarations`). */
    readonly declarationFor?: (source: DependencySource, key: string) => { declared: string; kind: "depends" | "subscribes" } | undefined;
}

/** The namespace of a stored key. */
export function namespaceOfKey(key: string): string {
    const slash = key.indexOf("/");

    return slash === -1 ? key : key.slice(0, slash);
}

/** Splits `namespace/recipe`. */
export function splitRecipeKey(key: string): { namespace: string; name: string } {
    const slash = key.indexOf("/");

    return { namespace: key.slice(0, slash), name: key.slice(slash + 1) };
}

// --- Listings ----------------------------------------------------------------------------------

/** Every namespace every repository publishes, by namespace then repository. */
export function listNamespaces(inputs: CatalogInputs): NamespaceListing[] {
    const subscriptions = new Set(inputs.subscriptions);
    const listings: NamespaceListing[] = [];

    for (const repo of inputs.repos) {
        for (const [namespace, declared] of Object.entries(repo.index.namespaces)) {
            listings.push({
                repo: repo.name,
                namespace,
                ...(declared.description === undefined ? {} : { description: declared.description }),
                recipeCount: recipeKeysIn(repo.index, namespace).length,
                subscribed: coverageOf(namespace, repo, subscriptions),
                ...projectNamespaceFields(repo, namespace),
            });
        }
    }

    return listings.sort((left, right) => compareBytewise(left.namespace, right.namespace) || compareBytewise(left.repo, right.repo));
}

/** Every recipe every repository publishes, by key then repository. */
export function listRecipes(inputs: CatalogInputs): RecipeListing[] {
    const subscriptions = new Set(inputs.subscriptions);
    const listings: RecipeListing[] = [];

    for (const repo of inputs.repos) {
        for (const key of Object.keys(repo.index.recipes)) {
            listings.push(recipeListing(key, repo, inputs, subscriptions));
        }
    }

    return listings.sort((left, right) => compareBytewise(left.key, right.key) || compareBytewise(left.repo, right.repo));
}

/** One namespace in full. */
export function describeNamespace(inputs: CatalogInputs, found: { repo: CatalogRepo; namespace: string }): NamespaceDetail {
    const subscriptions = new Set(inputs.subscriptions);
    const declared = found.repo.index.namespaces[found.namespace] ?? {};

    return {
        repo: found.repo.name,
        ...(found.repo.url === undefined ? {} : { repoUrl: found.repo.url }),
        namespace: found.namespace,
        ...(declared.description === undefined ? {} : { description: declared.description }),
        subscribed: coverageOf(found.namespace, found.repo, subscriptions),
        ...projectNamespaceFields(found.repo, found.namespace),
        recipes: recipeKeysIn(found.repo.index, found.namespace).map((key) => recipeListing(key, found.repo, inputs, subscriptions)),
    };
}

/**
 * The recipe version a detail describes: the pinned one when the project pins one, the latest
 * otherwise. The caller reads that version's manifest, when its files are here, for `describeRecipe`.
 */
export function describedLocation(inputs: CatalogInputs, found: { repo: CatalogRepo; key: string }): RecipeLocation | undefined {
    const listing = recipeListing(found.key, found.repo, inputs, new Set(inputs.subscriptions));
    const version = listing.pinned ?? listing.latest;
    const entry = found.repo.index.recipes[found.key]!;

    return version === undefined
        ? undefined
        : { key: found.key, namespace: listing.namespace, name: listing.name, repo: found.repo.name, version, path: entry.path };
}

/**
 * One recipe in full: every version, what it depends on, what it asks, where its files land.
 *
 * @param manifest - The described version's manifest, when its files are on this machine.
 */
/** What `recipe show` says of a value an expression decides when a subscriber's config is built. */
export const CONDITIONAL_TEXT = "(conditional)";

/**
 * A manifest's `contents` group as `recipe show` lists it, before any expression is evaluated: an
 * expression is shown as `(conditional)`, inline content as `(inline) <path>`.
 */
export function writtenGroup(written: unknown): { kind: string; include: string[] } {
    if (isManifestExpression(written) || typeof written !== "object" || written === null) {
        return { kind: CONDITIONAL_TEXT, include: [CONDITIONAL_TEXT] };
    }

    const group = written as { kind?: unknown; include?: unknown };
    const include = Array.isArray(group.include) ? group.include : [];

    return {
        kind: typeof group.kind === "string" ? group.kind : CONDITIONAL_TEXT,
        include: include.map((item) => (typeof item === "string" ? item : isInline(item) ? `(inline) ${item.path}` : CONDITIONAL_TEXT)),
    };
}

/** ANSI and other terminal escape sequences: CSI, OSC (ended by BEL or ST), and lone two-byte escapes. */
// eslint-disable-next-line no-control-regex
const ESCAPE_SEQUENCES = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-_]|\u009b[0-?]*[ -/]*[@-~]/g;

/** C0 and C1 control characters, line breaks and tabs included. */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/g;

/**
 * A recommendation's reason, ready to show: terminal escape sequences removed, every control
 * character (line breaks included) read as a space, runs of spaces made one, and shortened to
 * {@link RECOMMENDATION_REASON_MAX_LENGTH} characters, the last three `...` when it was cut.
 * `undefined` when nothing is left.
 *
 * ```ts
 * displayReason("\u001b[31mPairs\u001b[0m well\nwith it."); // "Pairs well with it."
 * displayReason("x".repeat(300)); // 277 "x" then "..."
 * ```
 */
export function displayReason(reason: string | undefined): string | undefined {
    if (reason === undefined) {
        return undefined;
    }

    const cleaned = reason.replace(ESCAPE_SEQUENCES, "").replace(CONTROL_CHARACTERS, " ").replace(/\s+/g, " ").trim();

    if (cleaned.length === 0) {
        return undefined;
    }

    const characters = Array.from(cleaned);

    return characters.length <= RECOMMENDATION_REASON_MAX_LENGTH ? cleaned : `${characters.slice(0, RECOMMENDATION_REASON_MAX_LENGTH - 3).join("").trimEnd()}...`;
}

/**
 * What one version recommends, for display: the index's settled list, else the manifest's entries
 * under what they were written as. Each reason is cleaned and shortened by {@link displayReason}.
 *
 * ```ts
 * recommendationListings([{ key: "quality/cov", declared: "quality/cov", range: "^1.0.0", reason: "Finds gaps." }], undefined);
 * // [{ key: "quality/cov", declared: "quality/cov", range: "^1.0.0", reason: "Finds gaps." }]
 * ```
 */
export function recommendationListings(recorded: readonly IndexRecommendation[] | undefined, manifest: RecipeManifest | undefined): RecipeRecommendationListing[] {
    if (recorded !== undefined) {
        return recorded.map((entry) => {
            const reason = displayReason(entry.reason);

            return {
                key: entry.key,
                declared: entry.declared,
                ...(entry.range === undefined ? {} : { range: entry.range }),
                ...(entry.repo === undefined ? {} : { repo: entry.repo }),
                ...(reason === undefined ? {} : { reason }),
            };
        });
    }

    return manifest === undefined
        ? []
        : recommendationsOf(manifest).map((entry) => {
              const reason = displayReason(entry.reason);

              return { key: entry.ref.replace(/@.*$/, ""), declared: entry.ref, ...(reason === undefined ? {} : { reason }) };
          });
}

export function describeRecipe(inputs: CatalogInputs, found: { repo: CatalogRepo; key: string }, manifest?: RecipeManifest): RecipeDetail {
    const subscriptions = new Set(inputs.subscriptions);
    const listing = recipeListing(found.key, found.repo, inputs, subscriptions);
    const entry = found.repo.index.recipes[found.key]!;
    const describing = listing.pinned ?? listing.latest;
    const published = describing === undefined ? undefined : entry.versions[describing];

    return {
        ...listing,
        ...(found.repo.url === undefined ? {} : { repoUrl: found.repo.url }),
        path: entry.path,
        ...(describing === undefined ? {} : { describing }),
        versions: versionListings(entry.versions, listing.latest, listing.pinned),
        dependencies: dependencyListings(published?.dependencies, manifest, inputs),
        dependenciesRecorded: published?.dependencies !== undefined,
        recommendations: recommendationListings(published?.recommends, manifest),
        contents: (manifest?.contents ?? []).map((written) => {
            const content = writtenGroup(written);

            return { ...content, destinations: inputs.destinationsFor?.(content.kind) ?? [] };
        }),
        variables: manifest?.variables ?? published?.variables ?? [],
        manifestRead: manifest !== undefined,
    };
}

/**
 * The same inputs, narrowed to what this project has installed: each index keeps only the recipes
 * the lockfile pins from that repository, and the namespaces holding them (`--installed`).
 */
export function narrowToInstalled(inputs: CatalogInputs): CatalogInputs {
    const repos = inputs.repos.map((repo) => {
        // The project's own recipes are all in use.
        if (repo.project !== undefined) {
            return repo;
        }

        const recipes = Object.fromEntries(Object.entries(repo.index.recipes).filter(([key]) => inputs.lock.recipes[key]?.repo === repo.name));
        const held = new Set(Object.keys(recipes).map(namespaceOfKey));
        const namespaces = Object.fromEntries(Object.entries(repo.index.namespaces).filter(([namespace]) => held.has(namespace)));

        return { ...repo, index: { ...repo.index, recipes, namespaces } };
    });

    return { ...inputs, repos };
}

// --- Matching refs ------------------------------------------------------------------------------

/** What a ref names among the catalog's repositories. */
export interface CatalogMatch {
    readonly ref: NamedRef;
    readonly repo: CatalogRepo;
    /** The namespace, or the recipe key. */
    readonly key: string;
    /** True when every part matched in exactly the case it was written. */
    readonly exact: boolean;
}

/** The repository a reading names (short name or location), when it names one. */
function repoOf(ref: NamedRef): { name?: string; identity?: string } | undefined {
    const repo = ref.kind === "namespace" ? ref.repo : (ref.namespace?.repo ?? ref.repo);

    if (repo === undefined) {
        return undefined;
    }

    return {
        ...(repo.name === undefined ? {} : { name: repo.name }),
        ...(repo.location?.identity === undefined ? {} : { identity: repo.location.identity }),
    };
}

function sameText(written: string, published: string): "exact" | "folded" | undefined {
    if (written === published) {
        return "exact";
    }

    return written.toLowerCase() === published.toLowerCase() ? "folded" : undefined;
}

/** A namespace ref as published, under its repository. */
export function publishedNamespaceRef(repo: CatalogRepo, namespace: string): NamespaceRef {
    const declared = repo.index.namespaces[namespace];

    return {
        kind: "namespace",
        name: namespace,
        repo: { kind: "repo", name: repo.name },
        ...(declared?.description === undefined ? {} : { description: declared.description }),
    };
}

/** A recipe ref as published, under its namespace and repository. */
export function publishedRecipeRef(repo: CatalogRepo, key: string): RecipeRef {
    const { namespace, name } = splitRecipeKey(key);
    const description = repo.index.recipes[key]?.description;

    return {
        kind: "recipe",
        name,
        namespace: { kind: "namespace", name: namespace, repo: { kind: "repo", name: repo.name } },
        ...(description === undefined ? {} : { description }),
    };
}

/**
 * Every namespace or recipe in the catalog that any reading names, of the kinds asked, exact
 * spellings first, then in repository order. A recipe reading keeps its range.
 */
export function findInCatalog(inputs: CatalogInputs, readings: readonly SousRef[], kinds: ReadonlyArray<"namespace" | "recipe">): CatalogMatch[] {
    const matches = new Map<string, CatalogMatch>();
    const add = (match: CatalogMatch): void => {
        const id = `${match.repo.name}:${match.ref.kind}:${match.key}`;
        const known = matches.get(id);

        if (known === undefined || (!known.exact && match.exact)) {
            matches.set(id, match);
        }
    };

    for (const reading of readings) {
        if ((reading.kind !== "namespace" && reading.kind !== "recipe") || !kinds.includes(reading.kind)) {
            continue;
        }

        const wanted = repoOf(reading);
        const repos = inputs.repos.filter(
            (repo) =>
                wanted === undefined ||
                (wanted.name !== undefined && sameText(wanted.name, repo.name) !== undefined) ||
                (wanted.identity !== undefined && repo.identity !== undefined && wanted.identity.toLowerCase() === repo.identity.toLowerCase()),
        );

        for (const repo of repos) {
            if (reading.kind === "namespace") {
                for (const namespace of Object.keys(repo.index.namespaces)) {
                    const same = sameText(reading.name, namespace);

                    if (same) {
                        add({ ref: publishedNamespaceRef(repo, namespace), repo, key: namespace, exact: same === "exact" });
                    }
                }

                continue;
            }

            for (const key of Object.keys(repo.index.recipes)) {
                const { namespace, name } = splitRecipeKey(key);
                const sameName = sameText(reading.name, name);
                const sameNamespace = reading.namespace === undefined ? "exact" : sameText(reading.namespace.name, namespace);

                if (sameName && sameNamespace) {
                    const ref: RecipeRef = { ...publishedRecipeRef(repo, key), ...(reading.range === undefined ? {} : { range: reading.range }) };

                    add({ ref, repo, key, exact: sameName === "exact" && sameNamespace === "exact" });
                }
            }
        }
    }

    const order = new Map(inputs.repos.map((repo, index) => [repo.name, index]));

    return [...matches.values()].sort(
        (left, right) => Number(right.exact) - Number(left.exact) || (order.get(left.repo.name) ?? 0) - (order.get(right.repo.name) ?? 0) || compareBytewise(left.key, right.key),
    );
}

/** How a match is listed in an error: `repository:key`. */
export function describeMatch(match: CatalogMatch): string {
    return `${match.repo.name}:${match.key}`;
}

/** The error a ref that matched nothing raises, naming what was searched. */
export function unknownRefError(inputs: CatalogInputs, ref: string, what: "namespace" | "recipe", notFetched: readonly string[] = []): SousError {
    const searched = inputs.repos.length === 0 ? "none" : inputs.repos.map((repo) => repo.name).join(", ");

    return new SousError(`No repository this project trusts publishes a ${what} called '${ref}'.`, {
        details: [
            `Repositories with an index sous has read: ${searched}.`,
            ...(notFetched.length === 0 ? [] : [`These repositories are trusted but their index could not be read, so nothing in them was searched: ${notFetched.join(", ")}.`]),
            `Run 'sous repo search ${ref}' to look for something like it, or 'sous repo add <url>' to add the repository that publishes it.`,
        ],
    });
}

// --- Pieces ------------------------------------------------------------------------------------

function recipeKeysIn(index: IndexFile, namespace: string): string[] {
    return Object.keys(index.recipes)
        .filter((key) => namespaceOfKey(key) === namespace)
        .sort(compareBytewise);
}

/** The fields only a namespace of the project's own recipes has. */
function projectNamespaceFields(repo: CatalogRepo, namespace: string): Pick<NamespaceListing, "origin" | "namespaceFrom"> {
    return repo.project === undefined ? {} : { origin: "project", namespaceFrom: repo.project.namespaceFrom[namespace] ?? [] };
}

/** How much of a namespace is used: every recipe of the project's own is, unless excluded (and so not listed). */
function coverageOf(namespace: string, repo: CatalogRepo, subscriptions: Set<string>): NamespaceCoverage {
    const index = repo.index;

    if (repo.project !== undefined) {
        return "whole namespace";
    }

    if (subscriptions.has(namespace)) {
        return "whole namespace";
    }

    return recipeKeysIn(index, namespace).some((key) => subscriptions.has(key)) ? "some recipes" : "none";
}

/** One recipe's row: what the index publishes, what the lockfile pins, whether the project subscribes. */
export function recipeListing(key: string, repo: CatalogRepo, inputs: Pick<CatalogInputs, "lock" | "linked" | "usability">, subscriptions: ReadonlySet<string>): RecipeListing {
    const entry = repo.index.recipes[key]!;
    const { namespace, name } = splitRecipeKey(key);
    const latest = latestVersion(entry.versions, inputs.usability);
    // Two repositories can publish one key, so the row claims the pin only for the repository it came from.
    const locked = inputs.lock.recipes[key];
    const pinned = locked !== undefined && locked.repo === repo.name ? locked.version : undefined;
    const linkedPath = pinned === undefined ? undefined : inputs.linked?.[repo.name];

    const own = repo.project?.recipes[key];

    return {
        key,
        namespace,
        name,
        repo: repo.name,
        ...(latest === undefined ? {} : { latest }),
        ...(pinned === undefined ? {} : { pinned }),
        ...(linkedPath === undefined ? {} : { linkedPath }),
        // The project's own recipes are used whenever its recipe paths cover them.
        subscribed: own !== undefined || subscriptions.has(key) || subscriptions.has(namespace),
        ...(entry.description === undefined ? {} : { description: entry.description }),
        ...(own === undefined ? {} : { origin: "project" as const, namespaceFrom: own.namespaceFrom, projectPath: own.path }),
    };
}

/**
 * The highest published version this Sous can use (`whyUnusable`); prereleases count only when no
 * other usable version is published.
 *
 * ```ts
 * latestVersion({ "1.3.2": {}, "1.4.0": { requires: { sous: ">=1.9.0" } } }, { sousVersion: "1.8.3", skipSousVersionChecks: false });
 * // -> "1.3.2"
 * ```
 */
export function latestVersion(versions: Readonly<Record<string, { prerelease?: boolean } & UsabilityFacts>>, usability: SousVersionFacts): string | undefined {
    const all = Object.keys(versions).filter((version) => semver.valid(version, { loose: true }) !== null && whyUnusable(versions[version], usability) === undefined);
    const stable = all.filter((version) => versions[version]?.prerelease !== true);

    return semver.maxSatisfying(stable.length > 0 ? stable : all, "*", { includePrerelease: true, loose: true }) ?? undefined;
}

function versionListings(
    versions: Readonly<Record<string, { prerelease: boolean; releasedAt?: string }>>,
    latest: string | undefined,
    pinned: string | undefined,
): RecipeDetail["versions"] {
    return Object.keys(versions)
        .sort((left, right) => {
            const a = semver.valid(left, { loose: true });
            const b = semver.valid(right, { loose: true });

            return a !== null && b !== null ? semver.rcompare(a, b, { loose: true }) : compareBytewise(right, left);
        })
        .map((version) => {
            const entry = versions[version]!;
            const status: VersionStatus =
                version === latest && version === pinned ? "latest and pinned" : version === latest ? "latest" : version === pinned ? "pinned" : "other";

            return { version, status, prerelease: entry.prerelease, ...(entry.releasedAt === undefined ? {} : { releasedAt: entry.releasedAt }) };
        });
}

/**
 * What one version depends on, from both sides: the dependencies the index recorded at release, and
 * those the manifest declares. A dependency on only one side is still a row.
 */
function dependencyListings(
    resolved: Readonly<Record<string, IndexDependency>> | undefined,
    manifest: RecipeManifest | undefined,
    inputs: Pick<CatalogInputs, "declarationFor">,
): RecipeDetail["dependencies"] {
    type Row = { -readonly [K in keyof RecipeDetail["dependencies"][number]]: RecipeDetail["dependencies"][number][K] };
    const rows = new Map<string, Row>();
    const lists = manifest === undefined ? undefined : { depends: manifest.depends ?? [], subscribes: manifest.subscribes ?? [] };

    for (const [key, entry] of Object.entries(resolved ?? {})) {
        const declaration =
            entry.declared !== undefined && entry.kind !== undefined
                ? { declared: entry.declared, kind: entry.kind }
                : lists === undefined
                  ? undefined
                  : inputs.declarationFor?.(lists, key);

        rows.set(key, {
            key,
            ...(entry.version === undefined ? {} : { resolvedVersion: entry.version }),
            ...(entry.range === undefined ? {} : { resolvedRange: entry.range }),
            ...(entry.repo === undefined ? {} : { repo: entry.repo }),
            ...(declaration === undefined ? {} : { declared: declaration.declared, kind: declaration.kind }),
        });
    }

    // A manifest entry no recorded row covers is still shown, under what it was written as.
    const covered = new Set([...rows.values()].map((row) => row.declared));

    for (const [kind, entries] of [
        ["depends", lists?.depends ?? []],
        ["subscribes", lists?.subscribes ?? []],
    ] as const) {
        for (const written of entries) {
            if (covered.has(written.trim())) {
                continue;
            }

            const key = written.trim().replace(/@.*$/, "");

            rows.set(key, { ...(rows.get(key) ?? { key }), declared: written, kind });
        }
    }

    return [...rows.values()].sort((left, right) => compareBytewise(left.key, right.key));
}
