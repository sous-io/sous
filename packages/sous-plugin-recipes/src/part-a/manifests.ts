/**
 * Manifests as config (law L8, declarations as config): the `recipes.manifests` contributor adds
 * what each active recipe's manifest declares to the config, at fixed places a manifest may write
 * to, never a root key:
 *
 * - each `contents` group of a recipe held through `subscribes`, as one entry of `recipes.contents`;
 *   a group whose kind no `content-kind` entity registers goes to `recipes.leftOutContents` instead,
 *   and is reported once the config has settled;
 * - each `edits` entry, appended to `editor.edits` with the recipe that declared it;
 * - what each recipe `requires` (Sous versions and npm plugins), as one entry of
 *   `recipes.requirements`, which `sous build` and `sous update` check before writing anything.
 *
 * Expressions in them (`$if`, `$elseif`, `$else`, `$expr`, `$file`) are evaluated by
 * `expressions.evaluator`, the machinery that evaluates them in config files, so they can read
 * recipe answers (the recipe's own scope), `host.platform` and `harness.id`. A recipe's name,
 * version, dependencies and variables stay fixed values: they are read before any project exists.
 *
 * Plugins respond to the entries: sous-plugin-skills to `skills`, sous-plugin-memories to `memories`, the
 * recipe config layers to `config`, the editor to `editor.edits`. The `content-kind` entities say
 * which kinds exist; a group of a kind nobody registered is left out, since no plugin would act on
 * it, and reported as a warning.
 */

import { type ConfigBuilder, ConfigError, type ContributorDefinition, type JsonValue, type ServiceReader, type Sous, jsonSchema } from "@sous-io/sous-plugin-api";
import type { Requirements } from "@sous-io/sous-plugin-formats/types";
import { parseRecipeContentGroup } from "@sous-io/sous-plugin-formats";
import type { ActiveRecipeEntity, ContentKindEntity, RecipeContentsEntry } from "../types.js";
import { RECIPES_CONTENTS_KEY } from "./contents.js";
import { compareBytewise } from "./util.js";

/** The contributor's id. */
export const MANIFESTS_CONTRIBUTOR = "recipes.manifests";

/** The config key the editor plugin applies; a recipe's `edits` are appended to it. */
export const EDITOR_EDITS_KEY = "editor.edits";

/** The entity kind for content kinds. */
export const CONTENT_KIND = "content-kind";

/** The config key listing what each active recipe requires. */
export const RECIPES_REQUIREMENTS_KEY = "recipes.requirements";

/** The config key listing the contents groups left out because no plugin registers their kind. */
export const RECIPES_LEFT_OUT_CONTENTS_KEY = "recipes.leftOutContents";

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

/** One `recipes.leftOutContents` entry: a contents group no plugin would act on. */
export interface LeftOutContentsEntry {
    /** The recipe that declared it. */
    readonly recipe: string;
    /** The kind nobody registers. */
    readonly kind: string;
    /** Where the group is in the manifest's `contents`. */
    readonly group: number;
}

/** The kinds sous registers itself. */
export const BUILT_IN_CONTENT_KINDS: readonly ContentKindEntity[] = [
    { id: "skills", description: "Skill folders, compiled into every place a harness reads skills from (sous-plugin-skills)." },
    { id: "memories", description: "Files read into every session, compiled into each memory file (sous-plugin-memories)." },
    { id: "prompts", description: "Prompt files." },
    { id: "config", description: "Config layers merged into the subscriber's config, limited to the keys a recipe may set." },
];

/** The part of `expressions.evaluator` this file uses; sous-plugin-recipes does not depend on sous-plugin-expressions. */
interface ManifestEvaluator {
    hasExpressions(value: unknown): boolean;
    evaluateLayer(
        data: JsonValue,
        options: { file: string; config: ConfigBuilder; fromRecipe?: boolean; baseDir?: string; scopeKey?: string },
    ): { value: JsonValue | undefined };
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
            // Read as a list, so a kind a recipe's plugin registers in a later pass runs this again.
            const kinds = new Set(config.entities(CONTENT_KIND).map((kind) => kind.id));

            for (const recipe of recipes) {
                const declared = evaluateManifest(recipe, config, evaluator);
                const requirements = requirementsEntry(recipe);

                if (requirements !== undefined) {
                    config.atPath(RECIPES_REQUIREMENTS_KEY).append(requirements);
                }

                if (recipe.kind === "subscribes") {
                    declared.contents.forEach((group, index) => {
                        const entry = contentsEntry(recipe, group, index);

                        if (kinds.has(entry.kind)) {
                            config.atPath(RECIPES_CONTENTS_KEY).append(entry);
                        } else {
                            config.atPath(RECIPES_LEFT_OUT_CONTENTS_KEY).append({ recipe: recipe.id, kind: entry.kind, group: index } satisfies LeftOutContentsEntry);
                        }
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

/** Evaluates a manifest's `contents` and `edits` as config, in the recipe's own variable scope. */
export function evaluateManifest(recipe: ActiveRecipeEntity, config: ConfigBuilder, evaluator: ManifestEvaluator | undefined): DeclaredValues {
    const data = { contents: recipe.manifest.contents ?? [], edits: recipe.manifest.edits ?? [] } as unknown as JsonValue;

    if (evaluator === undefined || !evaluator.hasExpressions(data)) {
        return data as unknown as DeclaredValues;
    }

    const value = evaluator.evaluateLayer(data, { file: manifestLabel(recipe), config, fromRecipe: true, baseDir: recipe.dir, scopeKey: recipe.id }).value as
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
 * The warnings for the contents groups left out because no `content-kind` entity registers their
 * kind, one per recipe and kind, each with the hint that names where the kind may come from; `[]`
 * when nothing was left out. Judged from the finished config, since a plugin a recipe ships may
 * register its kind in a later pass.
 *
 * ```text
 * The recipe acme/widget publishes content of the kind "claude-code-plugn", which no plugin registers, so Sous left that content out. The plugin that provides the kind may be missing from npm (a plugin the recipe names under requires.plugins), or may ship as part of a recipe the project does not subscribe to. Kinds registered here: config, memories, prompts, skills.
 * ```
 */
export function leftOutContentsWarnings(leftOut: unknown, kinds: readonly ContentKindEntity[]): string[] {
    if (!Array.isArray(leftOut) || leftOut.length === 0) {
        return [];
    }

    const registered = kinds.map((kind) => kind.id).sort(compareBytewise).join(", ") || "none";
    const pairs = [...new Set((leftOut as LeftOutContentsEntry[]).map((entry) => JSON.stringify([entry.recipe, entry.kind])))].map((pair) => JSON.parse(pair) as [string, string]);

    return pairs.map(
        ([recipe, kind]) =>
            `The recipe ${recipe} publishes content of the kind "${kind}", which no plugin registers, so Sous left that content out. ` +
            "The plugin that provides the kind may be missing from npm (a plugin the recipe names under requires.plugins), or may ship as part of a recipe the project does not subscribe to. " +
            `Kinds registered here: ${registered}.`,
    );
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

/** The `recipes.leftOutContents` config key. */
export const recipesLeftOutContentsConfigKey = {
    id: RECIPES_LEFT_OUT_CONTENTS_KEY,
    description: "The contents groups of active recipes left out because no plugin registers their kind, added by sous-plugin-recipes (read-only in practice).",
    schema: jsonSchema({
        type: "array",
        default: [],
        items: {
            type: "object",
            required: ["recipe", "kind", "group"],
            properties: { recipe: { type: "string" }, kind: { type: "string" }, group: { type: "integer" } },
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
