/**
 * The recipes a linked checkout publishes, by key: its repository manifest lists their folders (or
 * glob patterns matching them), and `recipes.finder` expands those and works out each recipe's
 * namespace. A folder with no readable manifest is skipped, since a working copy is edited by hand
 * and may be mid-change.
 */

import type { FormatsManifests, RecipeManifest } from "@sous-io/sous-plugin-formats/types";
import type { RecipesFinder } from "../../types.js";

/** One recipe in a checkout. */
export interface LinkedRecipe {
    readonly dir: string;
    readonly manifest: RecipeManifest;
}

/** Every recipe a checkout publishes, by `namespace/recipe`. */
export async function mapLinkedRecipes(checkout: string, manifests: FormatsManifests, finder: RecipesFinder): Promise<Map<string, LinkedRecipe>> {
    const found = new Map<string, LinkedRecipe>();
    let repo;

    try {
        repo = await manifests.readRepo(checkout);
    } catch {
        return found;
    }

    if (repo === undefined) {
        return found;
    }

    try {
        const { recipes } = await finder.find({ root: checkout, paths: repo.manifest.recipes });

        for (const recipe of recipes) {
            found.set(recipe.key, { dir: recipe.dir, manifest: recipe.manifest });
        }
    } catch {
        // Mid-change; nothing from it.
    }

    return found;
}
