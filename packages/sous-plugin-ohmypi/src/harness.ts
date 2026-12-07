/**
 * The `ohmypi` harness: Oh My Pi's `omp` command, started interactively.
 *
 * The user's settings are `tools.ohmypi` (`command`, `args`, `promptFile`); the plugin's own
 * default, `command: "omp"`, is config too (see `contributeTargets`). The `launch` intent works out
 * the command and arguments of a session. There is no headless run.
 */

import { startInteractive } from "@sous-io/sous-plugin-harnesses";
import type {} from "@sous-io/sous-plugin-host/types";
import type { OhMyPiHarness } from "./types.js";

/** The harness's id, and the key its settings are under. */
export const HARNESS_ID = "ohmypi";

/** The command this plugin sets as `tools.ohmypi.command`, which the project may change. */
export const DEFAULT_COMMAND = "omp";

/** Oh My Pi's name, as messages write it. */
export const TOOL_NAME = "Oh My Pi";

/** The harness. */
export const ohMyPiHarness: OhMyPiHarness = {
    id: HARNESS_ID,
    description: "Oh My Pi, started with the `omp` command.",

    launch: (request, ctx) => startInteractive(HARNESS_ID, request, ctx),
};
