/**
 * The `launch` intent: builds, then starts what a launch config names (`sous launch <name>`).
 */

import { ConfigError, IntentOutputs, SousError, type Context } from "@sous-io/sous-plugin-api";
import type { BuildResult } from "@sous-io/sous-plugin-build/types";
import { launchNames, launchRequest, resolveLaunch } from "./resolve.js";
import type { HarnessLaunchResult, LaunchInput, LaunchResult } from "./types.js";

/** A small delay between sessions of `--continuous`, so an immediate crash does not spin. */
const RESTART_DELAY_MS = 150;

/** Runs the intent. */
export async function handle(input: LaunchInput, ctx: Context): Promise<IntentOutputs<LaunchResult>> {
    const [name, ...passThrough] = input.tool;

    if (name === undefined) {
        throw new ConfigError("Name what to launch, such as: sous launch claude-code", { details: [`Launch names: ${launchNames(ctx).join(", ") || "(none)"}`] });
    }

    const resolved = resolveLaunch(ctx, name);
    const id = resolved.tool;

    let build: BuildResult | undefined;
    let last: HarnessLaunchResult;
    let sessions = 0;

    do {
        // A failed build stops here: the agent would otherwise start on outputs the build could not bring up to date.
        if (!input.noBuild) {
            build = (await ctx.run("build")).toPlain();

            if (!build.ok) {
                throw new ConfigError(
                    `The build failed, so ${id} was not started. Fix the errors listed above, or pass --no-build to start it with the outputs as they are.`,
                );
            }
        }

        sessions++;
        await ctx.emit("harnesses.launched", { harness: id, args: passThrough, session: sessions });
        ctx.reporter.notice(`Launching ${id}`);

        try {
            last = await resolved.harness.launch(launchRequest(resolved, passThrough, ctx), ctx);
        } catch (error) {
            if (error instanceof SousError) {
                throw error;
            }

            throw new SousError(`Failed to launch '${id}': ${error instanceof Error ? error.message : String(error)}`, { cause: error });
        }

        if (input.continuous) {
            await new Promise((resolve) => setTimeout(resolve, RESTART_DELAY_MS));
        }
    } while (input.continuous);

    // The build reported as it ran and the tool owned the terminal, so the result holds only data.
    return IntentOutputs.of<LaunchResult>({ harness: id, launch: name, last, sessions, ...(build === undefined ? {} : { build }) });
}
