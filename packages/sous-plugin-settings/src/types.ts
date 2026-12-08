/**
 * The contract of sous-plugin-settings: the `setting` entity, through which a plugin offers a
 * setting to `sous set`, `sous get` and `sous unset`, and those intents' inputs and results.
 *
 * The intents know no setting by name: each setting says what it accepts, where it is stored, what
 * a change does and where the value in effect comes from.
 *
 * Other plugins import this file type-only.
 */

import type { Context, IntentOutputs } from "@sous-io/sous-plugin-api";
import type { OverrideScope, OverrideScopeInput } from "@sous-io/sous-plugin-overrides/types";

/** One ref and the value it takes; `value: undefined` clears the setting there. */
export interface SettingChange {
    /** The ref as typed: a repository, a namespace or a recipe, for the settings sous provides. */
    readonly ref: string;
    readonly value: unknown;
}

/** What `sous set` or `sous unset` asks a setting to do. */
export interface SettingChangeRequest {
    /** The refs to change, each with its value. Empty when `all` is given. */
    readonly changes: readonly SettingChange[];
    /** Every target the setting covers (`--all`), with the value they all take. */
    readonly all?: { readonly value: unknown };
    /**
     * Where the change is written, as the override flags chose: the project's committed config
     * (`everyone`, the default when left out) or an override folder.
     */
    readonly scope?: OverrideScope;
    readonly dryRun?: boolean;
    readonly yes?: boolean;
    readonly noBuild?: boolean;
    readonly acceptFirst?: boolean;
}

/** One value a setting shows for one target, and where it comes from. */
export interface SettingShown {
    /** The target as stored: a repository name, a namespace or a recipe key. */
    readonly target: string;
    /** What the target is: `repository`, `namespace` or `recipe`, for the settings sous provides. */
    readonly kind: string;
    /** The value in effect, in words: `yes`, `^1.2.0`, `any version`. */
    readonly value: string;
    /** The value in effect, as data. */
    readonly data: unknown;
    /** Where it comes from, as a noun phrase: `the subscription to the namespace 'workflow'`, `the default`. */
    readonly from: string;
}

/** What `sous get` asks a setting to show. */
export interface SettingShowRequest {
    /** The refs to show it for; left out for every target the project holds. */
    readonly refs?: readonly string[];
    readonly acceptFirst?: boolean;
}

/**
 * A setting `sous set`, `sous get` and `sous unset` can change and show.
 *
 * ```ts
 * sous.entities.add("setting", {
 *     id: "always-pull",
 *     description: "Whether a build installs the newest version in range whenever one is published.",
 *     accepts: "true or false (also yes or no, on or off, 1 or 0)",
 *     parse: (written) => readBoolean(written),
 *     change: (request, ctx) => changeAlwaysPull(request, ctx),
 *     show: (request, ctx) => showAlwaysPull(request, ctx),
 * });
 * ```
 *
 * A method must not use `this` (the engine stores a copy of each entity).
 */
export interface SettingEntity {
    /** The name typed on the command line: `always-pull`. */
    readonly id: string;
    /** More names it answers to: `max-version`. */
    readonly aliases?: readonly string[];
    /** One sentence saying what it is for. */
    readonly description: string;
    /** The values it accepts, in words, for errors and help. */
    readonly accepts: string;
    /** Reads a value as typed; throws a `SousError` naming the accepted values for one it does not accept. */
    parse(written: string): unknown;
    /** Splits a word that holds a ref and a value at once (`workflow/task-files@^1.2`), or `undefined`. */
    splitRef?(word: string): { ref: string; value: string } | undefined;
    /** Makes the change, and returns what it did as outputs. */
    change(request: SettingChangeRequest, ctx: Context): Promise<IntentOutputs<object>>;
    /** The value in effect for each target asked about. */
    show(request: SettingShowRequest, ctx: Context): Promise<SettingShown[]>;
}

/** `set`; the override flags choose where it is written (`--for-everyone` by default). */
export interface SetInput extends OverrideScopeInput {
    /** The setting's name or one of its aliases. */
    setting: string;
    /** The refs, then the value; or `ref@value` words. With `all`, the value alone. */
    refs: string[];
    all?: boolean;
    dryRun?: boolean;
    yes?: boolean;
    noBuild?: boolean;
    acceptFirst?: boolean;
}

/** `unset`; the override flags choose where it is written (`--for-everyone` by default). */
export interface UnsetInput extends OverrideScopeInput {
    setting: string;
    refs?: string[];
    all?: boolean;
    dryRun?: boolean;
    yes?: boolean;
    noBuild?: boolean;
    acceptFirst?: boolean;
}

/** `get`. */
export interface GetInput {
    /** A setting, then refs; or refs alone. */
    words: string[];
    acceptFirst?: boolean;
}

/** What `get` returns. */
export interface GetResult {
    /** The setting asked about, when one was named. */
    readonly setting?: string;
    readonly values: ReadonlyArray<SettingShown & { readonly setting: string }>;
}

declare module "@sous-io/sous-plugin-api" {
    interface SousEntities {
        /** A setting `sous set`, `sous get` and `sous unset` can change and show. */
        setting: SettingEntity;
    }

    interface SousIntents {
        set: { input: SetInput; result: object };
        unset: { input: UnsetInput; result: object };
        get: { input: GetInput; result: GetResult };
    }
}
