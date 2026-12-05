/**
 * What a build says while it runs. Every message goes through the chain's `Reporter`, with the
 * facts as details; the front end decides how it looks.
 */

import type { Memory } from "@sous-io/sous-plugin-memories/types";
import { LogLevel, type Reporter, type VariableEntry } from "@sous-io/sous-plugin-api";
import type { DefinedVariable, EmptyAnswer } from "@sous-io/sous-plugin-recipe-answers/types";
import type { LockDiff, ResolvedLink, RestoreReport, RetiredRecipe, SkippedRecipe } from "@sous-io/sous-plugin-recipes/types";
import type { CompiledOutput } from "@sous-io/sous-plugin-compiler/types";
import type { BuildPrepareResult, UnansweredWarning } from "./types.js";

/** Warns about memories no output included, or says nothing when there are none. */
export function reportUnincludedMemories(missing: readonly Memory[], reporter: Reporter): void {
    if (missing.length === 0) {
        return;
    }

    const one = missing.length === 1;

    reporter.list(
        missing.map((memory) => `${memory.recipe}: memories/${memory.name}`),
        {
            title:
                `${missing.length} ${one ? "memory" : "memories"} published by your subscribed recipes ${one ? "is" : "are"} ` +
                `not included in any output, so no agent will read ${one ? "it" : "them"}:`,
            footer:
                `To include every memory, add the line "@#memories/**/*.md" to your project's instruction ` +
                `source (the file your AGENTS.md or CLAUDE.md is built from). To leave a recipe's memories out on purpose, ` +
                `list the recipe in "recipes.memories.exclude" in your sous config.`,
        },
        LogLevel.Warning,
    );
}

/** Announces linked repositories at `level`, or says nothing when none are linked. */
export function reportLinkedRepos(links: Readonly<Record<string, ResolvedLink>>, reporter: Reporter, level: LogLevel): void {
    const names = Object.keys(links).sort();

    if (names.length === 0) {
        return;
    }

    const lead =
        names.length === 1
            ? "One repository is LINKED to a working copy on this machine. Its recipes are read from that checkout, so versions, the lockfile and freshness checks do not apply to it."
            : `${names.length} repositories are LINKED to working copies on this machine. Their recipes are read from those checkouts, so versions, the lockfile and freshness checks do not apply to them.`;

    reporter.list(
        names.map((name) => `${name} -> ${links[name]!.path}`),
        {
            title: lead,
            footer: "Run 'sous repo unlink <name>' to go back to the published versions.",
        },
        level,
    );
}

/**
 * Warns about each pinned recipe its repository retired: the facts (the pinned version, what holds
 * it, each replacement), then the commands that act on it, unless the build is about to offer its
 * replacements (`asking`: it can ask, and the project subscribes to the recipe by name).
 *
 * ```text
 * The repository 'recipes' retired 'acme/widget'. This project still builds it at the pinned
 * version, and it gets no more updates:
 *   • Pinned version: 0.1.2
 *   • Used by: this project's subscription to 'acme/widget'
 *   • Replacement: recipes:acme/gadget
 *   • Replacement: https://github.com/other/recipes/tools/widget, in a repository this project has not added
 * To swap it, run 'sous subscription remove acme/widget', then 'sous subscribe' with each replacement you want.
 * ```
 */
export function reportRetired(retired: readonly RetiredRecipe[] | undefined, reporter: Reporter, asking: boolean): void {
    for (const recipe of retired ?? []) {
        const usedBy = recipe.subscription !== undefined ? [`this project's subscription to '${recipe.subscription}'`] : [];
        const dependents = recipe.requestedBy.filter((holder) => holder !== "project");

        if (dependents.length > 0) {
            usedBy.push(`${dependents.length === 1 ? "the recipe" : "the recipes"} ${dependents.join(", ")}, which ${dependents.length === 1 ? "depends" : "depend"} on it`);
        }

        const items = [
            `Pinned version: ${recipe.version}`,
            ...(usedBy.length === 0 ? [] : [`Used by: ${usedBy.join("; ")}`]),
            ...recipe.replacements.map((replacement) =>
                replacement.repo === undefined ? `Replacement: ${replacement.ref}, in a repository this project has not added` : `Replacement: ${replacement.ref}`,
            ),
        ];

        reporter.list(
            items,
            {
                title: `The repository '${recipe.repo}' retired '${recipe.key}'. This project still builds it at the pinned version, and it gets no more updates:`,
                ...(asking && offered(recipe) ? {} : retiredFooter(recipe)),
            },
            LogLevel.Warning,
        );
    }
}

/** Whether a build that can ask offers this retired recipe's replacements. */
export function offered(recipe: RetiredRecipe): boolean {
    return recipe.subscription !== undefined && recipe.replacements.length > 0;
}

/** What to run about a retired recipe, when the project subscribes to it by name. */
function retiredFooter(recipe: RetiredRecipe): { footer?: string } {
    if (recipe.subscription === undefined) {
        return {};
    }

    if (recipe.replacements.length === 0) {
        return { footer: `To stop using it, run 'sous subscription remove ${recipe.subscription}'.` };
    }

    // A replacement under the same name is a subscription that replaces this one when added.
    if (recipe.replacements.some((replacement) => replacement.key === recipe.key)) {
        return { footer: `To swap it, run 'sous subscribe' with the replacement you want.` };
    }

    return { footer: `To swap it, run 'sous subscription remove ${recipe.subscription}', then 'sous subscribe' with each replacement you want.` };
}

/** The words a change to, or a newer version of, one holder's own pin ends with. */
function alone(change: { readonly holder?: string }): string {
    return change.holder === undefined ? "" : ` for ${change.holder} alone`;
}

/**
 * Why a pin moved: because a subscription sous provides itself follows the installed sous
 * (`, because the subscription to 'core' follows the installed sous, version 1.0.16`), or because
 * always-pull is on for it, naming the setting that turned it on (`, because the subscription to
 * the namespace 'workflow' is set to always pull`). Empty otherwise.
 */
export function whyMoved(
    change: { readonly key: string; readonly to?: string; readonly holder?: string },
    followsSous: BuildPrepareResult["followsSous"],
    pulled?: BuildPrepareResult["pulled"],
): string {
    const follows = change.holder === undefined ? followsSous?.find((entry) => entry.key === change.key && entry.version === change.to) : undefined;

    if (follows !== undefined) {
        return `, because the subscription to '${follows.subscription}' follows the installed sous, version ${follows.version}`;
    }

    const pull = pulled?.find((entry) => entry.key === change.key && entry.to === change.to && entry.holder === change.holder);

    // A phrase holding a ", which ..." clause closes it with a comma before the verb.
    return pull === undefined ? "" : `, because ${pull.setBy}${pull.setBy.includes(", which ") ? "," : ""} is set to always pull`;
}

/** The summary of what an update changes (ADR 0052), shown under the line naming it; `undefined` when there is none. */
function summaryOf(changes: BuildPrepareResult["changes"], change: { readonly key: string; readonly from?: string; readonly to?: string }): VariableEntry[] | undefined {
    const found = changes?.find((entry) => entry.key === change.key && entry.from === change.from && entry.to === change.to);

    return found === undefined ? undefined : [...found.summary];
}

/** Reports pins that were added or moved, each move with why it moved and what it changes, or says nothing. */
function reportLocked(
    diff: LockDiff,
    reporter: Reporter,
    followsSous?: BuildPrepareResult["followsSous"],
    pulled?: BuildPrepareResult["pulled"],
    changes?: BuildPrepareResult["changes"],
    dryRun = false,
): void {
    if (diff.unchanged || (diff.added.length === 0 && diff.updated.length === 0)) {
        return;
    }

    reporter.list(
        [
            ...diff.added.map((change) => `pinned: ${change.key} at version ${change.to ?? "?"}${alone(change)}.`),
            ...diff.updated.map((change) => `${change.key} moved from version ${change.from ?? "?"} to version ${change.to ?? "?"}${alone(change)}${whyMoved(change, followsSous, pulled)}.`),
        ],
        {
            title: "Locking subscribed recipes",
            footer: dryRun
                ? "This is a dry run, so the lockfile was not written: a real build would pin these versions, and this one compiles the versions pinned now."
                : "The lockfile has been updated. Commit it, so everyone building this project gets exactly these versions.",
            facts: [...diff.added.map(() => undefined), ...diff.updated.map((change) => summaryOf(changes, change))],
        },
        LogLevel.Notice,
    );
}

/** Reports restored recipes, or says nothing. */
function reportRestored(report: RestoreReport, reporter: Reporter): void {
    if (report.restored.length === 0) {
        return;
    }

    reporter.stepStart("Restoring recipes", LogLevel.Notice);
    reporter.note("This project's lockfile pins recipes that were not in the store on this machine, so they were fetched at exactly the versions it records.");
    reporter.list(report.restored.map((key) => `restored: ${key}`), {}, LogLevel.Notice);
}

/** One problem per recipe that could not be restored. */
function reportRestoreFailures(report: RestoreReport, reporter: Reporter): void {
    for (const failure of report.failed) {
        reporter.problem(`Sous could not restore '${failure.key}' at the version the lockfile pins, so nothing from it was compiled.`, {
            subject: failure.key,
            cause: failure.reason,
        });
    }
}

/**
 * The newer versions published within range, as a fact: each recipe with the newer version, and
 * the pinned one beside it. Nothing moved, and the closing sentence says so.
 */
function reportNewer(newer: BuildPrepareResult["newer"], reporter: Reporter, changes?: BuildPrepareResult["changes"]): void {
    if (newer.length === 0) {
        return;
    }

    reporter.variables(
        newer.map((entry) => {
            const facts = summaryOf(changes, entry);

            return {
                label: entry.key,
                value: entry.to,
                detail: `this project pins ${entry.from}${alone(entry)}${entry.staleIndex === true ? "; seen in the copy of the index sous already had, which may be out of date" : ""}`,
                ...(facts === undefined ? {} : { facts }),
            };
        }),
        "Newer versions published",
        LogLevel.Notice,
    );
    reporter.note(
        newer.length === 1
            ? "This version is within the range declared for the recipe. No pin was changed, so this build uses the pinned version."
            : "Each version is within the range declared for its recipe. No pin was changed, so this build uses the pinned versions.",
    );
}

/**
 * The versions always-pull would have moved in a build that runs in continuous integration, which
 * moved nothing: each recipe with the version it stays at and the setting that asks for always-pull,
 * then a note saying why nothing moved.
 */
function reportHeldInCI(held: BuildPrepareResult["heldInCI"], reporter: Reporter, changes?: BuildPrepareResult["changes"]): void {
    if (held === undefined || held.length === 0) {
        return;
    }

    reporter.variables(
        held.map((entry) => {
            const facts = summaryOf(changes, entry);

            return {
                label: entry.key,
                value: entry.to,
                detail: `this project pins ${entry.from}${alone(entry)}; ${entry.setBy}${entry.setBy.includes(", which ") ? "," : ""} is set to always pull${entry.staleIndex === true ? "; seen in the copy of the index sous already had, which may be out of date" : ""}`,
                ...(facts === undefined ? {} : { facts }),
            };
        }),
        "Not moved, because this build runs in continuous integration",
        LogLevel.Notice,
    );
    reporter.note(
        "The 'CI' environment variable is set, so this build uses exactly the versions the lockfile pins and always-pull moves nothing. In CI, only 'sous update' or 'sous build --update' moves pins.",
    );
}

/**
 * One line per skipped recipe, saying why.
 *
 * ```ts
 * skippedLine({ key: "tool-usage/automated-browser-tasks", reason: "subscription-disabled", setBy: "conf.d/610-mac.jsonc", message: "..." });
 * // "Skipped tool-usage/automated-browser-tasks: its subscription is switched off (conf.d/610-mac.jsonc)."
 *
 * skippedLine({ key: "communication/agent-conduct", reason: "subscription-disabled", subscription: "omakase/house", indirect: true, setBy: "conf.d/520-local.jsonc", message: "..." });
 * // "Skipped communication/agent-conduct: reached only through omakase/house, which is switched off (conf.d/520-local.jsonc)."
 * ```
 */
export function skippedLine(skipped: SkippedRecipe): string {
    const where = skipped.setBy ? ` (${skipped.setBy})` : "";

    switch (skipped.reason) {
        case "subscription-disabled":
            return skipped.indirect === true && skipped.subscription !== undefined
                ? `Skipped ${skipped.key}: reached only through ${skipped.subscription}, which is switched off${where}.`
                : `Skipped ${skipped.key}: its subscription is switched off${where}.`;
        case "repository-disabled":
            return `Skipped ${skipped.key}: its repository is switched off${where}.`;
        default:
            // A message that names the recipe already is a whole line.
            return skipped.message.startsWith("Skipped ") ? skipped.message : `Skipped ${skipped.key}: ${lowerFirst(skipped.message.replace(/\.$/u, ""))}.`;
    }
}

/** The line under a skipped recipe saying how many of its outputs were pruned. */
export function prunedForSkippedLine(count: number, dryRun: boolean): string {
    const outputs = count === 1 ? "output" : "outputs";

    return dryRun ? `Would prune ${count} ${outputs} it had written.` : `Pruned ${count} ${outputs} it had written.`;
}

/**
 * The warning for required variables nothing answered: a title, the variables (each with the
 * recipe that asks it) and what to do about them. `undefined` when everything is answered.
 *
 * ```text
 * 1 required recipe variable has no answer, so the templates that use it render an empty value:
 *   - jiraKey (asked by acme/jira)
 * Run 'sous vars ask' to answer it.
 * ```
 */
export function unansweredWarning(unanswered: readonly DefinedVariable[]): UnansweredWarning | undefined {
    if (unanswered.length === 0) {
        return undefined;
    }

    const count = unanswered.length;
    const pronoun = count === 1 ? "it" : "them";

    return {
        title: `${count} required recipe ${count === 1 ? "variable" : "variables"} ${count === 1 ? "has" : "have"} no answer, so the templates that use ${pronoun} render an empty value:`,
        items: unanswered.map((defined) => `${defined.definition.name} (asked by ${defined.recipe.namespace}/${defined.recipe.name})`),
        footer: `Run 'sous vars ask' to answer ${pronoun}.`,
    };
}

/** Warns about required variables nothing answered, or says nothing. */
export function reportUnanswered(unanswered: readonly DefinedVariable[], reporter: Reporter): void {
    const warning = unansweredWarning(unanswered);

    if (warning !== undefined) {
        reporter.list(warning.items, { title: warning.title, footer: warning.footer }, LogLevel.Warning);
    }
}

/**
 * The warning for variables set to an empty value their definition does not allow: a title, the
 * variables (each with its recipe and where the empty value was set) and how to answer them.
 * `undefined` when there are none. Such a variable counts as unanswered; the build carries on.
 *
 * ```text
 * 1 recipe variable is set to an empty value, which it does not allow, so sous treats it as unanswered:
 *   - teamName (asked by acme/jira), set empty by the shared scope name SOUS_VAR_TEAM_NAME, from the .env file
 * Run 'sous vars ask teamName' to answer it, or remove the empty value.
 * ```
 */
export function emptyAnswersWarning(emptyAnswers: readonly EmptyAnswer[]): UnansweredWarning | undefined {
    if (emptyAnswers.length === 0) {
        return undefined;
    }

    const count = emptyAnswers.length;
    const only = count === 1 ? emptyAnswers[0]!.variable.definition.name : undefined;

    return {
        title:
            count === 1
                ? "1 recipe variable is set to an empty value, which it does not allow, so sous treats it as unanswered:"
                : `${count} recipe variables are set to an empty value, which they do not allow, so sous treats them as unanswered:`,
        items: emptyAnswers.map(({ variable, where }) => `${variable.definition.name} (asked by ${variable.recipe.namespace}/${variable.recipe.name}), set empty by ${where}`),
        footer:
            only === undefined
                ? "Run 'sous vars ask <name>' for each to answer it, or remove the empty values."
                : `Run 'sous vars ask ${only}' to answer it, or remove the empty value.`,
    };
}

/** Warns about variables set to an empty value they do not allow, or says nothing. */
export function reportEmptyAnswers(emptyAnswers: readonly EmptyAnswer[], reporter: Reporter): void {
    const warning = emptyAnswersWarning(emptyAnswers);

    if (warning !== undefined) {
        reporter.list(warning.items, { title: warning.title, footer: warning.footer }, LogLevel.Warning);
    }
}

/**
 * Warns once about each variable a version of a recipe defines that gets no answer, because
 * another version of the same recipe is asked instead. The warning (`unanswerable`, built by
 * `recipe-answers`) names both versions, their holders and why they cannot share an answer.
 */
export function reportUnanswerable(unanswerable: readonly DefinedVariable[], reporter: Reporter): void {
    for (const warning of new Set(unanswerable.map((defined) => defined.unanswerable ?? ""))) {
        if (warning !== "") {
            reporter.warning(warning);
        }
    }
}

/** Reports what preparing did, as a build shows it. */
export function reportPrepared(result: BuildPrepareResult, reporter: Reporter, dryRun = false): void {
    reportLocked(result.locked, reporter, result.followsSous, result.pulled, result.changes, dryRun);
    reportRestored(result.restored, reporter);
    reportRestoreFailures(result.restored, reporter);
    reportNewer(result.newer, reporter, result.changes);
    reportHeldInCI(result.heldInCI, reporter, result.changes);
    reportUnanswered(result.unanswered, reporter);
    reportEmptyAnswers(result.emptyAnswers ?? [], reporter);
    reportUnanswerable(result.unanswerable, reporter);
}

function lowerFirst(text: string): string {
    return text.length === 0 ? text : text[0]!.toLowerCase() + text.slice(1);
}

/** What a build did to its outputs, counted for {@link filesSummaryLine}. */
export interface FilesSummaryInput {
    /** Every output the compile handled. */
    readonly outputs: readonly Pick<CompiledOutput, "file" | "action">[];
    /** The outputs left unwritten (an error, or a file sous did not write already there). */
    readonly notWritten?: readonly string[];
    /** The files the build removed (or would remove); a file written again afterwards is not counted. */
    readonly removed?: readonly string[];
    readonly dryRun: boolean;
}

/**
 * The one line a build reports before `Done.`: how many outputs were written, and of those how
 * many are new and how many updated, then how many were unchanged. Removed and not-written outputs
 * join only when there are some.
 *
 * ```ts
 * filesSummaryLine({ outputs, dryRun: false });
 * // "Files: 2 written (1 new, 1 updated), 13 unchanged."
 * filesSummaryLine({ outputs, removed: ["/work/app/OLD.md"], dryRun: true });
 * // "Files: 2 would be written (1 new, 1 updated), 13 unchanged, 1 would be removed."
 * ```
 */
export function filesSummaryLine(input: FilesSummaryInput): string {
    const count = (...actions: CompiledOutput["action"][]) => input.outputs.filter((output) => actions.includes(output.action)).length;
    const created = count("created", "would-create");
    const updated = count("updated", "would-update");
    const written = created + updated;
    const breakdown = [created > 0 ? `${created} new` : "", updated > 0 ? `${updated} updated` : ""].filter((part) => part !== "").join(", ");
    // A file removed and then written again (a rebuild clears every output first) counts as written only.
    const writtenFiles = new Set(input.outputs.filter((output) => output.action !== "skipped-untracked").map((output) => output.file));
    const removed = new Set((input.removed ?? []).filter((file) => !writtenFiles.has(file))).size;
    const notWritten = new Set(input.notWritten ?? []).size;
    const parts = [
        `${written} ${input.dryRun ? "would be written" : "written"}${breakdown === "" ? "" : ` (${breakdown})`}`,
        `${count("unchanged")} unchanged`,
        ...(removed > 0 ? [`${removed} ${input.dryRun ? "would be removed" : "removed"}`] : []),
        ...(notWritten > 0 ? [`${notWritten} not written`] : []),
    ];

    return `Files: ${parts.join(", ")}.`;
}
