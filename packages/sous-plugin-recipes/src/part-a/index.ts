/**
 * Part A of sous-plugin-recipes: repositories, trust, subscriptions, the active recipes, the store,
 * recipe declarations, the catalog and update plans, and their intents. Part B (`../part-b/`) holds
 * the lockfile, the resolver, the index cache, the core recipe, links, downloads and recipe plugins.
 */

import fs from "node:fs";
import { jsonSchema, NeedsNewerSousError, type ServiceReader, type Sous } from "@sous-io/sous-plugin-api";
import { createDirectories } from "@sous-io/sous-plugin-host";
import type { HostDirectories } from "@sous-io/sous-plugin-host/types";
import { RECIPES_CONTENTS_KEY, RecipeContents } from "./contents.js";
import { CONTENT_KIND, manifestsContributor, recipesContentsConfigKey, recipesCopiesConfigKey, recipesRequirementsConfigKey, registerContentKinds, unknownKindsError } from "./manifests.js";
import { RecipeCopiesService, trackedFilesThroughGit } from "./copies.js";
import { copyWarningsContributor } from "./copy-warnings.js";
import { ActiveRecipes } from "./active.js";
import { configKeys, DEFAULT_STORE_MAX_BYTES } from "./config-keys.js";
import { Declarations } from "./declarations.js";
import { registerCatalogIntents } from "./intents/catalog.js";
import { registerRepoIntents } from "./intents/repo.js";
import { registerSubscriptionIntents } from "./intents/subscription.js";
import { registerVersionSettings } from "./settings/version-setting-entities.js";
import { cachedIndexLookup, fetchedIndexLookup } from "./index-lookups.js";
import { DryRunAwareStore, RecipeStore } from "./store.js";
import { Trust } from "./trust.js";
import { RecipesVersionsService, versionSettingsInputOf } from "./version-settings.js";
import type { StoreKey } from "../types.js";
import { splitRecipeKey } from "./catalog.js";
import { lockedVersions } from "../part-b/lock/lockfile-ops.js";
import type { IndexCacheCore } from "../part-b/index-cache/index-cache.js";

/** The entity kinds sous-plugin-recipes defines, when part B has not defined them already. */
export function defineEntityKinds(sous: Sous): void {
    const kinds = new Set(sous.entities.kinds());
    const anyObject = jsonSchema({ type: "object", required: ["id"], additionalProperties: true });

    if (!kinds.has("repository-host")) {
        sous.entities.define("repository-host", anyObject, { description: "A host of recipe repositories, with its read strategies and token sources." });
    }

    if (!kinds.has("active-recipe")) {
        sous.entities.define("active-recipe", anyObject, { description: "A locked recipe reached from the subscriptions switched on on this machine." });
    }
}

/** What part A uses of part B directly, rather than through a service. */
export interface PartBAccess {
    /**
     * The process's one index cache on disk, usable while the config is built, unlike the
     * `recipes.index-cache` service, which is made for each config.
     */
    indexCore(): IndexCacheCore;
}

/** Registers part A. */
export function registerPartA(sous: Sous, partB: PartBAccess): void {
    for (const key of configKeys()) {
        sous.entities.add("config-key", key);
    }

    // Manifests as config (law L8): each active recipe's contents, copies, edits and requirements
    // become config values.
    sous.entities.add("config-key", recipesContentsConfigKey);
    sous.entities.add("config-key", recipesCopiesConfigKey);
    sous.entities.add("config-key", recipesRequirementsConfigKey);
    registerContentKinds(sous);
    sous.config.contribute(manifestsContributor(sous.services, ["recipes.fetch", "recipes.project"]));
    sous.config.contribute(copyWarningsContributor(sous.services));

    // A kind nobody registered is judged once the config has settled: a plugin a recipe ships may
    // register its kind in a later pass than the one that first read the manifest.
    sous.on("config.built", (event) => {
        const error = unknownKindsError(event.payload.config.get(RECIPES_CONTENTS_KEY), event.payload.config.entities.list(CONTENT_KIND));

        if (error !== undefined) {
            throw error;
        }
    });

    sous.services.add("recipes.trust", (config, ctx) => new Trust(config, ctx.services), { lifetime: "config" });
    sous.services.add("recipes.active", (_config, ctx) => new ActiveRecipes(ctx.config, ctx.services), { lifetime: "config" });
    sous.services.add(
        "recipes.versions",
        (config, ctx) => new RecipesVersionsService(() => versionSettingsInputOf(config), () => ctx.services.get("recipes.lock").read()),
        { lifetime: "config" },
    );
    sous.services.add("recipes.contents",(_config, ctx) => new RecipeContents(ctx.services), { lifetime: "singleton" });
    // A singleton, so contributors can list copies while the config is built; its cache is per build.
    sous.services.add(
        "recipes.copies",
        (_config, ctx) => new RecipeCopiesService({ globs: ctx.services.get("host.globs"), trackedFiles: trackedFilesThroughGit(ctx.services) }),
        { lifetime: "singleton" },
    );
    sous.services.add("recipes.declarations", (_config, ctx) => new Declarations(() => ctx.services.get("refs.resolver"), () => ctx.services.get("refs.format")), {
        lifetime: "singleton",
    });
    sous.services.add(
        "recipes.store",
        (config, ctx) => {
            const hash = () => ctx.services.get("formats.recipe-hash");
            const entries = () => ctx.services.get("formats.store-entry");
            const common = {
                hashDirectory: (directory: string) => hash().hashDirectory(directory),
                hashesEqual: (left: string, right: string) => hash().equal(left, right),
                parseEntry: (value: unknown, source: string) => entries().parse(value, source),
                stringifyEntry: (entry: Parameters<ReturnType<typeof entries>["stringify"]>[0], previous?: string, source?: string) => entries().stringify(entry, previous, source),
                warn: (message: string) => sous.reporter.warning(message),
            };
            const real = new RecipeStore({
                ...common,
                root: ctx.services.get("host.sous-home").paths(ctx.env).store,
                ensureRoot: (root) => storeDirectories(sous).ensureKnown("store", root),
                maxBytes: () => config.get("store")?.maxBytes ?? DEFAULT_STORE_MAX_BYTES,
                pinned: () => pinnedStoreKeys(ctx.services),
                writable: () => !partB.indexCore().inDryRun(),
            });

            // A dry run downloads to a temporary store and leaves this one as it was (`index-cache/dry-run.ts`).
            return new DryRunAwareStore(real, () => partB.indexCore().dryRunDirectory(), (root) => new RecipeStore({ ...common, root }));
        },
        { lifetime: "singleton" },
    );

    // The store root is first made while the config is built, before the memory targets have named
    // the pointer files (AGENTS.md, CLAUDE.md); once the config is built, they are added beside its
    // README, and beside the sous home's. Nothing already there is touched.
    sous.on("config.built", async (_event, ctx) => {
        if (!ctx.services.has("host.directories")) {
            return;
        }

        const paths = ctx.services.get("host.sous-home").paths(ctx.env);
        const directories = ctx.services.get("host.directories");

        if (fs.existsSync(paths.indexCache)) {
            // Explains the store root and the sous home as well.
            await directories.ensureKnown("index-cache", paths.indexCache);
        } else if (fs.existsSync(paths.store)) {
            await directories.ensureKnown("store", paths.store);
        }
    });

    sous.entities.add("ref-lookup", cachedIndexLookup());
    sous.entities.add("ref-lookup", fetchedIndexLookup());

    registerRepoIntents(sous);
    registerSubscriptionIntents(sous);
    registerCatalogIntents(sous);
    registerVersionSettings(sous);
}

/**
 * The self-describing directories service the store creates its root with. `host.directories` is a
 * `config` service, which does not exist while the config is built, yet downloads and core seeding
 * write to the store then; so, when it is not there, the same service is made directly from the
 * singleton `host.sous-home` and the entities in force.
 */
export function storeDirectories(sous: Pick<Sous, "services" | "entities">): HostDirectories {
    try {
        return sous.services.get("host.directories");
    } catch {
        return createDirectories({ entities: sous.entities, sousHome: sous.services.get("host.sous-home") });
    }
}

/** Every recipe version this project's lockfile pins, as store keys. */
function pinnedStoreKeys(services: ServiceReader): StoreKey[] {
    try {
        const lock = services.get("recipes.lock").read();

        return Object.entries(lock.recipes).flatMap(([key, entry]) => {
            const identity = lock.repos[entry.repo]?.identity;

            return identity === undefined ? [] : lockedVersions(entry).map((locked) => ({ identity, ...splitRecipeKey(key), version: locked.version }));
        });
    } catch (error) {
        // Collecting garbage without the pins of a lockfile this Sous cannot read would evict them.
        if (error instanceof NeedsNewerSousError) {
            throw error;
        }

        return [];
    }
}
