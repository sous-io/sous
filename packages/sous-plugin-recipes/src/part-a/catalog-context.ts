/**
 * Wiring the catalog to a running intent (ported from `src/lib/repos/catalog-inputs.ts`): the
 * trusted repositories and their indexes from `recipes.index-cache`, the pins from `recipes.lock`,
 * the links from `recipes.links`, and settling which match a ref means through `refs.picker`.
 *
 * By default each index is read as a build reads it: a cached copy older than
 * `store.freshnessSeconds`, or one never fetched, is read upstream and written to the cache first.
 * `latest` reads every index upstream whatever its age, and writes it to the cache too;
 * `installed` keeps only what the lockfile pins, and alone never goes upstream. A repository whose index
 * could not be read and was never cached is left out and named.
 */

import path from "node:path";
import { NeedsNewerSousError, type Context } from "@sous-io/sous-plugin-api";
import type { RecipeManifest } from "@sous-io/sous-plugin-formats/types";
import type { SousRef } from "@sous-io/sous-plugin-refs/types";
import type { IndexFile } from "@sous-io/sous-plugin-formats/types";
import type { BrowsingFlags, CachedIndex, NamespaceSource, ProjectNamespaceDeclaration, ProjectRepositoryDeclaration } from "../types.js";
import { PROJECT_NAMESPACES_KEY, PROJECT_RECIPES_REPO, PROJECT_REPOSITORY_KEY } from "../part-b/constants.js";
import { projectRecipesOf } from "../part-b/project/project-recipes.js";
import type { IndexCacheCore } from "../part-b/index-cache/index-cache.js";
import { sousVersionFacts } from "../part-b/resolver/usability.js";
import { findInCatalog, narrowToInstalled, type CatalogInputs, type CatalogMatch, type CatalogRepo, type ProjectCatalog, type RecipeLocation } from "./catalog.js";
import { isBuiltInEntry } from "./defaults.js";
import { destinationsFor } from "./destinations.js";
import { emptyLockfile } from "./lock-holds.js";
import { enabledSubscriptions, trustedRepos } from "./project.js";
import { describeError } from "./util.js";

/** The catalog's inputs, and what could not be read. */
export interface CatalogContext {
    readonly inputs: CatalogInputs;
    /** Trusted repositories with no index at all. */
    readonly notFetched: string[];
    /** Repositories whose upstream read failed, listed from the cache instead. */
    readonly notChecked: ReadonlyArray<{ readonly repo: string; readonly reason: string }>;
    /** Where each index came from. */
    readonly sources: ReadonlyMap<string, CachedIndex>;
}

type Reader = Pick<Context, "config" | "services" | "env"> & Partial<Pick<Context, "entities" | "project" | "engine" | "globals">>;

/** The trusted repositories in the order a one-word ref searches them: built-in first, then config order. */
export function repoSearchOrder(ctx: Pick<Context, "config">): string[] {
    const repos = trustedRepos(ctx.config);
    const names = Object.keys(repos);
    const builtIn = names.filter((name) => isBuiltInEntry(repos[name]));

    return [...builtIn, ...names.filter((name) => !builtIn.includes(name))];
}

/** The canonical identity of a URL, or `undefined` when no host reads it. */
export function identityOf(ctx: Pick<Context, "services">, url: string): string | undefined {
    try {
        return ctx.services.get("refs.locations").identity(url);
    } catch {
        return undefined;
    }
}

/**
 * A repository's index as browsing reads it: the cached copy while it is fresh
 * (`store.freshnessSeconds`), otherwise read upstream and written to the cache first, as a build
 * does; with `latest`, read upstream whatever its age (with `installed` too: the out-of-date
 * view); with `installed` alone, the cached copy only, never going upstream (`undefined` when none
 * is cached). A failed upstream read answers with the cached copy, marked `stale`; with nothing
 * cached, it throws.
 */
export async function browseIndex(ctx: Reader, name: string, flags: BrowsingFlags): Promise<CachedIndex | undefined> {
    const cache = ctx.services.get("recipes.index-cache");

    if (flags.installed === true && flags.latest !== true) {
        return cache.cached(name);
    }

    return cache.get(name, { latest: flags.latest === true });
}

/** Every trusted repository's index, read the way the flags say ({@link browseIndex}). */
export async function readIndexes(ctx: Reader, flags: BrowsingFlags): Promise<Pick<CatalogContext, "notFetched" | "notChecked" | "sources">> {
    const cache = ctx.services.get("recipes.index-cache");
    const sources = new Map<string, CachedIndex>();
    const notFetched: string[] = [];
    const notChecked: Array<{ repo: string; reason: string }> = [];

    for (const name of repoSearchOrder(ctx)) {
        try {
            const read = await browseIndex(ctx, name, flags);

            if (read !== undefined) {
                // Upstream failed and the cached copy came back: listed, but marked not checked.
                if (read.source === "stale") {
                    notChecked.push({ repo: name, reason: read.problem ?? "upstream could not be reached" });
                }

                sources.set(name, read);
                continue;
            }
        } catch (error) {
            notChecked.push({ repo: name, reason: describeError(error) });
        }

        const cached = cache.cached(name);

        if (cached === undefined) {
            notFetched.push(name);
        } else {
            sources.set(name, cached);
        }
    }

    return { notFetched: notFetched.filter((name) => !sources.has(name)), notChecked, sources };
}

/** The catalog's inputs for this project. */
export async function loadCatalog(ctx: Reader, flags: BrowsingFlags = {}): Promise<CatalogContext> {
    const read = await readIndexes(ctx, flags);
    const trusted = trustedRepos(ctx.config);
    const repos: CatalogRepo[] = [...read.sources.entries()].map(([name, cached]) => {
        const url = trusted[name]?.url;
        const identity = cached.meta?.identity ?? (url === undefined ? undefined : identityOf(ctx, url));

        return { name, index: cached.index, ...(url === undefined ? {} : { url }), ...(identity === undefined ? {} : { identity }) };
    });

    const own = projectCatalogRepo(ctx);

    if (own !== undefined) {
        // The project's own recipes come first: a bare ref means them first.
        repos.unshift(own);
    }

    const linked: Record<string, string> = {};

    if (ctx.services.has("recipes.links")) {
        for (const [name, link] of Object.entries(ctx.services.get("recipes.links").all())) {
            linked[name] = link.path;
        }
    }

    let lock = emptyLockfile();

    try {
        lock = ctx.services.get("recipes.lock").read();
    } catch (error) {
        // A browsing intent works without a lockfile; every other reader reports a broken one. A
        // lockfile in a newer format version stops every command that reads it.
        if (error instanceof NeedsNewerSousError) {
            throw error;
        }
    }

    const declarations = ctx.services.has("recipes.declarations") ? ctx.services.get("recipes.declarations") : undefined;
    const inputs: CatalogInputs = {
        repos,
        lock,
        usability: sousVersionFacts(ctx.engine, ctx),
        subscriptions: Object.keys(enabledSubscriptions(ctx.config)).sort(),
        linked,
        ...(ctx.entities === undefined ? {} : { destinationsFor: (kind: string) => destinationsFor({ entities: ctx.entities!, config: ctx.config, project: ctx.project, services: ctx.services }, kind) }),
        ...(declarations === undefined
            ? {}
            : {
                  declarationFor: (source, key) => {
                      const found = declarations.covering(source, key);

                      return found === undefined ? undefined : { declared: found.declared, kind: found.kind };
                  },
              }),
    };

    return { ...read, inputs: flags.installed === true ? narrowToInstalled(inputs) : inputs };
}

/**
 * The project's own recipes as a catalog repository named `project`: an index listing each with no
 * published versions, and where each one is. `undefined` when the project has none.
 * Namespace descriptions come from the project's `sous.namespace.yaml` files and its own
 * `sous.repo.yaml`, as the `recipes.project` contributor added them to the config (law L8).
 */
export function projectCatalogRepo(ctx: Reader): CatalogRepo | undefined {
    const recipes = projectRecipesOf(ctx.entities);

    if (recipes.length === 0) {
        return undefined;
    }

    const descriptions = projectNamespaceDescriptions(ctx);
    const root = ctx.project?.root;
    const index: IndexFile = { formatVersion: 1, name: PROJECT_RECIPES_REPO, generatedAt: "", generator: "", namespaces: {}, recipes: {} };
    const project: { recipes: Record<string, ProjectCatalog["recipes"][string]>; namespaceFrom: Record<string, NamespaceSource[]> } = { recipes: {}, namespaceFrom: {} };

    for (const recipe of recipes) {
        const relative = root === undefined ? recipe.dir : path.relative(root, recipe.dir).split(path.sep).join("/");
        const description = descriptions.get(recipe.namespace);

        index.namespaces[recipe.namespace] ??= description === undefined ? {} : { description };
        index.recipes[recipe.id] = { path: relative, versions: {}, ...(recipe.manifest.description === undefined ? {} : { description: recipe.manifest.description }) };
        project.recipes[recipe.id] = { dir: recipe.dir, path: relative, namespaceFrom: recipe.namespaceFrom, manifest: recipe.manifest };

        const from = (project.namespaceFrom[recipe.namespace] ??= []);

        if (!from.includes(recipe.namespaceFrom)) {
            from.push(recipe.namespaceFrom);
        }
    }

    return { name: PROJECT_RECIPES_REPO, index, project };
}

/**
 * The description of each namespace the project describes: in a `sous.namespace.yaml` (its `name`,
 * else its folder's name), else under `namespaces` in its own `sous.repo.yaml`.
 */
function projectNamespaceDescriptions(ctx: Reader): Map<string, string> {
    const found = new Map<string, string>();
    const files = ctx.config.get<ProjectNamespaceDeclaration[]>(PROJECT_NAMESPACES_KEY) ?? [];
    const repository = ctx.config.get<ProjectRepositoryDeclaration>(PROJECT_REPOSITORY_KEY);

    for (const file of files) {
        const name = file.name ?? path.basename(file.dir);

        if (file.description !== undefined && !found.has(name)) {
            found.set(name, file.description);
        }
    }

    for (const [name, declared] of Object.entries(repository?.manifest.namespaces ?? {})) {
        if (declared.description !== undefined && !found.has(name)) {
            found.set(name, declared.description);
        }
    }

    return found;
}

/** The directory one published recipe's files are read from: a linked checkout, or its store entry. */
export function recipeFilesDirectory(ctx: Reader, catalog: CatalogInputs, location: RecipeLocation): string | undefined {
    const checkout = catalog.linked?.[location.repo];

    if (checkout !== undefined) {
        return path.join(checkout, location.path);
    }

    const identity = catalog.repos.find((repo) => repo.name === location.repo)?.identity ?? catalog.lock.repos[location.repo]?.identity;

    if (identity === undefined) {
        return undefined;
    }

    try {
        return ctx.services.get("recipes.store").entryDir({ identity, namespace: location.namespace, name: location.name, version: location.version });
    } catch {
        return undefined;
    }
}

/** One published recipe's manifest, when its files are on this machine. Nothing is downloaded. */
export async function readPublishedManifest(ctx: Reader, catalog: CatalogInputs, location: RecipeLocation): Promise<RecipeManifest | undefined> {
    const directory = recipeFilesDirectory(ctx, catalog, location);

    if (directory === undefined) {
        return undefined;
    }

    try {
        return (await ctx.services.get("formats.manifests").readRecipe(directory))?.manifest;
    } catch {
        return undefined;
    }
}

/** Every reading of a ref as typed on the command line. */
export function readingsOf(ctx: Pick<Context, "services">, input: string): SousRef[] {
    return ctx.services.get("refs.resolver").parse(input.trim(), "commandLine").refs;
}

/**
 * The one match a run proceeds with: one is used, several are chosen between through the chain's
 * prompter (`--accept-first` takes the first), none is the error the caller builds.
 */
export async function pickMatch(
    ctx: Pick<Context, "services" | "prompter" | "reporter">,
    matches: readonly CatalogMatch[],
    search: string,
    acceptFirst: boolean | undefined,
    none: () => Error,
    options: { announce?: boolean } = {},
): Promise<CatalogMatch> {
    if (matches.length === 0) {
        throw none();
    }

    const exact = matches.filter((match) => match.exact);
    const settled = matches.length === 1 ? matches[0] : acceptFirst === true ? undefined : exact.length === 1 ? exact[0] : undefined;

    // With `announce`, what the ref settled on is reported through the picker, which says why.
    if (options.announce === true && (settled !== undefined || acceptFirst === true)) {
        const candidates = settled === undefined ? matches : [settled];
        const picked = await ctx.services.get("refs.picker").pick(candidates.map((match) => match.ref), { search, ...(acceptFirst === undefined ? {} : { acceptFirst }) }, ctx);

        return candidates.find((match) => match.ref === picked) ?? candidates[0]!;
    }

    if (settled !== undefined) {
        return settled;
    }

    if (acceptFirst === true) {
        return matches[0]!;
    }

    const picked = await ctx.services
        .get("refs.picker")
        .pick(matches.map((match) => match.ref), { search, ...(acceptFirst === undefined ? {} : { acceptFirst }) }, ctx);

    return matches.find((match) => match.ref === picked) ?? matches[0]!;
}

/** Finds and settles a namespace or recipe in the catalog. */
export async function resolveInCatalog(
    ctx: Pick<Context, "services" | "prompter" | "reporter">,
    catalog: CatalogContext,
    input: string,
    kinds: ReadonlyArray<"namespace" | "recipe">,
    acceptFirst: boolean | undefined,
    none: () => Error,
): Promise<CatalogMatch> {
    const matches = findInCatalog(catalog.inputs, readingsOf(ctx, input), kinds);

    return pickMatch(ctx, matches, input.trim(), acceptFirst, none);
}
