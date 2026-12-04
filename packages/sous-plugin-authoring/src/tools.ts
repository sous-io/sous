/**
 * The owners sous-plugin-authoring works through, gathered once per intent run: the git runner, the
 * format parsers, the recipe hash, the ref services, the recipe declarations, the published-data
 * service, the variable names and the repository hosts. Every module takes this bundle instead of reaching for `ctx`, so a test hands
 * in stand-ins for plugins that are not written yet.
 */

import path from "node:path";
import { commandVariables, IntentOutput, IntentOutputs, ItemList, ReportEntryStyle, TextBlock, type Context, type EntityReader, type Environment, type Prompter, type Reporter } from "@sous-io/sous-plugin-api";
import type {
    FormatParser,
    FormatsManifests,
    FormatsRecipeHash,
    IndexFile,
    RecipeManifest,
    RepoManifestFormat,
    WritableFormatParser,
} from "@sous-io/sous-plugin-formats/types";
import type { GitRunner } from "@sous-io/sous-plugin-git/types";
import type { RecipesDeclarations, RecipesLinks, RecipesPublished, RepositoryHostContext } from "@sous-io/sous-plugin-recipes/types";
import type { RefsFormat, RefsLocations, RefsPicker, RefsResolver } from "@sous-io/sous-plugin-refs/types";
import type { VariablesNames } from "@sous-io/sous-plugin-variables/types";

/** Everything authoring uses from other plugins. */
/** The folder of a project's `.sous/` that `sous repo link` clones checkouts into. */
const PROJECT_REPOS_DIRNAME = "repos";

export interface AuthoringTools {
    readonly git: GitRunner;
    readonly manifests: FormatsManifests;
    readonly recipeManifest: FormatParser<RecipeManifest>;
    readonly repoManifest: RepoManifestFormat;
    readonly indexFile: WritableFormatParser<IndexFile>;
    readonly hash: FormatsRecipeHash;
    readonly refs: RefsResolver;
    readonly format: RefsFormat;
    readonly locations: RefsLocations;
    /** `undefined` when sous-plugin-recipes is not active; the fold rule below is used then. */
    readonly declarations: RecipesDeclarations | undefined;
    readonly names: VariablesNames;
    /** The facts a repository publishes (`recipes.published`). */
    readonly published: RecipesPublished;
    readonly entities: EntityReader;
    readonly env: Environment;
    readonly reporter: Reporter;
    readonly prompter: Prompter;
    /**
     * The outputs the run has produced so far, in order. A run adds what its command shows as its
     * result (a plan, a changelog, a status); what it says while it works goes to `reporter`.
     */
    readonly results: IntentOutput[];
    /** The "Command Variables" output, opening what the command returns. */
    commandVariables(extra?: Readonly<Record<string, unknown>>): IntentOutput;
    /** The sous version, written into an index as its generator. */
    readonly sousVersion: string;
    /** What a `repository-host` method gets. */
    hostContext(): RepositoryHostContext;
    /** The links service, when sous-plugin-recipes is active and a project is open. */
    links(): RecipesLinks | undefined;
    /**
     * The directories `sous repo link` clones checkouts into: the project's, then the machine-wide
     * one. Either is left out when it cannot be worked out.
     */
    cloneDirectories(): string[];
    /** The ref picker, when sous-plugin-refs is active. */
    picker(): RefsPicker | undefined;
}

/** Gathers the tools from a handler's context. Services are created on first use. */
export function toolsFrom(ctx: Context): AuthoringTools {
    const services = ctx.services;
    const lazy = <T>(get: () => T): (() => T) => {
        let value: T | undefined;
        let made = false;

        return () => {
            if (!made) {
                value = get();
                made = true;
            }

            return value as T;
        };
    };

    const git = lazy(() => services.get("git.runner"));
    const manifests = lazy(() => services.get("formats.manifests"));
    const recipeManifest = lazy(() => services.get("formats.recipe-manifest"));
    const repoManifest = lazy(() => services.get("formats.repo-manifest"));
    const indexFile = lazy(() => services.get("formats.index-file"));
    const hash = lazy(() => services.get("formats.recipe-hash"));
    const refs = lazy(() => services.get("refs.resolver"));
    const format = lazy(() => services.get("refs.format"));
    const locations = lazy(() => services.get("refs.locations"));
    const names = lazy(() => services.get("variables.names"));
    const published = lazy(() => services.get("recipes.published"));
    const declarations = lazy(() => (services.has("recipes.declarations") ? services.get("recipes.declarations") : undefined));

    return {
        get git() {
            return git();
        },
        get manifests() {
            return manifests();
        },
        get recipeManifest() {
            return recipeManifest();
        },
        get repoManifest() {
            return repoManifest();
        },
        get indexFile() {
            return indexFile();
        },
        get hash() {
            return hash();
        },
        get refs() {
            return refs();
        },
        get format() {
            return format();
        },
        get locations() {
            return locations();
        },
        get declarations() {
            return declarations();
        },
        get names() {
            return names();
        },
        get published() {
            return published();
        },
        entities: ctx.entities,
        env: ctx.env,
        reporter: ctx.reporter,
        prompter: ctx.prompter,
        results: [],
        commandVariables: (extra) => commandVariables(ctx, extra),
        sousVersion: ctx.engine.app.version,
        hostContext: () => ({
            plugin: ctx.plugin,
            config: ctx.config,
            services: ctx.services,
            entities: ctx.entities,
            project: ctx.project,
            env: ctx.env,
            reporter: ctx.reporter,
        }),
        links: () => (ctx.project !== undefined && services.has("recipes.links") ? services.get("recipes.links") : undefined),
        picker: () => (services.has("refs.picker") ? services.get("refs.picker") : undefined),
        cloneDirectories: () => {
            const directories: string[] = [];

            if (ctx.project !== undefined) {
                directories.push(path.join(ctx.project.sousDir, PROJECT_REPOS_DIRNAME));
            }

            if (services.has("host.sous-home")) {
                directories.push(services.get("host.sous-home").paths(ctx.env).repos);
            }

            return directories;
        },
    };
}

/**
 * What an intent returns: the outputs the run collected (the "Command Variables" output first), then
 * one output holding the intent's result as data, which is what `--json` prints.
 */
export function outputsOf<T extends object>(tools: AuthoringTools, data: T, options: { exitCode?: number } = {}): IntentOutputs<T> {
    return new IntentOutputs<T>([...tools.results, new IntentOutput<T>({ data })], options) as IntentOutputs<T>;
}

/** An output holding one sentence or paragraph, in the given style (a note, a dry-run sentence). */
export function textOutput(text: string, style?: ReportEntryStyle): IntentOutput {
    return new IntentOutput({ result: new TextBlock(text), ...(style === undefined ? {} : { style }) });
}

/** An output holding a list, under an optional heading. */
export function listOutput(items: readonly string[], options: { heading?: string; title?: string; footer?: string } = {}): IntentOutput {
    return new IntentOutput({
        ...(options.heading === undefined ? {} : { title: options.heading }),
        result: new ItemList(items, { ...(options.title === undefined ? {} : { title: options.title }), ...(options.footer === undefined ? {} : { footer: options.footer }) }),
        style: ReportEntryStyle.List,
    });
}
