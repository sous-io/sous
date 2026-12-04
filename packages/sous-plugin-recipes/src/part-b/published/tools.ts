/**
 * The owners the published-data code works through: the ref services, the recipe declarations, the
 * index parser and the repository hosts. The code takes this bundle instead of reaching for `ctx`, so
 * a test hands in stand-ins.
 */

import type { EntityReader, Reporter, ServiceContext } from "@sous-io/sous-plugin-api";
import type { FormatParser, IndexFile } from "@sous-io/sous-plugin-formats/types";
import type { RefsFormat, RefsResolver } from "@sous-io/sous-plugin-refs/types";
import type { RecipesDeclarations, RepositoryHostContext } from "../../types.js";

/** Everything the published-data code uses from other owners. */
export interface PublishedTools {
    readonly refs: RefsResolver;
    readonly format: RefsFormat;
    /** `undefined` when no declarations service is there; the fold rule in `refs.ts` is used then. */
    readonly declarations: RecipesDeclarations | undefined;
    readonly indexFile: FormatParser<IndexFile>;
    readonly entities: EntityReader;
    /** What a `repository-host` method gets; `reporter` replaces the default one. */
    hostContext(reporter?: Reporter): RepositoryHostContext;
}

/**
 * Gathers the tools from a service's context. Services are looked up on first use.
 *
 * @param hostContext - What a `repository-host` method gets, for a reporter.
 */
export function publishedToolsFrom(ctx: ServiceContext, hostContext: (reporter?: Reporter) => RepositoryHostContext): PublishedTools {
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
        entities: ctx.entities,
        hostContext,
    };
}
