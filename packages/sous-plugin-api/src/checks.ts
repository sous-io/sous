/**
 * The two switches that turn requirement checks off for one run: `--skip-sous-version-checks` gets
 * past every check of the Sous version (a recipe's `requires.sous` and the project config's own),
 * and `--skip-plugin-checks` gets past every check of `requires.plugins`. Each has an environment
 * variable form that means the same. Every plugin that checks a requirement asks the one function
 * here for its switch, so the flag, the variable and the config build all agree.
 */

import { indicatesEnabled } from "./booleans.js";
import type { RunPlan } from "./config.js";
import type { Environment } from "./context.js";

/** The global flag that turns every Sous version check off. */
export const SKIP_SOUS_VERSION_CHECKS_FLAG = "skip-sous-version-checks";

/** The environment variable that means the same as `--skip-sous-version-checks`. */
export const SKIP_SOUS_VERSION_CHECKS_ENV = "SOUS_SKIP_SOUS_VERSION_CHECKS";

/** The global flag that turns every plugin requirement check off. */
export const SKIP_PLUGIN_CHECKS_FLAG = "skip-plugin-checks";

/** The environment variable that means the same as `--skip-plugin-checks`. */
export const SKIP_PLUGIN_CHECKS_ENV = "SOUS_SKIP_PLUGIN_CHECKS";

/**
 * Where a switch is read from: what a `ctx` and a `ConfigBuilder` both carry. A chain reads the
 * front end's flags as `globals`; the config build, which runs before any chain, reads them from
 * the front end's `plan`. The environment is read in both.
 */
export interface CheckSwitchSource {
    readonly env: Environment;
    /** The front end's global argument values, inside a chain (`ctx.globals`). */
    readonly globals?: Readonly<Record<string, unknown>>;
    /** What the front end is about to run, while the config is built (`config.plan`). */
    readonly plan?: RunPlan | undefined;
}

/**
 * Whether this run skips every Sous version check: `--skip-sous-version-checks` was passed, or
 * `SOUS_SKIP_SOUS_VERSION_CHECKS` is set, not empty, and not an "off" spelling.
 *
 * ```ts
 * skipsSousVersionChecks(ctx);     // inside an intent
 * skipsSousVersionChecks(config);  // inside a contributor
 * skipsSousVersionChecks({ env: { SOUS_SKIP_SOUS_VERSION_CHECKS: "1" } });  // -> true
 * ```
 */
export function skipsSousVersionChecks(from: CheckSwitchSource): boolean {
    return switchedOn(from, SKIP_SOUS_VERSION_CHECKS_FLAG, SKIP_SOUS_VERSION_CHECKS_ENV);
}

/**
 * Whether this run skips every plugin requirement check: `--skip-plugin-checks` was passed, or
 * `SOUS_SKIP_PLUGIN_CHECKS` is set, not empty, and not an "off" spelling.
 *
 * ```ts
 * skipsPluginChecks({ env: {}, globals: { "skip-plugin-checks": true } });  // -> true
 * skipsPluginChecks({ env: { SOUS_SKIP_PLUGIN_CHECKS: "off" } });          // -> false
 * ```
 */
export function skipsPluginChecks(from: CheckSwitchSource): boolean {
    return switchedOn(from, SKIP_PLUGIN_CHECKS_FLAG, SKIP_PLUGIN_CHECKS_ENV);
}

function switchedOn(from: CheckSwitchSource, flag: string, variable: string): boolean {
    if (from.globals?.[flag] === true || from.plan?.globals?.[flag] === true) {
        return true;
    }

    // A value `indicatesEnabled` does not recognize still means on, as for `CI`.
    const raw = from.env[variable];

    return raw !== undefined && raw.trim() !== "" && indicatesEnabled(raw, true) === true;
}
