/**
 * What a release asks about the files a recipe's `copies` bring in from elsewhere in its
 * repository. Listing them, hashing them and saying which recipe owns a path belong to
 * sous-plugin-recipes (`recipes.copies`, `recipes.published` `copiesOf`); this only asks those
 * owners the questions a release, a check and a submission have, and asks nothing of a recipe
 * that has no copies.
 */

import { parseCopiesHashTrailer } from "@sous-io/sous-plugin-formats";
import type { IndexCopies, RecipeCopy } from "@sous-io/sous-plugin-formats/types";
import type { CopiesListing, PublishedRecipe } from "@sous-io/sous-plugin-recipes/types";
import type { AuthoringTools } from "../tools.js";
import type { RepoGit } from "./git.js";
import { toPosix, type ValidatedRecipe } from "./repository.js";

/** A recipe as these questions need it: its key, its folder in the repository and its manifest's copies. */
export type RecipeWithCopies = Pick<PublishedRecipe, "key" | "path" | "manifest">;

/** The recipe's copies, in manifest order; `[]` when it has none. */
export function copiesOf(recipe: { readonly manifest: { readonly copies?: readonly RecipeCopy[] } }): readonly RecipeCopy[] {
    return recipe.manifest.copies ?? [];
}

/** Whether the recipe's manifest has any copy. */
export function hasCopies(recipe: { readonly manifest: { readonly copies?: readonly RecipeCopy[] } }): boolean {
    return copiesOf(recipe).length > 0;
}

/**
 * The files a recipe's copies bring in from the working tree, only files git tracks, with any
 * copied file landing on one of the recipe's own files listed as a collision.
 *
 * @throws ConfigError, from `recipes.copies`, naming the recipe and the path.
 */
export function listWorkingCopies(tools: Pick<AuthoringTools, "copies">, rootDir: string, recipe: ValidatedRecipe): CopiesListing {
    return tools.copies.list({ root: rootDir, recipePath: toPosix(recipe.path), recipeDir: recipe.dir, copies: copiesOf(recipe), recipe: recipe.key, tracked: true });
}

/**
 * What the index records about a recipe's copies in the working tree; `undefined`, reading
 * nothing, for a recipe without copies.
 */
export async function workingCopies(tools: Pick<AuthoringTools, "published">, rootDir: string, recipe: RecipeWithCopies): Promise<IndexCopies | undefined> {
    return hasCopies(recipe) ? tools.published.copiesOf({ root: rootDir, tracked: true }, recipe) : undefined;
}

/**
 * The copies hash a tag records for a version of a recipe with copies: the `Sous-Copies-Hash` line
 * of its message when it has one, otherwise the hash of the copied files in a checkout of the tag
 * (a tag cut by hand, or by a Sous older than copies). `recipe` is the recipe as the tag carries
 * it. `undefined` when the recipe at the tag has no copies.
 *
 * @throws ConfigError, from `recipes.published` `copiesOf`, when the copied files at the tag cannot be listed.
 */
export async function taggedCopiesHash(tools: Pick<AuthoringTools, "published">, git: RepoGit, tag: string, recipe: RecipeWithCopies): Promise<string | undefined> {
    if (!hasCopies(recipe)) {
        return undefined;
    }

    const message = await git.tagMessage(tag);
    const recorded = message === undefined ? undefined : parseCopiesHashTrailer(message);

    if (recorded !== undefined) {
        return recorded;
    }

    return (await taggedCopies(tools, git, tag, recipe))?.hash;
}

/**
 * What the index records about a recipe's copies at a tag, from a checkout of the whole tree there;
 * `undefined`, checking nothing out, when the recipe at the tag has no copies.
 *
 * @throws ConfigError, from `recipes.published` `copiesOf`, when the copied files at the tag cannot be listed.
 */
export async function taggedCopies(tools: Pick<AuthoringTools, "published">, git: RepoGit, tag: string, recipe: RecipeWithCopies): Promise<IndexCopies | undefined> {
    if (!hasCopies(recipe)) {
        return undefined;
    }

    return git.withTree(tag, "", (checkout) => tools.published.copiesOf({ root: checkout, tracked: true }, recipe));
}
