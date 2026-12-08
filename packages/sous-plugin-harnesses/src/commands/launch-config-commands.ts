/**
 * The `sous launch-config` commands: the launch configs under `launch.<name>`, which `sous launch
 * <name>` starts. They write the project's own config only, through {@link applyChange}.
 */

import { ConfigError, InputError, IntentOutput, IntentOutputs, Table, type Context, type TableColumn } from "@sous-io/sous-plugin-api";
import { isKnownTool, launchNames, toolName } from "../resolve.js";
import { LAUNCH_KEY } from "../settings.js";
import {
    isToolOn,
    type LaunchConfig,
    type LaunchConfigArgsInput,
    type LaunchConfigEntry,
    type LaunchConfigListResult,
    type LaunchConfigRemoveInput,
    type LaunchConfigSetInput,
    type SettingChangeResult,
} from "../types.js";
import { addArgs, removeArgs } from "./args.js";
import { applyChange, setterOf } from "./change.js";

const LIST_COLUMNS: TableColumn[] = [
    { key: "name", header: "Name", overflow: "truncate", minWidth: 6 },
    { key: "tool", header: "Tool", overflow: "truncate" },
    { key: "args", header: "Arguments", flex: 1, priority: "medium" },
    { key: "setBy", header: "Set by", priority: "low" },
];

/** `launch-config.list`: every launch config, its tool, and whether that tool is on. */
export async function launchConfigList(_input: unknown, ctx: Context): Promise<IntentOutputs<LaunchConfigListResult>> {
    const launchConfigs: LaunchConfigEntry[] = launchNames(ctx).map((name) => {
        const entry = ctx.config.get<LaunchConfig>([LAUNCH_KEY, name])!;

        return { ...entry, name, toolOn: isToolOn(ctx, entry.tool) };
    });
    const rows = launchConfigs.map((entry) => ({
        name: entry.name,
        tool: entry.toolOn ? entry.tool : `${entry.tool} (turned off)`,
        args: [...(entry.command === undefined ? [] : [`command ${entry.command}`]), ...(entry.args ?? []), ...(entry.promptFile === undefined ? [] : [`prompt file ${entry.promptFile}`])].join(" "),
        setBy: setterOf(ctx, [LAUNCH_KEY, entry.name]) ?? "",
    }));

    return new IntentOutputs<LaunchConfigListResult>(
        new IntentOutput<LaunchConfigListResult>({ data: { launchConfigs }, result: new Table(LIST_COLUMNS, rows, { empty: "This project has no launch configs." }) }),
    );
}

/** Fails when a launch config does not exist yet, for the commands that change one. */
function requireExisting(ctx: Context, name: string): void {
    if (!ctx.config.has([LAUNCH_KEY, name])) {
        throw new ConfigError(`There is no launch config named '${name}'.`, {
            details: [`Launch configs: ${launchNames(ctx).join(", ") || "(none)"}`, `Make one with: sous launch-config set ${name} --tool <tool>`],
        });
    }
}

/** `launch-config.set`: creates a launch config, or changes its tool, command or prompt file. */
export async function launchConfigSet(input: LaunchConfigSetInput, ctx: Context): Promise<IntentOutputs<SettingChangeResult>> {
    const fields = { tool: input.tool, command: input.command, promptFile: input.promptFile };
    const given = Object.entries(fields).filter((entry): entry is [string, string] => entry[1] !== undefined);

    if (given.length === 0) {
        throw new InputError("launch-config.set", [{ path: "tool", message: "Give --tool, --command, --prompt-file, or any of them together." }]);
    }

    if (input.tool === undefined && !ctx.config.has([LAUNCH_KEY, input.name])) {
        throw new InputError("launch-config.set", [{ path: "tool", message: `'${input.name}' is a new launch config, so it needs --tool.` }]);
    }

    if (input.tool !== undefined && !isKnownTool(ctx, input.tool)) {
        ctx.reporter.warning(`No plugin knows a tool named '${input.tool}', and the config has no settings for it, so the launch config cannot start it yet.`);
    } else if (input.tool !== undefined && !isToolOn(ctx, input.tool)) {
        ctx.reporter.warning(`${toolName(ctx, input.tool)} is turned off for this project, so the launch config cannot start it until it is turned on.`);
    }

    return applyChange(ctx, {
        target: "everyone",
        path: [LAUNCH_KEY, input.name],
        apply: (node) => {
            for (const [field, value] of given) {
                node.atPath(field).set(value);
            }
        },
        description: given.map(([field, value]) => `launch.${input.name}.${field} set to ${JSON.stringify(value)}`).join(", "),
        ...(input.dryRun === true ? { dryRun: true } : {}),
    });
}

/** `launch-config.add-arg` and `launch-config.remove-arg`: changes `launch.<name>.args`. */
export function launchConfigArgs(adding: boolean) {
    return async (input: LaunchConfigArgsInput, ctx: Context): Promise<IntentOutputs<SettingChangeResult>> => {
        if (input.args.length === 0) {
            throw new InputError(adding ? "launch-config.add-arg" : "launch-config.remove-arg", [{ path: "args", message: "Give the arguments after --, such as: -- --model opus" }]);
        }

        requireExisting(ctx, input.name);

        const setting = `launch.${input.name}.args`;
        const shown = input.args.join(" ");

        return applyChange(ctx, {
            target: "everyone",
            path: [LAUNCH_KEY, input.name, "args"],
            apply: (node) => (adding ? addArgs(node, input.args) : removeArgs(node, input.args, setting)),
            description: adding ? `${shown} added to ${setting}` : `${shown} removed from ${setting}`,
            ...(input.dryRun === true ? { dryRun: true } : {}),
        });
    };
}

/**
 * `launch-config.remove`: removes a launch config the project wrote. A tool's own launch config
 * (`launch.<id>`, added by its plugin) stays while the tool is on.
 */
export async function launchConfigRemove(input: LaunchConfigRemoveInput, ctx: Context): Promise<IntentOutputs<SettingChangeResult>> {
    requireExisting(ctx, input.name);

    const entry = ctx.config.get<LaunchConfig>([LAUNCH_KEY, input.name])!;

    if (entry.tool === input.name && ctx.entities.has("tool", input.name) && isToolOn(ctx, input.name)) {
        throw new ConfigError(`The launch config '${input.name}' belongs to ${toolName(ctx, input.name)}, so it stays while ${toolName(ctx, input.name)} is on.`, {
            details: [`Turn the tool off with: sous tool disable ${input.name}`],
        });
    }

    const result = await applyChange(ctx, {
        target: "everyone",
        path: [LAUNCH_KEY, input.name],
        apply: (node) => node.delete(),
        description: `launch.${input.name} removed`,
        ...(input.dryRun === true ? { dryRun: true } : {}),
        afterRefresh: (current) => {
            const setter = current.config.has([LAUNCH_KEY, input.name]) ? setterOf(current, [LAUNCH_KEY, input.name]) : undefined;

            if (setter !== undefined) {
                current.reporter.warning(`${setter} also sets launch.${input.name}, so the launch config is still there.`);
            }
        },
    });

    return result;
}
