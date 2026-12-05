/**
 * What an intent that changed recipes runs afterwards (`vars.ask`, `build`), through `ctx.run`, so
 * every front end gets the same steps.
 *
 * The intent refreshes the config (`ctx.refreshConfig()`) after writing, so the follow-ups see
 * the change; `vars.ask` refreshes it again after answering, so `build` sees the answers.
 */

import type { Context } from "@sous-io/sous-plugin-api";
import type { AnswerFlags, RecipeChangeFlags } from "../types.js";
import type { RanFollowUp } from "./outputs.js";
import { hasIntent } from "./util.js";

/** Runs `vars.ask` for some recipes, unless there is nothing to ask or no plugin provides it. */
export async function askFollowUp(ctx: Context, flags: RecipeChangeFlags & AnswerFlags, recipes: readonly string[]): Promise<RanFollowUp> {
    if (flags.dryRun === true) {
        return { intent: "vars.ask", skipped: "--dry-run" };
    }

    if (!hasIntent(ctx, "vars.ask")) {
        return { intent: "vars.ask", skipped: "no plugin provides vars.ask" };
    }

    if (recipes.length === 0 && flags.answer === undefined && flags.answersFile === undefined) {
        return { intent: "vars.ask", skipped: "nothing new to ask" };
    }

    // `within`, not `recipe`: naming a recipe would ask every one of its questions, while `within`
    // asks as subscribing does (`VarsAskInput.within` says what that is).
    const result = await ctx.run("vars.ask", {
        ...(recipes.length === 0 ? {} : { within: [...recipes] }),
        ...(flags.answer === undefined ? {} : { answer: flags.answer }),
        ...(flags.answersFile === undefined ? {} : { answersFile: flags.answersFile }),
    });

    // The answers were written to a config file: the build after this sees them.
    if (ctx.chain !== undefined && !ctx.chain.parallel) {
        await ctx.refreshConfig();
    }

    return { intent: "vars.ask", result: result.toPlain(), outputs: result };
}

/** Why an update ran no build of its own under `sous build --update`, which builds once it returns. */
export const BUILD_FOLLOWS = "sous build --update builds next";

/**
 * Runs `build`, unless `--no-build` or `--dry-run` was given, the command that started this one
 * builds next (`buildFollows`, set by `sous build --update`), or no plugin provides it.
 */
export async function buildFollowUp(ctx: Context, flags: RecipeChangeFlags & { buildFollows?: boolean }): Promise<RanFollowUp> {
    if (flags.dryRun === true) {
        return { intent: "build", skipped: "--dry-run" };
    }

    if (flags.buildFollows === true) {
        return { intent: "build", skipped: BUILD_FOLLOWS };
    }

    if (flags.noBuild === true) {
        return { intent: "build", skipped: "--no-build" };
    }

    if (!hasIntent(ctx, "build")) {
        return { intent: "build", skipped: "no plugin provides build" };
    }

    // The build prints its own heading, "Building the project", when another command starts it.
    const built = await ctx.run("build", {});

    return { intent: "build", result: built.toPlain(), outputs: built };
}
