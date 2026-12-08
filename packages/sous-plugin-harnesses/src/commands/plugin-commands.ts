/**
 * `sous plugin enable|disable`: writes `plugins.<name>.enabled`, which decides whether a plugin
 * loads, through {@link applyChange}.
 */

import { chosenOverrideScope } from "@sous-io/sous-plugin-overrides/types";
import { SousError, type Context, type IntentOutputs, type PluginInfo } from "@sous-io/sous-plugin-api";
import type { PluginToggleInput, SettingChangeResult } from "../types.js";
import { applyChange, warnIfOverruled } from "./change.js";

/**
 * A plugin's short name: its package name without the scope and without `sous-plugin-` or
 * `plugin-`.
 *
 * ```ts
 * shortName("@sous-io/sous-plugin-codex");   // -> "codex"
 * shortName("@sous-io/plugin-codex");        // -> "codex"
 * shortName("sous-plugin-diagrams");         // -> "diagrams"
 * ```
 */
export function shortName(name: string): string {
    const bare = name.startsWith("@") ? name.slice(name.indexOf("/") + 1) : name;

    return bare.replace(/^sous-plugin-/, "").replace(/^plugin-/, "");
}

/**
 * The plugin a name means, among those sous loaded: its full name, or its short name when exactly
 * one plugin has it. A name that matches none is returned as written, so a plugin that is not
 * installed yet can still be switched.
 *
 * ```ts
 * pluginNamed("codex", plugins);                        // -> "@sous-io/sous-plugin-codex"
 * pluginNamed("@sous-io/plugin-codex", plugins);        // -> "@sous-io/sous-plugin-codex"
 * pluginNamed("sous-plugin-not-installed", plugins);    // -> "sous-plugin-not-installed"
 * ```
 */
export function pluginNamed(name: string, plugins: readonly Pick<PluginInfo, "name">[]): { name: string; loaded: boolean } {
    if (plugins.some((plugin) => plugin.name === name)) {
        return { name, loaded: true };
    }

    const short = shortName(name);
    const matches = plugins.filter((plugin) => shortName(plugin.name) === short);

    if (matches.length > 1) {
        throw new SousError(`More than one plugin is named '${name}'.`, { details: [`Name one in full: ${matches.map((plugin) => plugin.name).join(", ")}`] });
    }

    return matches.length === 1 ? { name: matches[0]!.name, loaded: true } : { name, loaded: false };
}

/** `plugin.enable` and `plugin.disable`. */
export function pluginToggle(enabled: boolean) {
    return async (input: PluginToggleInput, ctx: Context): Promise<IntentOutputs<SettingChangeResult>> => {
        const plugins = ctx.engine.plugins();
        const plugin = pluginNamed(input.name, plugins);

        if (!plugin.loaded) {
            ctx.reporter.warning(`No plugin named '${input.name}' is installed, so the setting is written for that name as given.`);
        }

        const at = ["plugins", plugin.name, "enabled"];

        return applyChange(ctx, {
            target: chosenOverrideScope(input, "everyone", enabled ? "plugin.enable" : "plugin.disable"),
            path: at,
            apply: (node) => node.set(enabled),
            description: `the plugin ${plugin.name} turned ${enabled ? "on" : "off"} (plugins."${plugin.name}".enabled set to ${enabled})`,
            build: true,
            ...(input.dryRun === true ? { dryRun: true } : {}),
            ...(input.noBuild === true ? { noBuild: true } : {}),
            afterRefresh: (current, file) => warnIfOverruled(current, at, enabled, current.config.get(at), file),
        });
    };
}
