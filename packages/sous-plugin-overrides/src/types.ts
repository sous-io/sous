/**
 * The contract of sous-plugin-overrides: config and env files outside a project, listed in the
 * machine-wide file `$SOUS_HOME/global.config.jsonc`, applied on top of the project's committed
 * config without changing anything committed.
 *
 * - Every contributor that applies a config override file has an id starting with `overrides/`
 *   (`overrides/<absolute file path>`, see {@link isOverrideContributor}); each applies after
 *   every project layer.
 * - The entries the file lists are added to the config under `overrides` (law L8), and the
 *   `overrides` service matches them against a project.
 * - Keys an override file must not set are `override-reserved-key` entities, added by the plugin
 *   that owns each key.
 *
 * - Commands that write config or env values take the override flags ({@link overrideScopeFlags}):
 *   `--for-everyone` (the project's committed config), `--for-me`, `--for-me-everywhere` and
 *   `--for-this-checkout`. {@link chosenOverrideScope} reads them, and {@link writeTargetFor}
 *   says where a write for the scope goes.
 *
 * Other plugins import this file type-only, except for the small helpers below
 * ({@link isOverrideContributor}, {@link overrideContributorId}, the names, the override flags),
 * which hold no state.
 */

import { type Context, type EntityBase, type Environment, InputError, type JsonSchema, SousError } from "@sous-io/sous-plugin-api";
import type { ConfdManaged, LayerFile } from "@sous-io/sous-plugin-confd/types";
import type { GitCheckout } from "@sous-io/sous-plugin-git/types";

/** The machine-wide file that lists the overrides, inside `$SOUS_HOME`. */
export const GLOBAL_CONFIG_FILE_NAME = "global.config.jsonc";

/** The folder inside `$SOUS_HOME` that holds the override files sous writes itself. */
export const OVERRIDES_DIR_NAME = "overrides";

/** The prefix of every contributor that applies a config override file. */
export const OVERRIDE_CONTRIBUTOR_PREFIX = "overrides/";

/** A wildcard naming every contributor that applies a config override file, for `before` and `after`. */
export const OVERRIDE_CONTRIBUTORS = `${OVERRIDE_CONTRIBUTOR_PREFIX}*`;

/** The value of `managedBy` on an entry sous wrote into `global.config.jsonc`; sous edits only those. */
export const MANAGED_BY_SOUS = "sous";

/**
 * Whether a contributor applies a config override file, by its id.
 *
 * ```ts
 * isOverrideContributor("overrides//home/ada/.sous/overrides/everywhere/conf.d/540-tools.jsonc"); // true
 * isOverrideContributor("confd/540-tools.jsonc");                                                // false
 * ```
 */
export function isOverrideContributor(id: string): boolean {
    return id.startsWith(OVERRIDE_CONTRIBUTOR_PREFIX);
}

/**
 * The id of the contributor that applies one config override file.
 *
 * ```ts
 * overrideContributorId("/home/ada/work/sous-extra.config.jsonc");
 * // "overrides//home/ada/work/sous-extra.config.jsonc"
 * ```
 */
export function overrideContributorId(file: string): string {
    return `${OVERRIDE_CONTRIBUTOR_PREFIX}${file}`;
}

/**
 * The file a config override contributor applies, or `undefined` for any other contributor.
 *
 * ```ts
 * overrideFileOf("overrides//home/ada/work/sous-extra.config.jsonc"); // "/home/ada/work/sous-extra.config.jsonc"
 * overrideFileOf("config-files.main");                                // undefined
 * ```
 */
export function overrideFileOf(contributorId: string): string | undefined {
    return isOverrideContributor(contributorId) ? contributorId.slice(OVERRIDE_CONTRIBUTOR_PREFIX.length) : undefined;
}

// ---------------------------------------------------------------------------------------------
// Where a command writes: the override flags
// ---------------------------------------------------------------------------------------------

/**
 * Where a command writes a value:
 * - `everyone`: the project's committed config (`--for-everyone`);
 * - `me`: an override for this project, in every checkout and worktree (`--for-me`);
 * - `me-everywhere`: an override for every project on this machine (`--for-me-everywhere`);
 * - `this-checkout`: an override for this checkout only (`--for-this-checkout`).
 */
export type OverrideScope = "everyone" | "me" | "me-everywhere" | "this-checkout";

/** A scope that writes outside the project, into an override folder. */
export type OverrideWriteScope = Exclude<OverrideScope, "everyone">;

/** The override flags, as an intent's input holds them. */
export interface OverrideScopeInput {
    forEveryone?: boolean;
    forMe?: boolean;
    forMeEverywhere?: boolean;
    forThisCheckout?: boolean;
}

/** Each scope's flag: its input property and its spelling on the command line. */
export const OVERRIDE_SCOPE_FLAGS: Readonly<Record<OverrideScope, { readonly property: keyof OverrideScopeInput; readonly flag: string }>> = {
    everyone: { property: "forEveryone", flag: "--for-everyone" },
    me: { property: "forMe", flag: "--for-me" },
    "me-everywhere": { property: "forMeEverywhere", flag: "--for-me-everywhere" },
    "this-checkout": { property: "forThisCheckout", flag: "--for-this-checkout" },
};

/** What each flag's help says, before any note about the default. */
const SCOPE_HELP: Readonly<Record<OverrideScope, string>> = {
    everyone: "Write to the project's committed config, shared with everyone",
    me: "Write to an override on this machine for this project, in every checkout and worktree",
    "me-everywhere": "Write to an override on this machine for every project",
    "this-checkout": "Write to an override on this machine for this checkout only",
};

/**
 * The four override flags as input properties, each help line saying where it writes; `notes`
 * adds a note in parentheses to a flag's help, such as which one is the default.
 *
 * ```ts
 * overrideScopeFlagsWithNotes({ everyone: "the default for shared variables", me: "the default for local variables and secrets" });
 * // { forEveryone: { type: "boolean", description: "Write ... (the default for shared variables)" }, forMe: ..., ... }
 * ```
 */
export function overrideScopeFlagsWithNotes(notes: Partial<Record<OverrideScope, string>>, help: Partial<Record<OverrideScope, string>> = {}): Record<keyof OverrideScopeInput, JsonSchema> {
    const property = (scope: OverrideScope): JsonSchema => {
        const note = notes[scope];

        return { type: "boolean", description: `${help[scope] ?? SCOPE_HELP[scope]}${note === undefined ? "" : ` (${note})`}` };
    };

    return { forEveryone: property("everyone"), forMe: property("me"), forMeEverywhere: property("me-everywhere"), forThisCheckout: property("this-checkout") };
}

/**
 * The four override flags as input properties, the default's help line saying so. Share these
 * rather than declaring the flags again.
 *
 * ```ts
 * input: inputSchema({ tool, dryRun, ...overrideScopeFlags("me") }, ["tool"]);
 * // sous tool enable codex --for-everyone
 * ```
 */
export function overrideScopeFlags(defaultScope: OverrideScope): Record<keyof OverrideScopeInput, JsonSchema> {
    return overrideScopeFlagsWithNotes({ [defaultScope]: "the default" });
}

/**
 * The scope the override flags chose, or `fallback` when none was given. The flags are mutually
 * exclusive: two or more is an `InputError` naming them.
 *
 * ```ts
 * chosenOverrideScope({ forMe: true }, "everyone", "config.set");                      // "me"
 * chosenOverrideScope({}, "everyone", "config.set");                                   // "everyone"
 * chosenOverrideScope({ forMe: true, forEveryone: true }, "everyone", "config.set");   // throws
 * ```
 */
export function chosenOverrideScope<S extends OverrideScope | undefined>(input: OverrideScopeInput, fallback: S, intent: string): OverrideScope | S {
    const given = (Object.keys(OVERRIDE_SCOPE_FLAGS) as OverrideScope[]).filter((scope) => input[OVERRIDE_SCOPE_FLAGS[scope].property] === true);

    if (given.length > 1) {
        const flags = given.map((scope) => OVERRIDE_SCOPE_FLAGS[scope].flag);

        throw new InputError(intent, [
            {
                path: OVERRIDE_SCOPE_FLAGS[given[0]!].property,
                message: `${flags.slice(0, -1).join(", ")} and ${flags.at(-1)} cannot be used together: each names a different place to write.`,
            },
        ]);
    }

    return given[0] ?? fallback;
}

/**
 * Where a write for one override scope goes: the folder under `$SOUS_HOME/overrides`, its
 * `conf.d` and `.env`, and the entry in `global.config.jsonc` that applies them.
 */
export interface OverrideWriteTarget {
    readonly scope: OverrideWriteScope;
    /** `$SOUS_HOME/overrides/projects/Sous`, for example. */
    readonly folder: string;
    /** `<folder>/conf.d`, which holds managed files with the same names as the project's. */
    readonly confDir: string;
    /** `<folder>/.env`. */
    readonly envFile: string;
    /** The target the entries for this folder apply to. */
    readonly applyTo: OverrideTarget;
    /**
     * A sentence the command shows the user when the scope means something they may not expect:
     * "This project has no name, so the override applies to /home/ada/Projects/sous and its worktrees."
     */
    readonly notice?: string;
    /**
     * The managed files in `confDir`. A write that changes one (not a dry run) first adds the
     * `configOverrides` entry for the folder to `global.config.jsonc`, when it is not there.
     */
    readonly managed: ConfdManaged;
    /**
     * Adds the folder's entry to `global.config.jsonc` (marked `"managedBy": "sous"`) when it is
     * not there: `config` loads `<folder>/conf.d/*`, `env` loads `<folder>/.env`. Returns whether
     * the file changed; a dry run writes nothing.
     */
    ensureEntry(kind: OverrideKind, options?: { readonly dryRun?: boolean }): Promise<boolean>;
}

/**
 * Where a config write for a scope goes: the project's managed files for `everyone`, else the
 * override folder's, reporting the target's notice, if any, through `ctx.reporter` (unless `quiet`,
 * for a second write in the same command).
 *
 * ```ts
 * const { managed } = writeTargetFor(ctx, "me");
 * await managed.set("540-tools.jsonc", "tools.codex.enabled", true);
 * // writes ~/.sous/overrides/projects/Sous/conf.d/540-tools.jsonc, and lists that folder in global.config.jsonc
 * ```
 */
export function writeTargetFor(
    ctx: Pick<Context, "services"> & Partial<Pick<Context, "reporter">>,
    scope: OverrideScope,
    options: { readonly quiet?: boolean } = {},
): { readonly managed: ConfdManaged; readonly target?: OverrideWriteTarget } {
    if (scope === "everyone") {
        // Looked up only when used: a command that writes its own files reads only `target`.
        return {
            get managed() {
                return ctx.services.get("confd.managed");
            },
        };
    }

    if (!ctx.services.has("overrides")) {
        throw new SousError(`The overrides plugin is turned off in this project, so sous cannot write the override ${OVERRIDE_SCOPE_FLAGS[scope].flag} asks for.`, {
            details: ["Pass --for-everyone to write to the project's committed config instead."],
        });
    }

    const target = ctx.services.get("overrides").writeTarget(scope);

    if (target.notice !== undefined && options.quiet !== true) {
        ctx.reporter?.note(target.notice);
    }

    return { managed: target.managed, target };
}

// ---------------------------------------------------------------------------------------------
// global.config.jsonc
// ---------------------------------------------------------------------------------------------

/** Which list an entry is in: `configOverrides` or `envOverrides`. */
export type OverrideKind = "config" | "env";

/** The `type` values `applyTo` accepts. */
export type OverrideTargetType = "path" | "name";

/**
 * `{ "type": "path", "target": "~/work/**" }`: the entry applies to a project whose folder matches
 * the glob `target` (`~` expanded). With `includeWorktrees` (`boolean = true`) the project's
 * counterpart in its main checkout is tested too, so a pattern naming the main checkout also
 * matches every linked worktree of it.
 */
export interface PathOverrideTarget {
    readonly type: "path";
    readonly target: string;
    readonly includeWorktrees?: boolean;
}

/** `{ "type": "name", "target": "Sous" }`: the entry applies to a project whose `name` matches the glob `target`. */
export interface NameOverrideTarget {
    readonly type: "name";
    readonly target: string;
}

/** One item of `applyTo`. */
export type OverrideTarget = PathOverrideTarget | NameOverrideTarget;

/** One entry of `configOverrides` or `envOverrides`, as written. */
export interface OverrideEntry {
    /** A file, a folder (its files) or a glob, `~` expanded. Every matched file is one layer. */
    readonly load: string;
    /** One target or a list; the entry applies when any item matches. */
    readonly applyTo: OverrideTarget | readonly OverrideTarget[];
    /** `"sous"` on an entry sous wrote, the only kind sous edits. */
    readonly managedBy?: string;
}

/** `global.config.jsonc`: machine-wide settings, and the overrides. Other keys are kept as they are. */
export interface GlobalConfig {
    readonly configOverrides?: readonly OverrideEntry[];
    readonly envOverrides?: readonly OverrideEntry[];
    readonly [key: string]: unknown;
}

/** One entry, read and checked. */
export interface ListedOverride {
    readonly kind: OverrideKind;
    /** Its place in its list, from 0. */
    readonly index: number;
    /** `load` as written. */
    readonly load: string;
    /** `applyTo`, always a list. */
    readonly applyTo: readonly OverrideTarget[];
    readonly managedBy?: string;
}

/** The project an entry is matched against. */
export interface OverrideSubject {
    /** The project root. */
    readonly root: string;
    /** The git checkout holding it, when there is one. */
    readonly checkout?: GitCheckout;
    /** The project's `name`, as its own layers settle it; `undefined` when it has none. */
    readonly name?: string;
    /** Set when the name could not be read (env overrides, a name written as an expression): why. */
    readonly nameUnknown?: string;
}

/** Whether one target matched, and why, in a sentence. */
export interface TargetMatch {
    readonly target: OverrideTarget;
    readonly matched: boolean;
    /** "Matched through the main checkout /home/ada/Projects/sous." */
    readonly reason: string;
}

/** One entry matched against a project. */
export interface OverrideMatch {
    readonly entry: ListedOverride;
    /** True when any target matched. */
    readonly applies: boolean;
    /** Each target, in order. */
    readonly targets: readonly TargetMatch[];
    /** The files `load` names, in the order they apply (as `conf.d` orders them). */
    readonly files: readonly LayerFile[];
}

// ---------------------------------------------------------------------------------------------
// The `overrides` service
// ---------------------------------------------------------------------------------------------

/** Where the overrides live, and which apply to a project. */
export interface Overrides {
    /** `$SOUS_HOME/global.config.jsonc`. */
    globalConfigPath(env?: Environment): string;
    /** `$SOUS_HOME/overrides`, where sous writes override files itself. */
    root(env?: Environment): string;
    /** The entries the config holds (added from `global.config.jsonc`), in order. */
    entries(kind: OverrideKind): ListedOverride[];
    /** Every entry matched against this project, applying or not. */
    describe(kind: OverrideKind): OverrideMatch[];
    /** The entries that apply to this project, in the order they apply. */
    matchingEntries(kind: OverrideKind): OverrideMatch[];
    /** The project as entries are matched against it, or `undefined` outside a project. */
    subject(kind: OverrideKind): OverrideSubject | undefined;
    /**
     * The values the env override files give this project, after reserved keys are dropped (a
     * later entry wins over an earlier one), and the files read. The environment sous runs with
     * already holds those the shell and `.sous/.env.local` did not set.
     */
    envValues(): { readonly values: Readonly<Record<string, string>>; readonly files: readonly string[] };
    /**
     * Where a write for an override scope goes in this project (see {@link OverrideWriteTarget}).
     * Writes nothing itself. Throws outside a project.
     */
    writeTarget(scope: OverrideWriteScope): OverrideWriteTarget;
    /**
     * The entries sous wrote (`"managedBy": "sous"`) that match none of the projects sous has
     * written overrides for, nor this one: left behind by a renamed or removed project.
     */
    staleEntries(): ListedOverride[];
    /** Removes entries sous wrote from `global.config.jsonc`, keeping everything else. Returns how many went. */
    removeEntries(entries: readonly Pick<ListedOverride, "kind" | "index">[]): Promise<number>;
}

// ---------------------------------------------------------------------------------------------
// Reserved keys
// ---------------------------------------------------------------------------------------------

/**
 * A key an override file cannot set, added by the plugin that owns the key. Sous ignores the value
 * and warns, naming the file, the key and `reason`.
 *
 * ```ts
 * sous.entities.add("override-reserved-key", {
 *     id: "env:SOUS_HOME",
 *     kind: "env",
 *     key: "SOUS_HOME",
 *     reason: "SOUS_HOME decides where the overrides are listed",
 * });
 * ```
 */
export interface ReservedOverrideKeyEntity extends EntityBase {
    /** `env` for a name in an env file, `config` for a config path. */
    readonly kind: OverrideKind;
    /** The env name, or the config path as a list of keys (`["name"]`). */
    readonly key: string | readonly string[];
    /** Why it is reserved, as a clause: "SOUS_HOME decides where the overrides are listed". */
    readonly reason: string;
}

/** The config key holding the entries read from `global.config.jsonc`. */
export interface OverridesConfig {
    /** The file the entries came from. */
    readonly source?: string;
    readonly config?: readonly ListedOverride[];
    readonly env?: readonly ListedOverride[];
}

// ---------------------------------------------------------------------------------------------
// sous override list
// ---------------------------------------------------------------------------------------------

/** The input of `override.list`. */
export interface OverrideListInput {
    /** Every entry, including those that do not apply here. */
    all?: boolean;
}

/** One entry as `override.list` returns it. */
export interface OverrideListEntry {
    readonly kind: OverrideKind;
    /** Its place in its list in `global.config.jsonc`, from 0. */
    readonly index: number;
    readonly load: string;
    readonly applies: boolean;
    /** Why it applies (the targets that matched), or why each target did not match. */
    readonly reasons: readonly string[];
    /** The files it loads, in order; empty for an entry that does not apply. */
    readonly files: readonly string[];
    readonly managedBy?: string;
}

/** The result of `override.list`. */
export interface OverrideListResult {
    /** The file the entries are listed in. */
    readonly source: string;
    readonly overrides: OverrideListEntry[];
}

declare module "@sous-io/sous-plugin-api" {
    interface SousServices {
        /** Where the overrides live, and which apply to this project. */
        overrides: Overrides;
    }

    interface SousEntities {
        /** A key an override file cannot set. */
        "override-reserved-key": ReservedOverrideKeyEntity;
    }

    interface SousConfig {
        /** The overrides `global.config.jsonc` lists, added by the overrides plugin. */
        overrides: OverridesConfig;
    }

    interface SousIntents {
        "override.list": { input: OverrideListInput; result: OverrideListResult };
    }
}
