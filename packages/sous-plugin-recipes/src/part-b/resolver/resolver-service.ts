/**
 * `recipes.resolver`: resolving the project's requests against the indexes of the repositories it
 * trusts, and which locked recipes the subscriptions switched on here reach.
 */

import type { CheckSwitchSource, ServiceContext } from "@sous-io/sous-plugin-api";
import type { IndexFile, Lockfile } from "@sous-io/sous-plugin-formats/types";
import type { NamedRef, SousRef } from "@sous-io/sous-plugin-refs/types";
import type { ProjectActiveRecipe, RecipeRequest, RecipesResolver, ResolvedRecipe, ResolveOptions, ResolveResult, SubscriptionEntry } from "../../types.js";
import { PROJECT_HOLDER, PROJECT_RECIPES_REPO } from "../constants.js";
import { mapLinkedRecipes, type LinkedRecipe } from "../fetch/linked-recipes.js";
import { ensureInStore, storeKeyOf } from "../fetch/restore.js";
import { resolvedAtPin } from "../../part-a/util.js";
import { trustedRepos } from "../lock/lock-service.js";
import { restoredLabel } from "../lock/lockfile-ops.js";
import { plainSubscriptionKey, reachability } from "../lock/reachable.js";
import { enabledSubscriptions, sortKeys } from "../support.js";
import type { PartBRuntime } from "../runtime.js";
import { projectRecipesOf } from "../project/project-recipes.js";
import { NoVersionSatisfiesError, resolveWanted, UnknownRefError, wantedOf, type DependencyLists, type ProjectVersionSettings, type ResolverRepo, type WantedRequest } from "./resolve.js";
import { createVersionUsability, sousVersionFacts, type IndexSource, type VersionUsability } from "./usability.js";

/** `recipes.resolver`. */
export class ResolverService implements RecipesResolver {
    private readonly linked = new Map<string, Promise<Map<string, LinkedRecipe>>>();
    /** The upstream reads made after a miss in this run, by the sorted repository names. */
    private readonly upstream = new Map<string, Promise<{ found: Map<string, IndexFile>; checked: Set<string> }>>();

    constructor(
        private readonly ctx: ServiceContext,
        private readonly runtime: PartBRuntime,
    ) {}

    async resolve(requests: readonly RecipeRequest[], options: ResolveOptions = {}): Promise<ResolveResult> {
        let result = await this.resolveOnce(requests, options);

        if (options.download !== true) {
            return result;
        }

        // The index does not always say what a version depends on; then its manifest is read from
        // the store, so a recipe not downloaded yet is downloaded and everything resolved again.
        // Each recipe is tried once.
        const tried = new Set<string>();
        const downloaded: string[] = [];
        const failures = new Map<string, string>();

        for (;;) {
            const waiting = result.unreadable.filter((key) => !tried.has(key));

            if (waiting.length === 0) {
                break;
            }

            const got = await this.download(result.resolved, waiting, tried, failures);

            if (got.length === 0) {
                break;
            }

            downloaded.push(...got);
            result = await this.resolveOnce(requests, options);
        }

        const unreadable = new Set(result.unreadable);

        return {
            ...result,
            downloaded: sortKeys(new Set(downloaded)),
            downloadFailures: sortKeys(failures.keys())
                .filter((key) => unreadable.has(key))
                .map((key) => ({ key, reason: failures.get(key)! })),
        };
    }

    /**
     * Downloads every version of the given resolved recipes that the store lacks: the shared
     * version, then each version pinned for one holder alone. Returns what was downloaded, labelled
     * as a restore labels it; a recipe that could not be downloaded gets its reason in `failures`.
     */
    private async download(resolved: readonly ResolvedRecipe[], keys: readonly string[], tried: Set<string>, failures: Map<string, string>): Promise<string[]> {
        const trusted = trustedRepos(this.ctx);
        const downloaded: string[] = [];
        const deps = {
            store: this.ctx.services.get("recipes.store"),
            cache: this.runtime.indexCore(),
            hosts: this.ctx.entities.list("repository-host"),
            context: this.runtime.hostContext(),
            freshnessSeconds: this.ctx.config.get<{ freshnessSeconds?: number }>("store")?.freshnessSeconds,
        };

        for (const key of keys) {
            tried.add(key);

            const recipe = resolved.find((entry) => entry.key === key);
            const repo = recipe === undefined ? undefined : trusted[recipe.repo];

            if (recipe === undefined || repo === undefined) {
                continue;
            }

            const versions: Array<{ version: ResolvedRecipe; holder?: string }> = [{ version: recipe }, ...(recipe.pins ?? []).map((pin) => ({ version: resolvedAtPin(recipe, pin), holder: pin.holder }))];

            for (const { version, holder } of versions) {
                try {
                    const outcome = await ensureInStore(
                        {
                            key,
                            entry: { repo: version.repo, version: version.version, hash: version.hash, requestedBy: version.requestedBy, kind: version.kind },
                            repo: version.repo,
                            url: repo.url,
                            identity: version.identity,
                            ...(repo.provider === undefined ? {} : { provider: repo.provider }),
                        },
                        deps,
                    );

                    if (outcome.downloaded) {
                        const label = restoredLabel(key, { version: version.version, hash: version.hash, ...(holder === undefined ? {} : { holder }) });

                        downloaded.push(label);
                        // The next restore reports it as restored, as it does what the config build fetched.
                        this.runtime.noteFetched([label]);
                    }
                } catch (error) {
                    failures.set(key, error instanceof Error ? error.message : String(error));
                }
            }
        }

        return downloaded;
    }

    /** One resolve, downloading nothing. */
    private async resolveOnce(requests: readonly RecipeRequest[], options: ResolveOptions): Promise<ResolveResult> {
        const trusted = trustedRepos(this.ctx);
        const repos: Record<string, ResolverRepo> = {};

        for (const [name, entry] of Object.entries(trusted)) {
            const identity = this.runtime.tryIdentity(entry.url);

            if (identity !== undefined) {
                repos[name] = { url: entry.url, identity, ...(entry.provider === undefined ? {} : { provider: entry.provider }) };
            }
        }

        const wanted: WantedRequest[] = [];

        for (const request of requests) {
            const parts = wantedOf(request.ref);

            if (parts === undefined) {
                continue;
            }

            wanted.push({
                ...parts,
                ...(request.range !== undefined && parts.range === undefined ? { range: request.range } : {}),
                requestedBy: request.requestedBy,
                ...(request.kind === undefined ? {} : { kind: request.kind }),
                ...(request.prerelease === undefined ? {} : { prerelease: request.prerelease }),
                written: this.format(request),
            });
        }

        const outsideHolders = new Set(this.projectRecipes().map((recipe) => recipe.id));
        const projectSettings = this.projectSettings();
        const usability = this.usability(repos, options.checks ?? { env: this.ctx.env });
        const pinned = this.pinnedVersions();
        const run = (indexes: ReadonlyMap<string, IndexFile>, checkedNow?: ReadonlySet<string>): Promise<ResolveResult> =>
            resolveWanted(wanted, {
                indexes,
                repos,
                usability,
                ...(pinned === undefined ? {} : { pinned }),
                ...(projectSettings === undefined ? {} : { projectSettings }),
                ...(outsideHolders.size === 0 ? {} : { outsideHolders }),
                loadManifest: (recipe) => this.loadManifest(recipe),
                parseDependency: (written) => this.parseDependency(written),
                ...(options.prerelease === undefined ? {} : { prerelease: options.prerelease }),
                ...(options.keep === undefined ? {} : { keep: options.keep }),
                ...(options.keepPins === undefined ? {} : { keepPins: options.keepPins }),
                ...(checkedNow === undefined ? {} : { checkedNow }),
            });

        if (options.indexes !== undefined) {
            return run(options.indexes);
        }

        const names = Object.keys(repos);
        const latest = options.latest === true;
        const read = await this.indexes(names, latest, options.quiet === true);

        try {
            return await run(read.found, latest ? read.checked : undefined);
        } catch (error) {
            // A recipe or version released moments ago is missing only from a cached copy of the
            // index (#133): read every index upstream once, and try again before reporting it.
            if (latest || !(error instanceof UnknownRefError || error instanceof NoVersionSatisfiesError)) {
                throw error;
            }

            const fresh = await this.readUpstreamOnce(names, options.quiet === true);

            return run(fresh.found, fresh.checked);
        }
    }

    /**
     * Which versions this Sous can use: the running Sous's version, whether Sous version checks are
     * skipped (read from `checks`), and the versions each repository's index left out as unreadable in this process
     * (`formats.ignored`), matched to the repository by where its index was read from.
     */
    private usability(repos: Readonly<Record<string, ResolverRepo>>, checks: CheckSwitchSource): VersionUsability {
        const sources: Record<string, IndexSource> = {};

        for (const [name, repo] of Object.entries(repos)) {
            sources[name] = { name, url: repo.url, identity: repo.identity, cacheFile: this.runtime.indexCore().indexPath(repo.identity) };
        }

        const ignored = this.ctx.services.has("formats.ignored") ? this.ctx.services.get("formats.ignored") : undefined;

        return createVersionUsability({
            ...sousVersionFacts(this.runtime.host.engine, checks),
            sources,
            ignored: () => ignored?.all() ?? [],
        });
    }

    /** The versions the project's lockfile pins, by key, or `undefined` when there is no lock service (a stand-in engine). */
    private pinnedVersions(): Record<string, string> | undefined {
        if (!this.ctx.services.has("recipes.lock")) {
            return undefined;
        }

        const lockfile = this.ctx.services.get("recipes.lock").read();

        return Object.fromEntries(Object.entries(lockfile.recipes).map(([key, entry]) => [key, entry.version]));
    }

    /**
     * The project's own range and prerelease settings for a recipe, from `recipes.versions`, or
     * `undefined` when that service is not there (a stand-in engine).
     */
    private projectSettings(): ((key: string, repo: string) => ProjectVersionSettings) | undefined {
        if (!this.ctx.services.has("recipes.versions")) {
            return undefined;
        }

        const versions = this.ctx.services.get("recipes.versions");
        const noHolders = { recipes: {} };

        return (key, repo) => {
            const range = versions.range(key, { lockfile: noHolders, repo });

            return { range: range.value, rangeFrom: versions.describeSource(range.source), prerelease: versions.prerelease(key).value };
        };
    }

    /**
     * The indexes read upstream, once per set of repositories in this run, so a ref that is truly
     * missing costs one read per repository, however many resolves ask for it.
     */
    private readUpstreamOnce(names: readonly string[], quiet: boolean): Promise<{ found: Map<string, IndexFile>; checked: Set<string> }> {
        const key = sortKeys(names).join("\n");
        let read = this.upstream.get(key);

        if (read === undefined) {
            read = this.indexes(names, true, quiet);
            this.upstream.set(key, read);
        }

        return read;
    }

    async resolveSubscriptions(options: ResolveOptions = {}): Promise<ResolveResult> {
        const subscriptions = enabledSubscriptions(this.ctx.config.get<Record<string, SubscriptionEntry>>("subscriptions"));

        return this.resolve([...sortKeys(Object.keys(subscriptions)).map((key) => this.subscriptionRequest(key)), ...this.projectRequests()], options);
    }

    projectRequests(): RecipeRequest[] {
        const recipes = this.projectRecipes();
        const own = new Set(recipes.map((recipe) => recipe.id));
        const ownNamespaces = new Set(recipes.map((recipe) => recipe.namespace));
        const requests: RecipeRequest[] = [];

        for (const recipe of recipes) {
            for (const [kind, entries] of [
                ["depends", recipe.manifest.depends ?? []],
                ["subscribes", recipe.manifest.subscribes ?? []],
            ] as const) {
                for (const written of entries) {
                    const readings = this.parseDependency(written).filter((ref): ref is NamedRef => ref.kind === "namespace" || ref.kind === "recipe");
                    // A bare `namespace/recipe` means the project's own recipe first.
                    const ownReading = readings.find((ref) => namesOwn(ref, own, ownNamespaces));

                    if (ownReading !== undefined || readings.length === 0) {
                        continue;
                    }

                    requests.push({ ref: readings[0]!, requestedBy: recipe.id, kind });
                }
            }
        }

        return requests;
    }

    /** The project's own recipes in force (`recipes.project`). */
    private projectRecipes(): ProjectActiveRecipe[] {
        return projectRecipesOf(this.ctx.entities);
    }

    subscriptionRequest(key: string): RecipeRequest {
        const entry = this.ctx.config.get<Record<string, SubscriptionEntry>>("subscriptions")?.[key] ?? {};
        const format = this.ctx.services.get("refs.format");

        return {
            ref: format.parseNamedRef(key, "config"),
            ...(entry.range === undefined ? {} : { range: entry.range }),
            ...(entry.prerelease === true ? { prerelease: true } : {}),
            requestedBy: PROJECT_HOLDER,
            kind: "subscribes" as const,
        };
    }

    reachable(lockfile: Lockfile): string[] {
        return reachability({
            lockfile,
            subscriptions: this.ctx.config.get("subscriptions"),
            repos: this.ctx.config.get("repos"),
            keyOf: (key) => this.keyOf(key),
            projectRecipes: this.projectRecipes().map((recipe) => recipe.id),
        }).reached;
    }

    /** The stored key a subscription key names. */
    keyOf(subscription: string): string {
        try {
            const format = this.ctx.services.get("refs.format");

            return format.key(format.parseNamedRef(subscription, "config"));
        } catch {
            return plainSubscriptionKey(subscription);
        }
    }

    /**
     * The index of every trusted repository that can be read; one that cannot is left out. With
     * `latest`, `checked` names the repositories whose index was read upstream just now.
     */
    private async indexes(names: readonly string[], latest: boolean, quiet: boolean): Promise<{ found: Map<string, IndexFile>; checked: Set<string> }> {
        const cache = this.ctx.services.get("recipes.index-cache");
        const found = new Map<string, IndexFile>();
        const checked = new Set<string>();

        for (const name of sortKeys(names)) {
            try {
                const read = await cache.get(name, { latest });

                // Upstream failed and the cached copy answers instead: say so, once per repository.
                if (read.source === "stale" && !quiet && cache.firstStaleNotice(name)) {
                    const problem = read.problem;

                    this.runtime.host.reporter.problem(
                        `Sous could not check the repository '${name}' for updates, so it is using the copy of its index that it already had.`,
                        problem === undefined ? {} : { cause: problem },
                    );
                }

                found.set(name, read.index);

                if (latest && read.source !== "stale") {
                    checked.add(name);
                }
            } catch {
                const cached = cache.cached(name);

                if (cached !== undefined) {
                    found.set(name, cached.index);
                }
            }
        }

        return { found, checked };
    }

    /** A resolved recipe's lists from its files: a linked checkout, else the store. */
    private async loadManifest(recipe: ResolvedRecipe): Promise<DependencyLists | undefined> {
        const manifests = this.ctx.services.get("formats.manifests");
        const link = this.ctx.services.get("recipes.links").get(recipe.repo);

        if (link !== undefined) {
            let map = this.linked.get(link.path);

            if (map === undefined) {
                map = mapLinkedRecipes(link.path, manifests, this.ctx.services.get("recipes.finder"));
                this.linked.set(link.path, map);
            }

            const found = (await map).get(recipe.key);

            if (found !== undefined) {
                return { depends: found.manifest.depends ?? [], subscribes: found.manifest.subscribes ?? [] };
            }
        }

        const hit = await this.ctx.services.get("recipes.store").get(storeKeyOf(recipe.key, recipe.identity, recipe.version));

        if (hit === undefined) {
            return undefined;
        }

        const manifest = await manifests.readRecipe(hit.dir);

        return manifest === undefined ? undefined : { depends: manifest.manifest.depends ?? [], subscribes: manifest.manifest.subscribes ?? [] };
    }

    /** Every reading of a dependency as a manifest wrote it. */
    private parseDependency(written: string): SousRef[] {
        try {
            return this.ctx.services.get("refs.resolver").resolveSync({ input: written, from: "manifest", lookups: false, refusedIsEmpty: true }).refs;
        } catch {
            return [];
        }
    }

    /** How a request is written in messages. */
    private format(request: RecipeRequest): string {
        try {
            return this.ctx.services.get("refs.format").format(request.ref);
        } catch {
            return request.ref.name;
        }
    }
}

/**
 * Whether a reading of a project recipe's dependency names one of the project's own recipes: one
 * qualified `project:`, or one with no repository whose key (or namespace) the project has.
 */
function namesOwn(ref: NamedRef, own: ReadonlySet<string>, ownNamespaces: ReadonlySet<string>): boolean {
    const repo = ref.kind === "namespace" ? ref.repo : (ref.namespace?.repo ?? ref.repo);

    if (repo?.name === PROJECT_RECIPES_REPO) {
        return true;
    }

    if (repo !== undefined) {
        return false;
    }

    return ref.kind === "namespace" ? ownNamespaces.has(ref.name) : ref.namespace !== undefined && own.has(`${ref.namespace.name}/${ref.name}`);
}
