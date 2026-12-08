/**
 * The override flags, which every command that writes config or env values takes:
 * `--for-everyone` (the project's committed config), `--for-me`, `--for-me-everywhere` and
 * `--for-this-checkout` (an override on this machine, applied by sous-plugin-overrides).
 *
 * - {@link overrideScopeFlags} declares the four flags on an intent's input.
 * - {@link chosenOverrideScope} reads them.
 * - {@link writeTargetFor} says where a write for the chosen scope goes.
 *
 * Every plugin that writes config uses these, sous-plugin-config-files and sous-plugin-overrides
 * included, so they live below both.
 */

import { type Context, InputError, type JsonSchema, SousError } from "@sous-io/sous-plugin-api";
import type { ConfdManaged } from "@sous-io/sous-plugin-confd/types";
import type { OverrideWriteTarget } from "@sous-io/sous-plugin-overrides/types";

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
