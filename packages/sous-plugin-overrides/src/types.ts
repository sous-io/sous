/**
 * The contract of sous-plugin-overrides: config and env files outside a project, listed in the
 * machine-wide file `$SOUS_HOME/global.config.jsonc`, applied on top of the project's committed
 * config without changing anything committed.
 *
 * - Every contributor that applies a config override file has an id starting with `overrides/`
 *   (`overrides/<absolute file path>`; the package root exports `isOverrideContributor`); each applies after
 *   every project layer.
 * - The entries the file lists are added to the config under `overrides` (law L8), and the
 *   `overrides` service matches them against a project.
 * - Keys an override file must not set are `override-reserved-key` entities, added by the plugin
 *   that owns each key (this plugin adds those of the plugins it depends on, which they export).
 *
 * - Commands that write config or env values take the override flags, from
 *   `@sous-io/sous-lib-override-flags`; the `overrides` service says where a write for a scope goes
 *   ({@link Overrides.writeTarget}).
 *
 * Other plugins import this file type-only. The runtime helpers (the contributor id helpers and
 * the names) come from the package root, `@sous-io/sous-plugin-overrides`.
 */

import type { EntityBase, Environment } from "@sous-io/sous-plugin-api";
import type { OverrideScope, OverrideScopeInput, OverrideWriteScope } from "@sous-io/sous-lib-override-flags";
import type { ConfdManaged, LayerFile } from "@sous-io/sous-plugin-confd/types";
import type { GitCheckout } from "@sous-io/sous-plugin-git/types";

// ---------------------------------------------------------------------------------------------
// Where a command writes: the override flags
// ---------------------------------------------------------------------------------------------

/** The override flags and their scopes are defined in sous-lib-override-flags, below every plugin that writes config. */
export type { OverrideScope, OverrideScopeInput, OverrideWriteScope };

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
    /**
     * Its place in its list as written in the file, from 0. An entry this Sous could not read is
     * left out of what is read but keeps its place, so the entries after it keep theirs, and
     * `removeAt(index)` on the file removes this entry.
     */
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
