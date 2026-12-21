/**
 * Resolving recipe requests to versions, and walking the dependency closure.
 *
 * It works the way apt does: a ref is looked up across the cached indexes of every trusted
 * repository at once, and a ref that exists in more than one of them is an error asking for the
 * qualified form, never a silent first match. Each resolved recipe's `depends` and `subscribes`
 * resolve the same way; a sibling ref resolves inside the declaring recipe's own repository.
 *
 * It never downloads anything, and never resolves against a repository the project does not trust:
 * a dependency on one comes back as a {@link MissingRepo}, so trust can ask about it by name.
 */

import semver from "semver";
import { ConfigError } from "@sous-io/sous-plugin-api";
import type { DependencyKind, IndexDependency, IndexFile, IndexVersion } from "@sous-io/sous-plugin-formats/types";
import type { RefLocation, RepoRef, SousRef } from "@sous-io/sous-plugin-refs/types";
import type { HeldBackVersion, MissingRepo, ResolvedPin, ResolvedRecipe, ResolveResult } from "../../types.js";
import { PROJECT_HOLDER } from "../constants.js";
import { identitySegments, publishedOrRetired, sortKeys, splitStoredKey } from "../support.js";
import { recordedRange } from "./ranges.js";
import { heldBackMessage, newestUnusable, noUsableVersionMessage, pinnedUnusableError, splitByUsability, type VersionUsability } from "./usability.js";

/** One thing to resolve, in the resolver's own terms. */
export interface Wanted {
    readonly namespace: string;
    /** Absent for a whole namespace. */
    readonly name?: string;
    readonly range?: string;
    /** The repository qualifier: the project's short name. */
    readonly repo?: string;
    /** Where the ref said the repository lives. */
    readonly location?: RefLocation;
}

/** One request. */
export interface WantedRequest extends Wanted {
    readonly requestedBy: string;
    readonly kind?: DependencyKind;
    readonly prerelease?: boolean;
    /** How it was written, for messages. */
    readonly written?: string;
}

/** A trusted repository, as the resolver needs it. */
export interface ResolverRepo {
    readonly url: string;
    readonly identity: string;
    readonly provider?: string;
}

/** What a recipe declares. */
export interface DependencyLists {
    readonly depends: readonly string[];
    readonly subscribes: readonly string[];
}

/** Everything the resolver reads. */
export interface ResolveContext {
    /** The index of every trusted repository, by short name. */
    readonly indexes: ReadonlyMap<string, IndexFile>;
    /** The trusted repositories, by short name. */
    readonly repos: Readonly<Record<string, ResolverRepo>>;
    /** A resolved recipe's manifest lists, or `undefined` when its files are not here. */
    readonly loadManifest: (recipe: ResolvedRecipe) => Promise<DependencyLists | undefined> | DependencyLists | undefined;
    /** Every reading of a dependency as a manifest wrote it (`refs.resolver`, from `manifest`). */
    readonly parseDependency: (written: string) => SousRef[];
    readonly prerelease?: boolean;
    /** Versions to hold while every range still allows them, by key. */
    readonly keep?: Readonly<Record<string, string>>;
    /** Versions pinned for one holder alone, held while that holder's range allows them, by key, then holder. */
    readonly keepPins?: Readonly<Record<string, Readonly<Record<string, string>>>>;
    /**
     * The repositories whose index was read upstream just before this resolve, by short name. When
     * given, a ref none of them publishes is reported as checked just now; when left out, the indexes
     * may be cached copies.
     */
    readonly checkedNow?: ReadonlySet<string>;
    /**
     * Holders that are not resolved recipes yet hold what they request, as the project does: the
     * project's own recipes, by key. A recipe one of them requests is kept.
     */
    readonly outsideHolders?: ReadonlySet<string>;
    /**
     * The project's own version settings for a recipe from a repository (`recipes.versions`): the
     * range in effect, the most specific of the recipe, its namespace and its repository, with the
     * phrase naming where it came from, and whether prereleases take part. The range replaces the
     * range of every request the project itself makes for the recipe, and limits the versions every
     * other holder's range chooses from (ADR 0049, decision 12).
     */
    readonly projectSettings?: (key: string, repo: string) => ProjectVersionSettings | undefined;
    /**
     * Which versions this Sous can use (`usability.ts`). Only those are chosen from; a newer version
     * in range left out is returned in `heldBack`.
     */
    readonly usability: VersionUsability;
    /**
     * The versions the project's lockfile pins, by key. A pinned version this Sous cannot use is
     * never replaced by an older one: a resolve takes a newer one it can use, or stops with the
     * pinned-version error. One that is also kept (`keep`) stops at once, since a kept version does
     * not move.
     */
    readonly pinned?: Readonly<Record<string, string>>;
}

/** The project's own version settings for one recipe. */
export interface ProjectVersionSettings {
    /** `*` for any version. */
    readonly range: string;
    /** Where the range came from, as a noun phrase: `the 'versions' entry for 'workflow/task-files'`. */
    readonly rangeFrom: string;
    readonly prerelease: boolean;
}

/** A recipe being resolved, before it is frozen into a {@link ResolvedRecipe}. */
type Draft = {
    -readonly [K in keyof ResolvedRecipe]: ResolvedRecipe[K] extends ReadonlyArray<infer T> ? T[] : ResolvedRecipe[K];
};

/** A pending piece of work. */
interface WorkItem {
    namespace: string;
    name?: string;
    range?: string;
    repo?: string;
    location?: RefLocation;
    requestedBy: string;
    kind: DependencyKind;
    prerelease?: boolean;
    written: string;
    /** A dependency that named another repository by location, matched by identity. */
    remote?: {
        identity: string;
        url: string;
        provider?: string;
        /** A folder path copied from a host's file view, settled once the project has the repository. */
        browsed?: { path: string; range?: string };
        pins?: Record<string, IndexDependency>;
    };
}

/** Resolves requests and the whole dependency closure beneath them. */
export async function resolveWanted(requests: readonly WantedRequest[], context: ResolveContext): Promise<ResolveResult> {
    const resolved = new Map<string, Draft>();
    const heldBack = new Map<string, HeldBackVersion>();
    const missingRepos = new Map<string, MissingRepo & { requiredBy: Array<{ ref: string; requestedBy: string }> }>();
    const unreadable = new Set<string>();
    const cycles: string[][] = [];
    const parents = new Map<string, string>();
    const walked = new Map<string, string>();
    const walkedPins = new Set<string>();

    const queue: WorkItem[] = requests.map((request) => ({
        ...request,
        kind: request.kind ?? "subscribes",
        written: request.written ?? describeWanted(request),
    }));

    while (queue.length > 0) {
        const item = queue.shift() as WorkItem;

        if (item.repo !== undefined && !Object.hasOwn(context.repos, item.repo) && item.remote === undefined) {
            recordMissing(missingRepos, { name: item.repo, requiredBy: [{ ref: item.written, requestedBy: item.requestedBy }] });
            continue;
        }

        if (item.remote !== undefined) {
            const added = repoNamedByIdentity(context.repos, item.remote.identity);

            if (added === undefined) {
                recordMissing(missingRepos, {
                    name: proposeRepoName(context.repos, item.remote.identity),
                    url: item.remote.url,
                    identity: item.remote.identity,
                    ...(item.remote.provider === undefined ? {} : { provider: item.remote.provider }),
                    requiredBy: [{ ref: item.written, requestedBy: item.requestedBy }],
                });
                continue;
            }

            item.repo = added;

            if (item.remote.browsed !== undefined) {
                settleBrowsedItem(item, context.indexes.get(added));
            }
        }

        if (item.name === undefined) {
            queue.push(...expandNamespace(item, context));
            continue;
        }

        const recipe = resolveRecipe(item, context, resolved, heldBack);

        resolved.set(recipe.key, recipe);

        if (item.requestedBy !== PROJECT_HOLDER && !parents.has(recipe.key)) {
            parents.set(recipe.key, item.requestedBy);
        }

        // A version pinned for one holder declares dependencies of its own, which that holder's
        // copy needs; they are walked once per version.
        for (const pin of recipe.pins ?? []) {
            if (pin.version === recipe.version || walkedPins.has(`${recipe.key}@${pin.version}`)) {
                continue;
            }

            walkedPins.add(`${recipe.key}@${pin.version}`);

            const view = pinnedView(recipe, pin);
            const pinLists = (await safeLoad(context, view)) ?? view.declares;

            if (pinLists === undefined) {
                unreadable.add(recipe.key);
                continue;
            }

            queue.push(...dependencyRequests(pinLists, view, context));
        }

        if (walked.get(recipe.key) === recipe.version) {
            const cycle = findCycle(recipe.key, item.requestedBy, parents);

            if (cycle !== undefined) {
                cycles.push(cycle);
            }

            continue;
        }

        walked.set(recipe.key, recipe.version);

        const lists = (await safeLoad(context, recipe)) ?? recipe.declares;

        if (lists === undefined) {
            unreadable.add(recipe.key);
            continue;
        }

        queue.push(...dependencyRequests(lists, recipe, context));
    }

    await keepOnlyReachable(resolved, context);

    const ordered = sortKeys(resolved.keys()).map((key) => {
        const recipe = resolved.get(key) as Draft;

        recipe.requestedBy.sort();

        return recipe as ResolvedRecipe;
    });

    const held = sortKeys(heldBack.keys())
        .filter((key) => resolved.has(key))
        .map((key) => heldBack.get(key)!);
    const leftOut = context.usability.allLeftOut(context.indexes.keys());

    return {
        resolved: ordered,
        missingRepos: [...missingRepos.values()].sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)),
        unreadable: sortKeys(unreadable),
        cycles,
        ...(held.length === 0 ? {} : { heldBack: held }),
        ...(leftOut.length === 0 ? {} : { leftOut }),
    };
}

/** One request per entry a recipe's manifest lists, `depends` first. */
function dependencyRequests(lists: DependencyLists, parent: Draft, context: ResolveContext): WorkItem[] {
    return [
        ...lists.depends.map((written) => dependencyRequest(written, parent, "depends", context)),
        ...lists.subscribes.map((written) => dependencyRequest(written, parent, "subscribes", context)),
    ];
}

/**
 * A resolved recipe as it is at a version pinned for one holder: that version's hash, tag and
 * recorded lists, so its own manifest and dependencies are read.
 */
function pinnedView(recipe: Draft, pin: ResolvedPin): Draft {
    const { dependencies: _dependencies, variables: _variables, declares: _declares, ...rest } = recipe;

    return {
        ...rest,
        version: pin.version,
        hash: pin.hash,
        tag: pin.tag,
        ...(pin.dependencies === undefined ? {} : { dependencies: pin.dependencies }),
        ...(pin.variables === undefined ? {} : { variables: pin.variables }),
        ...(pin.declares === undefined ? {} : { declares: { depends: [...pin.declares.depends], subscribes: [...pin.declares.subscribes] } }),
    } as Draft;
}

/** A manifest's lists, or `undefined` when the loader cannot give them. */
async function safeLoad(context: ResolveContext, recipe: Draft): Promise<DependencyLists | undefined> {
    try {
        return await context.loadManifest(recipe as ResolvedRecipe);
    } catch {
        return undefined;
    }
}

/** The short name of the trusted repository with an identity. */
export function repoNamedByIdentity(repos: Readonly<Record<string, ResolverRepo>>, identity: string): string | undefined {
    return Object.entries(repos).find(([, entry]) => entry.identity === identity)?.[0];
}

/** A short name for a repository the project does not trust yet, from its identity, unique among those in use. */
export function proposeRepoName(repos: Readonly<Record<string, unknown>>, identity: string): string {
    const base = identitySegments(identity).at(-1) ?? "repository";

    if (!Object.hasOwn(repos, base)) {
        return base;
    }

    for (let suffix = 2; ; suffix += 1) {
        if (!Object.hasOwn(repos, `${base}-${suffix}`)) {
            return `${base}-${suffix}`;
        }
    }
}

/** The lists a published version records, when it records them. */
export function indexDependencyLists(version: IndexVersion | undefined): DependencyLists | undefined {
    if (version === undefined || (version.depends === undefined && version.subscribes === undefined)) {
        return undefined;
    }

    return { depends: version.depends ?? [], subscribes: version.subscribes ?? [] };
}

// ------------------------------------------------------------------------------- refs to wanted

/** The parts of a namespace, recipe or browsed repository ref the resolver uses. */
export function wantedOf(ref: SousRef): (Wanted & { browsed?: { path: string; range?: string } }) | undefined {
    if (ref.kind === "namespace") {
        return { namespace: ref.name, ...repoParts(ref.repo) };
    }

    if (ref.kind === "recipe") {
        const repo = ref.namespace?.repo ?? ref.repo;

        if (ref.namespace === undefined) {
            return undefined;
        }

        return { namespace: ref.namespace.name, name: ref.name, ...(ref.range === undefined ? {} : { range: ref.range }), ...repoParts(repo) };
    }

    if (ref.kind === "repo" && ref.browsed !== undefined) {
        return { namespace: "", ...repoParts(ref), browsed: { path: ref.browsed, ...(ref.range === undefined ? {} : { range: ref.range }) } };
    }

    return undefined;
}

/** A repository qualifier's short name and location. */
function repoParts(repo: RepoRef | undefined): Pick<Wanted, "repo" | "location"> {
    return {
        ...(repo?.name === undefined ? {} : { repo: repo.name }),
        ...(repo?.location === undefined ? {} : { location: repo.location }),
    };
}

/** How a request is written in messages. */
function describeWanted(wanted: Wanted): string {
    const key = wanted.name === undefined ? wanted.namespace : `${wanted.namespace}/${wanted.name}`;
    const qualifier = wanted.repo === undefined ? "" : `${wanted.repo}:`;

    return `${qualifier}${key}${wanted.range === undefined ? "" : `@${wanted.range}`}`;
}

// ------------------------------------------------------------------------------ dependencies

/**
 * Turns one `depends` or `subscribes` entry into work. A sibling ref resolves inside the declaring
 * recipe's repository. The range asked for is the one the index records for this version of the
 * parent ({@link recordedRange}), else the one the entry was written with.
 */
function dependencyRequest(written: string, parent: Draft, kind: DependencyKind, context: ResolveContext): WorkItem {
    const reading = settleDependency(written, parent, context);
    const base = { requestedBy: parent.key, kind, written: written.trim(), ...(parent.prerelease ? { prerelease: true } : {}) };
    const wanted = reading === undefined ? undefined : wantedOf(reading);

    if (wanted === undefined) {
        throw unsettledDependencyError(written, parent, context);
    }

    if (wanted.browsed !== undefined && wanted.location !== undefined) {
        return {
            namespace: "",
            ...base,
            remote: {
                identity: wanted.location.identity,
                url: wanted.location.url,
                provider: wanted.location.provider,
                browsed: wanted.browsed,
                ...(parent.dependencies === undefined ? {} : { pins: parent.dependencies }),
            },
        };
    }

    const key = wanted.name === undefined ? undefined : `${wanted.namespace}/${wanted.name}`;
    const pinned = key === undefined ? undefined : parent.dependencies?.[key];
    const range = wanted.name === undefined ? undefined : recordedRange(pinned, wanted.range);
    const target = { namespace: wanted.namespace, ...(wanted.name === undefined ? {} : { name: wanted.name }), ...(range === undefined ? {} : { range }) };

    if (wanted.location === undefined) {
        return { ...target, ...base, repo: wanted.repo ?? parent.repo };
    }

    return {
        ...target,
        ...base,
        remote: { identity: pinned?.repo ?? wanted.location.identity, url: wanted.location.url, provider: wanted.location.provider },
    };
}

/**
 * The one reading of a dependency: the only one, else the one the release recorded, else the one
 * the project's cached indexes publish. Nothing is fetched to find out.
 */
function settleDependency(written: string, parent: Draft, context: ResolveContext): SousRef | undefined {
    const readings = context.parseDependency(written);

    if (readings.length === 1) {
        return readings[0];
    }

    const confirmed = readings.filter((reading) => isConfirmedByRecord(reading, parent.dependencies));

    if (confirmed.length === 1) {
        return confirmed[0];
    }

    const known = readings.filter((reading) => knownLocally(reading, context));

    return known.length === 1 ? known[0] : undefined;
}

/** Whether what a version's index entry recorded confirms a reading of one of its dependencies. */
export function isConfirmedByRecord(candidate: SousRef, recorded: Record<string, IndexDependency> | undefined): boolean {
    const wanted = wantedOf(candidate);

    if (wanted === undefined) {
        return false;
    }

    const identity = wanted.location?.identity;
    const records = Object.entries(recorded ?? {}).filter(([, record]) => (identity === undefined ? record?.repo === undefined : record?.repo === identity));

    if (wanted.browsed !== undefined) {
        return identity !== undefined && records.length > 0;
    }

    if (wanted.name === undefined) {
        return records.some(([key]) => key.startsWith(`${wanted.namespace}/`));
    }

    return records.some(([key]) => key === `${wanted.namespace}/${wanted.name}`);
}

/** Whether a reading's repository is trusted and its cached index publishes what the reading names. */
function knownLocally(reading: SousRef, context: ResolveContext): boolean {
    const wanted = wantedOf(reading);

    if (wanted?.location === undefined) {
        return false;
    }

    const added = repoNamedByIdentity(context.repos, wanted.location.identity);
    const index = added === undefined ? undefined : context.indexes.get(added);

    if (index === undefined) {
        return false;
    }

    if (wanted.browsed !== undefined) {
        return settleBrowsed(wanted.browsed.path, index).length > 0;
    }

    return wanted.name === undefined ? Object.hasOwn(index.namespaces, wanted.namespace) : publishedOrRetired(index, `${wanted.namespace}/${wanted.name}`) !== undefined;
}

/**
 * What a browsed path names in an index: the deepest recipe whose folder holds it, else a
 * namespace when everything under the folder is one. The first segments are the branch.
 *
 * ```ts
 * settleBrowsed("main/recipes/workflow/alpha/skills", index); // [{ namespace: "workflow", name: "alpha" }]
 * ```
 */
export function settleBrowsed(browsed: string, index: IndexFile): Array<{ namespace: string; name?: string }> {
    const segments = browsed.split("/").filter((segment) => segment.length > 0);
    const recipes = Object.entries(index.recipes)
        .map(([key, recipe]) => ({ key, path: (recipe.path ?? "").replace(/^\.?\/+|\/+$/g, "") }))
        .filter((entry) => entry.path.length > 0);
    const found = new Map<string, { namespace: string; name?: string }>();

    for (let start = 1; start < segments.length; start += 1) {
        const folder = segments.slice(start).join("/");
        const deepest = recipes.filter((entry) => folder === entry.path || folder.startsWith(`${entry.path}/`)).sort((left, right) => right.path.length - left.path.length)[0];

        if (deepest !== undefined) {
            found.set(deepest.key, splitStoredKey(deepest.key));
        }
    }

    if (found.size > 0) {
        return [...found.values()];
    }

    for (let start = 1; start < segments.length; start += 1) {
        const folder = segments.slice(start).join("/");
        const namespaces = new Set(recipes.filter((entry) => entry.path.startsWith(`${folder}/`)).map((entry) => splitStoredKey(entry.key).namespace));

        if (namespaces.size === 1) {
            const [namespace] = namespaces;

            found.set(namespace, { namespace });
        }
    }

    return [...found.values()];
}

/** Settles a browsed path once the project has the repository it names. */
function settleBrowsedItem(item: WorkItem, index: IndexFile | undefined): void {
    const remote = item.remote as NonNullable<WorkItem["remote"]>;
    const browsed = remote.browsed as NonNullable<NonNullable<WorkItem["remote"]>["browsed"]>;
    const settled = index === undefined ? [] : settleBrowsed(browsed.path, index);
    let found = settled.length === 1 ? settled[0] : undefined;

    if (found === undefined) {
        // The folder may have moved since the release; the key it settled on then is recorded.
        const recorded = Object.keys(remote.pins ?? {}).filter((key) => remote.pins?.[key]?.repo === remote.identity);

        if (recorded.length === 1) {
            found = splitStoredKey(recorded[0]);
        }
    }

    if (found === undefined) {
        throw new ConfigError(
            `The dependency '${item.written}' names a folder, and the index of the repository at ${remote.url} ${settled.length === 0 ? "publishes no recipe there" : "publishes several recipes there"}.`,
            { details: [`It was required by the recipe '${item.requestedBy}'. Write the dependency as the recipe it means, such as '${remote.url}/<namespace>/<recipe>'.`] },
        );
    }

    const key = found.name === undefined ? undefined : `${found.namespace}/${found.name}`;
    const pinned = key === undefined ? undefined : remote.pins?.[key];

    item.namespace = found.namespace;
    item.name = found.name;
    item.range = found.name === undefined ? undefined : recordedRange(pinned, browsed.range);
}

/** The error for a dependency that reads more than one way with nothing to settle it. */
function unsettledDependencyError(written: string, parent: Draft, context: ResolveContext): ConfigError {
    const readings = context.parseDependency(written);

    return new ConfigError(`The dependency '${written.trim()}' of the recipe '${parent.key}' can be read ${readings.length} ways, and nothing says which one it means.`, {
        details: [
            `A release records which one it settled on in the index; the index of '${parent.repo}' records none for this version.`,
            "Release the recipe again with this version of sous, or write the dependency so it reads one way.",
        ],
    });
}

// ------------------------------------------------------------------------------- resolving

/** Expands a namespace request into one per recipe in it, fresh on every resolution. */
function expandNamespace(item: WorkItem, context: ResolveContext): WorkItem[] {
    const expanded: WorkItem[] = [];
    const seen = new Set<string>();
    let found = false;

    for (const [repoName, index] of context.indexes) {
        if ((item.repo !== undefined && repoName !== item.repo) || !Object.hasOwn(index.namespaces, item.namespace)) {
            continue;
        }

        found = true;

        for (const key of Object.keys(index.recipes)) {
            if (!key.startsWith(`${item.namespace}/`) || seen.has(key)) {
                continue;
            }

            seen.add(key);
            expanded.push({
                namespace: item.namespace,
                name: key.slice(item.namespace.length + 1),
                // A namespace subscription's range applies to every recipe in it: that is how the
                // built-in `core` subscription stays pinned to the running sous version.
                ...(item.range === undefined ? {} : { range: item.range }),
                ...(item.repo === undefined ? {} : { repo: item.repo }),
                requestedBy: item.requestedBy,
                kind: item.kind,
                written: item.written,
                ...(item.prerelease === undefined ? {} : { prerelease: item.prerelease }),
            });
        }
    }

    if (!found) {
        throw unknownRefError(item, context, "namespace");
    }

    return expanded;
}

/**
 * Resolves one recipe request, merging it with what is already resolved for the key. A recipe its
 * repository retired still resolves when it is named: its published versions are kept, so a
 * subscription or a dependency naming it keeps working. A namespace never reaches it.
 */
function resolveRecipe(item: WorkItem, context: ResolveContext, resolved: Map<string, Draft>, heldBack: Map<string, HeldBackVersion>): Draft {
    const key = `${item.namespace}/${item.name}`;
    const candidates: string[] = [];

    for (const [repoName, index] of context.indexes) {
        if ((item.repo === undefined || repoName === item.repo) && Object.hasOwn(index.recipes, key)) {
            candidates.push(repoName);
        }
    }

    // A published recipe wins over a retired one of the same name in another repository.
    if (candidates.length === 0) {
        for (const [repoName, index] of context.indexes) {
            if ((item.repo === undefined || repoName === item.repo) && publishedOrRetired(index, key) !== undefined) {
                candidates.push(repoName);
            }
        }
    }

    if (candidates.length === 0) {
        throw unknownRefError(item, context, "recipe");
    }

    if (candidates.length > 1) {
        throw ambiguousRefError(item, key, candidates);
    }

    const repo = candidates[0];
    const project = context.projectSettings?.(key, repo);
    const published = publishedOrRetired(context.indexes.get(repo) as IndexFile, key)!.entry;
    const previous = resolved.get(key);

    if (previous !== undefined && previous.repo !== repo) {
        throw new ConfigError(`The recipe '${key}' is being taken from two repositories at once: '${previous.repo}' and '${repo}'.`, {
            details: ["Qualify the refs that ask for it, so each one says which repository it means."],
        });
    }

    const ranges = [...(previous?.ranges ?? [])];
    // The project's most specific range setting decides what the project itself asks for.
    const range = item.requestedBy === PROJECT_HOLDER && project !== undefined && project.range !== "*" ? project.range : (item.range ?? "*");
    const known = ranges.findIndex((one) => one.range === range && one.requestedBy === item.requestedBy);

    if (known === -1) {
        ranges.push({ range, requestedBy: item.requestedBy, kind: item.kind });
    } else if (item.kind === "subscribes" && ranges[known]!.kind === "depends") {
        ranges[known] = { ...ranges[known]!, kind: "subscribes" };
    }

    const prerelease = (previous?.prerelease ?? false) || (item.prerelease ?? context.prerelease ?? false) || project?.prerelease === true;
    const limited = limitedTo(key, published, project, prerelease);
    const asked = [...ranges.map((one) => one.range), ...(project === undefined || project.range === "*" ? [] : [project.range])];
    const { entry, settled } = settleUsable(key, repo, limited, ranges, asked, prerelease, context, heldBack);
    const version = settled.version;
    const versionEntry = entry.versions[version];
    const declares = indexDependencyLists(versionEntry);
    const pins: ResolvedPin[] = Object.entries(settled.pins)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([holder, pinned]) => {
            const pinnedEntry = entry.versions[pinned];
            const pinnedDeclares = indexDependencyLists(pinnedEntry);

            return {
                holder,
                version: pinned,
                hash: pinnedEntry.hash,
                tag: pinnedEntry.tag,
                ...(pinnedEntry.dependencies === undefined ? {} : { dependencies: pinnedEntry.dependencies }),
                ...(pinnedEntry.variables === undefined ? {} : { variables: pinnedEntry.variables }),
                ...(pinnedDeclares === undefined ? {} : { declares: { depends: [...pinnedDeclares.depends], subscribes: [...pinnedDeclares.subscribes] } }),
            };
        });
    const requestedBy = [...(previous?.requestedBy ?? [])];

    if (!requestedBy.includes(item.requestedBy)) {
        requestedBy.push(item.requestedBy);
    }

    return {
        key,
        namespace: item.namespace,
        name: item.name as string,
        repo,
        identity: context.repos[repo]?.identity ?? repo,
        version,
        hash: versionEntry.hash,
        tag: versionEntry.tag,
        path: entry.path,
        ...(versionEntry.dependencies === undefined ? {} : { dependencies: versionEntry.dependencies }),
        ...(versionEntry.variables === undefined ? {} : { variables: versionEntry.variables }),
        ...(declares === undefined ? {} : { declares: { depends: [...declares.depends], subscribes: [...declares.subscribes] } }),
        kind: previous?.kind === "subscribes" || item.kind === "subscribes" ? "subscribes" : "depends",
        requestedBy,
        ranges,
        prerelease,
        ...(pins.length === 0 ? {} : { pins }),
    } as Draft;
}

/**
 * Settles a recipe's versions among those this Sous can use (`usability.ts`), and records in
 * `heldBack` the newest version in range it cannot use when that changes what is taken. A kept
 * version this Sous cannot use stops the resolve, as does a pinned one with nothing newer to take
 * instead; when no version is usable, `NoUsableVersionError` names the newest one in range.
 *
 * @param asked - Every range in force at once: each holder's, and the project's own setting.
 */
function settleUsable(
    key: string,
    repo: string,
    limited: IndexFile["recipes"][string],
    ranges: readonly HolderRange[],
    asked: readonly string[],
    prerelease: boolean,
    context: ResolveContext,
    heldBack: Map<string, HeldBackVersion>,
): { entry: IndexFile["recipes"][string]; settled: { version: string; pins: Record<string, string> } } {
    const usability = context.usability;
    const split = splitByUsability(limited.versions, context.usability.leftOut(repo, key), usability);
    const allowed = (version: string, within: readonly string[]): boolean => within.every((range) => semver.satisfies(version, range, { includePrerelease: true }));
    const stop = (version: string): never => {
        throw pinnedUnusableError({ key, version, reason: split.unusable.get(version)!, sousVersion: usability.sousVersion }, "build");
    };
    const keep = context.keep?.[key];

    // A kept version does not move, so one this Sous cannot use stops here while its ranges allow it.
    if (keep !== undefined && split.unusable.has(keep) && allowed(keep, asked)) {
        stop(keep);
    }

    for (const [holder, pinned] of Object.entries(context.keepPins?.[key] ?? {})) {
        const holderRanges = ranges.filter((one) => one.requestedBy === holder).map((one) => one.range);

        if (split.unusable.has(pinned) && allowed(pinned, holderRanges)) {
            stop(pinned);
        }
    }

    const entry = { ...limited, versions: split.usable };
    let settled: { version: string; pins: Record<string, string> };

    try {
        settled = settleVersions(key, entry, ranges, prerelease, keep, context.keepPins?.[key]);
    } catch (error) {
        const newest = error instanceof NoVersionSatisfiesError ? newestUnusable(split.unusable, asked, prerelease) : undefined;

        if (newest === undefined) {
            throw error;
        }

        throw new NoUsableVersionError(key, ranges, noUsableVersionMessage(key, newest, split.unusable.get(newest)!, usability.sousVersion));
    }

    const pinned = context.pinned?.[key];

    // A pinned version this Sous cannot use is never replaced by an older one.
    if (pinned !== undefined && split.unusable.has(pinned) && allowed(pinned, asked) && semver.valid(pinned) !== null && semver.lt(settled.version, pinned)) {
        stop(pinned);
    }

    const newest = keep === settled.version ? undefined : newestUnusable(split.unusable, asked, prerelease, settled.version);

    if (newest === undefined) {
        heldBack.delete(key);
    } else {
        const held = {
            key,
            repo,
            version: newest,
            reason: split.unusable.get(newest)!,
            using: settled.version,
            usingFormat: entry.versions[settled.version]?.manifestFormatVersion ?? 1,
            sousVersion: usability.sousVersion,
        };

        heldBack.set(key, { ...held, message: heldBackMessage(held) });
    }

    return { entry, settled };
}

/**
 * A recipe's published versions, narrowed to the project's range setting for it, so every holder's
 * range chooses among those only. With no project range, or `*`, the entry is returned as it is.
 *
 * ```ts
 * // versions 1.0.0, 1.5.0, 2.0.0; the namespace 'workflow' is set to "<2.0.0"
 * Object.keys(limitedTo(key, entry, { range: "<2.0.0", ... }, false).versions); // ["1.0.0", "1.5.0"]
 * ```
 */
function limitedTo(key: string, entry: IndexFile["recipes"][string], project: ProjectVersionSettings | undefined, prerelease: boolean): IndexFile["recipes"][string] {
    if (project === undefined || project.range === "*") {
        return entry;
    }

    const versions = Object.fromEntries(Object.entries(entry.versions).filter(([version]) => semver.satisfies(version, project.range, { includePrerelease: prerelease })));

    if (Object.keys(versions).length === 0) {
        const available = Object.keys(entry.versions)
            .sort((left, right) => semver.rcompare(left, right, { loose: true }))
            .join(", ");

        throw new NoVersionSatisfiesError(key, [{ range: project.range, requestedBy: PROJECT_HOLDER }], `No published version of '${key}' satisfies the range ${project.range}, which ${project.rangeFrom} sets.`, {
            details: [`Versions this repository publishes: ${available || "none"}.`, "Change the range with 'sous set range', or clear it with 'sous unset range'."],
        });
    }

    return { ...entry, versions };
}

/**
 * No published version of a recipe satisfies every range asked of it. It names the recipe and each
 * holder's range, so a caller can say which holders conflict.
 */
export class NoVersionSatisfiesError extends ConfigError {
    constructor(
        readonly key: string,
        readonly ranges: ReadonlyArray<{ readonly range: string; readonly requestedBy: string }>,
        message: string,
        options: { details: string[] },
    ) {
        super(message, options);
    }
}

/**
 * No version this Sous can use satisfies every range asked of a recipe, while a version it cannot
 * use does. The message names the newest such version and what it needs.
 */
export class NoUsableVersionError extends NoVersionSatisfiesError {
    constructor(key: string, ranges: ReadonlyArray<{ readonly range: string; readonly requestedBy: string }>, message: string) {
        super(key, ranges, message, { details: [] });
    }
}

/** One holder's range, and how it holds the recipe (`subscribes` when left out). */
type HolderRange = { readonly range: string; readonly requestedBy: string; readonly kind?: DependencyKind };

/**
 * The version a recipe takes, and the versions pinned for single holders (ADR 0023, decisions 4
 * and 5). When one version satisfies every holder's range, it is the only one: the kept version
 * while it fits, else the newest that does.
 *
 * Otherwise holders are told apart by how they hold the recipe. A recipe some holder reaches
 * through `subscribes` has one version in the project: the one every such holder's range allows
 * (kept while it fits, else the newest); when none does, that is a conflict, and the error names
 * those holders. When every holder reaches it through `depends`, the shared version is the one the
 * most holders' ranges allow, the kept one among those when it is one, else the newest. Each
 * `depends` holder whose range does not allow the shared version is pinned on its own: its kept pin
 * while its range allows it, else the newest its range allows. Holders are never grouped to save a
 * download.
 *
 * ```ts
 * // holders a (depends, "1.0.0") and b (depends, "2.0.0") of a recipe publishing 1.0.0 and 2.0.0:
 * settleVersions(key, entry, ranges, false); // { version: "2.0.0", pins: { a: "1.0.0" } }
 * ```
 */
export function settleVersions(
    key: string,
    entry: IndexFile["recipes"][string],
    ranges: readonly HolderRange[],
    prerelease: boolean,
    keep?: string,
    keepPins?: Readonly<Record<string, string>>,
): { version: string; pins: Record<string, string> } {
    let conflict: NoVersionSatisfiesError;

    try {
        return { version: pickVersion(key, entry, ranges, prerelease, keep), pins: {} };
    } catch (error) {
        if (!(error instanceof NoVersionSatisfiesError)) {
            throw error;
        }

        conflict = error;
    }

    const holders = new Map<string, { ranges: HolderRange[]; subscribes: boolean }>();

    for (const one of ranges) {
        const holder = holders.get(one.requestedBy) ?? { ranges: [], subscribes: false };

        holder.ranges.push(one);
        holder.subscribes ||= one.kind !== "depends";
        holders.set(one.requestedBy, holder);
    }

    const sharing = [...holders.values()].filter((holder) => holder.subscribes);
    const allows = (version: string, holder: { ranges: readonly HolderRange[] }): boolean =>
        holder.ranges.every(({ range }) => semver.satisfies(version, range, { includePrerelease: prerelease }));
    let version: string;

    if (sharing.length > 0) {
        version = pickVersion(key, entry, sharing.flatMap((holder) => holder.ranges), prerelease, keep);
    } else {
        const published = Object.keys(entry.versions).filter((one) => prerelease || entry.versions[one].prerelease !== true);
        const counted = published.map((one) => ({ version: one, count: [...holders.values()].filter((holder) => allows(one, holder)).length }));
        const most = Math.max(0, ...counted.map((one) => one.count));

        if (most === 0) {
            throw conflict;
        }

        const best = counted.filter((one) => one.count === most).map((one) => one.version);

        version = keep !== undefined && best.includes(keep) ? keep : best.sort((left, right) => semver.rcompare(left, right, { loose: true }))[0]!;
    }

    const pins: Record<string, string> = {};

    for (const [name, holder] of holders) {
        if (!holder.subscribes && !allows(version, holder)) {
            pins[name] = pickVersion(key, entry, holder.ranges, prerelease, keepPins?.[name]);
        }
    }

    return { version, pins };
}

/** The highest published version satisfying every range at once; prereleases only when opted into. */
export function pickVersion(key: string, entry: IndexFile["recipes"][string], ranges: ReadonlyArray<{ range: string; requestedBy: string }>, prerelease: boolean, keep?: string): string {
    const published = Object.keys(entry.versions);
    let candidates = prerelease ? published : published.filter((version) => entry.versions[version].prerelease !== true);

    for (const { range } of ranges) {
        candidates = candidates.filter((version) => semver.satisfies(version, range, { includePrerelease: prerelease }));
    }

    if (keep !== undefined && Object.hasOwn(entry.versions, keep) && ranges.every(({ range }) => semver.satisfies(keep, range, { includePrerelease: true }))) {
        return keep;
    }

    const best = semver.maxSatisfying(candidates, "*", { includePrerelease: prerelease });

    if (best !== null) {
        return best;
    }

    const asked = ranges.map(({ range, requestedBy }) => `  ${range} (required by ${requestedBy})`);
    const available = [...published].sort((left, right) => semver.rcompare(left, right, { loose: true })).join(", ");

    throw new NoVersionSatisfiesError(key, ranges, `No published version of '${key}' satisfies what was asked for.`, {
        details: [
            `Version ${ranges.length === 1 ? "range" : "ranges"} asked for:`,
            ...asked,
            `Versions this repository publishes: ${available}.`,
            ...(prerelease ? [] : ["Prerelease versions were not considered. A subscription may opt into them with 'prerelease: true', and 'sous subscribe' with '--prerelease'."]),
        ],
    });
}

/**
 * A ref that no trusted repository publishes. It is told apart from {@link NoVersionSatisfiesError}
 * (the recipe exists, but no version fits), so the resolver service can read the indexes upstream
 * once and try again: a recipe released moments ago is missing only from a cached copy (#133).
 */
export class UnknownRefError extends ConfigError {
    constructor(
        readonly what: "namespace" | "recipe",
        readonly written: string,
        message: string,
        options: { details: string[] },
    ) {
        super(message, options);
    }
}

/**
 * The error for a ref no trusted repository publishes. It says which indexes were checked just now
 * and which were cached copies, and suggests adding a repository only when it could be another one.
 *
 * ```text
 * Error: None of this project's repositories publishes the recipe 'acme/gadget'.
 *   Checked just now: the-pantry, recipes.
 *   Check the spelling, or run 'sous repo search gadget' to look for it. If a repository this project
 *     has not added publishes it, add that one with 'sous repo add <url>'.
 * ```
 */
function unknownRefError(item: WorkItem, context: ResolveContext, what: "namespace" | "recipe"): UnknownRefError {
    const searched = [...context.indexes.keys()];
    const index = item.repo === undefined ? undefined : context.indexes.get(item.repo);
    const search = what === "namespace" ? item.namespace : (item.name ?? item.namespace);

    if (searched.length === 0) {
        return new UnknownRefError(what, item.written, `No repository publishes the ${what} '${item.written}', because this project has added none yet.`, {
            details: [
                ...(item.requestedBy === PROJECT_HOLDER ? [] : [`It was required by the recipe '${item.requestedBy}'.`]),
                "Add the repository that publishes it with 'sous repo add <url>', then try again.",
            ],
        });
    }

    const checked = context.checkedNow;
    const now = checked === undefined ? [] : searched.filter((name) => checked.has(name));
    const cached = searched.filter((name) => !now.includes(name));
    const details = [
        ...(now.length === 0 ? [] : [`Checked just now: ${now.join(", ")}.`]),
        ...(cached.length === 0
            ? []
            : [
                  checked === undefined
                      ? `Searched the copies of these indexes that sous already had: ${cached.join(", ")}.`
                      : `Could not be checked just now, so the copies of their indexes that sous already had were searched: ${cached.join(", ")}.`,
              ]),
        ...(item.requestedBy === PROJECT_HOLDER ? [] : [`It was required by the recipe '${item.requestedBy}'.`]),
        ...(index === undefined
            ? []
            : [`The repository '${item.repo}' publishes: ${Object.keys(index.recipes).length === 0 ? "nothing yet" : sortKeys(Object.keys(index.recipes)).join(", ")}.`]),
        item.repo === undefined
            ? `Check the spelling, or run 'sous repo search ${search}' to look for it. If a repository this project has not added publishes it, add that one with 'sous repo add <url>'.`
            : `Check the spelling, or run 'sous repo search ${search}' to look for it.`,
    ];

    return new UnknownRefError(what, item.written, `None of this project's repositories publishes the ${what} '${item.written}'.`, { details });
}

/** The error for a ref more than one repository publishes; sous never picks a winner. */
function ambiguousRefError(item: WorkItem, key: string, repos: readonly string[]): ConfigError {
    const range = item.range === undefined || item.range === "*" ? "" : `@${item.range}`;

    return new ConfigError(`The ref '${key}' is published by more than one added repository: ${repos.join(", ")}.`, {
        details: [
            ...(item.requestedBy === PROJECT_HOLDER ? [] : [`It was required by the recipe '${item.requestedBy}'.`]),
            "Say which repository you mean by qualifying the ref with its name:",
            ...repos.map((repo) => `  ${repo}:${key}${range}`),
        ],
    });
}

/** Records one more reason a repository is needed. */
function recordMissing(into: Map<string, MissingRepo & { requiredBy: Array<{ ref: string; requestedBy: string }> }>, missing: MissingRepo & { requiredBy: Array<{ ref: string; requestedBy: string }> }): void {
    const existing = into.get(missing.name);

    if (existing === undefined) {
        into.set(missing.name, missing);
        return;
    }

    for (const entry of missing.requiredBy) {
        if (!existing.requiredBy.some((known) => known.ref === entry.ref && known.requestedBy === entry.requestedBy)) {
            existing.requiredBy.push(entry);
        }
    }
}

/** The chain of recipes from a recipe back to itself, or `undefined`. A cycle is reported, never an error. */
function findCycle(key: string, from: string, parents: Map<string, string>): string[] | undefined {
    if (from === PROJECT_HOLDER) {
        return undefined;
    }

    const chain = [key];
    const guard = new Set<string>();
    let current: string | undefined = from;

    while (current !== undefined && current !== PROJECT_HOLDER) {
        chain.push(current);

        if (current === key) {
            return chain.reverse();
        }

        if (guard.has(current)) {
            return undefined;
        }

        guard.add(current);
        current = parents.get(current);
    }

    return undefined;
}

/**
 * Drops every resolved recipe the settled closure no longer reaches, and trims holders and ranges.
 * A recipe walked at one version and narrowed to another by a later holder leaves behind what the
 * first version declared; this second walk, over the versions settled on, keeps only what is
 * reached. Versions are not re-picked.
 */
async function keepOnlyReachable(resolved: Map<string, Draft>, context: ResolveContext): Promise<void> {
    const holders = new Map<string, Map<string, DependencyKind>>();
    // A version pinned for one holder is walked once that holder is reached: `[key, holder]`.
    const pinQueue: Array<[string, string]> = [];
    const declare = (parent: string, child: string, kind: DependencyKind): boolean => {
        const existing = holders.get(child);

        if (existing?.has(parent) !== true && resolved.get(child)?.pins?.some((pin) => pin.holder === parent) === true) {
            pinQueue.push([child, parent]);
        }

        if (existing === undefined) {
            holders.set(child, new Map([[parent, kind]]));
            return true;
        }

        const previous = existing.get(parent);

        existing.set(parent, previous === "subscribes" || kind === "subscribes" ? "subscribes" : kind);

        return false;
    };
    const queue: string[] = [];
    const declareTargets = (lists: DependencyLists, holder: Draft, key: string): void => {
        for (const [kind, refs] of [
            ["depends", lists.depends],
            ["subscribes", lists.subscribes],
        ] as Array<[DependencyKind, readonly string[]]>) {
            for (const written of refs) {
                for (const target of dependencyTargets(written, holder, context, resolved)) {
                    if (resolved.has(target) && declare(key, target, kind)) {
                        queue.push(target);
                    }
                }
            }
        }
    };

    for (const recipe of resolved.values()) {
        if (recipe.requestedBy.includes(PROJECT_HOLDER) && declare(PROJECT_HOLDER, recipe.key, "subscribes")) {
            queue.push(recipe.key);
        }

        // A recipe one of the project's own recipes requests is held by it, with the kind it asked for.
        for (const holder of recipe.requestedBy) {
            if (holder !== PROJECT_HOLDER && context.outsideHolders?.has(holder) === true) {
                const kind = recipe.ranges.find((entry) => entry.requestedBy === holder)?.kind ?? "subscribes";

                if (declare(holder, recipe.key, kind)) {
                    queue.push(recipe.key);
                }
            }
        }
    }

    while (queue.length > 0 || pinQueue.length > 0) {
        if (queue.length === 0) {
            const [key, holder] = pinQueue.shift() as [string, string];
            const recipe = resolved.get(key) as Draft;
            const pin = recipe.pins?.find((one) => one.holder === holder) as ResolvedPin;
            const view = pinnedView(recipe, pin);
            const lists = (await safeLoad(context, view)) ?? view.declares;

            if (lists !== undefined) {
                declareTargets(lists, view, key);
            }

            continue;
        }

        const key = queue.shift() as string;
        const recipe = resolved.get(key);

        if (recipe === undefined) {
            continue;
        }

        const lists = (await safeLoad(context, recipe)) ?? recipe.declares;

        if (lists === undefined) {
            for (const other of resolved.values()) {
                if (other.requestedBy.includes(key) && declare(key, other.key, other.kind)) {
                    queue.push(other.key);
                }
            }

            continue;
        }

        declareTargets(lists, recipe, key);
    }

    for (const [key, recipe] of [...resolved]) {
        const reached = holders.get(key);

        if (reached === undefined) {
            resolved.delete(key);
            continue;
        }

        recipe.requestedBy = [...reached.keys()];
        recipe.ranges = recipe.ranges.filter((entry) => reached.has(entry.requestedBy));
        recipe.kind = [...reached.values()].includes("subscribes") ? "subscribes" : "depends";

        const pins = (recipe.pins ?? []).filter((pin) => reached.has(pin.holder));

        if (pins.length === 0) {
            delete (recipe as Partial<Draft>).pins;
        } else {
            recipe.pins = pins;
        }
    }
}

/** The resolved keys one dependency of a recipe reaches, the way the walk reached them. */
function dependencyTargets(written: string, holder: Draft, context: ResolveContext, resolved: Map<string, Draft>): string[] {
    let item: WorkItem;

    try {
        item = dependencyRequest(written, holder, "depends", context);

        if (item.remote?.browsed !== undefined) {
            const added = repoNamedByIdentity(context.repos, item.remote.identity);

            settleBrowsedItem(item, added === undefined ? undefined : context.indexes.get(added));
        }
    } catch {
        return [];
    }

    return item.name === undefined ? [...resolved.keys()].filter((key) => key.startsWith(`${item.namespace}/`)) : [`${item.namespace}/${item.name}`];
}
