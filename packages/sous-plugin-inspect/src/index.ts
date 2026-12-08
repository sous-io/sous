/**
 * sous-plugin-inspect: Showing the engine's state: config show, config get, config validate, plugin show, timings.
 *
 * The contract other plugins code against is `./types.ts`.
 */

import { definePlugin, type PluginDefinition } from "@sous-io/sous-plugin-api";
import { configGet, configShow, configValidate, pluginsShow, timingsShow } from "./handlers.js";
import { configGetSchema, configShowSchema, pluginsShowSchema, timingsShowSchema } from "./schemas.js";
import "./types.js";
import packageJson from "../package.json" with { type: "json" };

/** The plugin's name. */
export const PLUGIN_NAME = "@sous-io/sous-plugin-inspect";

/** The plugin. */
export const inspectPlugin: PluginDefinition = definePlugin({
    name: PLUGIN_NAME,
    version: packageJson.version,
    description: "Showing the engine's state: config show, config get, config validate, plugin show, timings.",
    dependsOn: {},

    register(sous) {
        sous.intents.add({
            intent: "config.show",
            needsRecipeFiles: true,
            requiresProject: true,
            summary: "Print the built config",
            description: "Prints what sous does on this machine. --layers adds each contributor's changes, in order; --raw adds each config file as written; --harness <id> prints that harness's own config build instead of the merged config.",
            input: configShowSchema,
            parallel: true,
            cli: { examples: ["sous config show", "sous config show --layers", "sous config show --raw", "sous config show --harness claude-code"] },
            agent: { usage: "Read the config as sous built it. Secrets are hidden." },
            handle: configShow,
        });

        sous.intents.add({
            intent: "config.get",
            needsRecipeFiles: true,
            requiresProject: true,
            summary: "Print one value from the built config by path",
            description: "A path like repos.the-pantry.url. --layers shows who set the value, in order; --harness <id> reads the value from that harness's own config build.",
            input: configGetSchema,
            parallel: true,
            cli: {
                positional: ["path"],
                examples: ["sous config get name", "sous config get repos.the-pantry.url", "sous config get compilation --layers", "sous config get compilation --harness claude-code"],
            },
            agent: { usage: "Read one config value by path. Secrets are hidden." },
            handle: configGet,
        });

        sous.intents.add({
            intent: "config.validate",
            needsRecipeFiles: true,
            requiresProject: true,
            summary: "Check the built config against every config key's schema",
            parallel: true,
            cli: { examples: ["sous config validate"] },
            handle: configValidate,
        });

        sous.intents.add({
            intent: "plugins.show",
            needsRecipeFiles: true,
            summary: "Show every plugin, and what it registered, wrapped or replaced",
            input: pluginsShowSchema,
            parallel: true,
            cli: { command: ["plugin", "show"], positional: ["name"], examples: ["sous plugin show", "sous plugin show @sous-io/sous-plugin-git"] },
            handle: pluginsShow,
        });

        sous.intents.add({
            intent: "timings.show",
            summary: "Show every timing of this run and its budget",
            input: timingsShowSchema,
            parallel: true,
            cli: { examples: ["sous timings show", "sous timings show --over-budget"] },
            handle: timingsShow,
        });
    },
});

export default inspectPlugin;

export type * from "./types.js";
