/**
 * Working out what `sous launch <name>` starts: the launch config `launch.<name>`, the tool it
 * names, and the command and arguments, read from that tool's own config build
 * (`ctx.config.forHarness(tool)`).
 */

import { ConfigError, NotFoundError, type Context } from "@sous-io/sous-plugin-api";
import { LAUNCH_KEY, launchSettings, TOOLS_KEY, toolSettings } from "./settings.js";
import { launchArguments } from "./tool.js";
import { isToolOn, type HarnessEntity, type HarnessLaunchRequest } from "./types.js";

/** What one launch name starts. */
export interface ResolvedLaunch {
    /** The launch name. */
    readonly name: string;
    /** The tool's id. */
    readonly tool: string;
    /** The tool's harness. */
    readonly harness: HarnessEntity & Required<Pick<HarnessEntity, "launch">>;
    /** The command, from the launch config, else the tool. */
    readonly command: string;
    /** The tool's `args`, then the launch config's. */
    readonly args: readonly string[];
    /** The prompt file, from the launch config, else the tool. */
    readonly promptFile?: string;
}

/** Every launch name in the config, sorted. */
export function launchNames(ctx: Pick<Context, "config">): string[] {
    const launch = ctx.config.get<Record<string, unknown>>(LAUNCH_KEY);

    return launch && typeof launch === "object" ? Object.keys(launch).sort() : [];
}

/**
 * A tool's name as people write it: its `tool` entity's name, else its id.
 *
 * ```ts
 * toolName(ctx, "claude-code");   // -> "Claude Code"
 * toolName(ctx, "aider");         // -> "aider"
 * ```
 */
export function toolName(ctx: Pick<Context, "entities">, id: string): string {
    return ctx.entities.get("tool", id)?.name ?? id;
}

/** Whether sous knows a tool by this id: a plugin's `tool` entity, or a key under `tools`. */
export function isKnownTool(ctx: Pick<Context, "config" | "entities">, id: string): boolean {
    return ctx.entities.get("tool", id) !== undefined || ctx.config.has([TOOLS_KEY, id]);
}

/**
 * The error for launching a tool that is off. Its fix is one command, so it names that command (a
 * deliberate exception to the rule against hints after a message).
 *
 * ```text
 * Error: Claude Code is turned off for this project, so it cannot be launched.
 *   Turn it on with: sous tool enable claude-code
 * ```
 */
export function toolOffError(ctx: Pick<Context, "entities">, id: string): ConfigError {
    return new ConfigError(`${toolName(ctx, id)} is turned off for this project, so it cannot be launched.`, {
        details: [`Turn it on with: sous tool enable ${id}`],
    });
}

/**
 * The tools a name that was not found probably meant: those whose name starts with it and a hyphen.
 * A launch name names its tool in full (`claude-code`, not `claude`), so a short name gets a hint
 * rather than working as an alias.
 *
 * ```ts
 * meant("claude", ["claude-code", "codex"]);
 * // -> ["Did you mean: sous launch claude-code"]
 * ```
 */
export function meant(id: string, available: readonly string[]): string[] {
    const close = available.filter((candidate) => candidate.startsWith(`${id}-`));

    return close.length === 0 ? [] : [`Did you mean: ${close.map((candidate) => `sous launch ${candidate}`).join(", or ")}`];
}

/**
 * What `sous launch <name>` starts. Throws when nothing has that name, when its tool is off, or
 * when the tool has no harness or no command.
 *
 * ```ts
 * // tools: { "claude-code": { command: "claude", args: ["--a"] } }
 * // launch: { review: { tool: "claude-code", args: ["--b"] } }
 * resolveLaunch(ctx, "review");
 * // -> { name: "review", tool: "claude-code", command: "claude", args: ["--a", "--b"], harness }
 * ```
 */
export function resolveLaunch(ctx: Context, name: string): ResolvedLaunch {
    const entry = ctx.config.get<{ tool?: unknown }>([LAUNCH_KEY, name]);

    if (entry === undefined) {
        if (isKnownTool(ctx, name) && !isToolOn(ctx, name)) {
            throw toolOffError(ctx, name);
        }

        const names = launchNames(ctx);
        const where = ctx.project?.configPath ? ` in ${ctx.project.configPath}` : "";

        throw new NotFoundError("launch", name, `Nothing named '${name}' can be launched${where}.`, {
            details: [...meant(name, names), `Launch names: ${names.join(", ") || "(none)"}`],
        });
    }

    const tool = String(entry.tool);

    if (!isToolOn(ctx, tool)) {
        throw toolOffError(ctx, tool);
    }

    const harness = ctx.entities.get("harness", tool);

    if (harness?.launch === undefined) {
        throw new ConfigError(`launch.${name} starts the tool '${tool}', which no plugin provides and which has no settings under tools.`, {
            details: [`Set tools.${tool}.command in your config, or name another tool in launch.${name}.tool.`],
        });
    }

    // A tool's own config build holds its settings, conditions on `harness.id` included.
    const scoped = { config: ctx.config.forHarness(tool) ?? ctx.config, services: ctx.services };
    const settings = toolSettings(scoped, tool);
    const launch = launchSettings(scoped, name) ?? launchSettings(ctx, name)!;
    const command = launch.command ?? settings.command;

    if (command === undefined) {
        throw new ConfigError(`tools.${tool} has no "command".`, { details: [`Set tools.${tool}.command in your config.`] });
    }

    const promptFile = launch.promptFile ?? settings.promptFile;

    return {
        name,
        tool,
        harness: harness as ResolvedLaunch["harness"],
        command,
        args: [...(settings.args ?? []), ...(launch.args ?? [])],
        ...(promptFile === undefined ? {} : { promptFile }),
    };
}

/**
 * The command and final arguments of one session: the resolved arguments, then the user's, then
 * the prompt file's content.
 */
export function launchRequest(resolved: ResolvedLaunch, passThrough: readonly string[], ctx: Pick<Context, "project">): HarnessLaunchRequest {
    return {
        command: resolved.command,
        args: launchArguments({ args: [...resolved.args], ...(resolved.promptFile === undefined ? {} : { promptFile: resolved.promptFile }) }, passThrough, ctx),
    };
}
