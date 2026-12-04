/**
 * Reading the project's own recipes back from the `active-recipe` entities the `recipes.project`
 * contributor added.
 */

import type { EntityReader } from "@sous-io/sous-plugin-api";
import type { ProjectActiveRecipe } from "../../types.js";

/** The project's own recipes in force, bytewise by key; none when the entity kind is not defined. */
export function projectRecipesOf(entities: Pick<EntityReader, "kinds" | "list"> | undefined): ProjectActiveRecipe[] {
    if (entities === undefined || !entities.kinds().includes("active-recipe")) {
        return [];
    }

    return entities
        .list("active-recipe")
        .filter((recipe): recipe is ProjectActiveRecipe => recipe.source === "project")
        .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
}

/** The keys of the project's own recipes in force. */
export function projectRecipeKeys(entities: Pick<EntityReader, "kinds" | "list"> | undefined): string[] {
    return projectRecipesOf(entities).map((recipe) => recipe.id);
}
