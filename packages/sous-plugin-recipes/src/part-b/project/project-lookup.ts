/**
 * The project's own recipes as a `ref-lookup` entity: which of them a namespace, recipe or
 * recipe-file reading names, under the reserved repository name `project`. Asked when a caller
 * selects it by id or by the `project` or `installed` tag.
 */

import type { ServiceContext } from "@sous-io/sous-plugin-api";
import type { RefLookupEntity, RefMatch, SousRef } from "@sous-io/sous-plugin-refs/types";
import { matchKnownRecipes } from "../lookups/lockfile-lookup.js";

/** The lookup's id. */
export const PROJECT_LOOKUP_ID = "recipes.project";

/** The `ref-lookup` entity over the project's own recipes. */
export function projectLookup(): RefLookupEntity {
    const findSync = (candidate: SousRef, ctx: ServiceContext): RefMatch[] => {
        if (ctx.project === undefined || !ctx.entities.kinds().includes("active-recipe")) {
            return [];
        }

        const globs = ctx.services.get("host.globs");
        const known = ctx.entities
            .list("active-recipe")
            .filter((recipe) => recipe.source === "project")
            .map((recipe) => ({ key: recipe.id, repo: recipe.repo }));

        return matchKnownRecipes(candidate, known, (name, written, nocase) => globs.isMatch(name, written, { nocase }));
    };

    return {
        id: PROJECT_LOOKUP_ID,
        description: "this project's own recipes",
        kinds: ["namespace", "recipe", "recipeFile"],
        tags: ["project", "installed"],
        optIn: true,
        find: async (candidate, ctx) => findSync(candidate, ctx),
        findSync,
    };
}
