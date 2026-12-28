import os from "node:os";
import {
    definePlugin,
    IntentOutput,
    IntentOutputs,
    jsonSchema,
    LOG_LEVELS,
    SKIP_PLUGIN_CHECKS_FLAG,
    SKIP_SOUS_VERSION_CHECKS_FLAG,
    TextBlock,
    VariableSet,
    type PluginDefinition,
} from "@sous-io/sous-plugin-api";
import { CommandTree, type CommandPicks } from "./command-tree.js";
import { viewError } from "./errors.js";
import { commandLineNeedsConfig, commandLinePlan, runCommandLine } from "./front-end.js";
import { BUILT_IN_GROUPS } from "./groups.js";
import { completeIntent, completionIntent } from "./completion.js";
import { helpIntent } from "./help-intent.js";
import { type CliIo, processIo } from "./io.js";
import { canPrompt } from "./terminal-prompter.js";
import type { CliGlobalArgumentEntity, CliGroupEntity } from "./types.js";
import packageJson from "../package.json" with { type: "json" };

/** The plugin's name. */
export const CLI_PLUGIN_NAME = "@sous-io/sous-plugin-cli";

/** Options for {@link createCliPlugin}. */
export interface CliPluginOptions {
    /** Where the CLI reads and writes. Default: the process's streams. */
    io?: () => CliIo;
}

/** The global arguments sous-plugin-cli adds itself. */
export const BUILT_IN_GLOBAL_ARGUMENTS: readonly CliGlobalArgumentEntity[] = [
    {
        id: "config",
        short: "c",
        schema: jsonSchema<string>({ type: "string" }),
        description: "Path to a sous config file (or a directory containing one). Overrides .sous/ discovery.",
        valueName: "path",
    },
    {
        id: "sous-config",
        schema: jsonSchema<string>({ type: "string" }),
        description: "Alias of --config: path to a sous config file (or a directory containing one).",
        valueName: "path",
    },
    {
        id: "sous-dir",
        schema: jsonSchema<string>({ type: "string" }),
        description: "Path to the .sous directory to use, instead of looking for one above the working directory.",
        valueName: "path",
    },
    {
        id: "sous-confd",
        schema: jsonSchema<string>({ type: "string" }),
        description: "Path to the conf.d drop-in layer directory to use, instead of <sousDir>/conf.d.",
        valueName: "path",
    },
    {
        id: "debug",
        aliases: ["verbose"],
        schema: jsonSchema<boolean>({ type: "boolean", default: false }),
        description: "Show every message, debug ones included (the same as --log-level debug).",
    },
    {
        id: "log-level",
        schema: jsonSchema<string>({ type: "string", enum: [...LOG_LEVELS] }),
        description: "Show messages at this level and above.",
        valueName: "level",
    },
    {
        id: "timings",
        schema: jsonSchema<boolean>({ type: "boolean", default: false }),
        description: "Print every timing when the command finishes.",
    },
    {
        id: "json",
        schema: jsonSchema<boolean>({ type: "boolean", default: false }),
        description: "Print the result as JSON instead of the formatted output.",
    },
    {
        id: "non-interactive",
        schema: jsonSchema<boolean>({ type: "boolean", default: false }),
        description: "Never ask a question; fail with the flag that answers it instead.",
    },
    {
        id: SKIP_SOUS_VERSION_CHECKS_FLAG,
        schema: jsonSchema<boolean>({ type: "boolean", default: false }),
        description: "Run even when this version of Sous does not meet the Sous version the project or its recipes require.",
    },
    {
        id: SKIP_PLUGIN_CHECKS_FLAG,
        schema: jsonSchema<boolean>({ type: "boolean", default: false }),
        description: "Run even when a Sous plugin the project or its recipes require is missing or outside the required range.",
    },
];

/**
 * The CLI front end: commands generated from every intent's declaration, on
 * Node's `util.parseArgs`, with terminal output and prompts.
 */
export function createCliPlugin(options: CliPluginOptions = {}): PluginDefinition {
    const io = options.io ?? processIo;

    return definePlugin({
        name: CLI_PLUGIN_NAME,
        version: packageJson.version,
        description: "The command-line front end, generated from intents.",

        register(sous) {
            sous.entities.define(
                "cli-global-argument",
                jsonSchema({
                    type: "object",
                    properties: {
                        id: { type: "string" },
                        description: { type: "string" },
                        short: { type: "string" },
                        aliases: { type: "array", items: { type: "string" } },
                        valueName: { type: "string" },
                        hidden: { type: "boolean" },
                    },
                    required: ["id", "schema", "description"],
                }),
                { description: "An argument every command accepts." },
            );
            sous.entities.define(
                "cli-group",
                jsonSchema({
                    type: "object",
                    properties: {
                        id: { type: "string" },
                        command: { type: "array", items: { type: "string" } },
                        summary: { type: "string" },
                        description: { type: "string" },
                        hidden: { type: "boolean" },
                        aliases: { type: "array", items: { type: "array", items: { type: "string" } } },
                    },
                    required: ["id", "command", "summary"],
                }),
                { description: "The help of a command group." },
            );

            for (const argument of BUILT_IN_GLOBAL_ARGUMENTS) {
                sous.entities.add("cli-global-argument", argument);
            }

            sous.entities.add("config-key", {
                id: "cli",
                description: "CLI settings: cli.pick.\"<command words>\": \"<plugin>\" picks between two commands claiming the same words.",
                schema: jsonSchema({ type: "object", properties: { pick: { type: "object", additionalProperties: { type: "string" }, default: {} } } }),
            });

            for (const group of BUILT_IN_GROUPS) {
                sous.entities.add("cli-group", group);
            }

            sous.services.add(
                "cli.commands",
                (config, ctx) =>
                    CommandTree.build(
                        sous.engine.intents.list(),
                        ctx.entities.list("cli-group") as CliGroupEntity[],
                        (config.get("cli.pick") ?? {}) as CommandPicks,
                    ),
                { lifetime: "config" },
            );
            sous.services.add("cli.interactivity", () => ({ canPrompt: (globals) => canPrompt(io(), sous.env, globals) }), {
                lifetime: "singleton",
            });
            sous.services.add("cli.errors", () => ({ view: (error, viewOptions) => viewError(error, viewOptions) }), {
                lifetime: "singleton",
            });

            sous.intents.add(helpIntent);
            sous.intents.add(completionIntent);
            sous.intents.add(completeIntent);
            sous.intents.add({
                intent: "version",
                summary: "Print the version",
                input: jsonSchema<{ verbose?: boolean }>({
                    type: "object",
                    properties: { verbose: { type: "boolean", default: false, description: "Also print the package, where it is installed, the platform and the Node build." } },
                }),
                parallel: true,
                runsWithoutConfig: true,
                agent: { tool: "sous_version", usage: "Call this to learn which sous version serves this project." },
                handle: (input, ctx) => {
                    const { name, version } = ctx.engine.app;

                    const text = new TextBlock(`v${version}`, { verbatim: true });

                    if (!input.verbose) {
                        return new IntentOutputs(new IntentOutput({ result: text, data: { name, version } }));
                    }

                    // The npm package and where it is installed, from sous-plugin-host's package identity
                    // when it is loaded (read by name: sous-plugin-cli does not depend on sous-plugin-host).
                    const identity = ctx.services.has("host.package")
                        ? (ctx.services.get("host.package" as never) as { identity(): { name: string; root: string } }).identity()
                        : undefined;

                    const platform = `${os.platform()}-${os.arch()}`;
                    const facts = { Package: identity?.name ?? name, ...(identity === undefined ? {} : { Install: identity.root }), Platform: platform, Node: process.version };

                    return new IntentOutputs([
                        new IntentOutput({ result: text }),
                        new IntentOutput({
                            result: new VariableSet(facts),
                            data: { name: identity?.name ?? name, version, ...(identity === undefined ? {} : { root: identity.root }), platform, node: process.version },
                        }),
                    ]);
                },
            });

            sous.frontEnds.add({
                id: "cli",
                start: (engine, argv) => runCommandLine(engine, argv, { io: io(), env: sous.env, cwd: process.cwd() }),
                needsConfig: (engine, argv) => commandLineNeedsConfig(engine, argv),
                plan: (engine, argv) => commandLinePlan(engine, argv),
            });
        },
    });
}

/** The plugin, using the process's own streams. */
export const cliPlugin: PluginDefinition = createCliPlugin();
