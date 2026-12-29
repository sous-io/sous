/**
 * What the index records about a version's copies (`IndexVersion.copies`), the one implementation
 * release and the tags index share. The listing belongs to `recipes.copies` and the hash to
 * `formats.recipe-hash`; this only puts the two together with the copies' repository patterns.
 */

import { copySourceOf } from "@sous-io/sous-plugin-formats";
import type { CopySource, IndexCopies } from "@sous-io/sous-plugin-formats/types";
import type { PublishedRecipe, RepositoryFiles } from "../../types.js";
import type { PublishedTools } from "./tools.js";
import { normalizeTreePath } from "./tree-reader.js";

/**
 * A version's copies as the index records them, from the repository's files at that version;
 * `undefined`, reading nothing, when the manifest has no copies.
 *
 * ```ts
 * await describeCopies(tools, { root: "/work/repo", tracked: true }, recipe);
 * // -> { hash: "sha256-...", sources: [{ include: ["docs/**\/*"] }] }
 * ```
 *
 * @throws ConfigError, from `recipes.copies`, for a pattern that climbs above the repository, a
 *   symbolic link among the matched files, or a real path that leaves `files.root`.
 */
export async function describeCopies(tools: Pick<PublishedTools, "copies" | "hash">, files: RepositoryFiles, recipe: PublishedRecipe): Promise<IndexCopies | undefined> {
    const copies = recipe.manifest.copies ?? [];

    if (copies.length === 0) {
        return undefined;
    }

    const recipePath = normalizeTreePath(recipe.path);
    const sources = copySourcesOf(recipe);
    const listing = tools.copies.list({ root: files.root, recipePath, copies, recipe: recipe.key, tracked: files.tracked });

    return { hash: await tools.hash.hashFiles(tools.copies.hashInput(listing)), sources };
}

/**
 * The repository-relative patterns of a recipe's copies, in manifest order, as the index records
 * them (`IndexCopies.sources`); `[]` when the manifest has none.
 *
 * ```ts
 * copySourcesOf({ key: "acme/widget", path: "recipes/widget", manifest: { copies: [{ relativeTo: "recipe", include: ["../../docs/**\/*"], ... }] } });
 * // -> [{ include: ["docs/**\/*"] }]
 * ```
 *
 * @throws ConfigError, from `copySourceOf`, for a pattern that climbs above the repository.
 */
export function copySourcesOf(recipe: PublishedRecipe): CopySource[] {
    const recipePath = normalizeTreePath(recipe.path);

    return (recipe.manifest.copies ?? []).map((copy, index) => copySourceOf(copy, recipePath, `${recipe.key} copies[${index}]`));
}
