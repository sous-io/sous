/**
 * sous-plugin-bun: A package-manager entity for Bun.
 *
 * The contract other plugins code against is `./types.ts`.
 */

import { definePlugin, type PluginDefinition } from "@sous-io/sous-plugin-api";
import { bunManager } from "./manager.js";
import "./types.js";
import packageJson from "../package.json" with { type: "json" };

/** The plugin's name. */
export const PLUGIN_NAME = "@sous-io/sous-plugin-bun";

/** The plugin. */
export const bunPlugin: PluginDefinition = definePlugin({
    name: PLUGIN_NAME,
    version: packageJson.version,
    description: "A package-manager entity for Bun.",
    dependsOn: {
        "@sous-io/sous-plugin-update": `^${packageJson.version}`,
        "@sous-io/sous-plugin-host": `^${packageJson.version}`,
    },

    register(sous) {
        sous.entities.add("package-manager", bunManager);
    },
});

export default bunPlugin;

export { bunManager } from "./manager.js";
export type * from "./types.js";
