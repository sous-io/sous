/**
 * The contract of sous-plugin-expressions: config expressions
 * (`$expr`, `$if`, `$elseif`, `$else`) and the expression languages plugins add, Liquid first.
 * Expressions are evaluated inside each config file's contributor, before its values go into its
 * patch.
 *
 * Other plugins import this file type-only.
 */

import type { ConfigBuilder, EntityReader, Environment, JsonValue, ProjectInfo, ServiceReader } from "@sous-io/sous-plugin-api";
import type { VarScope } from "@sous-io/sous-plugin-variables/types";

/** What an expression can read. */
export interface ExpressionScope {
    /** `host.platform`: Node's `process.platform`. */
    readonly host: { readonly platform: string };
    /**
     * `harness.id`: the harness the config build is for, or `""` in the build with no harness
     * (never `undefined`, so a condition on it is never an unknown variable).
     */
    readonly harness: { readonly id: string };
    /** `env.<NAME>`, after the env files load. */
    readonly env: Environment;
    /** Variables by bare name: the `_vars` of every level containing the expression, recipe answers where allowed. */
    readonly vars: VarScope;
}

/** What an expression could not know yet in this pass; it gives `undefined` and is tried again. */
export interface ExpressionUnknowns {
    /** Variables still unknown. */
    readonly variables: readonly string[];
    /** Filters no plugin has added yet. */
    readonly filters: readonly string[];
}

/** What evaluating one expression gave. */
export type ExpressionOutcome = { readonly value: unknown } | { readonly unknown: ExpressionUnknowns };

/** What a language's methods get. */
export interface ExpressionLanguageContext {
    readonly project: ProjectInfo | undefined;
    /** The file the expression came from, for errors. */
    readonly file: string;
    /** The key path of the expression, for errors. */
    readonly path: string;
    /** The environment, as the contributor sees it. */
    readonly env?: Environment;
    /**
     * Entities as the contributor sees them: reads go through the builder, so the file is
     * evaluated again when they change (a Liquid filter added in a later pass).
     */
    readonly entities?: EntityReader;
    /** Services usable while the config is built (singletons). */
    readonly services?: ServiceReader;
}

/** An `expression-language` entity: Liquid is the default and the first. */
export interface ExpressionLanguageEntity {
    /** The qualifier after `$expr:` or `expr:`: `liquid`. */
    id: string;
    description?: string;
    /** True for a language that runs code; such a language is refused in a recipe's config file. */
    runsCode?: boolean;
    /** The variables an expression reads, found without running it, so each is recorded as a read. */
    variables(expression: string, ctx: ExpressionLanguageContext): string[];
    /** Evaluates an expression; throws a `ConfigError` when it cannot parse or fails while running. */
    evaluate(expression: string, scope: ExpressionScope, ctx: ExpressionLanguageContext): ExpressionOutcome;
}

/** One expression a layer held, as `config get --layers` shows it. */
export interface EvaluatedExpression {
    /** The key path, such as `subscriptions."x/y".enabled`. */
    readonly path: string;
    /** The expression object as written. */
    readonly written: JsonValue;
    /** What it evaluated to; `undefined` means the key was dropped. */
    readonly value: JsonValue | undefined;
    /** Each variable it read, with the value it saw. */
    readonly reads: Readonly<Record<string, JsonValue | undefined>>;
    /** What it could not know yet, when it gave `undefined` for that reason. */
    readonly unknown?: ExpressionUnknowns;
}

/** How to evaluate one config file's data. */
export interface EvaluateLayerOptions {
    /** The file, for errors: `conf.d/610-mac.jsonc`. */
    file: string;
    /** The contributor's builder: every variable read goes through it, so the contributor re-runs when one changes. */
    config: ConfigBuilder;
    /** The file's own plain root `_vars`, which its expressions also see. */
    ownVars?: Readonly<Record<string, string>>;
    /** True for a recipe's config file: languages that run code are refused. */
    fromRecipe?: boolean;
    /**
     * The directory a relative `$file` path is resolved against: the folder of the file holding
     * the data (a config file's folder, a recipe's folder). Default: the project root, else the
     * working directory.
     */
    baseDir?: string;
    /**
     * Where a file a `$file` names has its bytes when no file is at its path: a recipe's copied
     * file (`compiler.file-lookup`'s answer, which is the same). Called with the absolute path;
     * `undefined` means the disk, at that path. A `verbatim` file is never rendered, `.tpl.` in its
     * name or not. Default: the disk only.
     */
    virtualFile?: (file: string) => { readonly realPath: string; readonly verbatim: boolean } | undefined;
    /**
     * A named variable scope laid over the root (a recipe's own answers: `namespace/recipe`), for
     * data a recipe declared.
     */
    scopeKey?: string;
}

/** What evaluating a layer gave. */
export interface EvaluatedLayer {
    /** The data with every expression replaced by its value, `undefined` values dropped. */
    readonly value: JsonValue | undefined;
    /** Every expression evaluated, for `--layers`. */
    readonly expressions: readonly EvaluatedExpression[];
    /** True when some expression could not be known yet in this pass. */
    readonly pending: boolean;
}

/** One expression still unknown once the config settled: an error naming it. */
export interface UnsettledExpression {
    readonly file: string;
    /** The config build it was evaluated in: `""` for the build with no harness, else the harness's id. */
    readonly harness: string;
    readonly path: string;
    readonly unknown: ExpressionUnknowns;
}

/** Evaluating config expressions inside each layer, before it merges. */
export interface ExpressionsEvaluator {
    /** Evaluates every expression object in a file's data. Throws a `ConfigError` for the expression errors that fail a load. */
    evaluateLayer(data: JsonValue, options: EvaluateLayerOptions): EvaluatedLayer;
    /** Whether a value is an expression object (holds one of the reserved keys). */
    isExpressionObject(value: unknown): boolean;
    /** Whether a value holds an expression object at any depth. */
    hasExpressions(value: unknown): boolean;
    /**
     * The expressions of the latest build, for one file or every file, as the config build for
     * `harness` evaluated them (default `""`: the build with no harness).
     */
    evaluations(file?: string, harness?: string): EvaluatedExpression[];
    /** Expressions still unknown in the latest pass of every config build; non-empty once the config settles means an error. */
    unsettled(): UnsettledExpression[];
    /**
     * Every file a `$file` value read in the latest build, absolute. They are inputs to config
     * building: watch mode rebuilds the config when one changes.
     */
    files?(): string[];
    /** The languages known, in plugin order. */
    languages(): string[];
}

declare module "@sous-io/sous-plugin-api" {
    interface SousServices {
        /** Evaluating config expressions. */
        "expressions.evaluator": ExpressionsEvaluator;
    }

    interface SousEntities {
        /** An expression language. */
        "expression-language": ExpressionLanguageEntity;
    }
}
