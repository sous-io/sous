/**
 * The contract of sous-plugin-harnesses: the `harness` entity (one
 * per tool, with `launch`, `runHeadless` and `readTranscript` each optional; ruled 2026-10-29),
 * the `tool` entity (a tool a plugin knows, and whether it is on by default), launching a harness
 * after a build, headless runs, the `tools` and `launch` settings, and the commands that change
 * them (`sous tool`, `sous plugin enable|disable`, `sous launch-config`). The `harnesses.tools`
 * contributor adds a `harness` entity per tool no plugin provides.
 *
 * Other plugins import this file type-only, except for {@link isToolOn}, which they import from
 * the package (`import { isToolOn } from "@sous-io/sous-plugin-harnesses"`).
 */

import type { ConfigBuilder, Context } from "@sous-io/sous-plugin-api";
import type { BuildResult } from "@sous-io/sous-plugin-build/types";
import type { OverrideScopeInput } from "@sous-io/sous-plugin-overrides/types";

/** How an interactive session ended. */
export interface HarnessLaunchResult {
    readonly exitCode: number | null;
    readonly signal: string | null;
    readonly durationMs: number;
}

/** One headless run to start. */
export interface HeadlessRequest {
    /** The prompt. */
    prompt: string;
    /** The directory it runs in. Default: the project root. */
    cwd?: string;
    /** A model, when the harness lets one be chosen. */
    model?: string;
    /** Stops it after this long. */
    timeoutMs?: number;
    signal?: AbortSignal;
    /** Anything harness-specific, passed through. */
    options?: Readonly<Record<string, unknown>>;
}

/** What a headless run gave. `raw` is the harness's own result, for its `readTranscript`. */
export interface HeadlessRun {
    readonly harness: string;
    readonly exitCode: number | null;
    /** The final text it answered with. */
    readonly output: string;
    readonly durationMs: number;
    readonly raw?: unknown;
}

/** Who said one transcript entry. */
export type TranscriptRole = "system" | "user" | "assistant" | "tool";

/** One entry of a transcript. */
export interface TranscriptEntry {
    readonly role: TranscriptRole;
    readonly text: string;
    /** The tool called or answering, for `tool` entries and assistant tool calls. */
    readonly tool?: string;
    /** The tool call's input, as JSON. */
    readonly input?: unknown;
    readonly at?: string;
}

/** A headless run's transcript. */
export interface Transcript {
    readonly harness: string;
    readonly entries: readonly TranscriptEntry[];
}

/**
 * What to start for an interactive session: the command and every argument, already in their
 * final order (the tool's own, the launch config's, the user's, then the prompt file's content).
 * The `launch` intent works them out from `tools.<id>` and `launch.<name>`.
 */
export interface HarnessLaunchRequest {
    readonly command: string;
    readonly args: readonly string[];
}

/**
 * A `harness` entity: the program that wraps a model, used interactively, headless, or both.
 * Anything that depends on the config, such as a headless run's settings, is read by the method when
 * it runs (`ctx.config.get("tools.<id>")`).
 */
export interface HarnessEntity {
    /** `claude-code`, `codex`; what `sous launch <id>` names. */
    id: string;
    /** What it is, for `--help` and errors. */
    description?: string;
    /** Starts an interactive session with the command and arguments given, sharing the terminal. */
    launch?(request: HarnessLaunchRequest, ctx: Context): Promise<HarnessLaunchResult>;
    /** Runs it with no person at the keyboard. */
    runHeadless?(request: HeadlessRequest, ctx: Context): Promise<HeadlessRun>;
    /** Reads a headless run's transcript. */
    readTranscript?(run: HeadlessRun, ctx: Context): Transcript | Promise<Transcript>;
}

/**
 * A `tool` entity: a tool a plugin knows, registered whether the tool is on or off, so `sous tool
 * list` can show it and `sous launch` can say it is off. The plugin adds its `harness` entity, and
 * its other outputs, only while {@link isToolOn} says the tool is on.
 *
 * ```ts
 * sous.entities.add("tool", { id: "codex", name: "Codex", enabledByDefault: false });
 * ```
 */
export interface ToolEntity {
    /** The tool's id: its key under `tools` and its harness's id (`claude-code`). */
    id: string;
    /** Its name as people write it, for messages: `Claude Code`. */
    name: string;
    /** Whether the tool is on when `tools.<id>.enabled` is not set. */
    enabledByDefault: boolean;
}

/**
 * Whether a tool is on for this project: `tools.<id>.enabled` when it is set, else the default of
 * the plugin that knows the tool (its `tool` entity), else `true` (a tool written only under
 * `tools`, which no plugin knows, is on). Takes a contributor's config builder (the read is
 * recorded, so a change to the setting re-runs the contributor) or a context.
 *
 * ```ts
 * // tools: { codex: { enabled: true } }
 * isToolOn(config, "codex");        // -> true
 * isToolOn(config, "claude-code");  // -> true (Claude Code's default)
 * isToolOn(config, "ohmypi");       // -> false (Oh My Pi's default)
 * ```
 */
export function isToolOn(source: ConfigBuilder | Pick<Context, "config" | "entities">, id: string): boolean {
    const path = ["tools", id, "enabled"];
    const builder = "atPath" in source;
    const enabled = builder ? source.atPath(path).get() : source.config.get(path);

    if (typeof enabled === "boolean") {
        return enabled;
    }

    const tool = builder ? source.entity("tool", id) : source.entities.get("tool", id);

    return tool?.enabledByDefault ?? true;
}

/** One tool under the `tools` config key: launchable with no plugin. */
export interface ToolSettings {
    /** Whether the tool is on; read through {@link isToolOn}. */
    enabled?: boolean;
    /** The command. */
    command: string;
    /** Arguments always passed, before the user's. */
    args?: string[];
    /** A file whose content is passed as the last argument. */
    promptFile?: string;
    /** The command and arguments for a headless run; the prompt is appended. */
    headless?: { command?: string; args?: string[] };
}

/**
 * One launch config, under `launch.<name>`: what `sous launch <name>` starts. A tool's plugin adds
 * `launch.<id>: { tool: "<id>" }` while the tool is on, so every tool id is also a launch name.
 *
 * ```jsonc
 * "launch": { "review": { "tool": "claude-code", "args": ["--model", "opus"] } }
 * ```
 */
export interface LaunchConfig {
    /** The tool it starts: a key under `tools`. */
    tool: string;
    /** Arguments passed after the tool's own `args`, before the user's. */
    args?: string[];
    /** A command that replaces the tool's `command`. */
    command?: string;
    /** A prompt file that replaces the tool's `promptFile`. */
    promptFile?: string;
}

/** `launch`: builds, then starts a harness. */
export interface LaunchInput {
    /** The launch name, then any arguments passed through to it (`sous launch claude-code -- -c`). */
    tool: string[];
    /** Skips the build first. */
    noBuild?: boolean;
    /** Starts the harness again whenever it exits. */
    continuous?: boolean;
}

/** The result of `launch`. */
export interface LaunchResult {
    /** The tool started. */
    readonly harness: string;
    /** The launch config used. */
    readonly launch: string;
    /** How the last session ended. */
    readonly last: HarnessLaunchResult;
    /** How many sessions ran (more than one with `continuous`). */
    readonly sessions: number;
    /** The build's result, unless `noBuild`. */
    readonly build?: BuildResult;
}

/** `harness.run-headless`. */
export interface RunHeadlessInput {
    /** The harness id. Default: the only harness with `runHeadless`, else an error listing them. */
    harness?: string;
    prompt: string;
    cwd?: string;
    model?: string;
    timeoutMs?: number;
    /** Also reads the transcript. */
    transcript?: boolean;
}

/** The result of `harness.run-headless`. */
export interface RunHeadlessResult {
    readonly run: HeadlessRun;
    readonly transcript?: Transcript;
}

/** `tool.list`. Takes no input. */
export type ToolListInput = Record<string, never>;

/** One tool, as `sous tool list` shows it. */
export interface ToolListEntry {
    readonly id: string;
    /** Its name as people write it; the id for a tool no plugin knows. */
    readonly name: string;
    readonly enabled: boolean;
    /** The file that set `tools.<id>.enabled`, or `undefined` when the tool is at its default. */
    readonly setBy?: string;
}

/** The result of `tool.list`. */
export interface ToolListResult {
    readonly tools: readonly ToolListEntry[];
}

/** `tool.enable` and `tool.disable`; the override flags choose where it is written (`--for-me` by default). */
export interface ToolToggleInput extends OverrideScopeInput {
    tool: string;
    dryRun?: boolean;
    noBuild?: boolean;
}

/** `tool.add-arg` and `tool.remove-arg`; the override flags choose where (`--for-me` by default). */
export interface ToolArgsInput extends OverrideScopeInput {
    tool: string;
    /** The arguments, given after `--`. */
    args: string[];
    dryRun?: boolean;
}

/** `tool.set`; the override flags choose where (`--for-me` by default). */
export interface ToolSetInput extends OverrideScopeInput {
    tool: string;
    command?: string;
    promptFile?: string;
    dryRun?: boolean;
}

/** `plugin.enable` and `plugin.disable`; the override flags choose where (`--for-everyone` by default). */
export interface PluginToggleInput extends OverrideScopeInput {
    /** The plugin's package name, or its short name (`codex` for `@sous-io/sous-plugin-codex`). */
    name: string;
    dryRun?: boolean;
    noBuild?: boolean;
}

/** `launch-config.list`. Takes no input. */
export type LaunchConfigListInput = Record<string, never>;

/** One launch config, as `sous launch-config list` shows it. */
export interface LaunchConfigEntry extends LaunchConfig {
    readonly name: string;
    /** Whether its tool is on. */
    readonly toolOn: boolean;
}

/** The result of `launch-config.list`. */
export interface LaunchConfigListResult {
    readonly launchConfigs: readonly LaunchConfigEntry[];
}

/** `launch-config.set`. */
export interface LaunchConfigSetInput {
    name: string;
    tool?: string;
    command?: string;
    promptFile?: string;
    dryRun?: boolean;
}

/** `launch-config.add-arg` and `launch-config.remove-arg`. */
export interface LaunchConfigArgsInput {
    name: string;
    args: string[];
    dryRun?: boolean;
}

/** `launch-config.remove`. */
export interface LaunchConfigRemoveInput {
    name: string;
    dryRun?: boolean;
}

/** What a command that writes a setting did. */
export interface SettingChangeResult {
    /** The file written, or that would be written on a dry run. */
    readonly file: string;
    /** The config path changed: `tools.codex.enabled`. */
    readonly path: string;
    /** Whether the file's text changed. */
    readonly changed: boolean;
    readonly dryRun: boolean;
    /** Whether a build ran afterwards. */
    readonly built?: boolean;
}

/** The payload of `harnesses.launched`: a session is about to start. */
export interface HarnessesLaunchedPayload {
    readonly harness: string;
    readonly args: readonly string[];
    /** Counts sessions of one `launch`, from 1. */
    readonly session: number;
}

declare module "@sous-io/sous-plugin-api" {
    interface SousIntents {
        launch: { input: LaunchInput; result: LaunchResult };
        "harness.run-headless": { input: RunHeadlessInput; result: RunHeadlessResult };
        "tool.list": { input: ToolListInput; result: ToolListResult };
        "tool.enable": { input: ToolToggleInput; result: SettingChangeResult };
        "tool.disable": { input: ToolToggleInput; result: SettingChangeResult };
        "tool.add-arg": { input: ToolArgsInput; result: SettingChangeResult };
        "tool.remove-arg": { input: ToolArgsInput; result: SettingChangeResult };
        "tool.set": { input: ToolSetInput; result: SettingChangeResult };
        "plugin.enable": { input: PluginToggleInput; result: SettingChangeResult };
        "plugin.disable": { input: PluginToggleInput; result: SettingChangeResult };
        "launch-config.list": { input: LaunchConfigListInput; result: LaunchConfigListResult };
        "launch-config.set": { input: LaunchConfigSetInput; result: SettingChangeResult };
        "launch-config.add-arg": { input: LaunchConfigArgsInput; result: SettingChangeResult };
        "launch-config.remove-arg": { input: LaunchConfigArgsInput; result: SettingChangeResult };
        "launch-config.remove": { input: LaunchConfigRemoveInput; result: SettingChangeResult };
    }

    interface SousEvents {
        "harnesses.launched": HarnessesLaunchedPayload;
    }

    interface SousEntities {
        /** A harness: a program that wraps a model. */
        harness: HarnessEntity;
        /** A tool a plugin knows, and whether it is on by default. */
        tool: ToolEntity;
    }

    interface SousConfig {
        tools: Record<string, ToolSettings>;
        launch: Record<string, LaunchConfig>;
    }
}
