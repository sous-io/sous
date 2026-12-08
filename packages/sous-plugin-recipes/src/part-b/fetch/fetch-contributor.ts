/**
 * The `recipes.fetch` contributor: while the config is built, it makes sure every
 * locked recipe the subscriptions switched on here reach has its files on disk, downloading
 * what the store lacks, and adds one `active-recipe` entity for each, so their config layers,
 * plugins and content join the loop. Downloads are cached in the store, so later passes and later
 * runs find them already there. When something cannot be downloaded, building the config fails
 * and says what (unless the plugin option `fetch.missing` is `skip`).
 *
 * A locked recipe with the same key as one of the project's own recipes (`recipes.project`) is
 * replaced by it: it keeps its pin, and is not made active (`replacedByProject`). The recipes the
 * project's own recipes need from other repositories are reached through them, as a subscription's
 * dependencies are.
 *
 * Only a command that reads recipe files downloads them (an intent that declares
 * `needsRecipeFiles`, or a command the front end could not read before the build). Any other
 * command (help, the version, `repo list`, `subscription list`) uses the recipe files already on
 * this machine and leaves out the rest without a word, so it works offline and without credentials.
 */

import fs from "node:fs";
import path from "node:path";
import type { ConfigBuilder, ContributorDefinition } from "@sous-io/sous-plugin-api";
import type { FormatsManifests, Lockfile, RecipeManifest } from "@sous-io/sous-plugin-formats/types";
import type { LockedActiveRecipe, ReplacedRecipe, RepoEntry, RepositoryHostEntity, StoreSettings, SubscriptionEntry } from "../../types.js";
import { BUILT_IN_ADDED_BY, CONTRIBUTORS, CORE_RECIPE_KEY, LOCKFILE_NAME, SOUS_REPO_IDENTITY, PROJECT_RECIPES_REPO } from "../constants.js";
import { emptyLockfile, keysHeldBySubscription, lockedVersions, restoredLabel } from "../lock/lockfile-ops.js";
import { mergeLockfiles, overrideLockfilePath } from "../lock/override-lock.js";
import { plainSubscriptionKey, reachability } from "../lock/reachable.js";
import { LinksFiles } from "../links/links-service.js";
import type { PartBRuntime } from "../runtime.js";
import { messageOf, splitStoredKey } from "../support.js";
import { mapLinkedRecipes, type LinkedRecipe } from "./linked-recipes.js";
import { byIndexRead, describeFailures, downloadFailureError, type RecipeFailure } from "./download-failures.js";
import { ensureInStore, findInStore } from "./restore.js";
import { notInForceAfterMove, trustedWithMoved } from "../moved/moved.js";

/** This plugin's options, under `plugins.options."@sous-io/sous-plugin-recipes"`. */
export interface RecipesPluginOptions {
    fetch?: {
        /** What to do when a recipe cannot be downloaded: `fail` the build (default), or `skip` it with a warning. */
        missing?: "fail" | "skip";
    };
    configLayers?: {
        /** More top-level keys a recipe's config layer may set. */
        allowedKeys?: string[];
    };
}

/** The `recipes.fetch` contributor. */
export function fetchContributor(runtime: PartBRuntime): ContributorDefinition {
    return {
        id: CONTRIBUTORS.fetch,
        after: [CONTRIBUTORS.core, CONTRIBUTORS.project],
        monitors: [{ entities: "repository-host" }],

        async contribute(config) {
            const project = config.project;

            if (project === undefined) {
                return;
            }

            // A command line that asks for a dry run downloads into its temporary store, writing nothing.
            if (config.plan?.dryRun === true) {
                runtime.dryRuns.plan();
            }

            const hosts = config.entities("repository-host");
            const lockfile = mergeLockfiles(
                readLockfile(runtime, path.join(project.sousDir, LOCKFILE_NAME), config, hosts),
                readLockfile(runtime, overrideLockfilePath(runtime.homePaths().root, project.root), config, hosts),
            );
            // A lockfile the move off a retired repository has not rewritten yet still resolves (`moved.ts`).
            const repos = trustedWithMoved(config.atPath("repos").get<Record<string, RepoEntry>>() ?? {}, lockfile);
            const subscriptions = config.atPath("subscriptions").get<Record<string, SubscriptionEntry>>();
            const projectRecipes = config
                .entities("active-recipe")
                .filter((recipe) => recipe.source === "project")
                .map((recipe) => recipe.id);
            const keyOf = (key: string): string => subscriptionKey(runtime, key);
            const inForce = reachability({ lockfile, subscriptions, repos, keyOf, projectRecipes }).reached;
            // The project's own recipe of the same key is used instead; the build says so (`recipes.active`).
            const replaced = new Set(replacedByProject({ lockfile, reached: inForce, projectRecipes, subscriptions, keyOf }).map((recipe) => recipe.key));
            const stale = notInForceAfterMove(lockfile);
            const reached = inForce.filter((key) => !replaced.has(key) && !stale.has(key));

            if (reached.length === 0) {
                return;
            }

            const missing = config.options<RecipesPluginOptions>()?.fetch?.missing ?? "fail";
            // A command that reads no recipe files (help, `repo list`, `subscription list`) uses the
            // ones already on this machine, and leaves out the rest without a word.
            const download = runtime.downloadsRecipeFiles(config.plan);
            const recipes = await activeRecipes(runtime, config, lockfile, reached, projectRecipes, repos, project.sousDir, download);

            runtime.noteLeftOut(download ? 0 : recipes.failed.length);

            if (download && recipes.failed.length > 0) {
                if (missing === "fail") {
                    throw downloadFailureError(recipes.failed);
                }

                for (const group of byIndexRead(recipes.failed)) {
                    config.warn(`Skipped ${describeFailures(group).lines.join("\n")}`);
                }

                const { fixes } = describeFailures(recipes.failed);

                if (fixes.length > 0) {
                    config.warn(fixes.join("\n"));
                }
            }

            for (const entity of recipes.active) {
                config.addEntity("active-recipe", entity);
            }

            // No listener hears an event while the config is built; the next restore reports these.
            runtime.noteFetched(recipes.downloaded.map((recipe) => recipe.label));
        },
    };
}

/** What working out the replaced recipes reads. */
export interface ReplacedByProjectInput {
    readonly lockfile: Lockfile;
    /** The locked keys in force here. */
    readonly reached: readonly string[];
    /** The keys of the project's own recipes. */
    readonly projectRecipes: readonly string[];
    /** Every subscription in the config. */
    readonly subscriptions: Readonly<Record<string, SubscriptionEntry>> | undefined;
    /** The stored key a subscription key names. */
    readonly keyOf: (subscriptionKey: string) => string;
}

/**
 * The locked recipes in force that one of the project's own recipes replaces, because it has the
 * same key, each with the notice a build prints. A recipe held only by subscriptions sous adds itself
 * (`core`) is replaced quietly.
 *
 * ```ts
 * replacedByProject({ lockfile, reached: ["tooling/review-helpers"], projectRecipes: ["tooling/review-helpers"], subscriptions: { tooling: {} }, keyOf });
 * // [{ key: "tooling/review-helpers", repo: "acme", subscriptions: ["tooling"], quiet: false,
 * //    message: "Skipped the subscribed acme:tooling/review-helpers: this project's own recipe tooling/review-helpers is used instead." }]
 * ```
 */
export function replacedByProject(input: ReplacedByProjectInput): ReplacedRecipe[] {
    const project = new Set(input.projectRecipes);
    const on = Object.entries(input.subscriptions ?? {}).filter(([, entry]) => entry?.enabled !== false);

    return input.reached
        .filter((key) => project.has(key) && input.lockfile.recipes[key] !== undefined)
        .map((key) => {
            const repo = input.lockfile.recipes[key]!.repo;
            const holding = on.filter(([subscription]) => {
                try {
                    return keysHeldBySubscription(input.lockfile, input.keyOf(subscription)).includes(key);
                } catch {
                    return false;
                }
            });
            const quiet = holding.length > 0 && holding.every(([, entry]) => entry.addedBy === BUILT_IN_ADDED_BY);

            return {
                key,
                repo,
                subscriptions: holding.map(([subscription]) => subscription).sort(),
                quiet,
                message: `Skipped the subscribed ${repo}:${key}: this project's own recipe ${PROJECT_RECIPES_REPO}:${key} is used instead.`,
            };
        });
}

/** The stored key a subscription key names, through `refs.format` when it is there. */
function subscriptionKey(runtime: PartBRuntime, key: string): string {
    try {
        const format = runtime.services.get("refs.format");

        return format.key(format.parseNamedRef(key, "config"));
    } catch {
        return plainSubscriptionKey(key);
    }
}

/** One lockfile file (the project's or the override lockfile), or an empty one; a damaged one is reported and treated as empty. */
function readLockfile(runtime: PartBRuntime, file: string, config: ConfigBuilder, hosts: readonly RepositoryHostEntity[]): Lockfile {
    let text: string;

    try {
        text = fs.readFileSync(file, "utf8");
    } catch {
        return emptyLockfile();
    }

    try {
        const lockfile = runtime.services.get("formats.lockfile").parse(JSON.parse(text), file);
        const repos: Lockfile["repos"] = {};

        for (const [name, entry] of Object.entries(lockfile.repos)) {
            repos[name] = entry.identity === undefined ? { ...entry, ...identityOf(runtime, entry.url, hosts) } : entry;
        }

        return { ...lockfile, repos };
    } catch (error) {
        config.warn(`Sous could not read the lockfile at ${file}, so no recipes are active: ${messageOf(error)}`);

        return emptyLockfile();
    }
}

/** `{ identity }` for a URL, or nothing. */
function identityOf(runtime: PartBRuntime, url: string, hosts: readonly RepositoryHostEntity[]): { identity?: string } {
    const identity = runtime.tryIdentity(url, hosts);

    return identity === undefined ? {} : { identity };
}

/** What making the reached recipes active came to. */
interface ActiveRecipes {
    readonly active: LockedActiveRecipe[];
    /** `label` is how a restore names the version (`restoredLabel`). */
    readonly downloaded: Array<{ key: string; label: string; version: string; dir: string }>;
    /** Recipes that could not be made active; when nothing may be downloaded, those whose files are not here. */
    readonly failed: RecipeFailure[];
}

/**
 * Locates or downloads every reached recipe and reads its manifest. With `download` false, only the
 * copies already in the store (or a linked working copy) count; nothing is downloaded.
 */
async function activeRecipes(
    runtime: PartBRuntime,
    config: ConfigBuilder,
    lockfile: Lockfile,
    reached: readonly string[],
    projectRecipes: readonly string[],
    repos: Record<string, RepoEntry>,
    sousDir: string,
    download: boolean,
): Promise<ActiveRecipes> {
    const services = runtime.services;
    const manifests = services.get("formats.manifests");
    const links = new LinksFiles({ sousDir, globalFile: runtime.homePaths().links, parser: services.get("formats.links-map") }).all();
    const linked = new Map<string, Promise<Map<string, LinkedRecipe>>>();
    const hosts = config.entities("repository-host");
    const store = config.atPath("store").get<Partial<StoreSettings>>();
    const result: ActiveRecipes = { active: [], downloaded: [], failed: [] };

    // A version pinned for one of the project's own recipes alone is needed as well.
    const reachedSet = new Set([...reached, ...projectRecipes]);
    const storeDeps = {
        store: services.get("recipes.store"),
        cache: runtime.indexCore(),
        hosts,
        context: runtime.hostContext(),
        ...(store?.freshnessSeconds === undefined ? {} : { freshnessSeconds: store.freshnessSeconds }),
    };

    // Every recipe is looked up at once (a read of the store or a download), then listed in the order reached.
    const settled = await Promise.all(
        reached.map(async (key): Promise<{ active?: LockedActiveRecipe; downloaded?: ActiveRecipes["downloaded"]; failed?: RecipeFailure }> => {
            const entry = lockfile.recipes[key];
            const { namespace, name } = splitStoredKey(key);
            const locked = lockfile.repos[entry.repo];
            const identity = locked?.identity ?? (locked === undefined ? undefined : runtime.tryIdentity(locked.url, hosts)) ?? entry.repo;
            const base = { id: key, namespace, name, repo: entry.repo, identity, version: entry.version, hash: entry.hash, kind: entry.kind, requestedBy: [...entry.requestedBy] };
            // Only the pins of holders active here are needed.
            const versions = lockedVersions(entry).filter((one) => one.holder === undefined || reachedSet.has(one.holder));

            try {
                const link = links[entry.repo];

                if (link !== undefined) {
                    let map = linked.get(link.path);

                    if (map === undefined) {
                        map = mapLinkedRecipes(link.path, manifests, services.get("recipes.finder"));
                        linked.set(link.path, map);
                    }

                    const found = (await map).get(key);

                    // A linked working copy answers for every version pinned, a holder's own included.
                    if (found !== undefined) {
                        const pins = versions.flatMap((one) =>
                            one.holder === undefined ? [] : [{ holder: one.holder, version: one.version, hash: one.hash, dir: found.dir, manifest: found.manifest }],
                        );

                        return { active: { ...base, dir: found.dir, source: "link", manifest: found.manifest, ...(pins.length === 0 ? {} : { pins }) } };
                    }
                }

                if (locked === undefined) {
                    throw new Error(`the lockfile does not say where the repository '${entry.repo}' lives`);
                }

                const provider = repos[entry.repo]?.provider;
                const found = await Promise.all(
                    versions.map(async (one) => {
                        const target = { key, entry: { ...entry, version: one.version, hash: one.hash }, repo: entry.repo, url: locked.url, identity, ...(provider === undefined ? {} : { provider }) };
                        const outcome = download ? await ensureInStore(target, storeDeps) : await findInStore(target, storeDeps.store);

                        return outcome === undefined ? undefined : { one, outcome, manifest: await readManifest(manifests, outcome.dir, key) };
                    }),
                );
                const fetched = found.filter((one) => one !== undefined);

                if (fetched.length < found.length) {
                    return { failed: { key, error: new Error(`the files of ${key} are not on this machine`) } };
                }

                const shared = fetched[0]!;
                const pins = fetched.slice(1).map(({ one, outcome, manifest }) => ({ holder: one.holder as string, version: one.version, hash: one.hash, dir: outcome.dir, manifest }));
                const active: LockedActiveRecipe = {
                    ...base,
                    dir: shared.outcome.dir,
                    source: key === CORE_RECIPE_KEY && identity === SOUS_REPO_IDENTITY ? "core" : "store",
                    manifest: shared.manifest,
                    ...(pins.length === 0 ? {} : { pins }),
                };
                const downloaded = fetched.filter(({ outcome }) => outcome.downloaded).map(({ one, outcome }) => ({ key, label: restoredLabel(key, one), version: one.version, dir: outcome.dir }));

                return downloaded.length === 0 ? { active } : { active, downloaded };
            } catch (error) {
                return { failed: { key, error } };
            }
        }),
    );

    for (const one of settled) {
        if (one.active !== undefined) result.active.push(one.active);
        if (one.downloaded !== undefined) result.downloaded.push(...one.downloaded);
        if (one.failed !== undefined) result.failed.push(one.failed);
    }

    return result;
}

/** A recipe's manifest from its directory. */
async function readManifest(manifests: FormatsManifests, dir: string, key: string): Promise<RecipeManifest> {
    try {
        return (await manifests.requireRecipe(dir)).manifest;
    } catch (error) {
        throw new Error(`the files of ${key} are in ${dir}, but its manifest could not be read: ${messageOf(error)}`);
    }
}
