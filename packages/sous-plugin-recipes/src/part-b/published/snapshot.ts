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
import type { PublishedProblem, ReadSnapshotOptions, RepoSnapshot, SnapshotRecipe, TreeReader } from "../../types.js";
import { normalizeTreePath } from "./tree-reader.js";
import type { PublishedTools } from "./tools.js";

/** The repository manifest's file name, as a message about a missing one names it. */
const REPO_MANIFEST_FILE = `${REPO_MANIFEST_BASENAME}.yaml`;

/**
 * Reads a repository from a tree. The manifest's `recipes` entries (folders or glob patterns) are
 * expanded, and each recipe's namespace worked out, by `recipes.finder`, the same code a project
 * uses for its own recipes.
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
    const found = await tools.finder.findIn(reader, { paths: manifest.recipes, ...(options.configName === undefined ? {} : { configName: options.configName }) });
    const problems: PublishedProblem[] = found.problems.map((message) => ({ level: "error", where: `${manifestName} recipes`, message }));

    // A folder listed by name must be there and be (or hold) a recipe; a pattern may match nothing yet.
    for (const entry of manifest.recipes) {
        const covered = found.recipes.some((recipe) => recipe.path === entry || (tools.globs.hasGlob(entry) && coveredByPattern(tools, relativeOf(recipe.dir), entry)));

        if (covered || tools.globs.hasGlob(entry)) {
            if (!covered) {
                problems.push({
                    level: "warning",
                    where: entry,
                    message: `${manifestName} lists this pattern under 'recipes', and it matches no recipe folder yet.`,
                });
            }

            continue;
        }

        const folder = normalizeTreePath(entry);

        // A manifest that is there but could not be read, or a key found twice, the finder reported.
        if (reader.isDirectory(folder) && tools.manifests.find(path.join(rootDir, ...folder.split("/").filter(Boolean)), "recipe", isFile) !== undefined) {
            continue;
        }

        problems.push(
            reader.isDirectory(folder)
                ? {
                      level: "error",
                      where: entry,
                      message: `there is no recipe manifest in this folder or below it. Every recipe folder listed under 'recipes' holds one 'sous.recipe.yaml'.`,
                  }
                : {
                      level: "error",
                      where: entry,
                      message:
                          `${manifestName} lists this recipe folder, but there is no directory there. Create it, or remove the ` +
                          `path from the 'recipes' list.`,
                  },
        );
    }

    // A key this sous does not know was dropped from a recipe manifest; the author hears about each one.
    for (const recipe of found.recipes) {
        for (const message of recipe.warnings ?? []) {
            problems.push({ level: "warning", recipe: recipe.key, where: relativeOf(recipe.manifestFile), message });
        }
    }

    const recipes: SnapshotRecipe[] = found.recipes.map((recipe) => ({
        path: relativeOf(recipe.dir),
        dir: recipe.dir,
        manifestPath: recipe.manifestFile,
        // The namespace worked out is the recipe's own from here on.
        manifest: { ...recipe.manifest, namespace: recipe.namespace },
        key: recipe.key,
        raw: recipe.raw,
        namespaceFrom: recipe.namespaceFrom,
        ...(recipe.namespaceFile === undefined ? {} : { namespaceFile: recipe.namespaceFile }),
    }));

    return { rootDir, location, manifestPath: location.path, manifest, recipes, namespaceFiles: found.namespaceFiles, problems };
}

/** Whether a pattern matches a recipe folder or a folder above it. */
function coveredByPattern(tools: PublishedTools, folder: string, pattern: string): boolean {
    const segments = folder.split("/");
    const normalized = normalizeTreePath(pattern);

    return segments.some((_segment, index) => tools.globs.isMatch(segments.slice(0, index + 1).join("/"), normalized));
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
