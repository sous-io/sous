/**
 * Offering recommendations (ADR 0044), for `subscription add` and `update`; never during a build.
 *
 * Each outstanding recommendation is settled one way:
 *
 * - `--decline-recommendations` declines it, and `--accept-recommendations` accepts it;
 * - otherwise, with a terminal, one question asks, defaulting to no;
 * - otherwise it stays pending: nothing is recorded, and the command's output lists it. It is an
 *   offer the command does not need, so a run without a terminal does not fail over it.
 *
 * Accepting runs `subscription.add` for it, so it becomes the project's own subscription, and that
 * subscription offers the accepted recipe's own recommendations in turn. Declining records its
 * target under `declinedRecommendations` in `conf.d/510-subscriptions.jsonc`.
 */

import { LogLevel, SousError, type Context } from "@sous-io/sous-plugin-api";
import { chosenOverrideScope, OVERRIDE_SCOPE_FLAGS, type OverrideScopeInput, writeTargetFor } from "@sous-io/sous-plugin-overrides/types";
import type { AnswerFlags, OutstandingRecommendation, RecommendationFlags, RecommendationOutcome, SubscriptionAddResult } from "../types.js";
import { setRecommendationDeclined } from "./project.js";
import { stillOutstanding } from "./recommendations.js";
import { describeError } from "./util.js";

/** No recommendation settled. */
export const NO_RECOMMENDATIONS: RecommendationOutcome = { accepted: [], declined: [], pending: [], failed: [] };

/** Refuses `--accept-recommendations` and `--decline-recommendations` together, before anything runs. */
export function checkRecommendationFlags(flags: RecommendationFlags): void {
    if (flags.acceptRecommendations === true && flags.declineRecommendations === true) {
        throw new SousError("'--accept-recommendations' and '--decline-recommendations' cannot be used together.", {
            details: ["Pass one of them to answer every recommendation the same way, or neither to be asked about each one."],
        });
    }
}

/** What a recommended target is, in words: `'quality/lint-rules'`, or `the whole namespace 'workflow'`. */
export function describeTarget(target: string): string {
    return target.includes("/") ? `'${target}'` : `the whole namespace '${target}'`;
}

/**
 * One line for a pending recommendation: what is recommended, by which recipe, why, and the ref to
 * subscribe with.
 *
 * ```ts
 * pendingLine({ target: "quality/coverage", recommendedBy: "quality/review", reason: "Finds untested changes.", ref: "the-pantry:quality/coverage", identity: "..." });
 * // "'quality/coverage', recommended by 'quality/review': Finds untested changes. Subscribe with 'sous subscription add the-pantry:quality/coverage'."
 * ```
 */
export function pendingLine(recommendation: OutstandingRecommendation): string {
    const why = recommendation.reason === undefined ? "." : `: ${recommendation.reason}`;
    const ending = /[.!?]$/.test(why) ? "" : ".";

    return `${describeTarget(recommendation.target)}, recommended by '${recommendation.recommendedBy}'${why}${ending} Subscribe with 'sous subscription add ${recommendation.ref}'.`;
}

/** The title of an update plan's recommendations. */
export const RECOMMENDATIONS_PLAN_TITLE = "Recommendations this project has not answered yet. Each one is offered after the update, unless a switch answers it:";

/** One recommendation in an update plan, saying whether a new version brings it. */
export function recommendationPlanLine(recommendation: OutstandingRecommendation): string {
    const why = recommendation.reason === undefined ? "" : `: ${recommendation.reason}`;

    return `${describeTarget(recommendation.target)}, recommended by '${recommendation.recommendedBy}'${recommendation.new === true ? " in its new version" : ""}${why}`;
}

/** The sentence after a list of pending recommendations, naming the switches that answer them. */
export const PENDING_FOOTER =
    "Nothing was recorded for them. Run the command again in a terminal to be asked, or pass '--accept-recommendations' to subscribe to every one or '--decline-recommendations' to decline every one.";

/**
 * Offers each recommendation, settles it as the flags, the person or the lack of a terminal says,
 * and returns what happened. The config is read again after each one accepted, so a target an
 * earlier answer settled is not offered twice.
 *
 * @param flags - The command's switches, `--yes` (passed to each subscription, so it trusts a
 *   repository without asking), and the answers given up front (passed on, so an accepted
 *   recipe's questions can be answered by them).
 */
export async function offerRecommendations(
    ctx: Context,
    flags: RecommendationFlags & AnswerFlags & OverrideScopeInput & { readonly yes?: boolean },
    found: readonly OutstandingRecommendation[],
): Promise<RecommendationOutcome> {
    // An accepted or declined recommendation is written where the command writes.
    const scope = chosenOverrideScope(flags, "everyone", "subscription.add");
    const scopeFlag = scope === "everyone" ? {} : { [OVERRIDE_SCOPE_FLAGS[scope].property]: true };
    const accepted: OutstandingRecommendation[] = [];
    const declined: OutstandingRecommendation[] = [];
    const pending: OutstandingRecommendation[] = [];
    const failed: Array<OutstandingRecommendation & { problem: string }> = [];
    const settled = new Set<string>();

    for (const recommendation of found) {
        if (settled.has(recommendation.target) || !stillOutstanding(ctx, recommendation.target)) {
            continue;
        }

        settled.add(recommendation.target);

        const choice = await choose(ctx, flags, recommendation);

        if (choice === "pending") {
            pending.push(recommendation);
            continue;
        }

        if (choice === "decline") {
            await setRecommendationDeclined(writeTargetFor(ctx, scope, { quiet: true }).managed, recommendation.target, true);
            ctx.configChanged();
            await ctx.refreshConfig();
            declined.push(recommendation);
            continue;
        }

        try {
            const added = (
                await ctx.run("subscription.add", {
                    ref: recommendation.ref,
                    recommendedBy: recommendation.recommendedBy,
                    noBuild: true,
                    ...scopeFlag,
                    ...(flags.yes === true ? { yes: true } : {}),
                    ...(flags.acceptRecommendations === true ? { acceptRecommendations: true } : {}),
                    ...(flags.declineRecommendations === true ? { declineRecommendations: true } : {}),
                    ...(flags.answer === undefined ? {} : { answer: flags.answer }),
                    ...(flags.answersFile === undefined ? {} : { answersFile: flags.answersFile }),
                })
            ).toPlain() as SubscriptionAddResult;

            ctx.reporter.notice(`Subscribed to ${describeTarget(recommendation.target)}, which '${recommendation.recommendedBy}' recommends.`);
            accepted.push(recommendation);

            // What the accepted subscription did with its own recommendations is part of this answer.
            const nested = added.recommendations ?? NO_RECOMMENDATIONS;

            for (const each of [...nested.accepted, ...nested.declined, ...nested.pending, ...nested.failed]) {
                settled.add(each.target);
            }

            accepted.push(...nested.accepted);
            declined.push(...nested.declined);
            pending.push(...nested.pending);
            failed.push(...nested.failed);
        } catch (error) {
            const problem = describeError(error);

            ctx.reporter.problem(`Sous did not subscribe to ${describeTarget(recommendation.target)}, which '${recommendation.recommendedBy}' recommends.`, {
                subject: recommendation.ref,
                cause: problem,
                hint: `Subscribe to it yourself with 'sous subscription add ${recommendation.ref}'.`,
            });
            failed.push({ ...recommendation, problem });
        }

        ctx.configChanged();
        await ctx.refreshConfig();
    }

    return { accepted, declined, pending, failed };
}

/** How one recommendation is settled: by a switch, by a question, or left pending without a terminal. */
async function choose(ctx: Context, flags: RecommendationFlags, recommendation: OutstandingRecommendation): Promise<"accept" | "decline" | "pending"> {
    if (flags.declineRecommendations === true) {
        return "decline";
    }

    if (flags.acceptRecommendations === true) {
        return "accept";
    }

    if (!ctx.prompter.interactive) {
        return "pending";
    }

    const title = `'${recommendation.recommendedBy}' recommends ${describeTarget(recommendation.target)}${recommendation.reason === undefined ? "." : ":"}`;

    if (recommendation.reason === undefined) {
        ctx.reporter.notice(title);
    } else {
        ctx.reporter.list([recommendation.reason], { title }, LogLevel.Notice);
    }

    const take = await ctx.prompter.confirm({
        message: `Subscribe to ${describeTarget(recommendation.target)} too?`,
        answeredBy: "--accept-recommendations",
        default: false,
    });

    return take ? "accept" : "decline";
}
