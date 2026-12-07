/**
 * The intents behind `sous tool`, `sous plugin enable|disable` and `sous launch-config`. Each
 * handler is imported only when its command runs.
 */

import { jsonSchema, type JsonSchema, type Sous, type SousSchema } from "@sous-io/sous-plugin-api";

/** An object schema of the given properties, the `required` ones listed. */
function inputSchema<T>(properties: Record<string, JsonSchema>, required: readonly string[] = []): SousSchema<T, T> {
    return jsonSchema<T>({ type: "object", properties, required, additionalProperties: false });
}

const tool: JsonSchema = { type: "string", description: "The tool's id, such as claude-code or codex" };
const plugin: JsonSchema = { type: "string", description: "The plugin's package name, or its short name such as codex" };
const launchName: JsonSchema = { type: "string", description: "The launch config's name, which sous launch takes" };
const args: JsonSchema = { type: "array", items: { type: "string" }, description: "The arguments, given after --" };
const dryRun: JsonSchema = { type: "boolean", description: "Show what would change and write nothing" };
const noBuild: JsonSchema = { type: "boolean", description: "Change it without rebuilding the project afterwards" };
const command: JsonSchema = { type: "string", description: "The command to run" };
const promptFile: JsonSchema = { type: "string", description: "A file whose content is passed as the last argument" };

const toolsModule = () => import("./tool-commands.js");
const pluginsModule = () => import("./plugin-commands.js");
const launchConfigsModule = () => import("./launch-config-commands.js");

/** Adds the intents. */
export function registerCommands(sous: Pick<Sous, "intents">): void {
    sous.intents.add({
        intent: "tool.list",
        summary: "List every tool sous knows, whether it is on, and which file set that",
        input: inputSchema({}),
        requiresProject: true,
        load: async () => (await toolsModule()).toolList,
    });

    for (const enabled of [true, false]) {
        const verb = enabled ? "enable" : "disable";

        sous.intents.add({
            intent: `tool.${verb}`,
            summary: enabled ? "Turn a tool on for this project, then build" : "Turn a tool off for this project, then build",
            input: inputSchema({ tool, dryRun, noBuild }, ["tool"]),
            requiresProject: true,
            changesConfig: true,
            cli: { positional: ["tool"], examples: [`sous tool ${verb} codex`, `sous tool ${verb} claude-code --no-build`] },
            load: async () => (await toolsModule()).toolToggle(enabled),
        });
    }

    for (const adding of [true, false]) {
        const verb = adding ? "add-arg" : "remove-arg";

        sous.intents.add({
            intent: `tool.${verb}`,
            summary: adding ? "Add arguments the tool is always started with" : "Remove arguments the tool is always started with",
            input: inputSchema({ tool, args, dryRun }, ["tool", "args"]),
            requiresProject: true,
            changesConfig: true,
            cli: { positional: ["tool", "args"], passThrough: true, examples: [`sous tool ${verb} claude-code -- --model opus`] },
            load: async () => (await toolsModule()).toolArgs(adding),
        });
    }

    sous.intents.add({
        intent: "tool.set",
        summary: "Set the command a tool runs or the prompt file passed to it",
        input: inputSchema({ tool, command, promptFile, dryRun }, ["tool"]),
        requiresProject: true,
        changesConfig: true,
        cli: { positional: ["tool"], examples: ["sous tool set codex --command /opt/codex/bin/codex", "sous tool set aider --command aider --prompt-file .sous/aider-prompt.md"] },
        load: async () => (await toolsModule()).toolSet,
    });

    for (const enabled of [true, false]) {
        const verb = enabled ? "enable" : "disable";

        sous.intents.add({
            intent: `plugin.${verb}`,
            summary: enabled ? "Let a plugin load in this project, then build" : "Stop a plugin from loading in this project, then build",
            input: inputSchema({ name: plugin, dryRun, noBuild }, ["name"]),
            requiresProject: true,
            changesConfig: true,
            cli: { positional: ["name"], examples: [`sous plugin ${verb} codex`, `sous plugin ${verb} sous-plugin-diagrams --no-build`] },
            load: async () => (await pluginsModule()).pluginToggle(enabled),
        });
    }

    sous.intents.add({
        intent: "launch-config.list",
        summary: "List the launch configs sous launch can start",
        input: inputSchema({}),
        requiresProject: true,
        load: async () => (await launchConfigsModule()).launchConfigList,
    });

    sous.intents.add({
        intent: "launch-config.set",
        summary: "Create a launch config, or change its tool, command or prompt file",
        input: inputSchema({ name: launchName, tool: { type: "string", description: "The tool it starts" }, command, promptFile, dryRun }, ["name"]),
        requiresProject: true,
        changesConfig: true,
        cli: { positional: ["name"], examples: ["sous launch-config set review --tool claude-code --prompt-file .sous/review.md"] },
        load: async () => (await launchConfigsModule()).launchConfigSet,
    });

    for (const adding of [true, false]) {
        const verb = adding ? "add-arg" : "remove-arg";

        sous.intents.add({
            intent: `launch-config.${verb}`,
            summary: adding ? "Add arguments a launch config starts its tool with" : "Remove arguments a launch config starts its tool with",
            input: inputSchema({ name: launchName, args, dryRun }, ["name", "args"]),
            requiresProject: true,
            changesConfig: true,
            cli: { positional: ["name", "args"], passThrough: true, examples: [`sous launch-config ${verb} review -- --model opus`] },
            load: async () => (await launchConfigsModule()).launchConfigArgs(adding),
        });
    }

    sous.intents.add({
        intent: "launch-config.remove",
        summary: "Remove a launch config this project wrote",
        input: inputSchema({ name: launchName, dryRun }, ["name"]),
        requiresProject: true,
        changesConfig: true,
        cli: { positional: ["name"], examples: ["sous launch-config remove review"] },
        load: async () => (await launchConfigsModule()).launchConfigRemove,
    });
}
