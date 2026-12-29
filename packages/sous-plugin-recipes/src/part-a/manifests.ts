/**
 * Manifests as config (law L8, declarations as config): the `recipes.manifests` contributor adds
 * what each active recipe's manifest declares to the config, at fixed places a manifest may write
 * to, never a root key:
 *
 * - each `contents` group of a recipe held through `subscribes`, as one entry of `recipes.contents`;
 * - each `copies` entry of every active recipe (those held through `depends` too, since other
 *   recipes' templates can include their files), as one entry of `recipes.copies`, with the
 *   recipe's folder and repository, so the `recipes.copies` service never reads the manifest; a
 *   version pinned for some holders alone adds its own, from its own folder and manifest;
 * - each `edits` entry, appended to `editor.edits` with the recipe that declared it;
 * - what each recipe `requires` (Sous versions and npm plugins), as one entry of
 *   `recipes.requirements`, which `sous build` and `sous update` check before writing anything.
 *
 * Expressions in them (`$if`, `$elseif`, `$else`, `$expr`, `$file`) are evaluated by
 * `expressions.evaluator`, the machinery that evaluates them in config files, so they can read
 * recipe answers (the recipe's own scope), `host.platform` and `harness.id`; a `$file` can name a
 * file a copy brings in, at its path in the recipe, since the copies are added first. A recipe's name,
 * version, dependencies and variables stay fixed values: they are read before any project exists.
 *
 * Plugins respond to the entries: sous-plugin-skills to `skills`, sous-plugin-memories to `memories`, the
 * recipe config layers to `config`, the editor to `editor.edits`. The `content-kind` entities say
 * which kinds exist; a kind nobody registered is an error once the config has settled.
 */

import path from "node:path";
import { type ConfigBuilder, ConfigError, type ContributorDefinition, type JsonValue, type ServiceReader, type Sous, jsonSchema } from "@sous-io/sous-plugin-api";
import type { Requirements } from "@sous-io/sous-plugin-formats/types";
import { parseRecipeContentGroup, parseRecipeCopy } from "@sous-io/sous-plugin-formats";
import type { ActiveRecipeEntity, ActiveRecipePin, ContentKindEntity, RecipeContentsEntry, RecipeCopiesEntry } from "../types.js";
import { RECIPES_CONTENTS_KEY, RECIPES_COPIES_KEY } from "./contents.js";
import { compareBytewise } from "./util.js";

/** The contributor's id. */
export const MANIFESTS_CONTRIBUTOR = "recipes.manifests";

/** The config key the editor plugin applies; a recipe's `edits` are appended to it. */
export const EDITOR_EDITS_KEY = "editor.edits";

/** The entity kind for content kinds. */
export const CONTENT_KIND = "content-kind";

/** The config key listing what each active recipe requires. */
export const RECIPES_REQUIREMENTS_KEY = "recipes.requirements";

/**
 * One `recipes.requirements` entry: what one active recipe's manifest `requires`, with the recipe
 * that states it.
 *
 * ```json
 * { "recipe": "tooling/lint", "version": "1.4.0", "file": "tooling/lint/sous.recipe.yaml", "plugins": { "@acme/sous-plugin-lint": "^2.0.0" } }
 * ```
 */
export interface RecipeRequirementsEntry extends Requirements {
    /** The recipe: `namespace/recipe`. */
    readonly recipe: string;
    /** Its version; absent for one of the project's own recipes whose manifest names none. */
    readonly version?: string;
    /** Its manifest, as messages name it (`manifestLabel`). */
    readonly file: string;
}

/** The kinds sous registers itself. */
export const BUILT_IN_CONTENT_KINDS: readonly ContentKindEntity[] = [
    { id: "skills", description: "Skill folders, compiled into every place a harness reads skills from (sous-plugin-skills)." },
    { id: "memories", description: "Files read into every session, compiled into each memory file (sous-plugin-memories)." },
    { id: "prompts", description: "Prompt files." },
    { id: "config", description: "Config layers merged into the subscriber's config, limited to the keys a recipe may set." },
];

/** Where a path in a recipe folder has its bytes when a copy brought it in: the real file, and whether the copy is verbatim. */
export type VirtualFileLookup = (file: string) => { readonly realPath: string; readonly verbatim: boolean } | undefined;

/** The part of `expressions.evaluator` this file uses; sous-plugin-recipes does not depend on sous-plugin-expressions. */
interface ManifestEvaluator {
    hasExpressions(value: unknown): boolean;
    evaluateLayer(
        data: JsonValue,
        options: { file: string; config: ConfigBuilder; fromRecipe?: boolean; baseDir?: string; scopeKey?: string; virtualFile?: VirtualFileLookup },
    ): { value: JsonValue | undefined };
}

/**
 * The copied files of a recipe's shared version, by their absolute paths in its folder, for a
 * `$file` in its manifest; listed on the first question only, so a manifest whose `$file` names no
 * file of a recipe with copies lists nothing. `undefined` when the recipe has no copies.
 */
function copiedFileLookup(services: Pick<ServiceReader, "get" | "has">, config: ConfigBuilder, recipe: ActiveRecipeEntity): VirtualFileLookup | undefined {
    if ((recipe.manifest.copies ?? []).length === 0 || !services.has("recipes.copies")) {
        return undefined;
    }

    let files: Map<string, { realPath: string; verbatim: boolean }> | undefined;

    return (file) => {
        files ??= new Map(
            services
                .get("recipes.copies")
                .ofVersion(config, recipe.id, recipe.dir)
                .files.map((copied) => [path.resolve(recipe.dir, ...copied.path.split("/")), { realPath: copied.source, verbatim: copied.verbatim }]),
        );

        return files.get(path.resolve(file));
    };
}

/** Defines the `content-kind` entity kind and registers the built-in kinds. */
export function registerContentKinds(sous: Pick<Sous, "entities">): void {
    if (!sous.entities.kinds().includes(CONTENT_KIND)) {
        sous.entities.define(
            CONTENT_KIND,
            jsonSchema({ type: "object", properties: { id: { type: "string" }, description: { type: "string" } }, required: ["id", "description"] }),
            { description: "A kind of content a recipe's manifest may publish under contents; the plugin that adds it responds to recipes.contents entries of that kind." },
        );
    }

    for (const kind of BUILT_IN_CONTENT_KINDS) {
        sous.entities.add(CONTENT_KIND, { ...kind });
    }
}

/** How a manifest is named in messages and in `sous config get --layers`: `acme/widget/sous.recipe.yaml`. */
export function manifestLabel(recipe: Pick<ActiveRecipeEntity, "id">): string {
    return `${recipe.id}/sous.recipe.yaml`;
}

/** The `recipes.manifests` contributor. */
export function manifestsContributor(services: Pick<ServiceReader, "get" | "has">, after: readonly string[]): ContributorDefinition {
    return {
        id: MANIFESTS_CONTRIBUTOR,
        after: [...after],

        contribute(config) {
            const evaluator = services.has("expressions.evaluator") ? (services.get("expressions.evaluator") as unknown as ManifestEvaluator) : undefined;
            const recipes = [...config.entities("active-recipe")].sort((left, right) => compareBytewise(left.id, right.id));

            for (const recipe of recipes) {
                // Copies hold plain values, so they are in the config before the expressions that
                // may read a copied file (`$file`) run.
                for (const entry of [...copiesEntries(recipe), ...pinnedCopiesEntries(recipe)]) {
                    config.atPath(RECIPES_COPIES_KEY).append(entry);
                }

                const declared = evaluateManifest(recipe, config, evaluator, copiedFileLookup(services, config, recipe));
                const requirements = requirementsEntry(recipe);

                if (requirements !== undefined) {
                    config.atPath(RECIPES_REQUIREMENTS_KEY).append(requirements);
                }

                if (recipe.kind === "subscribes") {
                    declared.contents.forEach((group, index) => {
                        config.atPath(RECIPES_CONTENTS_KEY).append(contentsEntry(recipe, group, index));
                    });
                }

                for (const edit of declared.edits) {
                    config.atPath(EDITOR_EDITS_KEY).append(editEntry(recipe, edit));
                }
            }
        },
    };
}

/** What one manifest declares, its expressions evaluated. */
export interface DeclaredValues {
    readonly contents: unknown[];
    readonly edits: unknown[];
}

/**
 * Evaluates a manifest's `contents` and `edits` as config, in the recipe's own variable scope. A
 * `$file` is relative to the recipe's folder, and reads a copied file through `virtualFile`.
 */
export function evaluateManifest(recipe: ActiveRecipeEntity, config: ConfigBuilder, evaluator: ManifestEvaluator | undefined, virtualFile?: VirtualFileLookup): DeclaredValues {
    const data = { contents: recipe.manifest.contents ?? [], edits: recipe.manifest.edits ?? [] } as unknown as JsonValue;

    if (evaluator === undefined || !evaluator.hasExpressions(data)) {
        return data as unknown as DeclaredValues;
    }

    const options = { file: manifestLabel(recipe), config, fromRecipe: true, baseDir: recipe.dir, scopeKey: recipe.id, ...(virtualFile === undefined ? {} : { virtualFile }) };
    const value = evaluator.evaluateLayer(data, options).value as
        | Partial<DeclaredValues>
        | undefined;

    return { contents: value?.contents ?? [], edits: value?.edits ?? [] };
}

/**
 * The `recipes.requirements` entry of one active recipe, or `undefined` when its manifest requires
 * nothing (no `requires`, or one with no Sous range and no plugin).
 */
export function requirementsEntry(recipe: Pick<ActiveRecipeEntity, "id" | "version" | "manifest">): RecipeRequirementsEntry | undefined {
    const { sous, plugins } = recipe.manifest.requires ?? {};
    const hasPlugins = plugins !== undefined && Object.keys(plugins).length > 0;

    if (sous === undefined && !hasPlugins) {
        return undefined;
    }

    return {
        recipe: recipe.id,
        ...(recipe.version === undefined ? {} : { version: recipe.version }),
        file: manifestLabel(recipe),
        ...(sous === undefined ? {} : { sous }),
        ...(hasPlugins ? { plugins: { ...plugins } } : {}),
    };
}

/** One `recipes.contents` entry, checked after its expressions were evaluated. */
export function contentsEntry(recipe: Pick<ActiveRecipeEntity, "id" | "dir">, group: unknown, index: number): RecipeContentsEntry {
    const checked = parseRecipeContentGroup(group, `${manifestLabel(recipe)} contents[${index}]`);

    return {
        recipe: recipe.id,
        dir: recipe.dir,
        kind: checked.kind,
        include: checked.include,
        ...(checked.exclude === undefined ? {} : { exclude: checked.exclude }),
    };
}

/**
 * The `recipes.copies` entries of one active recipe's shared version: one per entry of its
 * manifest's `copies`, as `parseRecipeCopy` checks it (copies hold plain values only, so nothing is
 * evaluated). A working copy (a linked recipe, one of the project's own) takes only files git
 * tracks; a store entry holds only what was released.
 */
export function copiesEntries(
    recipe: ActiveRecipeEntity | Pick<ActiveRecipeEntity, "id" | "dir" | "manifest" | "source" | "repository" | "version">,
): RecipeCopiesEntry[] {
    const unavailable = "copiesUnavailable" in recipe ? recipe.copiesUnavailable : undefined;

    return versionCopiesEntries(recipe, { ...recipe, ...(unavailable === undefined ? {} : { copiesUnavailable: unavailable }) });
}

/**
 * The `recipes.copies` entries of the versions of one active recipe pinned for some holders alone,
 * each with its own folder, manifest and repository, so a holder's includes find the copied files
 * of the version it pins. Pins at one folder share their entries (`holders` lists them all); a pin
 * whose folder is the shared version's (a linked working copy answers for every version) adds
 * none, since the shared version's entries already cover it.
 */
export function pinnedCopiesEntries(recipe: ActiveRecipeEntity | Pick<ActiveRecipeEntity, "id" | "dir" | "source" | "pins">): RecipeCopiesEntry[] {
    const byDir = new Map<string, ActiveRecipePin[]>();

    for (const pin of recipe.pins ?? []) {
        if (pin.dir !== recipe.dir) {
            byDir.set(pin.dir, [...(byDir.get(pin.dir) ?? []), pin]);
        }
    }

    return [...byDir.values()].flatMap((pins) => {
        const holders = pins.map((pin) => pin.holder).sort(compareBytewise);

        return versionCopiesEntries({ id: recipe.id, source: recipe.source }, { ...pins[0]!, holders });
    });
}

/** The entries of one version: the recipe's own fields, and the version's folder, manifest and copied files. */
function versionCopiesEntries(
    recipe: Pick<ActiveRecipeEntity, "id" | "source">,
    version: Pick<ActiveRecipePin, "dir" | "manifest" | "repository" | "copiesUnavailable"> & { readonly version?: string; readonly holders?: readonly string[] },
): RecipeCopiesEntry[] {
    const tracked = recipe.source === "project" || recipe.source === "link";
    const label = version.holders === undefined ? manifestLabel(recipe) : `${manifestLabel(recipe)} (version ${version.version} pinned for ${version.holders.join(", ")})`;

    return (version.manifest.copies ?? []).map((copy, index) => ({
        recipe: recipe.id,
        dir: version.dir,
        ...(version.version === undefined ? {} : { version: version.version }),
        ...(version.holders === undefined ? {} : { holders: [...version.holders] }),
        ...(version.repository === undefined ? {} : { repository: { root: version.repository.root, recipePath: version.repository.recipePath } }),
        tracked,
        ...(version.copiesUnavailable === undefined ? {} : { unavailable: { ...version.copiesUnavailable } }),
        index,
        copy: parseRecipeCopy(copy, `${label} copies[${index}]`),
    }));
}

/**
 * One `editor.edits` entry: the manifest's entry as written (its expressions evaluated), with the
 * recipe that declared it. A relative `file` stays relative: the editor reads it from the project
 * root, as every relative `file` in `editor.edits`.
 */
export function editEntry(recipe: Pick<ActiveRecipeEntity, "id">, edit: unknown): Record<string, unknown> {
    if (typeof edit !== "object" || edit === null || Array.isArray(edit)) {
        throw new ConfigError(`${manifestLabel(recipe)} declares an edit that is not an object, after its expressions were evaluated.`);
    }

    return { ...(edit as Record<string, unknown>), recipe: recipe.id };
}

/**
 * The error for `recipes.contents` entries whose kind no `content-kind` entity registers, judged
 * once the config has settled (a plugin a recipe ships may register its kind in a later pass), or
 * `undefined` when every kind is known.
 *
 * ```text
 * The recipe acme/widget publishes content of the kind "claude-code-plugn", which no plugin registers.
 *   The plugin that provides it may be missing from npm (see the recipe's requires.plugins), or may ship as part of a recipe the project does not subscribe to.
 * ```
 */
export function unknownKindsError(entries: unknown, kinds: readonly ContentKindEntity[]): ConfigError | undefined {
    if (!Array.isArray(entries)) {
        return undefined;
    }

    const known = new Set(kinds.map((kind) => kind.id));
    const unknown = (entries as RecipeContentsEntry[]).filter((entry) => typeof entry?.kind === "string" && !known.has(entry.kind));

    if (unknown.length === 0) {
        return undefined;
    }

    const lines = [...new Set(unknown.map((entry) => `The recipe ${entry.recipe} publishes content of the kind "${entry.kind}", which no plugin registers.`))];

    return new ConfigError(lines.join("\n"), {
        details: [
            "The plugin that provides the kind may be missing from npm (a plugin the recipe names under requires.plugins), or may ship as part of a recipe the project does not subscribe to.",
            `Kinds registered here: ${[...known].sort(compareBytewise).join(", ") || "none"}.`,
        ],
    });
}

/** The `recipes.requirements` config key. */
export const recipesRequirementsConfigKey = {
    id: RECIPES_REQUIREMENTS_KEY,
    description: "What each active recipe's manifest requires (requires.sous and requires.plugins), one entry per recipe that states any, added by sous-plugin-recipes (read-only in practice).",
    schema: jsonSchema({
        type: "array",
        default: [],
        items: {
            type: "object",
            required: ["recipe", "file"],
            properties: {
                recipe: { type: "string" },
                version: { type: "string" },
                file: { type: "string" },
                sous: { type: "string" },
                plugins: { type: "object", additionalProperties: { type: "string" } },
            },
        },
    }),
};

/** The `recipes.copies` config key. */
export const recipesCopiesConfigKey = {
    id: RECIPES_COPIES_KEY,
    description:
        "What each active recipe's manifest copies in from elsewhere in its repository, one entry per copies entry, with the recipe's folder and repository, added by sous-plugin-recipes (read-only in practice).",
    schema: jsonSchema({
        type: "array",
        default: [],
        items: {
            type: "object",
            required: ["recipe", "dir", "tracked", "index", "copy"],
            properties: {
                recipe: { type: "string" },
                dir: { type: "string" },
                repository: {
                    type: "object",
                    required: ["root", "recipePath"],
                    properties: { root: { type: "string" }, recipePath: { type: "string" } },
                },
                version: { type: "string" },
                holders: { type: "array", items: { type: "string" } },
                tracked: { type: "boolean" },
                unavailable: {
                    type: "object",
                    required: ["reason"],
                    properties: { reason: { enum: ["host-cannot-fetch", "index-unknown", "not-downloaded", "needs-newer-sous"] }, host: { type: "string" } },
                },
                index: { type: "integer", minimum: 0 },
                copy: {
                    type: "object",
                    required: ["relativeTo", "include", "destination", "verbatim"],
                    properties: {
                        relativeTo: { enum: ["repo", "recipe"] },
                        include: { type: "array", items: { type: "string" } },
                        exclude: { type: "array", items: { type: "string" } },
                        destination: { type: "string" },
                        verbatim: { type: "boolean" },
                        modifyPath: {
                            type: "array",
                            items: { type: "object", required: ["find", "replace"], properties: { find: { type: "string" }, replace: { type: "string" } } },
                        },
                    },
                },
            },
        },
    }),
};

/** The `recipes.contents` config key. */
export const recipesContentsConfigKey = {
    id: RECIPES_CONTENTS_KEY,
    description: "What each active recipe's manifest publishes, one entry per contents group, added by sous-plugin-recipes (read-only in practice).",
    schema: jsonSchema({
        type: "array",
        default: [],
        items: {
            type: "object",
            required: ["recipe", "dir", "kind", "include"],
            properties: {
                recipe: { type: "string" },
                dir: { type: "string" },
                kind: { type: "string" },
                include: { type: "array" },
                exclude: { type: "array", items: { type: "string" } },
            },
        },
    }),
};
