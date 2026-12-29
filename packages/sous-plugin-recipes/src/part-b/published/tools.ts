/**
 * The owners the published-data code works through: the ref services, the recipe declarations, the
 * manifest and index formats, the git runner and the repository hosts. The code takes this bundle instead of reaching for `ctx`, so
 * a test hands in stand-ins.
 */

import type { EntityReader, Reporter, ServiceContext } from "@sous-io/sous-plugin-api";
import type {
    FormatParser,
    FormatsManifests,
    FormatsRecipeHash,
    FormatsRepoLocation,
    FormatsTags,
    IndexFile,
    RecipeManifest,
    RepoManifest,
    RepoManifestFormat,
} from "@sous-io/sous-plugin-formats/types";
import type { GitRunner } from "@sous-io/sous-plugin-git/types";
import type { RefLocation, RefsFormat, RefsResolver } from "@sous-io/sous-plugin-refs/types";
import type { HostGlobs } from "@sous-io/sous-plugin-host/types";
import type { RecipesCopies, RecipesDeclarations, RecipesFinder, RepositoryHostContext } from "../../types.js";

/** Everything the published-data code uses from other owners. */
export interface PublishedTools {
    readonly refs: RefsResolver;
    readonly format: RefsFormat;
    /** `undefined` when no declarations service is there; the fold rule in `refs.ts` is used then. */
    readonly declarations: RecipesDeclarations | undefined;
    readonly indexFile: FormatParser<IndexFile>;
    readonly manifests: FormatsManifests;
    readonly repoLocation: FormatsRepoLocation;
    readonly repoManifest: RepoManifestFormat;
    readonly recipeManifest: FormatParser<RecipeManifest>;
    /** The recipe content hash, and the copies hash (`hashFiles`), for a hand-made tag whose message carries none. */
    readonly hash: FormatsRecipeHash;
    /** Release tag names and the `Sous-Hash` and `Sous-Copies-Hash` lines. */
    readonly tags: FormatsTags;
    readonly git: GitRunner;
    /** Expands a repository's recipe paths and works out namespaces (`recipes.finder`). */
    readonly finder: RecipesFinder;
    /** Lists the files a version's `copies` bring in, for their hash (`recipes.copies`). */
    readonly copies: Pick<RecipesCopies, "list" | "hashInput">;
    readonly globs: Pick<HostGlobs, "hasGlob" | "isMatch" | "staticBase">;
    readonly entities: EntityReader;
    /** What a `repository-host` method gets; `reporter` replaces the default one. */
    hostContext(reporter?: Reporter): RepositoryHostContext;
    /**
     * Reads the index of a repository that publishes through its tags alone, by building it from
     * them (`recipes.index-cache`). Without it, such a repository cannot be read.
     */
    readonly readTagsIndex?: (location: RefLocation) => Promise<IndexFile>;
}

/**
 * Gathers the tools from a service's context. Services are looked up on first use.
 *
 * @param hostContext - What a `repository-host` method gets, for a reporter.
 * @param readTagsIndex - Reads the index of a repository that publishes through its tags alone.
 */
export function publishedToolsFrom(
    ctx: Pick<ServiceContext, "services" | "entities">,
    hostContext: (reporter?: Reporter) => RepositoryHostContext,
    readTagsIndex?: (location: RefLocation) => Promise<IndexFile>,
): PublishedTools {
    const services = ctx.services;

    return {
        get refs() {
            return services.get("refs.resolver");
        },
        get format() {
            return services.get("refs.format");
        },
        get declarations() {
            return services.has("recipes.declarations") ? services.get("recipes.declarations") : undefined;
        },
        get indexFile() {
            return services.get("formats.index-file");
        },
        get manifests() {
            return services.get("formats.manifests");
        },
        get repoLocation() {
            return services.get("formats.repo-location");
        },
        get repoManifest() {
            return services.get("formats.repo-manifest");
        },
        get recipeManifest() {
            return services.get("formats.recipe-manifest");
        },
        get hash() {
            return services.get("formats.recipe-hash");
        },
        get tags() {
            return services.get("formats.tags");
        },
        get git() {
            return services.get("git.runner");
        },
        get finder() {
            return services.get("recipes.finder");
        },
        // Looked up on each call, so a copy of the tools made with a spread reads no service.
        copies: {
            list: (input) => services.get("recipes.copies").list(input),
            hashInput: (listing) => services.get("recipes.copies").hashInput(listing),
        },
        get globs() {
            return services.get("host.globs");
        },
        entities: ctx.entities,
        hostContext,
        ...(readTagsIndex === undefined ? {} : { readTagsIndex }),
    };
}
