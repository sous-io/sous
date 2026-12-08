/**
 * The questions some resolved recipes would ask, worked out before anything is downloaded: from
 * what each version's index entry records, else from a copy already in the store. `subscription add
 * --dry-run` and `recipe show` list them (ported from `planQuestions` in today's
 * `src/lib/repos/subscription-service.ts`).
 *
 * Whether something answers a question already is read from `recipe-answers.ladder` when that
 * plugin is loaded, and where an answer is stored from `recipe-answers.definitions`; without that
 * plugin, every question counts as unanswered and names no file.
 */

import type { Context } from "@sous-io/sous-plugin-api";
import type { VariableDefinition } from "@sous-io/sous-plugin-formats/types";
import type { PlannedQuestion, PlannedQuestions, ResolvedRecipe } from "../types.js";
import { recipeDirectory } from "./required-plugins.js";
import { resolvedAtPin } from "./util.js";

/** The part of `recipe-answers.ladder` read here, by shape, so this plugin need not depend on it. */
interface LadderLike {
    bareName(variable: unknown): string;
    resolve(variable: unknown): { readonly source: { readonly rung: string; readonly envName: string; readonly file: string } } | undefined;
}

/**
 * The part of `recipe-answers.definitions` read here, by shape: settling the names several
 * definitions share, so a preview stores and checks an answer the way `sous vars ask` does.
 */
interface DefinitionsLike {
    listSync(): DefinedLike[];
    combine(variables: readonly DefinedLike[]): DefinedLike[];
    storagePath(definition: VariableDefinition): string | undefined;
}

/** The ladder's rungs, in words, as `sous vars` names them. */
const RUNG_LABELS: Readonly<Record<string, string>> = {
    mapping: "mapping record",
    recipe: "recipe scope",
    namespace: "namespace scope",
    shared: "shared scope",
    bare: "declared name",
};

/** Where an answer was found, in words: `the shared scope name SOUS_VAR_X, from the .env file`; a bare name reads `the declared name X, from the .env file`. */
export function describeSource(source: { readonly rung: string; readonly envName: string; readonly file: string }): string {
    const where = source.file === "shell" ? "the shell environment" : source.file === "local" ? "the .env.local file" : source.file === "override" ? "an env override file" : "the .env file";

    const name = source.rung === "bare" ? `the ${RUNG_LABELS.bare}` : `the ${RUNG_LABELS[source.rung] ?? source.rung} name`;

    return `${name} ${source.envName}, from ${where}`;
}

/** The variables a recipe declares: its index entry's, else its manifest's (downloaded only when `download`). */
async function variablesOf(ctx: Context, recipe: ResolvedRecipe, download: boolean): Promise<VariableDefinition[] | undefined> {
    if (recipe.variables !== undefined) {
        return recipe.variables;
    }

    if (!ctx.services.has("formats.manifests")) {
        return undefined;
    }

    const dir = await recipeDirectory(ctx, recipe, download);

    if (dir === undefined) {
        return undefined;
    }

    try {
        return (await ctx.services.get("formats.manifests").readRecipe(dir))?.manifest.variables ?? [];
    } catch {
        return undefined;
    }
}

/**
 * A variable in the shape `recipe-answers` reads (its `DefinedVariable`), built here by shape so this
 * plugin need not depend on it.
 */
export interface DefinedLike {
    readonly definition: VariableDefinition;
    readonly recipe: {
        readonly repo: string;
        readonly namespace: string;
        readonly name: string;
        readonly version: string;
        readonly identity: string;
        /** The recipes holding this version, named when two versions of the recipe conflict. */
        readonly holders?: readonly string[];
        /** True for a version pinned for some holders alone, not the shared one. */
        readonly pinned?: boolean;
    };
    readonly ref: { readonly kind: "variable"; readonly name: string; readonly recipe: unknown };
    readonly key: string;
    /** Set by `recipe-answers.definitions.combine` when another version of the recipe is asked this name instead: the warning saying why. */
    readonly unanswerable?: string;
}

/** Every variable the recipes define, in recipe order, and the recipes whose variables are not known. */
export async function definedVariables(ctx: Context, resolved: readonly ResolvedRecipe[], download = false): Promise<{ defined: DefinedLike[]; unreadable: string[] }> {
    const format = ctx.services.get("refs.format");
    const defined: DefinedLike[] = [];
    const unreadable: string[] = [];

    const sorted = [...resolved].sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));

    // Each version pinned for some holders alone follows its recipe's shared version, once per
    // version, with the holders that use it.
    const versions = sorted.flatMap((one) => {
        if (one.pins === undefined || one.pins.length === 0) {
            return [{ recipe: one }];
        }

        const pinned = new Map<string, { recipe: ResolvedRecipe; holders: string[]; pinned: true }>();

        for (const pin of one.pins) {
            const same = pinned.get(pin.version);

            if (same === undefined) {
                pinned.set(pin.version, { recipe: resolvedAtPin(one, pin), holders: [pin.holder], pinned: true });
            } else {
                same.holders.push(pin.holder);
            }
        }

        const pinnedHolders = new Set(one.pins.map((pin) => pin.holder));

        return [{ recipe: one, holders: one.requestedBy.filter((holder) => !pinnedHolders.has(holder)) }, ...pinned.values()];
    });

    for (const { recipe, ...held } of versions) {
        const variables = await variablesOf(ctx, recipe, download);

        if (variables === undefined) {
            if (!unreadable.includes(recipe.key)) {
                unreadable.push(recipe.key);
            }

            continue;
        }

        for (const definition of variables) {
            defined.push({
                definition,
                recipe: { repo: recipe.repo, namespace: recipe.namespace, name: recipe.name, version: recipe.version, identity: recipe.identity, ...held },
                ref: { kind: "variable", name: definition.name, recipe: format.recipeRef(recipe.namespace, recipe.name, { repo: recipe.repo }) },
                key: `${recipe.key}.${definition.name}`,
            });
        }
    }

    return { defined, unreadable };
}

/**
 * One question per defined variable, each with where its answer is stored and whether something
 * answers it. Names several definitions share, among these and those of the recipes already active
 * here, are first settled by `recipe-answers.definitions`, so the definition, stored-as name and
 * file are the ones `sous vars ask` uses once these recipes are active too.
 */
export function plannedQuestionsOf(ctx: Context, defined: readonly DefinedLike[]): PlannedQuestion[] {
    const ladder = ctx.services.has("recipe-answers.ladder") ? (ctx.services.get("recipe-answers.ladder" as never) as LadderLike) : undefined;
    const definitions = ctx.services.has("recipe-answers.definitions") ? (ctx.services.get("recipe-answers.definitions" as never) as DefinitionsLike) : undefined;
    const settled = settleSharedNames(ctx, defined);

    return settled.map((variable) => {
        const { definition } = variable;
        let found: ReturnType<LadderLike["resolve"]>;
        let storedAs: string | undefined;
        const storagePath = definitions?.storagePath(definition);

        try {
            found = ladder?.resolve(variable);
            storedAs = ladder?.bareName(variable);
        } catch {
            // A variable the ladder cannot place is shown without where it is stored.
        }

        return {
            recipe: `${variable.recipe.namespace}/${variable.recipe.name}`,
            definition,
            ...(storedAs === undefined ? {} : { storedAs }),
            ...(storagePath === undefined ? {} : { storagePath }),
            answered: found !== undefined,
            ...(found === undefined ? {} : { answeredFrom: describeSource(found.source) }),
            ...(variable.unanswerable === undefined ? {} : { unanswerable: variable.unanswerable }),
        };
    });
}

/**
 * The variables with every name they share settled, alongside the active recipes' own definitions
 * (an active recipe these variables define again is left out: its new version replaces it). Without
 * `recipe-answers`, they are returned as they are.
 */
function settleSharedNames(ctx: Context, defined: readonly DefinedLike[]): readonly DefinedLike[] {
    if (!ctx.services.has("recipe-answers.definitions")) {
        return defined;
    }

    const definitions = ctx.services.get("recipe-answers.definitions" as never) as DefinitionsLike;
    const replaced = new Set(defined.map((variable) => `${variable.recipe.namespace}/${variable.recipe.name}`));
    let active: DefinedLike[] = [];

    try {
        active = definitions.listSync().filter((variable) => !replaced.has(`${variable.recipe.namespace}/${variable.recipe.name}`));
    } catch {
        // Without the active recipes' definitions, only these are settled among themselves.
    }

    return definitions.combine([...active, ...defined]).slice(active.length);
}

/** Every question the recipes ask, in recipe order, each with whether something answers it. */
export async function planQuestions(ctx: Context, resolved: readonly ResolvedRecipe[]): Promise<PlannedQuestions> {
    const { defined, unreadable } = await definedVariables(ctx, resolved);

    return { questions: plannedQuestionsOf(ctx, defined), unreadable };
}
