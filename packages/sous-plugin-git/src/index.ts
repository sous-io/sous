/**
 * sous-plugin-git: The one git runner, and the checkout a directory is in.
 *
 * The contract other plugins code against is `./types.ts`.
 */

import { definePlugin, type PluginDefinition } from "@sous-io/sous-plugin-api";
import { createGitCheckouts } from "./checkouts.js";
import { createGitRunner } from "./runner.js";
import "./types.js";

// Brings in the `host.*` service declarations this plugin uses.
import "@sous-io/sous-plugin-host/types";
import packageJson from "../package.json" with { type: "json" };

/** The plugin's name. */
export const PLUGIN_NAME = "@sous-io/sous-plugin-git";

/** The plugin. */
export const gitPlugin: PluginDefinition = definePlugin({
    name: PLUGIN_NAME,
    version: packageJson.version,
    description: "The one git runner, and the checkout a directory is in.",
    dependsOn: {
        "@sous-io/sous-plugin-host": `^${packageJson.version}`,
    },

    register(sous) {
        sous.services.add("git.runner", (_config, ctx) => createGitRunner({ processes: ctx.services.get("host.processes"), env: ctx.env }), {
            lifetime: "singleton",
        });
        sous.services.add("git.checkouts", () => createGitCheckouts(), { lifetime: "singleton" });
    },
});

export default gitPlugin;

export type * from "./types.js";

export { createGitCheckouts, findCheckout } from "./checkouts.js";
export { GIT_TIMEOUT_EXIT_CODE, GitError } from "./errors.js";
export { batchSshCommand, createGitRunner, GIT_DOWNLOAD_TIMEOUT_MS, LF_CHECKOUT_OPTIONS } from "./runner.js";
