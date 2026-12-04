/**
 * Reading a repository from one tree (a working tree, or a commit in the git object store): its
 * manifest, and the manifest of every recipe it lists. This is what describing the repository's
 * published versions starts from, so `sous repo release` and a client building the same facts from
 * the repository's tags read it the same way.
 *
 * Nothing here judges what it reads beyond whether it can be read, and which keys a recipe manifest
 * dropped because this sous does not know them; a release adds its own checks.
 */

import path from "node:path";
import { ConfigError } from "@sous-io/sous-plugin-api";
import { REPO_MANIFEST_BASENAME } from "@sous-io/sous-plugin-formats";
import type { PublishedProblem, ReadSnapshotOptions, RecipePathExpander, RepoSnapshot, SnapshotRecipe, TreeReader } from "../../types.js";
import { describeError } from "../../part-a/util.js";
import { normalizeTreePath } from "./tree-reader.js";
import type { PublishedTools } from "./tools.js";

/** Characters that make a `recipes` entry a glob pattern. */
const GLOB_CHARACTERS = /[*?[\]{}]/;

/** The repository manifest's file name, as a message about a missing one names it. */
const REPO_MANIFEST_FILE = `${REPO_MANIFEST_BASENAME}.yaml`;

/**
 * The default expansion: each entry is a folder, and a glob pattern is an error.
 *
 * ```ts
 * literalRecipePaths(["recipes/a", "recipes/*"], { reader, manifestName: "sous.repo.yaml" });
 * // -> { paths: ["recipes/a"], problems: [{ level: "error", where: "recipes/*", ... }] }
 * ```
 */
export const literalRecipePaths: RecipePathExpander = (entries, { manifestName }) => {
    const paths: string[] = [];
    const problems: PublishedProblem[] = [];

    for (const entry of entries) {
        if (GLOB_CHARACTERS.test(entry)) {
            problems.push({
                level: "error",
                where: entry,
                message:
                    `this entry is a glob pattern, and this version of sous releases only recipe folders listed one by ` +
                    `one. List each recipe folder under 'recipes' in ${manifestName}.`,
            });
            continue;
        }

        paths.push(entry);
    }

    return { paths, problems };
};

/**
 * Reads a repository from a tree.
 *
 * ```ts
 * const snapshot = await readRepoSnapshot(tools, workingTreeReader("/work/widget"));
 * snapshot.recipes.map((recipe) => recipe.key); // -> ["review/checklist"]
 * ```
 *
 * @throws ConfigError when the tree holds no repository manifest, or it cannot be read.
 */
export async function readRepoSnapshot(tools: PublishedTools, reader: TreeReader, options: ReadSnapshotOptions = {}): Promise<RepoSnapshot> {
    const rootDir = reader.root;
    const relativeOf = (absolute: string) => normalizeTreePath(path.relative(rootDir, absolute));
    const isFile = (absolute: string) => reader.isFile(relativeOf(absolute));
    const location = tools.repoLocation.find(rootDir, isFile);

    if (location === undefined) {
        throw new ConfigError(`${reader.label} holds no '${REPO_MANIFEST_FILE}', so it is not a sous recipe repository.`);
    }

    const manifest = tools.repoManifest.parse(await parseFile(tools, reader, relativeOf(location.path)), reader.nameOf(relativeOf(location.path)));
    const manifestName = path.basename(location.path);
    const expanded = (options.expand ?? literalRecipePaths)(manifest.recipes, { reader, manifestName });
    const problems: PublishedProblem[] = [...expanded.problems];
    const recipes: SnapshotRecipe[] = [];

    for (const recipePath of expanded.paths) {
        const folder = normalizeTreePath(recipePath);
        const dir = path.join(rootDir, ...folder.split("/").filter(Boolean));

        if (!reader.isDirectory(folder)) {
            problems.push({
                level: "error",
                where: recipePath,
                message:
                    `${manifestName} lists this recipe folder, but there is no directory there. Create it, or remove the ` +
                    `path from the 'recipes' list.`,
            });
            continue;
        }

        let manifestPath: string | undefined;

        try {
            manifestPath = tools.manifests.find(dir, "recipe", isFile);
        } catch (error) {
            problems.push({ level: "error", where: recipePath, message: describeError(error) });
            continue;
        }

        if (manifestPath === undefined) {
            problems.push({
                level: "error",
                where: recipePath,
                message: `there is no recipe manifest in this folder. Every folder listed under 'recipes' holds one 'sous.recipe.yaml'.`,
            });
            continue;
        }

        const where = relativeOf(manifestPath);

        try {
            const raw = await parseFile(tools, reader, where);
            const warnings: string[] = [];
            const parsed = tools.recipeManifest.parse(raw, reader.nameOf(where), (message) => warnings.push(message));
            const recipe = parsed.namespace === undefined ? {} : { recipe: `${parsed.namespace}/${parsed.name}` };

            // A key this sous does not know was dropped; the author hears about each one.
            for (const message of warnings) {
                problems.push({ level: "warning", ...recipe, where, message });
            }

            if (parsed.namespace === undefined) {
                problems.push({
                    level: "error",
                    where,
                    message: `the recipe manifest names no 'namespace'. A recipe this repository publishes names its namespace; add one.`,
                });
                continue;
            }

            recipes.push({
                path: recipePath,
                dir,
                manifestPath,
                manifest: parsed as SnapshotRecipe["manifest"],
                key: `${parsed.namespace}/${parsed.name}`,
                raw,
            });
        } catch (error) {
            problems.push({ level: "error", where, message: describeError(error) });
        }
    }

    return { rootDir, location, manifestPath: location.path, manifest, recipes, problems };
}

/** Reads and parses one manifest of the tree, unchecked. */
async function parseFile(tools: PublishedTools, reader: TreeReader, relativePath: string): Promise<unknown> {
    const text = await reader.readText(relativePath);

    /* c8 ignore next 3: the file was just found in the same tree */
    if (text === undefined) {
        throw new ConfigError(`Sous could not read ${reader.nameOf(relativePath)}.`);
    }

    return tools.manifests.parseText(text, reader.nameOf(relativePath));
}
