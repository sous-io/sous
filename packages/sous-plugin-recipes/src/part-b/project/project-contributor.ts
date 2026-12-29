/**
 * The `recipes.project` contributor: the project's own recipes, read live from its working tree on
 * every build.
 *
 * Every recipe the `projectRecipes.paths` cover (`.sous/recipes/*` by default) becomes an
 * `active-recipe` entity with `source: "project"`, under the reserved repository name `project`,
 * unless `projectRecipes.exclude` names it. It has no lockfile entry and no store entry. Its config
 * layers, plugin, handlers and content then join the loop as any active recipe's do.
 *
 * Following law L8, the project's own `sous.repo.yaml` and every `sous.namespace.yaml` the search
 * passed enter the config here, as `recipes.repository` and `recipes.namespaces`.
 */

import type { ContributorDefinition } from "@sous-io/sous-plugin-api";
import { compilePatternFinder, type GlobMatcher } from "@sous-io/sous-plugin-host";
import type { ProjectActiveRecipe, ProjectNamespaceDeclaration, ProjectRecipesSettings, ProjectRepositoryDeclaration } from "../../types.js";
import { CONTRIBUTORS, DEFAULT_PROJECT_RECIPE_PATHS, PROJECT_HOLDER, PROJECT_NAMESPACES_KEY, PROJECT_RECIPES_REPO, PROJECT_REPOSITORY_KEY } from "../constants.js";
import type { PartBRuntime } from "../runtime.js";
import { messageOf } from "../support.js";
import { workingCopyRepository } from "../../part-a/copies.js";

/** The config path `projectRecipes.exclude` entries are named by. */
const EXCLUDE_KEY = "projectRecipes.exclude";

/**
 * The `projectRecipes` settings with their defaults: `paths` `[".sous/recipes/*"]`, `exclude` `[]`.
 * A value that is not a list of strings counts as its default; validation reports it.
 */
export function projectRecipeSettings(value: unknown): ProjectRecipesSettings {
    const settings = typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Partial<Record<keyof ProjectRecipesSettings, unknown>>) : {};
    const strings = (list: unknown): string[] | undefined => (Array.isArray(list) && list.every((item) => typeof item === "string") ? [...(list as string[])] : undefined);

    return { paths: strings(settings.paths) ?? [...DEFAULT_PROJECT_RECIPE_PATHS], exclude: strings(settings.exclude) ?? [] };
}

/**
 * Which `projectRecipes.exclude` entry leaves a recipe out, as a config path, or `undefined`. An
 * entry is a recipe key, a glob or a `/regular expression/`, as in `recipes.memories.exclude`; a
 * bare namespace (`tooling`) leaves out every recipe in it.
 *
 * ```ts
 * excludedBy(["tooling", "docs/draft-*"], isMatch)("tooling/review-helpers"); // "projectRecipes.exclude[0]"
 * ```
 */
export function excludedBy(entries: readonly string[], isMatch: GlobMatcher): (key: string) => string | undefined {
    const finder = compilePatternFinder(entries, EXCLUDE_KEY, isMatch);
    const namespaces = entries.map((entry, index) => ({ entry, index })).filter(({ entry }) => /^[^/*?[\]{}]+$/.test(entry));

    return (key) => {
        const namespace = namespaces.find(({ entry }) => key.startsWith(`${entry}/`));

        return namespace === undefined ? finder(key) : `${EXCLUDE_KEY}[${namespace.index}]`;
    };
}

/** The `recipes.project` contributor. */
export function projectContributor(runtime: PartBRuntime): ContributorDefinition {
    return {
        id: CONTRIBUTORS.project,
        // Before `recipes.fetch`, which reads these recipes to skip subscribed ones they replace.
        before: [CONTRIBUTORS.fetch],

        async contribute(config) {
            const project = config.project;

            if (project === undefined) {
                return;
            }

            const services = runtime.services;
            const manifests = services.get("formats.manifests");

            // Law L8: the project's own repository manifest enters the config as values.
            try {
                const repository = await manifests.readRepo(project.root);

                if (repository !== undefined) {
                    const declaration: ProjectRepositoryDeclaration = { file: repository.path, manifest: repository.manifest };

                    config.atPath(PROJECT_REPOSITORY_KEY).set(declaration);
                }
            } catch (error) {
                config.warn(`Sous could not read this project's repository manifest, so it is left out: ${messageOf(error)}`);
            }

            const settings = projectRecipeSettings(config.atPath("projectRecipes").get());

            if (settings.paths.length === 0) {
                return;
            }

            const name = config.atPath("name").get<unknown>();
            const found = await services.get("recipes.finder").find({ root: project.root, paths: settings.paths, ...(typeof name === "string" ? { configName: name } : {}) });

            for (const problem of found.problems) {
                config.warn(problem);
            }

            if (found.namespaceFiles.length > 0) {
                const namespaces: ProjectNamespaceDeclaration[] = found.namespaceFiles.map((file) => ({
                    file: file.file,
                    dir: file.dir,
                    ...(file.manifest.name === undefined ? {} : { name: file.manifest.name }),
                    ...(file.manifest.description === undefined ? {} : { description: file.manifest.description }),
                }));

                config.atPath(PROJECT_NAMESPACES_KEY).set(namespaces);
            }

            const globs = services.get("host.globs");
            let excluded: (key: string) => string | undefined;

            try {
                excluded = excludedBy(settings.exclude, (text, pattern) => globs.isMatch(text, pattern));
            } catch (error) {
                config.warn(`${messageOf(error)} No project recipe is left out until it is fixed.`);
                excluded = () => undefined;
            }

            for (const recipe of found.recipes) {
                if (excluded(recipe.key) !== undefined) {
                    continue;
                }

                const entity: ProjectActiveRecipe = {
                    id: recipe.key,
                    namespace: recipe.namespace,
                    name: recipe.name,
                    repo: PROJECT_RECIPES_REPO,
                    identity: PROJECT_RECIPES_REPO,
                    ...(recipe.manifest.version === undefined ? {} : { version: recipe.manifest.version }),
                    kind: "subscribes",
                    requestedBy: [PROJECT_HOLDER],
                    dir: recipe.dir,
                    source: "project",
                    // The namespace worked out is the recipe's own from here on.
                    manifest: { ...recipe.manifest, namespace: recipe.namespace },
                    namespaceFrom: recipe.namespaceFrom,
                    ...(recipe.namespaceFile === undefined ? {} : { namespaceFile: recipe.namespaceFile }),
                    // A project's own recipe copies from the project's working copy.
                    repository: workingCopyRepository(project.root, recipe.dir),
                };

                config.addEntity("active-recipe", entity);
            }
        },
    };
}
