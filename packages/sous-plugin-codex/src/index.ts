/**
 * sous-plugin-codex: Everything sous knows about Codex: its harness, its memories file
 * (`AGENTS.override.md`) and its skills folder. Off until a project sets `tools.codex.enabled: true`.
 *
 * The contract other plugins code against is `./types.ts`.
 */

import { definePlugin, type PluginDefinition } from "@sous-io/sous-plugin-api";
import type {} from "@sous-io/sous-plugin-host/types";
import type {} from "@sous-io/sous-plugin-migrations/types";
import { HARNESS_ID, TOOL_NAME } from "./harness.js";
import { codexEnabledMigration } from "./migrations.js";
import { targetsContributor } from "./targets.js";
import "./types.js";
import packageJson from "../package.json" with { type: "json" };

/** The plugin's name. */
export const PLUGIN_NAME = "@sous-io/sous-plugin-codex";

/** The plugin. */
export const codexPlugin: PluginDefinition = definePlugin({
    name: PLUGIN_NAME,
    version: packageJson.version,
    description: "Everything sous knows about Codex: its harness, its memories file (AGENTS.override.md) and its skills folder. Off until a project sets tools.codex.enabled to true.",
    dependsOn: {
        "@sous-io/sous-plugin-skills": `^${packageJson.version}`,
        "@sous-io/sous-plugin-memories": `^${packageJson.version}`,
        "@sous-io/sous-plugin-harnesses": `^${packageJson.version}`,
        "@sous-io/sous-plugin-host": `^${packageJson.version}`,
        "@sous-io/sous-plugin-migrations": `^${packageJson.version}`,
    },

    register(sous) {
        sous.entities.add("tool", { id: HARNESS_ID, name: TOOL_NAME, enabledByDefault: false });
        sous.config.contribute(targetsContributor);
        sous.migrations.add(codexEnabledMigration());
    },
});

export default codexPlugin;

export type * from "./types.js";

export { codexHarness, DEFAULT_COMMAND, HARNESS_ID, TOOL_NAME } from "./harness.js";
export { codexEnabledMigration, hadCodexOn, migrateCodexOn, MIGRATIONS_VERSION } from "./migrations.js";
export {
    configPath,
    contributeTargets,
    DEFAULT_MEMORIES_OUTPUT_PATH,
    DEFAULT_PREPEND_MEMORIES_WITH,
    ignoreLine,
    MEMORY_FILE,
    SKILLS_DIRECTORY,
} from "./targets.js";
