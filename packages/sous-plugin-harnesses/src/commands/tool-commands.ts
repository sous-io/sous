/**
 * The `sous tool` commands: which tools are on, turning one on or off, and changing its launch
 * settings (`tools.<id>`). Every write goes through {@link applyChange}.
 */

import { chosenOverrideScope } from "@sous-io/sous-plugin-overrides/types";
import { InputError, IntentOutput, IntentOutputs, Table, type Context, type TableColumn } from "@sous-io/sous-plugin-api";
import { isKnownTool, toolName } from "../resolve.js";
import { TOOLS_KEY } from "../settings.js";
import { isToolOn, type SettingChangeResult, type ToolArgsInput, type ToolListEntry, type ToolListResult, type ToolSetInput, type ToolToggleInput } from "../types.js";
import { applyChange, setterOf, warnIfOverruled } from "./change.js";
import { addArgs, removeArgs } from "./args.js";

const LIST_COLUMNS: TableColumn[] = [
    { key: "id", header: "Tool", overflow: "truncate", minWidth: 6 },
    { key: "name", header: "Name", overflow: "truncate", priority: "medium" },
    { key: "state", header: "State" },
    { key: "setBy", header: "Set by", flex: 1, priority: "low" },
];

/** Every tool sous knows: those a plugin knows, and those written under `tools`, sorted by id. */
export function knownTools(ctx: Pick<Context, "config" | "entities">): string[] {
    const written = ctx.config.get<Record<string, unknown>>(TOOLS_KEY);
    const ids = new Set([...ctx.entities.list("tool").map((tool) => tool.id), ...(written && typeof written === "object" ? Object.keys(written) : [])]);

    return [...ids].sort();
}

/** `tool.list`: every tool, whether it is on, and which file set that. */
export async function toolList(_input: unknown, ctx: Context): Promise<IntentOutputs<ToolListResult>> {
    const tools: ToolListEntry[] = knownTools(ctx).map((id) => {
        const setBy = ctx.config.get(["tools", id, "enabled"]) === undefined ? undefined : setterOf(ctx, ["tools", id, "enabled"]);

        return { id, name: toolName(ctx, id), enabled: isToolOn(ctx, id), ...(setBy === undefined ? {} : { setBy }) };
    });
    const rows = tools.map((tool) => ({ id: tool.id, name: tool.name, state: tool.enabled ? "on" : "off", setBy: tool.setBy ?? "its default" }));

    return new IntentOutputs<ToolListResult>(
        new IntentOutput<ToolListResult>({ data: { tools }, result: new Table(LIST_COLUMNS, rows, { empty: "Sous knows no tools in this project." }) }),
    );
}

/** Warns, without stopping, about a tool no plugin knows and the config does not mention. */
function warnIfUnknown(ctx: Context, id: string): void {
    if (!isKnownTool(ctx, id)) {
        ctx.reporter.warning(`No plugin knows a tool named '${id}', and the config has no settings for it, so it has no command yet. Set one with: sous tool set ${id} --command <command>`);
    }
}

/** `tool.enable` and `tool.disable`: writes `tools.<id>.enabled`, then builds. */
export function toolToggle(enabled: boolean) {
    return async (input: ToolToggleInput, ctx: Context): Promise<IntentOutputs<SettingChangeResult>> => {
        warnIfUnknown(ctx, input.tool);

        const at = ["tools", input.tool, "enabled"];

        return applyChange(ctx, {
            target: chosenOverrideScope(input, "me", enabled ? "tool.enable" : "tool.disable"),
            path: at,
            apply: (node) => node.set(enabled),
            description: `${toolName(ctx, input.tool)} turned ${enabled ? "on" : "off"} (${at.join(".")} set to ${enabled})`,
            build: true,
            ...(input.dryRun === true ? { dryRun: true } : {}),
            ...(input.noBuild === true ? { noBuild: true } : {}),
            afterRefresh: (current, file) => warnIfOverruled(current, at, enabled, isToolOn(current, input.tool), file),
        });
    };
}

/** `tool.add-arg` and `tool.remove-arg`: changes `tools.<id>.args`. */
export function toolArgs(adding: boolean) {
    return async (input: ToolArgsInput, ctx: Context): Promise<IntentOutputs<SettingChangeResult>> => {
        if (input.args.length === 0) {
            throw new InputError(adding ? "tool.add-arg" : "tool.remove-arg", [{ path: "args", message: "Give the arguments after --, such as: -- --model opus" }]);
        }

        warnIfUnknown(ctx, input.tool);

        const shown = input.args.join(" ");

        return applyChange(ctx, {
            target: chosenOverrideScope(input, "me", adding ? "tool.add-arg" : "tool.remove-arg"),
            path: ["tools", input.tool, "args"],
            apply: (node) => (adding ? addArgs(node, input.args) : removeArgs(node, input.args, `tools.${input.tool}.args`)),
            description: adding ? `${shown} added to tools.${input.tool}.args` : `${shown} removed from tools.${input.tool}.args`,
            ...(input.dryRun === true ? { dryRun: true } : {}),
        });
    };
}

/** `tool.set`: writes `tools.<id>.command` and `tools.<id>.promptFile`. */
export async function toolSet(input: ToolSetInput, ctx: Context): Promise<IntentOutputs<SettingChangeResult>> {
    const fields = { command: input.command, promptFile: input.promptFile };
    const given = Object.entries(fields).filter((entry): entry is [string, string] => entry[1] !== undefined);

    if (given.length === 0) {
        throw new InputError("tool.set", [{ path: "command", message: "Give --command, --prompt-file, or both." }]);
    }

    return applyChange(ctx, {
        target: chosenOverrideScope(input, "me", "tool.set"),
        path: ["tools", input.tool],
        apply: (node) => {
            for (const [field, value] of given) {
                node.atPath(field).set(value);
            }
        },
        description: given.map(([field, value]) => `tools.${input.tool}.${field} set to ${JSON.stringify(value)}`).join(", "),
        ...(input.dryRun === true ? { dryRun: true } : {}),
    });
}
