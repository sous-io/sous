/**
 * sous-plugin-harnesses: The harness and tool entities, launching a harness, headless runs, the
 * `tools` and `launch` settings, and the commands that change them.
 *
 * The contract other plugins code against is `./types.ts`.
 */

import { definePlugin, jsonSchema, type PluginDefinition } from "@sous-io/sous-plugin-api";
import type {} from "@sous-io/sous-plugin-build/types";
import type {} from "@sous-io/sous-plugin-host/types";
import type {} from "@sous-io/sous-plugin-migrations/types";
import { registerCommands } from "./commands/intents.js";
import { toolsContributor } from "./contributor.js";
import { pluginsEnabledMigration } from "./migrations.js";
import { LAUNCH_KEY, launchKeySchema, TOOLS_KEY, toolsKeySchema } from "./settings.js";
import type { HarnessEntity, LaunchInput, RunHeadlessInput, ToolEntity } from "./types.js";
import "./types.js";
import packageJson from "../package.json" with { type: "json" };

/** The plugin's name. */
export const PLUGIN_NAME = "@sous-io/sous-plugin-harnesses";

/** The `harness` kind's schema. The methods are functions, which JSON Schema cannot describe. */
const harnessSchema = jsonSchema<HarnessEntity>({
    type: "object",
    required: ["id"],
    properties: {
        id: { type: "string", description: "What `sous launch <id>` names: `claude-code`, `codex`." },
        description: { type: "string" },
    },
});

/** The `tool` kind's schema. */
const toolSchema = jsonSchema<ToolEntity>({
    type: "object",
    required: ["id", "name", "enabledByDefault"],
    properties: {
        id: { type: "string", description: "The tool's key under tools, and its harness's id." },
        name: { type: "string", description: "Its name as people write it: Claude Code." },
        enabledByDefault: { type: "boolean", description: "Whether it is on when tools.<id>.enabled is not set." },
    },
});

const launchInput = jsonSchema<LaunchInput>({
    type: "object",
    required: ["tool"],
    properties: {
        tool: { type: "array", items: { type: "string" }, description: "The launch config or tool, then arguments passed through to it." },
        noBuild: { type: "boolean", default: false, description: "Skip sous build before launching." },
        continuous: { type: "boolean", default: false, description: "Restart the tool automatically on exit." },
    },
    additionalProperties: false,
});

const runHeadlessInput = jsonSchema<RunHeadlessInput>({
    type: "object",
    required: ["prompt"],
    properties: {
        harness: { type: "string", description: "The harness to run. Default: the only one that can run headless." },
        prompt: { type: "string", description: "The prompt." },
        cwd: { type: "string", description: "The directory it runs in. Default: the project root." },
        model: { type: "string", description: "A model, when the harness lets one be chosen." },
        timeoutMs: { type: "integer", description: "Stops it after this many milliseconds." },
        transcript: { type: "boolean", default: false, description: "Also read the transcript." },
    },
    additionalProperties: false,
});

/** The plugin. */
export const harnessesPlugin: PluginDefinition = definePlugin({
    name: PLUGIN_NAME,
    version: packageJson.version,
    description: "The harness and tool entities, launching a harness, headless runs, the tools and launch settings, and the commands that change them.",
    dependsOn: {
        "@sous-io/sous-plugin-build": `^${packageJson.version}`,
        "@sous-io/sous-plugin-host": `^${packageJson.version}`,
        "@sous-io/sous-plugin-migrations": `^${packageJson.version}`,
    },

    register(sous) {
        sous.entities.define("harness", harnessSchema, {
            description: "A program that wraps a model, used interactively, headless, or both.",
        });

        sous.entities.define("tool", toolSchema, {
            description: "A tool a plugin knows, and whether it is on by default.",
        });

        sous.entities.add("config-key", {
            id: TOOLS_KEY,
            schema: toolsKeySchema,
            description: "The coding agents sous starts: enabled, command, args, promptFile, headless.",
        });

        sous.entities.add("config-key", {
            id: LAUNCH_KEY,
            schema: launchKeySchema,
            description: "What `sous launch <name>` starts: a tool, with args, command and promptFile of its own.",
        });

        sous.config.contribute(toolsContributor);
        registerCommands(sous);
        sous.migrations.add(pluginsEnabledMigration());

        sous.intents.add({
            intent: "launch",
            needsRecipeFiles: true,
            summary: "Build this project's outputs, then start a coding agent by its launch config's name",
            input: launchInput,
            requiresProject: true,
            cli: {
                positional: ["tool"],
                // Flags launch does not know go to the tool, after the config's own args.
                passThrough: true,
                examples: [
                    "sous launch claude-code",
                    "sous launch codex --no-build",
                    "sous launch claude-code --continuous",
                    "sous launch claude-code -- -c",
                ],
            },
            load: () => import("./launch.js"),
        });

        sous.intents.add({
            intent: "harness.run-headless",
            needsRecipeFiles: true,
            summary: "Run a coding agent with no person at the keyboard, and read its transcript",
            input: runHeadlessInput,
            cli: { command: ["harness", "run-headless"], hidden: true },
            load: () => import("./run-headless.js"),
        });
    },
});

export default harnessesPlugin;

export { TOOLS_CONTRIBUTOR } from "./contributor.js";
export { editableConfigFormat, projectConfigFiles } from "./config-files.js";
export { MIGRATIONS_VERSION, migrateDisabledPlugins, moveDisabledInFile, pluginsEnabledMigration } from "./migrations.js";
export { launchNames, resolveLaunch, toolName, type ResolvedLaunch } from "./resolve.js";
export { launchArguments, MAX_ARGUMENT_BYTES, startInteractive, toolHarness } from "./tool.js";
export { launchSettings, toolSettings } from "./settings.js";
export { TOOLS_LAYER, writeToolSetting, type SettingEdit, type SettingTarget, type SettingWrite } from "./write.js";
export { isToolOn } from "./types.js";
export type * from "./types.js";
