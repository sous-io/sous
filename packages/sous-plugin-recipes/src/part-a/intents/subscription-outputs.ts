/**
 * The outputs of `subscription.add`, `.remove`, `.enable`, `.disable`, `update` and `recipe.plan-update`.
 *
 * The handlers already report some of this as they work: `subscription.add` and `.remove` note
 * their plan and what stays before they ask, and `update` reports its plan before its
 * question. The outputs hold what was not reported: the blocks shown once the work is done.
 */

import { IntentOutput, type Context, type TableColumn } from "@sous-io/sous-plugin-api";
import type {
    OutstandingRecommendation,
    PlannedQuestion,
    RecommendationOutcome,
    RecipeUpdatePlan,
    ResolvedRecipe,
    SubscriptionAddResult,
    SubscriptionRemoveResult,
    SubscriptionToggleResult,
    SubscriptionUpdateResult,
} from "../../types.js";
import { BUILD_FOLLOWS } from "../followups.js";
import { describeUpdateScope, emptyUpdateHeadline, isEmptyUpdate } from "../update-plan.js";
import { describeTarget, pendingLine, PENDING_FOOTER, recommendationPlanLine, RECOMMENDATIONS_PLAN_TITLE } from "../recommendation-offers.js";
import {
    blockOutput,
    describeRange,
    dryRunOutput,
    finish,
    finishWithFollowUps,
    followUpOf,
    followUpOutputs,
    listOutput,
    lockDiffLines,
    lockDiffList,
    lockfileOutput,
    noteOutput,
    plainResult,
    questionPlanOutputs,
    rebuilt,
    sentence,
    tableOutput,
    underHeading,
    varsAskSection,
    type RanFollowUp,
} from "../outputs.js";

const INSTALLED_COLUMNS: TableColumn[] = [
    { key: "key", header: "Recipe", kind: "path", overflow: "truncate", minWidth: 12 },
    { key: "version", header: "Version", overflow: "truncate" },
    { key: "repo", header: "Repository", overflow: "truncate", priority: "medium" },
    { key: "why", header: "Why", overflow: "wrap", flex: 1, minWidth: 16 },
];

/** Why a recipe is part of a subscription. */
function why(recipe: ResolvedRecipe): string {
    if (recipe.requestedBy.includes("project")) {
        return "you subscribed to it";
    }

    return recipe.kind === "subscribes" ? `co-subscribed by ${recipe.requestedBy.join(", ")}` : `needed by ${recipe.requestedBy.join(", ")}`;
}

/** Reports a circle of co-subscriptions, which is unusual but not broken. */
function reportCycles(ctx: Pick<Context, "reporter">, cycles: ReadonlyArray<readonly string[]>, hint: string): void {
    if (cycles.length > 0) {
        ctx.reporter.problem("Some of these recipes co-subscribe to each other in a circle:", { cause: cycles.map((cycle) => cycle.join(" -> ")).join("\n"), hint });
    }
}

/**
 * What happened to the recommendations a command offered: those subscribed to, declined, failed,
 * and pending, each pending one with the ref to subscribe with and the switches that answer it. A
 * dry run lists what it would offer.
 */
export function recommendationOutputs(outcome: RecommendationOutcome | undefined, dryRun: boolean): IntentOutput[] {
    if (outcome === undefined) {
        return [];
    }

    const outputs: IntentOutput[] = [];
    const by = (recommendation: OutstandingRecommendation) => `${describeTarget(recommendation.target)}, recommended by '${recommendation.recommendedBy}'`;

    if (dryRun) {
        if (outcome.pending.length > 0) {
            outputs.push(
                listOutput(outcome.pending.map(pendingLine), {
                    listTitle: "Recommendations that would be offered. '--accept-recommendations' would subscribe to every one, and '--decline-recommendations' would decline every one:",
                }),
            );
        }

        return outputs;
    }

    if (outcome.accepted.length > 0) {
        outputs.push(listOutput(outcome.accepted.map(by), { listTitle: "Recommendations subscribed to, each now a subscription of this project's own:" }));
    }

    if (outcome.declined.length > 0) {
        outputs.push(
            listOutput(outcome.declined.map(by), {
                listTitle: "Recommendations declined, recorded under 'declinedRecommendations' in conf.d/510-subscriptions.jsonc so they are not offered again:",
            }),
        );
    }

    if (outcome.failed.length > 0) {
        outputs.push(listOutput(outcome.failed.map((entry) => `${by(entry)}: ${entry.problem}`), { listTitle: "Recommendations accepted, but sous could not subscribe to them:" }));
    }

    if (outcome.pending.length > 0) {
        outputs.push(listOutput(outcome.pending.map(pendingLine), { listTitle: "Recommendations left pending, because there was no terminal to ask in:" }), noteOutput(PENDING_FOOTER));
    }

    return outputs;
}

/** The outputs of `subscription.add`. */
export function subscriptionAddOutputs(ctx: Pick<Context, "reporter">, result: SubscriptionAddResult) {
    const outputs: IntentOutput[] = [];

    if (result.dryRun) {
        outputs.push(dryRunOutput("Nothing will be written or asked."));
    }

    outputs.push(
        tableOutput(
            INSTALLED_COLUMNS,
            result.resolved.map((recipe) => ({ key: recipe.key, version: recipe.version, repo: recipe.repo, why: why(recipe) })),
            { tableTitle: result.dryRun ? "What would be installed" : "What was installed" },
        ),
    );

    if (result.trusted.length > 0) {
        outputs.push(sentence(`Repositories trusted along the way: ${result.trusted.join(", ")}. They are now recorded in this project's config, and your colleagues inherit them.`));
    }

    outputs.push(lockfileOutput(result.diff, "Nothing changed; everything asked for was already locked."));
    reportCycles(ctx, result.cycles, "That is unusual but not broken, and everything above was installed.");

    // A dry run asks nothing, so it lists what the subscription would ask instead.
    if (result.dryRun && result.questions !== undefined) {
        outputs.push(...underHeading("Questions these recipes ask", questionPlanOutputs(result.questions, { answerHints: true })));
    }

    outputs.push(...recommendationOutputs(result.recommendations, result.dryRun));

    if (result.dryRun) {
        outputs.push(sentence(`The subscription to '${result.key}' would be recorded with the version range '${describeRange(result.range)}'.`));
        outputs.push(dryRunOutput("Nothing was written. Run the same command without '--dry-run' to install it."));
    } else {
        outputs.push(
            sentence(
                `The subscription to '${result.key}' is recorded in this project's config with the version range '${describeRange(result.range)}', and the exact versions above are recorded in its lockfile.${rebuilt(result) ? "" : " Run 'sous build' to compile what they contribute."}`,
            ),
        );
    }

    return finishWithFollowUps(
        ctx,
        underHeading("Subscribing", outputs),
        result,
        `The subscription to '${result.key}' was saved, but the build that followed it failed, so this project's outputs may be incomplete. The subscription itself is recorded and locked; fix what the build reported above and run 'sous build' again.`,
    );
}

/** The outputs of `subscription.remove`. */
export function subscriptionRemoveOutputs(ctx: Pick<Context, "reporter">, result: SubscriptionRemoveResult) {
    const pruneHint = rebuilt(result) ? "" : " Run 'sous build' to prune what it used to write.";
    const outputs: IntentOutput[] = [];

    if (result.dryRun) {
        outputs.push(dryRunOutput("Nothing will be written."));
    }

    // What stayed, and why, the handler has already reported, one line per recipe.
    outputs.push(lockfileOutput(result.diff, "Nothing changed; nothing was locked because of this subscription."));

    if (result.dryRun) {
        outputs.push(dryRunOutput("Nothing was written. Run the same command without '--dry-run' to remove it."));
    } else {
        outputs.push(
            sentence(
                result.optedOut
                    ? `The subscription to '${result.key}' is one sous provides itself, so it was switched off rather than deleted: this project's config now records '${result.key}: { enabled: false }'. Its pins stay in the lockfile, as for any switched-off subscription, and the repository it came from is still trusted.${pruneHint}`
                    : `The subscription to '${result.key}' is gone. The repositories it came from are still trusted; remove one of those deliberately if you want to withdraw that too.${pruneHint}`,
            ),
        );
    }

    return finishWithFollowUps(
        ctx,
        underHeading("Unsubscribing", outputs),
        result,
        `The subscription to '${result.key}' was removed, but the build that followed it failed, so this project may still hold files it used to write. The removal itself is recorded and locked; fix what the build reported above and run 'sous build' again.`,
    );
}

/**
 * What switching a subscription did, in one or two sentences: what changed in `conf.d/510`, and
 * whether the subscription is on or off afterwards, naming the later file that decides it.
 *
 * ```text
 * The subscription to 'acme/widget' is now switched off.
 * conf.d/510-subscriptions.jsonc now switches 'acme/widget' on, but it is still switched off, because conf.d/520-local.jsonc switches it off and is applied after it.
 * ```
 */
function toggleSummary(result: SubscriptionToggleResult): string {
    const word = result.enabled ? "on" : "off";
    const now = result.effective ? "on" : "off";
    const layer = "conf.d/510-subscriptions.jsonc";

    if (result.effective !== result.enabled) {
        const why = `because ${result.decidedBy ?? "a later config file"} switches it ${now} and is applied after ${layer}`;

        return result.changed
            ? `${layer} now switches '${result.key}' ${word}, but it is still switched ${now}, ${why}.`
            : `Nothing changed in ${layer}. The subscription to '${result.key}' is still switched ${now}, ${why}.`;
    }

    if (!result.changed) {
        return `The subscription to '${result.key}' was already switched ${word}; nothing changed.`;
    }

    if (!result.effectiveChanged) {
        return `The subscription to '${result.key}' was already switched ${word}${result.decidedBy === undefined ? "" : ` by ${result.decidedBy}`}; ${layer} now switches it ${word} too.`;
    }

    return `The subscription to '${result.key}' is now switched ${word}.${rebuilt(result) ? "" : " Run 'sous build' to bring the outputs in line."}`;
}

/** The outputs of `subscription.enable` and `subscription.disable`. */
export function subscriptionToggleOutputs(ctx: Pick<Context, "reporter">, result: SubscriptionToggleResult) {
    const word = result.enabled ? "on" : "off";
    const outputs: IntentOutput[] = [];

    if (result.dryRun) {
        outputs.push(dryRunOutput("Nothing will be written."));
    }

    outputs.push(blockOutput({ Subscription: result.key, Enabled: result.effective ? "yes" : "no", "Recorded in": result.file }));

    for (const line of result.stillBuilt ?? []) {
        outputs.push(noteOutput(line));
    }

    if (result.dryRun && result.changed) {
        outputs.push(dryRunOutput(`Nothing was written. Run the same command without '--dry-run' to switch '${result.key}' ${word}.`));
    } else {
        outputs.push(sentence(toggleSummary(result)));
    }

    return finishWithFollowUps(
        ctx,
        underHeading(result.enabled ? "Enabling a subscription" : "Disabling a subscription", outputs),
        result,
        `The subscription to '${result.key}' was switched ${word}, but the build that followed failed; fix what the build reported above and run 'sous build' again.`,
    );
}

/** The outputs of `update`. */
export function subscriptionUpdateOutputs(ctx: Pick<Context, "reporter">, result: SubscriptionUpdateResult) {
    const scope = describeUpdateScope(result.plan.scope);

    // The plan itself, its recommendations included, was reported before the question.
    if (result.dryRun) {
        return finish(result.nothingToUpdate ? [] : [dryRunOutput(`Nothing was written. Run the same command without '--dry-run' to update ${scope}.`)], plainResult(result));
    }

    if (result.nothingToUpdate || !result.applied) {
        const offered = recommendationOutputs(result.recommendations, false);
        const build: RanFollowUp | undefined = followUpOf(result, "build");
        const built = followUpOutputs({ followUps: build === undefined ? [] : [build] });

        return finish(offered.length === 0 ? [] : underHeading("Recommendations", offered), plainResult(result), { after: built.outputs, ...(built.failed ? { exitCode: 1 } : {}) });
    }

    const outputs: IntentOutput[] = [result.plan.diff.unchanged ? sentence("Nothing changed.", "Lockfile") : listOutput(lockDiffLines(result.plan.diff), { heading: "Lockfile" })];

    if (result.trusted.length > 0) {
        outputs.push(sentence(`Repositories trusted along the way: ${result.trusted.join(", ")}. They are now recorded in this project's config, and your colleagues inherit them.`));
    }

    const ask: RanFollowUp | undefined = followUpOf(result, "vars.ask");

    if (ask?.outputs !== undefined) {
        outputs.push(...varsAskSection(ask.outputs.toArray()));
    }

    outputs.push(...recommendationOutputs(result.recommendations, false));
    reportCycles(ctx, result.plan.cycles, "That is unusual but not broken, and the lockfile was updated.");

    const build: RanFollowUp | undefined = followUpOf(result, "build");
    // A subscription that could not be resolved kept its pins, so the sentence leaves it out by name.
    const failed = result.plan.failed.map((entry) => entry.key);
    const except = failed.length === 0 ? "" : ` except ${failed.join(", ")}, whose pins stay where they are`;

    outputs.push(
        sentence(
            `The lockfile now pins the newest versions the ranges allow for ${scope}${except}. This project's subscriptions are exactly as they were.` +
                (build?.outputs !== undefined || build?.skipped === BUILD_FOLLOWS || result.plan.diff.unchanged ? "" : " The project was not rebuilt."),
        ),
    );

    // A failed build fails the command, though the update itself is written.
    const built = followUpOutputs({ followUps: build === undefined ? [] : [build] });

    if (built.failed) {
        ctx.reporter.error(
            "The lockfile was updated, but the build that followed it failed, so this project's outputs may not match the new versions yet. " +
                "The update itself is recorded; fix what the build reported above and run 'sous build' again.",
        );
    }

    return finish(outputs, plainResult(result), { after: built.outputs, ...(built.failed ? { exitCode: 1 } : {}) });
}

// --- recipe.plan-update ---------------------------------------------------------------------------

/**
 * The note for a built-in subscription whose pins an update moves, saying why.
 *
 * ```ts
 * builtInMoveNote({ key: "core", version: "1.0.16" });
 * // "The subscription to 'core' is one sous provides itself and follows the installed sous, version 1.0.16, so this update moves its pins to that version."
 * ```
 */
export function builtInMoveNote(entry: { readonly key: string; readonly version?: string }): string {
    return entry.version === undefined
        ? `The subscription to '${entry.key}' is one sous provides itself and follows the installed sous, so this update moves its pins to the version this installation of sous ships.`
        : `The subscription to '${entry.key}' is one sous provides itself and follows the installed sous, version ${entry.version}, so this update moves its pins to that version.`;
}

/** The first line of a message, trimmed. */
function firstLine(text: string): string {
    return (text.split("\n")[0] ?? "").trim();
}

/**
 * The update plan: pin changes first, then the repositories that need trusting, then the
 * questions, then notes about what the update left alone.
 */
export function updatePlanOutputs(plan: RecipeUpdatePlan): IntentOutput[] {
    const outputs: IntentOutput[] = [];

    if (isEmptyUpdate(plan)) {
        outputs.push(sentence(emptyUpdateHeadline(plan)));
    } else {
        const moves = plan.diff.unchanged ? { items: ["No pin moves until the repositories below are trusted and read."], facts: [] } : lockDiffList(plan.diff, plan.changes);

        outputs.push(
            listOutput(moves.items, {
                listTitle: `Updating ${describeUpdateScope(plan.scope)} changes the lockfile:`,
                facts: moves.facts,
            }),
        );
    }

    if (plan.missingRepos.length > 0) {
        outputs.push(
            listOutput(
                plan.missingRepos.map((missing) => {
                    const where = missing.url === undefined ? "" : ` at ${missing.url}`;

                    return `${missing.name}${where}, needed by ${missing.requiredBy.map((entry) => entry.requestedBy).join(", ")}`;
                }),
                {
                    listTitle: `A newer version needs ${plan.missingRepos.length === 1 ? "a repository" : "repositories"} this project does not trust yet. You are asked about each one by name before anything is fetched from it:`,
                },
            ),
        );
    }

    if (plan.recommendations.length > 0) {
        outputs.push(listOutput(plan.recommendations.map(recommendationPlanLine), { listTitle: RECOMMENDATIONS_PLAN_TITLE }));
    }

    if (plan.newVariables.length > 0 || plan.unreadable.length > 0) {
        outputs.push(sentence("Questions the new versions ask that nothing answers yet:"));
        outputs.push(...questionPlanOutputs({ questions: plan.newVariables as readonly PlannedQuestion[], unreadable: plan.unreadable }, { answerHints: true }));
    }

    if (plan.unreadable.length > 0) {
        outputs.push(
            noteOutput(
                `Their repository's index does not record what these versions depend on, and sous could not download them to read it, so their dependencies are not shown: ${plan.unreadable.join(", ")}.`,
            ),
        );
    }

    for (const entry of plan.unreachable) {
        outputs.push(noteOutput(`The index of '${entry.repo}' could not be fetched, so its pins stay where they are. ${firstLine(entry.reason)}`));
    }

    for (const entry of plan.failed) {
        outputs.push(noteOutput(`The subscription to '${entry.key}' could not be resolved, so its pins stay where they are. ${firstLine(entry.reason)}`));
    }

    for (const repo of plan.linked) {
        outputs.push(noteOutput(`The repository '${repo}' is linked to a working copy, so builds keep reading that checkout until it is unlinked; the pins above take effect then.`));
    }

    for (const entry of plan.builtIn) {
        outputs.push(
            noteOutput(
                builtInMoveNote(entry),
            ),
        );
    }

    if (plan.switchedOff.length > 0) {
        outputs.push(noteOutput(`Switched off, so left alone: ${plan.switchedOff.join(", ")}.`));
    }

    return outputs;
}

/** The outputs of `recipe.plan-update`: the plan, and that nothing was written. */
export function recipeUpdateOutputs(plan: RecipeUpdatePlan) {
    return finish(underHeading("Update plan", [...updatePlanOutputs(plan), dryRunOutput("Nothing was written. Run 'sous update' to apply it.")]), plan);
}
