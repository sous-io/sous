/**
 * Listing a repository's release tags (`namespace/recipe@1.2.3`). The tag names themselves are
 * formatted and parsed by sous-plugin-formats (`tagFor`, `parseRecipeTag`).
 */

import { parseRecipeTag, recipeTagKey } from "@sous-io/sous-plugin-formats";
import type { RecipeTag } from "@sous-io/sous-plugin-formats/types";
import type { RepoGit } from "../shared/git.js";

/** Every recipe release tag in a repository; other tags are left out. */
export async function listRecipeTags(git: RepoGit): Promise<RecipeTag[]> {
    const output = await git.run(["tag", "--list", "*@*"]);
    const tags: RecipeTag[] = [];

    for (const line of output.split("\n")) {
        const parsed = parseRecipeTag(line.trim());

        if (parsed !== undefined) {
            tags.push(parsed);
        }
    }

    return tags;
}

/** Groups tags by recipe key. */
export function groupTagsByKey(tags: readonly RecipeTag[]): Map<string, RecipeTag[]> {
    const grouped = new Map<string, RecipeTag[]>();

    for (const tag of tags) {
        const key = recipeTagKey(tag);
        const list = grouped.get(key);

        if (list === undefined) {
            grouped.set(key, [tag]);
        } else {
            list.push(tag);
        }
    }

    return grouped;
}
