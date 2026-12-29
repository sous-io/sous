/**
 * What `repo release --check` tells an author about the files each recipe's `copies` bring in from
 * elsewhere in the repository: the files each copy ships, with their count and total size, every
 * path where two files land, every copy whose files no `contents` entry publishes, and a note for a
 * recipe an older Sous would build without them. The listing is `recipes.copies`'; this only puts
 * it in the words and outputs the command shows, and asks nothing of a recipe without copies.
 */

import fs from "node:fs";
import semver from "semver";
import { ReportEntryStyle, type IntentOutput } from "@sous-io/sous-plugin-api";
import { possibleContentGroups } from "@sous-io/sous-plugin-formats";
import { describeSize } from "@sous-io/sous-plugin-recipes";
import type { CopiesListing } from "@sous-io/sous-plugin-recipes/types";
import type { ReleaseCopiesReport, ReleaseCopy } from "../types.js";
import { listOutput, textOutput, type AuthoringTools } from "../tools.js";
import { copiesOf, hasCopies, listWorkingCopies } from "../shared/copies.js";
import { COPIES_SINCE, type RepoValidation, type ValidatedRecipe } from "../shared/repository.js";
import { describeCount } from "../shared/problems.js";

/** The range a recipe's `requires.sous` must fall inside for every Sous it admits to read `copies`. */
const READS_COPIES = `>=${COPIES_SINCE}`;

/**
 * The report on every recipe with copies, in the repository's recipe order; `[]`, listing nothing,
 * when no recipe has copies. Reads the working tree (only files git tracks).
 *
 * @throws ConfigError, from `recipes.copies`, for a copy that cannot be listed; `validateRepo`
 *   reports those first, so a release stops before this is asked.
 */
export function describeRecipeCopies(tools: Pick<AuthoringTools, "copies">, validation: RepoValidation): ReleaseCopiesReport[] {
    return validation.recipes.filter(hasCopies).map((recipe) => describeOne(tools, validation.rootDir, recipe));
}

/**
 * Whether a recipe's `requires.sous`, as written, admits only Sous versions that read `copies`.
 * `false` when it names none, or a range that is not valid.
 *
 * ```ts
 * requiresCopiesSupport(recipe);   // requires: { sous: ">=1.8.0" }  -> true
 * requiresCopiesSupport(recipe);   // requires: { sous: "^1.6.0" }   -> false
 * ```
 */
export function requiresCopiesSupport(recipe: Pick<ValidatedRecipe, "raw">): boolean {
    // Read as written, as checkExactSousRequirement reads it: the stored range may already be normalized.
    const requires = (recipe.raw as { requires?: { sous?: unknown } } | undefined)?.requires;
    const written = typeof requires === "object" && requires !== null ? requires.sous : undefined;

    return typeof written === "string" && semver.validRange(written) !== null && semver.subset(written, READS_COPIES);
}

/** The outputs `--check` shows for the reports, in order: each recipe's copies, its collisions, its unpublished copies, its note. */
export function copiesReportOutputs(reports: readonly ReleaseCopiesReport[]): IntentOutput[] {
    return reports.flatMap((report) => [
        ...report.copies.map((copy) => copyOutput(report, copy)),
        ...collisionsOutput(report),
        ...unpublishedOutput(report),
        ...(report.requiresCopiesSupport ? [] : [olderSousNote(report.recipe)]),
    ]);
}

function describeOne(tools: Pick<AuthoringTools, "copies">, rootDir: string, recipe: ValidatedRecipe): ReleaseCopiesReport {
    const listing = listWorkingCopies(tools, rootDir, recipe);
    const contents = possibleContentGroups(recipe.manifest.contents ?? []);
    const unpublished = new Map(tools.copies.unmatched(recipe.key, listing, contents).flatMap((problem) => (problem.kind === "unmatched" ? [[problem.copy, problem] as const] : [])));

    return {
        recipe: recipe.key,
        copies: copiesOf(recipe).map((copy, index): ReleaseCopy => {
            const files = shippedBy(listing, index);
            const problem = unpublished.get(index);

            return {
                index,
                destination: copy.destination,
                files,
                size: files.reduce((total, file) => total + file.size, 0),
                unpublished: problem?.whole ?? false,
                unpublishedFiles: problem?.files ?? [],
            };
        }),
        collisions: listing.collisions,
        requiresCopiesSupport: requiresCopiesSupport(recipe),
    };
}

/** The files one copy ships, with their sizes, bytewise by landing path. */
function shippedBy(listing: CopiesListing, copy: number): ReleaseCopy["files"] {
    return listing.files.filter((file) => file.copy === copy).map((file) => ({ repoPath: file.repoPath, path: file.path, size: fs.statSync(file.source).size }));
}

function copyOutput(report: ReleaseCopiesReport, copy: ReleaseCopy): IntentOutput {
    const which = `The copy copies[${copy.index}] of ${report.recipe}`;

    if (copy.files.length === 0) {
        return textOutput(`${which} ships no files into ${copy.destination}: ${replacesAll(report, copy) ? "a later copy replaces every file it matches, as listed below." : "its patterns match no file git tracks."}`);
    }

    return listOutput(
        copy.files.map((file) => `${file.repoPath}, landing at ${file.path}`),
        { title: `${which} ships ${describeCount(copy.files.length, "file")} (${describeSize(copy.size)}) into ${copy.destination}:` },
    );
}

/** Whether the copy matched files, every one of them replaced by a later copy's file at the same path. */
function replacesAll(report: ReleaseCopiesReport, copy: ReleaseCopy): boolean {
    return report.collisions.some((collision) => collision.replaced.kind === "copy" && collision.replaced.copy === copy.index);
}

function collisionsOutput(report: ReleaseCopiesReport): IntentOutput[] {
    if (report.collisions.length === 0) {
        return [];
    }

    return [
        listOutput(
            report.collisions.map((collision) => collision.message),
            { title: `In ${report.recipe}, two files land at the same path. The file that replaces the other is the one shipped:` },
        ),
    ];
}

function unpublishedOutput(report: ReleaseCopiesReport): IntentOutput[] {
    const items = report.copies.flatMap((copy) => {
        if (copy.unpublishedFiles.length === 0) {
            return [];
        }

        return [`copies[${copy.index}]: ${copy.unpublishedFiles.join(", ")}${copy.unpublished ? ` (${copy.files.length === 1 ? "its only file" : "every file of this copy"})` : ""}`];
    });

    if (items.length === 0) {
        return [];
    }

    return [
        listOutput(items, {
            title: `No contents entry of ${report.recipe} publishes these copied files. They are still fetched with the recipe, and its templates can include them:`,
        }),
    ];
}

function olderSousNote(recipe: string): IntentOutput {
    return textOutput(
        `${recipe} uses 'copies', and its requires.sous does not limit it to Sous ${COPIES_SINCE} or later. Sous versions ` +
            `before ${COPIES_SINCE} drop 'copies' and build this recipe without the copied files. If the recipe needs them, ` +
            `require Sous ${COPIES_SINCE} in its manifest with requires: { sous: "${READS_COPIES}" }.`,
        ReportEntryStyle.Note,
    );
}
