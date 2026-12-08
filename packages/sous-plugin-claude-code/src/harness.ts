/**
 * The `claude-code` harness: Claude Code's `claude` command, started interactively or headless.
 *
 * The user's settings are `tools.claude-code` (`command`, `args`, `promptFile`, `headless`), read
 * when a method runs; the plugin's own default, `command: "claude"`, is config too (see
 * `contributeTargets`). The `launch` intent works out the command and arguments of an interactive
 * session.
 *
 * The id was `claude` before 1.1.0. It names the tool, not the company or the command, so a later
 * harness for another Claude product cannot be confused with it ("its better to be overly verbose
 * than regret inspecificity later"; Luke, 2026-11-17).
 */

import { ConfigError, SousError } from "@sous-io/sous-plugin-api";
import type { HarnessEntity, HeadlessRun, Transcript } from "@sous-io/sous-plugin-harnesses/types";
import { startInteractive, toolSettings } from "@sous-io/sous-plugin-harnesses";
import type {} from "@sous-io/sous-plugin-host/types";
import { finalText, parseStream, transcriptEntries, type ClaudeRaw } from "./transcript.js";
import type { ClaudeCodePluginOptions, ClaudeCodeHarness } from "./types.js";

/** The harness's id, and the key its settings are under. */
export const HARNESS_ID = "claude-code";

/** The command this plugin sets as `tools.claude-code.command`, which the project may change. */
export const DEFAULT_COMMAND = "claude";

/** Claude Code's name, as messages write it. */
export const TOOL_NAME = "Claude Code";

/** The arguments every headless run gets. */
export const HEADLESS_ARGS = ["-p", "--output-format", "stream-json", "--verbose"] as const;

/** The harness. */
export const claudeHarness: ClaudeCodeHarness = {
    id: HARNESS_ID,
    description: "Claude Code, started with the `claude` command.",

    launch: (request, ctx) => startInteractive(HARNESS_ID, request, ctx),

    async runHeadless(request, ctx): Promise<HeadlessRun> {
        const settings = toolSettings(ctx, HARNESS_ID);
        const model = request.model ?? ctx.options<ClaudeCodePluginOptions>()?.model;
        const command = settings.headless?.command ?? settings.command;

        if (command === undefined) {
            throw new ConfigError(`tools.${HARNESS_ID} has no "command".`, { details: [`Set tools.${HARNESS_ID}.command in your config.`] });
        }

        const args = [...(settings.headless?.args ?? []), ...HEADLESS_ARGS, ...(model === undefined ? [] : ["--model", model]), ...passed(request.options)];
        const cwd = request.cwd ?? ctx.project?.root;

        // The prompt goes on standard input, so its length and its dashes never matter.
        const result = await ctx.services.get("host.processes").run(command, args, {
            ...(cwd === undefined ? {} : { cwd }),
            env: ctx.env,
            input: request.prompt,
            ...(request.timeoutMs === undefined ? {} : { timeoutMs: request.timeoutMs }),
            ...(request.signal === undefined ? {} : { signal: request.signal }),
            label: `${HARNESS_ID} (headless)`,
        });

        if (result.timedOut) {
            throw new SousError(`claude did not finish within ${request.timeoutMs}ms.`);
        }

        const raw: ClaudeRaw = { stdout: result.stdout, stderr: result.stderr };
        const output = finalText(parseStream(result.stdout));

        return { harness: HARNESS_ID, exitCode: result.exitCode, output, durationMs: result.durationMs, raw };
    },

    readTranscript(run): Transcript {
        const raw = run.raw as Partial<ClaudeRaw> | undefined;

        return { harness: HARNESS_ID, entries: transcriptEntries(parseStream(raw?.stdout ?? "")) };
    },
} satisfies HarnessEntity & { id: "claude-code" };

/** Extra command-line arguments a caller passes in `options.args`. */
function passed(options: Readonly<Record<string, unknown>> | undefined): string[] {
    const args = options?.args;

    return Array.isArray(args) ? args.filter((arg): arg is string => typeof arg === "string") : [];
}
