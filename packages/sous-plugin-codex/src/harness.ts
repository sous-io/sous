/**
 * The `codex` harness: OpenAI's `codex` command, started interactively.
 *
 * The user's settings are `tools.codex` (`command`, `args`, `promptFile`); the plugin's own default,
 * `command: "codex"`, is config too (see `contributeTargets`). The `launch` intent works out the
 * command and arguments of a session. There is no headless run: Codex's non-interactive
 * mode (`codex exec`) has its own output format, and nothing here has been run against Codex.
 */

import { startInteractive } from "@sous-io/sous-plugin-harnesses";
import type {} from "@sous-io/sous-plugin-host/types";
import type { CodexHarness } from "./types.js";

/** The harness's id, and the key its settings are under. */
export const HARNESS_ID = "codex";

/** The command this plugin sets as `tools.codex.command`, which the project may change. */
export const DEFAULT_COMMAND = "codex";

/** Codex's name, as messages write it. */
export const TOOL_NAME = "Codex";

/** The harness. */
export const codexHarness: CodexHarness = {
    id: HARNESS_ID,
    description: "Codex, started with the `codex` command.",

    launch: (request, ctx) => startInteractive(HARNESS_ID, request, ctx),
};
