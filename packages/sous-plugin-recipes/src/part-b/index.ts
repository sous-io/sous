/**
 * Part B of sous-plugin-recipes: the lockfile, resolving versions, restoring, the index cache and
 * freshness, the core recipe and seeding, links and editable checkouts, downloading recipes while
 * the config is built, recipe config layers, recipe plugins and the `~` namespace resolver.
 *
 * Registered by the plugin's `register` (`../index.ts`), before part A.
 */

import fs from "node:fs";
import type { Sous } from "@sous-io/sous-plugin-api";
import type {} from "@sous-io/sous-plugin-compiler/types";
import type { StoreSettings } from "../types.js";
import { CONTRIBUTORS, DEFAULT_FRESHNESS_SECONDS } from "./constants.js";
import { configLayersContributor } from "./config-layers/config-layers.js";
import { CopiedFileLookup } from "../part-a/copy-lookup.js";
import { coreIndexOverlay, packagedCoreRecipeDir } from "./core/core-recipe.js";
import { CoreSeeder, coreContributor } from "./core/core-contributor.js";
import { fetchContributor } from "./fetch/fetch-contributor.js";
import { asksForDryRun } from "./index-cache/dry-run.js";
import { IndexCacheService } from "./index-cache/index-cache.js";
import { collectStore, lockShowOutputs, rebuildLock, showLock, storeGcOutputs } from "./intents/lock-intents.js";
import { linkOutputs, linkRepo } from "./links/link-intent.js";
import { LinksFiles } from "./links/links-service.js";
import { unlinkOutputs, unlinkRepo } from "./links/unlink-intent.js";
import { LockService, trustedRepos } from "./lock/lock-service.js";
import { lockfileLookup } from "./lookups/lockfile-lookup.js";
import { explainMissing } from "./namespaces/explain-missing.js";
import { ActiveNamespaceResolver } from "./namespaces/namespace-resolver.js";
import { pluginsContributor, writeRecipeTypes } from "./plugins/recipe-plugins.js";
import { ResolverService } from "./resolver/resolver-service.js";
import { ChangesService } from "./published/changes-service.js";
import { PublishedData } from "./published/published-data.js";
import { publishedToolsFrom } from "./published/tools.js";
import { projectContributor } from "./project/project-contributor.js";
import { RecipeFinder } from "./project/finder.js";
import { projectLookup } from "./project/project-lookup.js";
import { PartBRuntime } from "./runtime.js";
import { moveMigration } from "./moved/migration.js";
import { activeRecipeSchema, lockRebuildInputSchema, lockShowInputSchema, repoGcInputSchema, repoLinkInputSchema, repoUnlinkInputSchema } from "./schemas.js";

export { CONTRIBUTORS, PartBRuntime };

/** Registers part B. */
export async function registerPartB(sous: Sous): Promise<PartBRuntime> {
    const runtime = new PartBRuntime(sous);
    const seeder = new CoreSeeder(runtime);

    if (!sous.entities.kinds().includes("active-recipe")) {
        sous.entities.define("active-recipe", activeRecipeSchema, { description: "A locked recipe reached from the subscriptions switched on on this machine, its files on disk." });
    }

    registerServices(sous, runtime);
    registerContributors(sous, runtime, seeder);
    registerIntents(sous, runtime);

    sous.entities.add("ref-lookup", lockfileLookup());
    sous.entities.add("ref-lookup", projectLookup());

    // Every intent run with `dryRun: true` is a dry run of the index cache and the store, for that
    // run only (`index-cache/dry-run.ts`): it reads upstream as the real run would, and writes
    // nothing. The run's own listeners are part of it; once the last of them has run, it ends.
    for (const ending of ["*.after", "*.error"] as const) {
        sous.on(
            ending,
            (event) => {
                if (asksForDryRun(event)) {
                    runtime.dryRuns.endOwned();
                }
            },
            { priority: Number.MIN_SAFE_INTEGER },
        );
    }

    // A command that reads no recipe files may have been built without some (see `recipes.fetch`).
    // When it then runs an intent that reads them (`subscription disable` runs `build`), the config
    // is rebuilt first, downloading what this machine lacks.
    sous.on("*.before", async (event, ctx) => {
        if (!runtime.leftOutRecipeFiles() || ctx.chain === undefined || ctx.chain.parallel) {
            return;
        }

        if (ctx.engine.intents.get(event.intent)?.definition.needsRecipeFiles !== true) {
            return;
        }

        runtime.wantRecipeFiles();
        await ctx.refreshConfig();
    });

    // Rewrites `.sous/types/` from the recipe plugins of every real build.
    sous.on("config.built", (event) => {
        const project = sous.project;

        // A build that left out recipes whose files are not here would drop their types; a dry run writes nothing.
        if (project === undefined || !fs.existsSync(project.sousDir) || runtime.leftOutRecipeFiles() || runtime.dryRuns.current() !== undefined) {
            return;
        }

        try {
            writeRecipeTypes(project.sousDir, event.payload.config.entities.list("active-recipe"));
        } catch (error) {
            sous.reporter.warning(`Sous could not write the recipe plugin types into ${project.sousDir}/types: ${error instanceof Error ? error.message : String(error)}`);
        }
    });

    return runtime;
}

/** The services part B provides. */
function registerServices(sous: Sous, runtime: PartBRuntime): void {
    // A singleton, since the `recipes.project` contributor uses it while the config is built; it
    // keeps nothing between calls, so every call reads the working tree as it is.
    sous.services.add(
        "recipes.finder",
        () =>
            new RecipeFinder({
                manifests: sous.services.get("formats.manifests"),
                recipeManifest: sous.services.get("formats.recipe-manifest"),
                namespaceManifest: sous.services.get("formats.namespace-manifest"),
                globs: sous.services.get("host.globs"),
                remoteUrl: (cwd, remote) => (sous.services.has("git.runner") ? sous.services.get("git.runner").remoteUrl(cwd, remote) : Promise.resolve(undefined)),
            }),
        { lifetime: "singleton" },
    );
    sous.services.add("recipes.lock", (_config, ctx) => new LockService(ctx, runtime), { lifetime: "config" });
    sous.services.add("recipes.resolver", (_config, ctx) => new ResolverService(ctx, runtime), { lifetime: "config" });
    sous.services.add("recipes.changes", (_config, ctx) => new ChangesService(ctx), { lifetime: "config" });
    sous.services.add("recipes.published", (_config, ctx) => new PublishedData(publishedToolsFrom(ctx, (reporter) => runtime.hostContext(reporter ?? sous.reporter), runtime.publishedTools().readTagsIndex)), {
        lifetime: "config",
    });

    sous.services.add(
        "recipes.links",
        (_config, ctx) => new LinksFiles({ sousDir: ctx.project?.sousDir, globalFile: runtime.homePaths().links, parser: ctx.services.get("formats.links-map") }),
        { lifetime: "config" },
    );

    // One per config, reading the repositories that config trusts: a "what if" config that trusts
    // a repository the files do not yet (`subscription add`) can read its index (#347). Every
    // config shares the process's one cache on disk (`runtime.indexCore()`).
    sous.services.add(
        "recipes.index-cache",
        (config, ctx) => {
            const core = runtime.indexCore();

            installPackagedOverlay(runtime);

            return new IndexCacheService(core, {
                trusted: () => trustedRepos({ services: ctx.services, config: ctx.config }),
                identity: (url) => runtime.tryIdentity(url) ?? url,
                freshnessSeconds: () => config.get<Partial<StoreSettings>>("store")?.freshnessSeconds ?? DEFAULT_FRESHNESS_SECONDS,
                linkedPath: (repo) => {
                    try {
                        return ctx.services.get("recipes.links").get(repo)?.path;
                    } catch {
                        return undefined;
                    }
                },
            });
        },
        { lifetime: "config" },
    );

    sous.services.add(
        "compiler.namespace-resolver",
        (_config, ctx) => {
            const resolver = ctx.services.get("refs.resolver");
            const globs = ctx.services.get("host.globs");
            const recipesResolver = ctx.services.get("recipes.resolver") as ResolverService;

            return new ActiveNamespaceResolver({
                recipes: ctx.entities.list("active-recipe"),
                parse: (reference) => resolver.resolveSync({ input: reference, from: "include", kinds: ["recipeFile"], lookups: false, refusedIsEmpty: true }),
                isMatch: (name, pattern, options) => globs.isMatch(name, pattern, { nocase: options.nocase, dot: true }),
                explainMissing: (recipe) =>
                    explainMissing(recipe, {
                        subscriptions: ctx.config.get("subscriptions"),
                        keyOf: (key) => recipesResolver.keyOf(key),
                        lockfile: () => ctx.services.get("recipes.lock").read(),
                        cachedIndex: (identity) => runtime.indexCore().readCached(identity),
                    }),
            });
        },
        { lifetime: "config" },
    );

    // Files recipes' copies bring in, read by the compiler at their landing paths.
    sous.services.add(
        "compiler.file-lookup",
        (_config, ctx) => {
            const copies = ctx.services.get("recipes.copies");

            return new CopiedFileLookup({ entries: () => copies.entries(ctx.config), ofVersions: () => copies.ofVersions(ctx.config) });
        },
        { lifetime: "config" },
    );
}

/** Folds the packaged core version into the official index from the first read, hashed lazily, until seeding installs its own. */
function installPackagedOverlay(runtime: PartBRuntime): void {
    let hash: string | null | undefined;

    try {
        const identity = runtime.services.get("host.package").identity();
        const dir = packagedCoreRecipeDir(identity.root);

        if (dir === undefined) {
            return;
        }

        runtime.indexCore().setOverlayIfNone(
            coreIndexOverlay({
                version: identity.version,
                hash: () => {
                    if (hash === undefined) {
                        try {
                            hash = runtime.services.get("formats.recipe-hash").hashDirectorySync(dir);
                        } catch {
                            hash = null;
                        }
                    }

                    return hash ?? undefined;
                },
            }),
        );
    } catch {
        // No package identity: nothing to fold in.
    }
}

/** The contributors part B adds. */
function registerContributors(sous: Sous, runtime: PartBRuntime, seeder: CoreSeeder): void {
    sous.config.contribute(coreContributor(runtime, seeder));
    sous.config.contribute(projectContributor(runtime));
    sous.config.contribute(fetchContributor(runtime));
    sous.config.contribute(configLayersContributor(runtime));
    sous.config.contribute(pluginsContributor());

    // The move off `sous-recipes`. Added only when the migrations plugin is loaded, which gives every
    // plugin after it `sous.migrations`.
    (sous as { migrations?: { add(migration: typeof moveMigration): void } }).migrations?.add(moveMigration);
}

/** The intents part B adds. */
function registerIntents(sous: Sous, runtime: PartBRuntime): void {
    sous.intents.add({
        intent: "lock.rebuild",
        requiresProject: true,
        summary: "Rebuild this project's lockfile from its subscriptions and the cached repository indexes",
        input: lockRebuildInputSchema,
        changesConfig: true,
        cli: { examples: ["sous lock rebuild", "sous lock rebuild --dry-run"] },
        handle: async (input, ctx) => rebuildLock(input, ctx),
    });

    sous.intents.add({
        intent: "lock.show",
        requiresProject: true,
        summary: "Show every recipe version this project's lockfile pins",
        input: lockShowInputSchema,
        parallel: true,
        cli: { examples: ["sous lock show"] },
        handle: (_input, ctx) => lockShowOutputs(showLock(ctx)),
    });

    sous.intents.add({
        intent: "repo.gc",
        requiresProject: true,
        summary: "Collect the machine-wide recipe store back down to its size cap",
        input: repoGcInputSchema,
        cli: { examples: ["sous repo gc", "sous repo gc --dry-run", "sous repo gc --max-bytes 268435456"] },
        handle: async (input, ctx) => storeGcOutputs(await collectStore(input, ctx)),
    });

    sous.intents.add({
        intent: "repo.link",
        requiresProject: true,
        summary: "Point a repository at a working copy on this machine instead of a published version",
        description:
            "'sous repo link <path>' links the checkout already at that path, where it is, adding the repository to this project first if it has not been added yet. " +
            "'sous repo link <name-or-url>' clones the repository into .sous/repos and links that clone. " +
            "'sous repo link <name-or-url> <path>' links the checkout at that path to that repository, and clones nothing. " +
            "A checkout that was already on disk is fetched and compared with upstream; only the branch flags and --latest change it.",
        input: repoLinkInputSchema,
        changesConfig: true,
        cli: {
            positional: ["repo", "path"],
            flags: { yes: { short: "y", aliases: ["force", "trust"] } },
            examples: [
                "sous repo link ../the-pantry",
                "sous repo link the-pantry",
                "sous repo link the-pantry ~/Projects/the-pantry",
                "sous repo link https://github.com/sous-io/the-pantry",
                "sous repo link the-pantry --global",
                "sous repo link the-pantry --latest",
                "sous repo link the-pantry --generate-branch",
                "sous repo link the-pantry --branch my-change --latest",
            ],
        },
        agent: { usage: "Use to edit a repository's recipes in a working copy. Pass yes: true to trust a repository the project does not trust yet." },
        handle: async (input, ctx) => linkOutputs(await linkRepo(input, ctx, runtime)),
    });

    sous.intents.add({
        intent: "repo.unlink",
        requiresProject: true,
        summary: "Stop reading a repository from a working copy and go back to its pinned versions",
        input: repoUnlinkInputSchema,
        changesConfig: true,
        cli: {
            positional: ["repo"],
            flags: { yes: { short: "y", aliases: ["force", "trust"] } },
            examples: ["sous repo unlink the-pantry", "sous repo unlink the-pantry --update", "sous repo unlink the-pantry --remove", "sous repo unlink the-pantry --global"],
        },
        handle: async (input, ctx) => unlinkOutputs(ctx, await unlinkRepo(input, ctx, runtime)),
    });
}