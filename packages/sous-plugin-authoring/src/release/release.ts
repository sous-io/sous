/**
 * `repo.release`: publishes new versions of a recipe repository's recipes. It runs inside a recipe
 * repository, which is not a sous project, so it needs no project config.
 *
 * One run does the whole job, in one order, after showing what it will do and asking once:
 *
 *   1. Validate the repository, and settle the dependencies that read more than one way.
 *   2. Raise the version of every changed recipe in scope (a patch step unless `--bump` says).
 *   3. Regenerate the index, each new version's dependencies resolved.
 *   4. Commit the manifests and the index together.
 *   5. Tag that commit, dependency-first.
 *   6. Push, only when asked.
 *
 * `--check` is the read-only form a pull request runs; `--ci` the form a merge runs: it bumps
 * nothing, accepts the plan, and asks nothing.
 */

import fs from "node:fs";
import path from "node:path";
import { ConfigError, IntentOutputs, ReportEntryStyle, type Context } from "@sous-io/sous-plugin-api";
import { INDEX_EMBEDDED, INDEX_TAGS } from "@sous-io/sous-plugin-formats";
import type { IndexFile } from "@sous-io/sous-plugin-formats/types";
import type { ReleasePlanEntry, ReleaseProblem, RepoReleaseInput, RepoReleaseResult } from "../types.js";
import { listOutput, outputsOf, textOutput, toolsFrom, type AuthoringTools } from "../tools.js";
import { RepoGit, UPSTREAM_REMOTE } from "../shared/git.js";
import { describeCount, describeError, errorsIn, hasErrors, warningsIn } from "../shared/problems.js";
import { findRepoRoot, INDEX_FILE, toPosix, validateRepo, type RepoValidation } from "../shared/repository.js";
import { bumpRecipeVersion } from "./bump.js";
import { buildIndex, describeIndexDrift, indexFilePath, readIndexFile } from "./index-builder.js";
import { buildReleasePlan, describeScope, releaseScope, scopeProblems, type PlannedRelease, type ReleasePlan } from "./plan.js";
import type { SettledDependency } from "@sous-io/sous-plugin-recipes/types";
import { checkSubmissions } from "./submissions.js";

/** Where `repo.release` runs: the chain's working directory (`ctx.cwd`), or a test's. */
export interface ReleaseOptions {
    readonly cwd: string;
    readonly now?: Date;
}

/** The intent's handler. */
export async function handleRelease(input: RepoReleaseInput, ctx: Context): Promise<IntentOutputs<RepoReleaseResult>> {
    const tools = toolsFrom(ctx);
    const result = await runRelease(tools, input, { cwd: ctx.cwd });

    if (!result.dryRun && result.cancelled !== true && result.plan.length > 0) {
        await ctx.emit("authoring.released", {
            repository: result.repository,
            recipes: result.plan.map((entry) => ({ key: entry.key, version: entry.to, tag: entry.tag })),
            pushed: result.pushed,
        });
    }

    return outputsOf(tools, result);
}

/**
 * Runs a release with the given tools. What the command shows as its result (the facts it ran with,
 * the plan, what is left alone, what to do next) is added to `tools.results`; the checks and the
 * steps are reported as they run.
 */
export async function runRelease(tools: AuthoringTools, input: RepoReleaseInput, options: ReleaseOptions): Promise<RepoReleaseResult> {
    const reporter = tools.reporter;
    const dryRun = input.dryRun === true;
    const ci = input.ci === true;
    // The CI preset: never raise a version, accept the plan, never ask. It does not imply --push.
    const noBump = input.noBump === true || ci;
    const accepted = input.yes === true || ci;

    assertFlagsAgree(input, noBump);

    const rootDir = findRepoRoot(tools, input.directory ?? options.cwd);

    // A release reads tags and commits; without git it would fail later with git's own message.
    if ((await tools.git.root(rootDir)) === undefined) {
        throw new ConfigError(
            `${rootDir} is not inside a git repository, and a release reads its tags and commits.\n` +
                `  Nothing was changed. Run 'git init' there and commit the repository, then run the release again.`,
        );
    }

    const git = new RepoGit(tools.git, rootDir);
    const scope = releaseScope(input.namespace ?? [], input.recipe ?? []);
    const base = { repository: rootDir, indexPath: indexFilePath(rootDir), dryRun };

    tools.results.push(tools.commandVariables({ Repository: rootDir, Mode: describeMode(input), Scope: describeScope(scope) }));

    // --- Validate ---------------------------------------------------------------------------

    reporter.operationStart("Checking the repository");

    let validation = await validateRepo(tools, rootDir);
    const scoping = [...validation.problems, ...scopeProblems(validation, scope)];

    reportProblems(tools, scoping);
    stopOnErrors(scoping);
    reporter.detail(`Read ${describeCount(validation.recipes.length, "recipe")}.`);

    // Settled before anything is planned or written, so an unreachable repository changes nothing.
    const settling = await tools.published.settle(validation, (location) => tools.published.readIndex(location, tools.reporter));

    reportProblems(tools, settling.problems);
    stopOnErrors(settling.problems);

    const problems: ReleaseProblem[] = [...scoping, ...settling.problems];

    if (input.check === true) {
        return runCheck(tools, git, validation, settling.settled, problems, base, options.now);
    }

    // --- Plan ---------------------------------------------------------------------------------

    const branch = await git.currentBranch();
    const mainBranch = await git.defaultBranch();
    const onDefaultBranch = mainBranch === undefined || branch === undefined || branch === mainBranch;
    const willTag = onDefaultBranch || input.tag === true;

    const plan = await buildReleasePlan(tools, git, {
        validation,
        scope,
        ...(input.bump === undefined ? {} : { bump: input.bump }),
        noBump,
        includeUnchanged: input.includeUnchanged === true,
    });

    reportProblems(tools, plan.problems);
    stopOnErrors(plan.problems);
    problems.push(...plan.problems);
    reportPlan(tools, plan, { willTag, branch, push: input.push === true });

    const empty = {
        ...base,
        ok: true,
        problems,
        indexChanged: false,
        tagged: [],
        pushed: false,
        skipped: plan.skipped,
    };

    if (plan.releases.length === 0) {
        // Nothing new to publish, but an earlier run without --push may have left its commit and
        // tags here; --push sends those.
        if (input.push === true && !dryRun) {
            await pushRelease(tools, git, branch, readExistingIndex(tools, rootDir), "Nothing new was released, and");

            return { ...empty, plan: [], pushed: true };
        }

        return { ...empty, plan: [] };
    }

    const entries = (hashes: Map<string, string>) => plan.releases.map((release) => planEntry(release, hashes.get(release.key) ?? ""));

    if (dryRun) {
        tools.results.push(textOutput("Nothing was written; this was a dry run.", ReportEntryStyle.DryRun));

        return { ...empty, plan: entries(await workingHashes(tools, validation)) };
    }

    // --- Confirm ------------------------------------------------------------------------------

    if (!accepted) {
        const answer = await tools.prompter.confirm({ message: "Publish these versions?", answeredBy: "--yes", default: true });

        if (!answer) {
            reporter.detail("Nothing was written.");

            return { ...empty, plan: entries(await workingHashes(tools, validation)), cancelled: true };
        }
    }

    // --- Carry it out ---------------------------------------------------------------------------

    await assertPublishedFilesCommitted(git, validation);
    await assertCommitIdentity(git);
    reporter.operationStart("Publishing");

    const changedPaths: string[] = [];

    for (const release of plan.releases) {
        if (release.bump === undefined) {
            reporter.detail(`${release.key}: publishing version ${release.to}.`);
            continue;
        }

        const bumped = bumpRecipeVersion(release.manifestPath, release.bump);

        reporter.detail(`${release.key}: ${bumped.from} becomes ${bumped.to}.`);
        changedPaths.push(release.manifestPath);
    }

    // The manifests changed, so everything after this works from what the files now say.
    validation = await validateRepo(tools, rootDir);
    // What the first check reported is not reported twice.
    reportProblems(tools, validation.problems.filter((problem) => !scoping.some((seen) => seen.where === problem.where && seen.message === problem.message)));
    stopOnErrors(validation.problems);

    const publishing: Record<string, string> = {};

    for (const release of plan.releases) {
        publishing[release.key] = release.to;
    }

    const existing = readExistingIndex(tools, rootDir);
    const rebuilt = await buildIndex(tools, git, {
        validation,
        ...(existing === undefined ? {} : { existing }),
        sousVersion: tools.sousVersion,
        publishing,
        settled: settling.settled,
        ...(options.now === undefined ? {} : { now: options.now }),
    });

    reportProblems(tools, rebuilt.problems);
    stopOnErrors(rebuilt.problems);
    problems.push(...rebuilt.problems);

    if (rebuilt.stale) {
        fs.writeFileSync(indexFilePath(rootDir), rebuilt.text, "utf8");
        reporter.operation("written", indexFilePath(rootDir));
        changedPaths.push(indexFilePath(rootDir));
    } else {
        reporter.detail(`The committed ${INDEX_FILE} was already current.`);
    }

    const message = `Release ${plan.releases.map((release) => `${release.key}@${release.to}`).join(", ")}`;
    let committed = false;

    if (await git.anythingToCommit(changedPaths)) {
        await git.commitPaths(changedPaths, message);
        committed = true;
        reporter.detail(`Committed: ${message}`);
    } else {
        reporter.detail("Nothing to commit; the manifests and the index were already current.");
    }

    const tagged: string[] = [];

    if (willTag) {
        for (const release of plan.releases) {
            await git.createAnnotatedTag(release.tag, `Release ${release.key} version ${release.to}`);
            tagged.push(release.tag);
            reporter.detail(`Created the tag ${release.tag}.`);
        }
    } else {
        tools.results.push(
            textOutput(
                `No tags were cut: this is the branch '${branch}', and tags are cut on the default branch '${mainBranch}'. ` +
                    `Continuous integration does that after the merge, or pass '--tag' to cut them here.`,
                ReportEntryStyle.Note,
            ),
        );
    }

    // --- Push -----------------------------------------------------------------------------------

    let pushed = false;

    if (input.push === true) {
        await pushRelease(tools, git, branch, rebuilt.index, "The release was made, but");
        pushed = true;
    } else {
        const next = [`Push the commit with 'git push ${UPSTREAM_REMOTE} ${branch ?? "<branch>"}'.`];

        if (tagged.length > 0) {
            next.push(`Push the tags with 'git push ${UPSTREAM_REMOTE} ${tagged.join(" ")}'.`);
        }

        next.push("Or run 'sous repo release --push' now or after a later release: it pushes the branch and every release tag still missing upstream.");
        tools.results.push(listOutput(next, { title: "What to do next" }));
    }

    const hashes = new Map(plan.releases.map((release) => [release.key, rebuilt.index.recipes[release.key]?.versions[release.to]?.hash ?? ""]));

    return {
        ...base,
        ok: true,
        problems,
        plan: entries(hashes),
        index: rebuilt.index,
        indexChanged: rebuilt.stale,
        tagged,
        pushed,
        committed,
        skipped: plan.skipped,
    };
}

/**
 * `--push`: sends the branch, and every release tag the index publishes that this checkout holds
 * and the remote lacks, so the pushed index never names a tag subscribers cannot fetch. That
 * includes tags an earlier run cut without `--push`. Tags go first: a subscriber that reads the
 * pushed index then finds every tag it names.
 *
 * `lead` opens the error when there is no remote: "The release was made, but".
 */
async function pushRelease(tools: AuthoringTools, git: RepoGit, branch: string | undefined, index: IndexFile | undefined, lead: string): Promise<void> {
    const reporter = tools.reporter;

    if ((await git.remoteUrl(UPSTREAM_REMOTE)) === undefined) {
        throw new ConfigError(
            `${lead} this repository has no '${UPSTREAM_REMOTE}' remote to push to.\n` +
                `  Add one with 'git remote add ${UPSTREAM_REMOTE} <url>', then push the commit and its tags yourself.`,
        );
    }

    const local = await git.localTags();
    const remote = await git.remoteTags(UPSTREAM_REMOTE);
    const missing = publishedTags(index).filter((tag) => local.has(tag) && !remote.has(tag));

    if (missing.length > 0) {
        await git.pushTags(UPSTREAM_REMOTE, missing);
        reporter.detail(`Pushed ${describeCount(missing.length, "tag")} to ${UPSTREAM_REMOTE}: ${missing.join(", ")}.`);
    }

    if (branch !== undefined) {
        const outcome = await git.pushBranch(UPSTREAM_REMOTE, branch);

        reporter.detail(outcome === "up-to-date" ? `The branch '${branch}' was already on ${UPSTREAM_REMOTE}.` : `Pushed the branch '${branch}' to ${UPSTREAM_REMOTE}.`);
    }
}

/**
 * Every tag an index publishes, sorted.
 *
 * ```ts
 * publishedTags({ recipes: { "core/a": { versions: { "1.0.0": { tag: "core/a@1.0.0", ... } } } } });
 * // ["core/a@1.0.0"]
 * ```
 */
export function publishedTags(index: IndexFile | undefined): string[] {
    const tags = new Set<string>();

    for (const recipe of Object.values(index?.recipes ?? {})) {
        for (const version of Object.values(recipe.versions)) {
            tags.add(version.tag);
        }
    }

    return [...tags].sort();
}

/**
 * `--check`: validate, regenerate the index in memory, and fail only on problems and on changes to
 * recipes that take no proposals. Index drift is reported as what merging will change: the release
 * after the merge rewrites the index before tagging.
 */
async function runCheck(
    tools: AuthoringTools,
    git: RepoGit,
    validation: RepoValidation,
    settled: Map<string, SettledDependency>,
    problems: ReleaseProblem[],
    base: { repository: string; indexPath: string; dryRun: boolean },
    now: Date | undefined,
): Promise<RepoReleaseResult> {
    const reporter = tools.reporter;

    reporter.operationStart("Checking the index");

    const existing = readExistingIndex(tools, validation.rootDir);
    const result = await buildIndex(tools, git, {
        validation,
        ...(existing === undefined ? {} : { existing }),
        sousVersion: tools.sousVersion,
        settled,
        ...(now === undefined ? {} : { now }),
    });

    reportProblems(tools, result.problems);
    stopOnErrors(result.problems);
    problems.push(...result.problems);

    const drift = result.stale ? describeIndexDrift(existing, result.index) : [];

    if (result.stale && result.pending.length > 0) {
        tools.results.push(listOutput(drift, { title: `Merging rewrites the committed ${INDEX_FILE}, because:` }));
    } else if (result.stale) {
        // A release rewrites the index only when it publishes a version, and nothing here would.
        tools.results.push(
            listOutput(drift, {
                title: `The committed ${INDEX_FILE} is out of date, because:`,
                footer: `Merging leaves it as it is: a release rewrites ${INDEX_FILE} only when it publishes a version, so these changes reach the index with the next release that does.`,
            }),
        );
    } else {
        reporter.detail(`The committed ${INDEX_FILE} is current, and so are the dependencies it records for every version it publishes.`);
    }

    if (result.pending.length > 0) {
        tools.results.push(
            listOutput(
                result.pending.map((entry) => `${entry.key}: ${entry.version} (the tag would be ${entry.tag})`),
                { title: "These versions have no tag yet; they publish when this merges:" },
            ),
        );
    }

    // A pull request can be opened without `repo submit`, so this is the one gate every change passes.
    reporter.operationStart("Checking the recipes that take no proposals");

    const submissions = await checkSubmissions(git, validation);

    if (submissions.refusing.length > 0) {
        const refused: ReleaseProblem[] = submissions.refusing.map((recipe) => ({
            level: "error",
            recipe: recipe.key,
            where: recipe.path,
            message:
                `this change touches '${recipe.key}', which does not take proposed changes ` +
                `(${recipe.declaredBy === "recipe" ? "its own manifest" : "the repository manifest"} says so). Merging it ` +
                `would break whatever publishes the recipe.` +
                (recipe.instead === undefined ? "" : ` Instead: ${recipe.instead}`),
        }));

        reportProblems(tools, refused);

        throw new ConfigError(
            `This change cannot be merged: it touches ${describeCount(refused.length, "recipe")} that ` +
                `${refused.length === 1 ? "does" : "do"} not take proposed changes, listed above.\n` +
                `  Take those edits out of the change, and send them where each recipe asks.`,
            { details: refused.map((problem) => `${problem.where}: ${problem.message}`) },
        );
    }

    const compared = submissions.comparedWith;

    if (compared.kind === "branch") {
        reporter.detail(`Compared with the branch '${compared.branch}': this change touches no recipe that declines proposals.`);
    } else if (compared.kind === "tags") {
        reporter.detail("Compared with each recipe's last release tag: nothing that declines proposals changed.");
    } else if (compared.kind === "none declined") {
        reporter.detail("No recipe in this repository declines proposed changes.");
    } else {
        tools.results.push(
            textOutput(
                "This checkout holds neither a copy of the default branch nor a release tag of any recipe that declines " +
                    "proposed changes, so there was nothing to compare with.",
                ReportEntryStyle.Note,
            ),
        );
    }

    const plan: ReleasePlanEntry[] = result.pending.map((entry) => ({
        key: entry.key,
        path: entry.path,
        to: entry.version,
        bump: "none",
        reason: "changed",
        tag: entry.tag,
        hash: entry.hash,
        changelog: [`${entry.key}: ${entry.version} publishes when this merges`],
    }));

    return {
        ...base,
        dryRun: true,
        ok: true,
        problems,
        plan,
        index: result.index,
        indexChanged: result.stale,
        tagged: [],
        pushed: false,
        drift,
    };
}

/** Refuses flag combinations that would mean two things at once. */
export function assertFlagsAgree(input: RepoReleaseInput, noBump: boolean): void {
    if (input.check === true && input.ci === true) {
        throw new ConfigError(
            "'--check' and '--ci' cannot be used together.\n" +
                "  '--check' only reads, and reports whether a release is needed; '--ci' makes one.\n" +
                "  A pull request runs 'sous repo release --check'; a merge runs 'sous repo release --ci --push'.",
        );
    }

    if (input.check === true && (input.bump !== undefined || input.push === true || input.tag === true)) {
        throw new ConfigError(
            "'--check' changes nothing, so it cannot be combined with '--bump', '--tag' or '--push'.\n" +
                "  Run 'sous repo release --check' on its own, or drop '--check' to make a release.",
        );
    }

    if (input.bump !== undefined && noBump) {
        throw new ConfigError(
            "'--bump' and '--no-bump' cannot be used together.\n" +
                "  '--bump' says how far to raise a version; '--no-bump' says to raise none. '--ci' implies '--no-bump'.",
        );
    }
}

function describeMode(input: RepoReleaseInput): string {
    if (input.check === true) {
        return "Check only";
    }

    if (input.dryRun === true) {
        return "Plan only";
    }

    return input.ci === true ? "Publish (continuous integration)" : "Publish";
}

/** The committed index, or a fresh start with a warning when it cannot be read. */
function readExistingIndex(tools: AuthoringTools, rootDir: string): IndexFile | undefined {
    try {
        return readIndexFile(tools, rootDir);
    } catch (error) {
        tools.reporter.problem(
            `The committed ${INDEX_FILE} could not be read, so it will be regenerated from the recipe manifests and the release tags.`,
            { cause: describeError(error), subject: INDEX_FILE },
        );

        return undefined;
    }
}

function reportProblems(tools: AuthoringTools, problems: readonly ReleaseProblem[]): void {
    for (const problem of errorsIn(problems)) {
        tools.reporter.problem(problem.message, { subject: problem.where }, "error");
    }

    for (const problem of warningsIn(problems)) {
        tools.reporter.problem(problem.message, { subject: problem.where }, "warning");
    }
}

/** Ends the run when any problem is an error; the problems were reported already. */
function stopOnErrors(problems: readonly ReleaseProblem[]): void {
    if (!hasErrors(problems)) {
        return;
    }

    const count = errorsIn(problems).length;

    throw new ConfigError(
        `This repository cannot be released yet: ${describeCount(count, "problem")} ${count === 1 ? "is" : "are"} listed above.\n` +
            `  Fix them and run the command again.`,
        { details: errorsIn(problems).map((problem) => `${problem.where}: ${problem.message}`) },
    );
}

/** Adds the plan to the result: what would be published, what is left alone, and what the run would do. */
function reportPlan(tools: AuthoringTools, plan: ReleasePlan, context: { willTag: boolean; branch: string | undefined; push: boolean }): void {
    const heading = "The release this would make";

    if (plan.releases.length === 0) {
        tools.results.push(
            listOutput(
                plan.skipped.map((entry) => `${entry.key}: ${entry.reason}`),
                { heading, title: "Nothing in scope has changed since the tag that last published it.", footer: "Pass '--include-unchanged' to release everything in scope anyway." },
            ),
        );

        return;
    }

    tools.results.push(listOutput(plan.releases.map(describeRelease), { heading }));

    if (plan.skipped.length > 0) {
        tools.results.push(
            listOutput(
                plan.skipped.map((entry) => `${entry.key}: ${entry.reason}`),
                { title: "Left alone" },
            ),
        );
    }

    // A version already raised needs no step of its own.
    const toRaise = plan.releases.filter((release) => release.bump !== undefined).length;
    const raise =
        toRaise === 0
            ? []
            : [toRaise === plan.releases.length ? "Raise the versions listed above, in the manifests that declare them." : "Raise the versions listed above that are not already raised, in the manifests that declare them."];

    tools.results.push(
        listOutput(
            [
                ...raise,
                `Regenerate ${INDEX_FILE}, with each version's dependencies resolved.`,
                "Commit the manifests and the index together.",
                context.willTag ? "Cut one annotated tag per version, dependency-first." : `Cut no tags: this is the branch '${context.branch}', not the default one.`,
                context.push
                    ? `Push the commit${context.willTag ? " and the tags" : ""} to ${UPSTREAM_REMOTE}, with any release tags still missing there.`
                    : "Push nothing; pass '--push' to push what it makes.",
            ],
            { title: "This run would" },
        ),
    );
}

function describeRelease(release: PlannedRelease): string {
    return release.bump === undefined
        ? `${release.key}: ${release.to}  (already raised; the tag would be ${release.tag})`
        : `${release.key}: ${release.from} becomes ${release.to}  (a ${release.bump} step; the tag would be ${release.tag})`;
}

function planEntry(release: PlannedRelease, hash: string): ReleasePlanEntry {
    return {
        key: release.key,
        path: release.path,
        ...(release.lastTagged === undefined ? {} : { from: release.lastTagged }),
        to: release.to,
        bump: release.bump ?? (release.reason === "first" ? "first" : "none"),
        reason: release.reason,
        tag: release.tag,
        hash,
        changelog: [describeRelease(release)],
    };
}

async function workingHashes(tools: AuthoringTools, validation: RepoValidation): Promise<Map<string, string>> {
    const hashes = new Map<string, string>();

    for (const recipe of validation.recipes) {
        hashes.set(recipe.key, await tools.hash.hashDirectory(recipe.dir));
    }

    return hashes;
}

/**
 * The files a release publishes or writes, relative to the repository root: every listed recipe
 * folder, the repository manifest, the index, and the index file the manifest's `index` setting
 * names, when it names one.
 */
function publishedPaths(validation: RepoValidation): string[] {
    const relative = (absolute: string) => toPosix(path.relative(validation.rootDir, absolute));
    const setting = validation.manifest.index;
    const configuredIndex = setting === undefined || setting === INDEX_EMBEDDED || setting === INDEX_TAGS ? [] : [setting];

    return [
        ...validation.recipes.map((recipe) => relative(recipe.dir)),
        relative(validation.manifestPath),
        relative(indexFilePath(validation.rootDir)),
        ...configuredIndex,
    ];
}

/**
 * A tag names one commit, and the index records each folder as it stands, so an uncommitted edit to
 * anything published would be published by hash and absent from the tag. Changes anywhere else (a
 * project file a sous migration rewrote in a continuous integration checkout, for example) are left
 * alone: sous commits its own bumps and index, nothing else.
 */
async function assertPublishedFilesCommitted(git: RepoGit, validation: RepoValidation): Promise<void> {
    const changed = await git.uncommittedChangesWithin(publishedPaths(validation));

    if (changed.length === 0) {
        return;
    }

    throw new ConfigError(
        "Cannot release while files it publishes have uncommitted changes.\n\n" +
            `${changed.map((entry) => `  ${entry.path}`).join("\n")}\n\n` +
            "  A tag names one commit, and the index this writes records what each recipe folder holds right now, so " +
            "every recipe folder, the repository manifest and the index have to be committed first. Changes to " +
            "other files do not stop a release, and the release commit leaves them out.\n" +
            "  Commit these, then run the command again; sous commits the version bumps and the index itself.",
    );
}

/** Checked before anything is written, so git never fails partway with "empty ident name". */
async function assertCommitIdentity(git: RepoGit): Promise<void> {
    if (await git.hasCommitIdentity()) {
        return;
    }

    throw new ConfigError(
        "Cannot release: git does not know who is making the commit.\n\n" +
            "  A release commits the version bumps and the index, and cuts an annotated tag for every version it " +
            "publishes; git refuses to do either without an author identity.\n" +
            "  Set one in this repository and run the command again:\n\n" +
            '    git config user.name "Your Name"\n' +
            '    git config user.email "you@example.com"\n\n' +
            "  In a continuous integration job, configure the identity of the account the release runs as before this " +
            "command; the workflow 'sous repo init' scaffolds already does.",
    );
}
