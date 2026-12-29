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
import { parseDocument } from "@sous-io/sous-lib-documents";
import { describeIgnoredInFile, reportIgnored, tagMessageWithHash } from "@sous-io/sous-plugin-formats";
import type { IndexFile } from "@sous-io/sous-plugin-formats/types";
import type { ReleasePlanEntry, ReleaseProblem, RepoReleaseInput, RepoReleaseResult } from "../types.js";
import { listOutput, outputsOf, textOutput, toolsFrom, type AuthoringTools } from "../tools.js";
import { RepoGit, UPSTREAM_REMOTE } from "../shared/git.js";
import { describeCount, describeError, errorsIn, hasErrors, warningsIn } from "../shared/problems.js";
import { NAMESPACE_MANIFEST_FILE, NAMESPACE_SOURCES_TO_RECORD, relative, REPO_MANIFEST_FILE, repoRootAround, toPosix, validateRepo, type RepoValidation } from "../shared/repository.js";
import { copiesOf, hasCopies } from "../shared/copies.js";
import { bumpRecipeVersion, writeFirstVersion } from "./bump.js";
import { buildIndex, describeIndexDrift } from "./index-builder.js";
import { addRecipePaths, publishedStoreOf, readPublished, writePublished, type PublishedStore } from "./published-store.js";
import { listRecipeTags } from "./tags.js";
import { buildReleasePlan, describeScope, releaseScope, scopeProblems, type PlannedRelease, type ReleasePlan } from "./plan.js";
import type { SettledDependency } from "@sous-io/sous-plugin-recipes/types";
import { checkSubmissions } from "./submissions.js";
import { copiesReportOutputs, describeRecipeCopies } from "./copies-report.js";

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

    const start = input.directory ?? options.cwd;
    // Paths this run wrote before the plan was accepted, relative to the root: they are committed
    // with the release, and never count as uncommitted changes that stop it.
    const written = new Set<string>();
    let rootDir = repoRootAround(tools, start);

    if (rootDir === undefined) {
        const created = await offerManifest(tools, input, start);

        rootDir = created.root;
        written.add(relative(rootDir, created.file));
    }

    // A release reads tags and commits; without git it would fail later with git's own message.
    if ((await tools.git.root(rootDir)) === undefined) {
        throw new ConfigError(
            `${rootDir} is not inside a git repository, and a release reads its tags and commits.\n` +
                `  Nothing was changed. Run 'git init' there and commit the repository, then run the release again.`,
        );
    }

    const git = new RepoGit(tools.git, rootDir);
    const scope = releaseScope(input.namespace ?? [], input.recipe ?? []);

    // --- Validate ---------------------------------------------------------------------------

    reporter.operationStart("Checking the repository");

    let validation = await validateRepo(tools, rootDir);
    let store = publishedStoreOf(validation);

    tools.results.push(
        tools.commandVariables({ Repository: rootDir, Mode: describeMode(input), Scope: describeScope(scope), "Published data": describeStore(store) }),
    );

    // What this Sous does not know in the files a release publishes: a warning before the question,
    // an error under --check, which must not pass a change a newer Sous would read differently.
    const ignoredLevel = input.check === true ? "error" : "warning";
    const scoping = [...validation.problems, ...ignoredProblems(tools, validation, ignoredLevel), ...scopeProblems(validation, scope)];

    reportProblems(tools, scoping);
    stopOnErrors(scoping);
    reporter.detail(`Read ${describeCount(validation.recipes.length, "recipe")}.`);

    // A published recipe that depends on one the project has but does not publish.
    const privateDependencies = findPrivateDependencies(tools, validation);
    const problems: ReleaseProblem[] = [...scoping];

    if (privateDependencies.length > 0) {
        if (input.check === true || dryRun || (store.form === "tags" && ci)) {
            const refused = privateDependencies.map((dependency) => privateDependencyProblem(validation, dependency, store, ci));

            reportProblems(tools, refused);
            stopOnErrors(refused);
        }

        await assertPublishedFilesCommitted(tools, git, validation, publishedPaths(validation, store, []), written);
        await publishPrivateDependencies(tools, input, validation, store, privateDependencies, written);
        validation = await validateRepo(tools, rootDir);
        store = publishedStoreOf(validation);

        const revalidated = [...validation.problems, ...ignoredProblems(tools, validation, ignoredLevel)];

        reportProblems(tools, revalidated);
        stopOnErrors(revalidated);
    }

    // Settled before anything is planned or written, so an unreachable repository changes nothing.
    const settling = await tools.published.settle(validation, (location) => tools.published.readIndex(location, tools.reporter));

    reportProblems(tools, settling.problems);
    stopOnErrors(settling.problems);
    problems.push(...settling.problems);

    const base = { repository: rootDir, indexPath: store.path ?? validation.manifestPath, publishedIn: store.form, dryRun };

    if (input.check === true) {
        return runCheck(tools, git, validation, store, settling.settled, problems, base, options.now);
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
    const namespaceFiles = namespaceFilesToWrite(validation, plan.releases);

    reportProblems(tools, plan.problems);
    stopOnErrors(plan.problems);
    problems.push(...plan.problems);

    // `--ci` on a repository that publishes through its tags changes no file and makes no commit.
    if (store.form === "tags" && ci) {
        const refused = tagsOnlyCiProblems(validation, plan.releases, namespaceFiles);

        reportProblems(tools, refused);
        stopOnErrors(refused);
    }

    namespaceFiles.problems.forEach((problem) => problems.push(problem));
    reportProblems(tools, namespaceFiles.problems);
    stopOnErrors(namespaceFiles.problems);
    reportPlan(tools, plan, { willTag, branch, push: input.push === true, store, namespaceFiles: namespaceFiles.files, rootDir, ci, written: written.size > 0 });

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
        return releaseNothingNew(tools, git, { validation, store, settled: settling.settled, input, accepted, branch, written, empty, now: options.now });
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

    await assertPublishedFilesCommitted(tools, git, validation, publishedPaths(validation, store, namespaceFiles.files.map((file) => file.file)), written);
    await assertCommitIdentity(git);
    reporter.operationStart("Publishing");

    const changedPaths: string[] = [...written].map((file) => path.join(rootDir, file));

    for (const release of plan.releases) {
        if (release.writesVersion === true) {
            writeFirstVersion(release.manifestPath, release.to);
            reporter.detail(`${release.key}: its manifest named no version, so ${release.to}, its first version, was written into it.`);
            changedPaths.push(release.manifestPath);
            continue;
        }

        if (release.bump === undefined) {
            reporter.detail(`${release.key}: publishing version ${release.to}.`);
            continue;
        }

        const bumped = bumpRecipeVersion(release.manifestPath, release.bump);

        reporter.detail(`${release.key}: ${bumped.from} becomes ${bumped.to}.`);
        changedPaths.push(release.manifestPath);
    }

    const keysBefore = validation.recipes.map((recipe) => recipe.key);
    const restoreNamespaceFiles = writeNamespaceFiles(namespaceFiles.files);

    for (const file of namespaceFiles.files) {
        reporter.operation("written", file.file);
        changedPaths.push(file.file);
    }

    // The manifests changed, so everything after this works from what the files now say.
    validation = await validateRepo(tools, rootDir);

    // What the first check reported is not reported twice.
    const rewritten = [...validation.problems, ...ignoredProblems(tools, validation, ignoredLevel)];

    reportProblems(tools, rewritten.filter((problem) => !scoping.some((seen) => seen.where === problem.where && seen.message === problem.message)));
    stopOnErrors(rewritten);

    const keysAfter = validation.recipes.map((recipe) => recipe.key);

    if (keysAfter.join("\n") !== keysBefore.join("\n")) {
        restoreNamespaceFiles();

        throw new ConfigError(
            `Writing ${NAMESPACE_MANIFEST_FILE} would change the key of another recipe, so it was taken back.\n\n` +
                `  Before: ${keysBefore.join(", ")}\n  After:  ${keysAfter.join(", ")}\n\n` +
                `  Name the namespace in the manifest ('namespace:') of each recipe listed in the plan above, commit that, ` +
                `and run the release again.`,
        );
    }

    const publishing: Record<string, string> = {};

    for (const release of plan.releases) {
        publishing[release.key] = release.to;
    }

    const existing = readExistingPublished(tools, store, validation);
    const rebuilt = await buildIndex(tools, git, {
        validation,
        ...(existing === undefined ? {} : { existing }),
        sousVersion: tools.sousVersion,
        publishing,
        settled: settling.settled,
        currentOnly: store.form === "tags",
        label: store.label,
        ...(options.now === undefined ? {} : { now: options.now }),
    });

    reportProblems(tools, rebuilt.problems);
    stopOnErrors(rebuilt.problems);
    problems.push(...rebuilt.problems);

    const indexChanged = writePublished(tools, store, validation, rebuilt.index);

    if (indexChanged && store.path !== undefined) {
        reporter.operation("written", store.path);
        changedPaths.push(store.path);
    } else if (store.form !== "tags") {
        reporter.detail(`The published data in ${store.label} was already current.`);
    }

    const message = `Release ${plan.releases.map((release) => `${release.key}@${release.to}`).join(", ")}`;
    let committed = false;

    if (changedPaths.length > 0 && (await git.anythingToCommit(changedPaths))) {
        await git.commitPaths(changedPaths, message);
        committed = true;
        reporter.detail(`Committed: ${message}`);
    } else {
        reporter.detail(store.form === "tags" ? "Nothing to commit; no recipe file changed." : "Nothing to commit; the manifests and the published data were already current.");
    }

    const tagged: string[] = [];

    if (willTag) {
        for (const release of plan.releases) {
            const version = rebuilt.index.recipes[release.key]?.versions[release.to];
            const subject = `Release ${release.key} version ${release.to}`;

            await git.createAnnotatedTag(release.tag, version === undefined ? subject : tagMessageWithHash(subject, version.hash, version.copies?.hash));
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
        await pushRelease(tools, git, store.form === "tags" && !committed ? undefined : branch, await tagsToPush(git, store, rebuilt.index), "The release was made, but");
        pushed = true;
    } else {
        const next = committed ? [`Push the commit with 'git push ${UPSTREAM_REMOTE} ${branch ?? "<branch>"}'.`] : [];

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
        ...(store.form === "tags" ? {} : { index: rebuilt.index }),
        indexChanged,
        tagged,
        pushed,
        committed,
        skipped: plan.skipped,
    };
}

/** What `releaseNothingNew` needs. */
interface NothingNewInput {
    readonly validation: RepoValidation;
    readonly store: PublishedStore;
    readonly settled: Map<string, SettledDependency>;
    readonly input: RepoReleaseInput;
    readonly accepted: boolean;
    readonly branch: string | undefined;
    readonly written: ReadonlySet<string>;
    readonly empty: Omit<RepoReleaseResult, "plan">;
    readonly now: Date | undefined;
}

/**
 * A run with no new version: the published data is still rewritten and committed when it differs
 * from what it would be (a retired or moved recipe, a namespace description, an index regenerated
 * by a newer sous), and `--push` still sends what an earlier run left unpushed.
 */
async function releaseNothingNew(tools: AuthoringTools, git: RepoGit, context: NothingNewInput): Promise<RepoReleaseResult> {
    const { validation, store, input, empty } = context;
    const rootDir = validation.rootDir;
    let index: IndexFile | undefined;
    let indexChanged = false;
    let committed = false;

    let existing: IndexFile | undefined;
    let differs = false;

    if (store.form !== "tags") {
        existing = readExistingPublished(tools, store, validation);

        const rebuilt = await buildIndex(tools, git, {
            validation,
            ...(existing === undefined ? {} : { existing }),
            sousVersion: tools.sousVersion,
            settled: context.settled,
            label: store.label,
            ...(context.now === undefined ? {} : { now: context.now }),
        });

        reportProblems(tools, rebuilt.problems);
        stopOnErrors(rebuilt.problems);
        index = rebuilt.index;
        // Nothing published yet and nothing to publish: there is nothing to write down.
        differs = rebuilt.stale && !(existing === undefined && Object.keys(rebuilt.index.recipes).length === 0 && rebuilt.index.retired === undefined);
    }

    // What this run wrote before the plan (a created manifest, a listed dependency) is committed too.
    if (differs || context.written.size > 0) {
        if (differs && index !== undefined) {
            tools.results.push(
                listOutput(describeIndexDrift(existing, index, store.label), { title: `The published data in ${store.label} differs from what this repository publishes, because:` }),
            );
        }

        if (input.dryRun === true) {
            tools.results.push(textOutput(`Nothing was written; this was a dry run. A release rewrites ${store.label} and commits it.`, ReportEntryStyle.DryRun));

            return { ...empty, plan: [], ...(index === undefined ? {} : { index }), indexChanged: false };
        }

        const question = differs ? `Rewrite ${store.label} and commit it?` : "Commit the changes made to the repository manifest?";

        if (!context.accepted && !(await tools.prompter.confirm({ message: question, answeredBy: "--yes", default: true }))) {
            tools.reporter.detail(differs ? "Nothing was written." : "Nothing was committed.");

            return { ...empty, plan: [], cancelled: true };
        }

        await assertPublishedFilesCommitted(tools, git, validation, publishedPaths(validation, store, []), context.written);
        await assertCommitIdentity(git);

        const paths = [...context.written].map((file) => path.join(rootDir, file));

        if (differs && index !== undefined) {
            indexChanged = writePublished(tools, store, validation, index);

            if (indexChanged && store.path !== undefined) {
                tools.reporter.operation("written", store.path);
                paths.push(store.path);
            }
        }

        const message = `Update the published data of ${validation.name}`;

        if (paths.length > 0 && (await git.anythingToCommit(paths))) {
            await git.commitPaths(paths, message);
            committed = true;
            tools.reporter.detail(`Committed: ${message}`);
        }
    }

    if (input.push === true && input.dryRun !== true) {
        await pushRelease(tools, git, store.form === "tags" && !committed ? undefined : context.branch, await tagsToPush(git, store, index), "Nothing new was released, and");

        return { ...empty, plan: [], ...(index === undefined ? {} : { index }), indexChanged, committed, pushed: true };
    }

    if (committed) {
        tools.results.push(listOutput([`Push the commit with 'git push ${UPSTREAM_REMOTE} ${context.branch ?? "<branch>"}', or run 'sous repo release --push'.`], { title: "What to do next" }));
    }

    return { ...empty, plan: [], ...(index === undefined ? {} : { index }), indexChanged, committed };
}

/** The release tags `--push` may send: the ones the index publishes, or, with no index, every release tag here. */
async function tagsToPush(git: RepoGit, store: PublishedStore, index: IndexFile | undefined): Promise<string[]> {
    if (store.form === "tags" || index === undefined) {
        return (await listRecipeTags(git)).map((tag) => tag.tag).sort();
    }

    return publishedTags(index);
}

/** The published data in words, for the command's facts. */
function describeStore(store: PublishedStore): string {
    if (store.form === "tags") {
        return "The release tags alone (index: tags)";
    }

    return store.form === "file" ? `The index file ${store.label}` : `Embedded in ${store.label.replace(/ published$/, "")}, under 'published:'`;
}

// --- A missing repository manifest ----------------------------------------------------------------

/**
 * No repository manifest above the directory: offer to create one at the project root (or the git
 * root), listing the project's recipe paths (`projectRecipes.paths`), so what the project uses is
 * what it publishes. `--create-manifest` answers yes; without a terminal and without it, this fails
 * naming the switch.
 */
async function offerManifest(tools: AuthoringTools, input: RepoReleaseInput, start: string): Promise<{ root: string; file: string }> {
    const root = tools.projectRoot() ?? (await tools.git.root(path.resolve(start))) ?? path.resolve(start);
    const file = path.join(root, REPO_MANIFEST_FILE);
    const paths = tools.projectRecipePaths();

    if (input.check === true || input.dryRun === true || paths.length === 0) {
        throw new ConfigError(
            `${path.resolve(start)} is not inside a sous recipe repository: there is no '${REPO_MANIFEST_FILE}' there, in its ` +
                `'.sous' directory, or in any directory above.\n` +
                (paths.length === 0
                    ? `  This project's 'projectRecipes.paths' is empty, so there is nothing to publish. Create '${REPO_MANIFEST_FILE}' listing the recipe folders to publish under 'recipes'.`
                    : `  Run 'sous repo release' without '${input.check === true ? "--check" : "--dry-run"}' to create one (it asks, or pass '--create-manifest'), or create it with 'sous repo init --for-project'.`),
        );
    }

    tools.reporter.list(paths, { title: `There is no ${REPO_MANIFEST_FILE}, so nothing is published yet. One at ${file} would publish every recipe these paths cover:` });

    if (input.createManifest !== true) {
        const answer = await tools.prompter.confirm({ message: `Create ${file}, publishing those recipes?`, answeredBy: "--create-manifest", default: true });

        if (!answer) {
            throw new ConfigError(`Nothing was released: a repository publishes only the recipes its '${REPO_MANIFEST_FILE}' lists, and none was created.`);
        }
    }

    fs.writeFileSync(file, tools.repoManifest.stringify({ recipes: paths }), "utf8");
    tools.reporter.operation("written", file);

    return { root, file };
}

// --- Private dependencies ---------------------------------------------------------------------------

/** A recipe this repository publishes that depends on one of the project's own it does not. */
interface PrivateDependency {
    /** The recipe that depends on it. */
    readonly dependent: string;
    readonly key: string;
    /** Its folder, absolute. */
    readonly dir: string;
    /** Where its namespace came from in the project. */
    readonly namespaceFrom: string;
}

/**
 * Every recipe a published recipe depends on (by a dependency with no location, which names a
 * recipe in this same repository) that the repository does not publish but the project has
 * (`projectRecipes.paths`), inside the repository. Followed through the recipes it adds.
 */
function findPrivateDependencies(tools: AuthoringTools, validation: RepoValidation): PrivateDependency[] {
    const published = new Set(validation.recipes.map((recipe) => recipe.key));
    const project = new Map(tools.projectRecipes().map((recipe) => [recipe.id, recipe]));
    const found = new Map<string, PrivateDependency>();

    for (const recipe of validation.recipes) {
        for (const key of tools.published.siblingKeys(validation, recipe.key)) {
            const own = project.get(key);

            if (published.has(key) || found.has(key) || own?.dir === undefined || !insideRoot(validation.rootDir, own.dir)) {
                continue;
            }

            found.set(key, { dependent: recipe.key, key, dir: own.dir, namespaceFrom: own.namespaceFrom });
        }
    }

    return [...found.values()];
}

function privateDependencyProblem(validation: RepoValidation, dependency: PrivateDependency, store: PublishedStore, ci: boolean): ReleaseProblem {
    const folder = relative(validation.rootDir, dependency.dir);
    const cannotWrite = store.form === "tags" && ci;

    return {
        level: "error",
        recipe: dependency.dependent,
        where: folder,
        message:
            `'${dependency.dependent}' depends on '${dependency.key}', which this project has (in ${folder}) but this repository does ` +
            `not publish, so subscribers could never install it. ` +
            (cannotWrite
                ? `'--ci' changes no file in a repository that publishes through its tags; add '${folder}' to 'recipes' in ${path.basename(validation.manifestPath)} and commit it.`
                : `A release asks whether to publish it too ('--publish-dependencies' answers yes), or add '${folder}' to 'recipes' in ${path.basename(validation.manifestPath)}.`),
    };
}

/**
 * Asks whether to publish the private dependencies too (`--publish-dependencies` answers yes), and
 * adds their folders to the manifest's `recipes`. A dependency whose namespace came from its folder
 * gets a `sous.namespace.yaml` naming it there, since listing the folder itself would lose that
 * folder. Declining stops the release.
 */
async function publishPrivateDependencies(
    tools: AuthoringTools,
    input: RepoReleaseInput,
    validation: RepoValidation,
    store: PublishedStore,
    dependencies: readonly PrivateDependency[],
    written: Set<string>,
): Promise<void> {
    const rootDir = validation.rootDir;
    const lines = dependencies.map((dependency) => `${dependency.key} (${relative(rootDir, dependency.dir)}), which ${dependency.dependent} depends on`);

    tools.reporter.list(lines, { title: "These recipes are this project's own, and this repository does not publish them:" });

    if (input.publishDependencies !== true) {
        const answer = await tools.prompter.confirm({
            message: dependencies.length === 1 ? "Publish it too?" : "Publish them too?",
            answeredBy: "--publish-dependencies",
            default: true,
        });

        if (!answer) {
            throw new ConfigError(
                `Nothing was released: a published recipe cannot depend on a recipe that is not published, since its subscribers ` +
                    `could never install it.\n  Publish ${dependencies.map((dependency) => `'${dependency.key}'`).join(", ")} too, or remove the dependency.`,
            );
        }
    }

    for (const dependency of dependencies) {
        if (dependency.namespaceFrom !== "folder") {
            continue;
        }

        const namespace = dependency.key.slice(0, dependency.key.indexOf("/"));
        const folder = namespaceFolderOf(rootDir, dependency.dir, namespace);

        if (folder !== undefined) {
            writeNamespaceFiles([namespaceFileFor(folder, namespace, [dependency.key])]);
            written.add(relative(rootDir, path.join(folder, NAMESPACE_MANIFEST_FILE)));
        }
    }

    addRecipePaths(
        tools,
        store,
        validation,
        dependencies.map((dependency) => relative(rootDir, dependency.dir)),
    );
    written.add(relative(rootDir, validation.manifestPath));
    tools.reporter.operation("written", validation.manifestPath);
}

/** The folder above a recipe whose name gave its namespace, nearest first; `undefined` when none does. */
function namespaceFolderOf(rootDir: string, dir: string, namespace: string): string | undefined {
    for (let current = path.dirname(dir); insideRoot(rootDir, current) && current !== path.resolve(rootDir); current = path.dirname(current)) {
        const name = path
            .basename(current)
            .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^[^a-z]+/, "")
            .replace(/-+$/, "");

        if (name === namespace) {
            return current;
        }
    }

    return undefined;
}

// --- Namespace files -------------------------------------------------------------------------------

/** A `sous.namespace.yaml` a release writes, naming a namespace that was worked out from outside the recipe. */
interface NamespaceFileToWrite {
    /** The file, absolute. */
    readonly file: string;
    readonly namespace: string;
    /** The recipes it keeps in the namespace. */
    readonly keys: string[];
    /** True when the file is there already (naming no namespace); it is edited in place. */
    readonly exists: boolean;
}

function namespaceFileFor(folder: string, namespace: string, keys: string[]): NamespaceFileToWrite {
    const file = path.join(folder, NAMESPACE_MANIFEST_FILE);

    return { file, namespace, keys, exists: fs.existsSync(file) };
}

/**
 * The namespace files a release writes before publishing: one beside each recipe it publishes
 * whose namespace came from the config's name, a `package.json`, the git remote or the folder's
 * name (`NAMESPACE_SOURCES_TO_RECORD`), so the published key can never change. The file goes in
 * the folder holding the recipe, which is where the inference looks first. A recipe below that
 * folder whose namespace came from its own folder gets a file in that folder too, so the new file
 * does not change its key. A recipe at the repository root has no folder above it inside the
 * repository: that is an error.
 */
function namespaceFilesToWrite(validation: RepoValidation, releases: readonly PlannedRelease[]): { files: NamespaceFileToWrite[]; problems: ReleaseProblem[] } {
    const byFolder = new Map<string, NamespaceFileToWrite>();
    const problems: ReleaseProblem[] = [];

    for (const release of releases) {
        const recipe = validation.recipes.find((entry) => entry.key === release.key);

        if (recipe === undefined || !NAMESPACE_SOURCES_TO_RECORD.includes(recipe.namespaceFrom)) {
            continue;
        }

        const folder = path.dirname(recipe.dir);

        if (!insideRoot(validation.rootDir, folder)) {
            problems.push({
                level: "error",
                recipe: recipe.key,
                where: relative(validation.rootDir, recipe.manifestPath),
                message:
                    `the recipe's namespace '${recipe.manifest.namespace}' was worked out from outside it, and there is no folder above the ` +
                    `recipe inside the repository to write a ${NAMESPACE_MANIFEST_FILE} in. Add 'namespace: ${recipe.manifest.namespace}' to its manifest.`,
            });
            continue;
        }

        const entry = byFolder.get(folder);

        if (entry === undefined) {
            byFolder.set(folder, namespaceFileFor(folder, recipe.manifest.namespace, [recipe.key]));
        } else {
            entry.keys.push(recipe.key);
        }
    }

    // A file above recipes whose namespace came from their folder would win over that folder, so
    // each of those gets a file of its own in its namespace folder, naming the same namespace.
    const planned = [...byFolder.keys()];

    for (const recipe of validation.recipes) {
        if (recipe.namespaceFrom !== "folder" || !planned.some((folder) => insideRoot(folder, recipe.dir))) {
            continue;
        }

        const folder = namespaceFolderOf(validation.rootDir, recipe.dir, recipe.manifest.namespace);

        if (folder === undefined || byFolder.has(folder) || !planned.some((above) => above !== folder && insideRoot(above, folder))) {
            continue;
        }

        byFolder.set(folder, namespaceFileFor(folder, recipe.manifest.namespace, [recipe.key]));
    }

    return { files: [...byFolder.values()], problems };
}

/**
 * Writes namespace files (a new one holds only `name`; one already there gets `name` set in place,
 * keeping its comments) and returns a function that puts every file back as it was.
 */
function writeNamespaceFiles(files: readonly NamespaceFileToWrite[]): () => void {
    const before = new Map<string, string | undefined>();

    for (const entry of files) {
        const current = fs.existsSync(entry.file) ? fs.readFileSync(entry.file, "utf8") : undefined;

        before.set(entry.file, current);

        if (current === undefined) {
            fs.writeFileSync(entry.file, `name: ${entry.namespace}\n`, "utf8");
            continue;
        }

        const document = parseDocument(current, "yaml");

        document.atPath(["name"]).set(entry.namespace);
        fs.writeFileSync(entry.file, document.toString(), "utf8");
    }

    return () => {
        for (const [file, text] of before) {
            if (text === undefined) {
                fs.rmSync(file, { force: true });
            } else {
                fs.writeFileSync(file, text, "utf8");
            }
        }
    };
}

/**
 * What `--ci` cannot do on a repository that publishes through its tags, where it changes no file
 * and makes no commit: write a first version, or a namespace file.
 */
function tagsOnlyCiProblems(validation: RepoValidation, releases: readonly PlannedRelease[], namespaceFiles: { files: readonly NamespaceFileToWrite[] }): ReleaseProblem[] {
    const problems: ReleaseProblem[] = [];

    for (const release of releases) {
        if (release.writesVersion === true) {
            problems.push({
                level: "error",
                recipe: release.key,
                where: relative(validation.rootDir, release.manifestPath),
                message:
                    `the recipe manifest names no 'version', and '--ci' changes no file in a repository that publishes through its ` +
                    `tags. Set 'version: ${release.to}' in it and commit that, or run 'sous repo release' on a machine, which commits it.`,
            });
        }
    }

    for (const file of namespaceFiles.files) {
        problems.push({
            level: "error",
            where: relative(validation.rootDir, file.file),
            message:
                `${file.keys.join(", ")} ${file.keys.length === 1 ? "takes its" : "take their"} namespace '${file.namespace}' from outside the ` +
                `recipe, so a release first writes this file to keep the published key fixed, and '--ci' changes no file in a ` +
                `repository that publishes through its tags. Create it holding 'name: ${file.namespace}' and commit it, or run ` +
                `'sous repo release' on a machine, which commits it.`,
        });
    }

    return problems;
}

/** Whether a path is the root or inside it. */
function insideRoot(rootDir: string, target: string): boolean {
    const between = path.relative(path.resolve(rootDir), path.resolve(target));

    return between === "" || (!between.startsWith("..") && !path.isAbsolute(between));
}

/**
 * `--push`: sends the branch (unless `branch` is `undefined`), and every release tag in `tags` that
 * this checkout holds and the remote lacks, so the pushed index never names a tag subscribers
 * cannot fetch. That includes tags an earlier run cut without `--push`. Tags go first: a subscriber
 * that reads the pushed index then finds every tag it names.
 *
 * `lead` opens the error when there is no remote: "The release was made, but".
 */
async function pushRelease(tools: AuthoringTools, git: RepoGit, branch: string | undefined, tags: readonly string[], lead: string): Promise<void> {
    const reporter = tools.reporter;

    if ((await git.remoteUrl(UPSTREAM_REMOTE)) === undefined) {
        throw new ConfigError(
            `${lead} this repository has no '${UPSTREAM_REMOTE}' remote to push to.\n` +
                `  Add one with 'git remote add ${UPSTREAM_REMOTE} <url>', then push the commit and its tags yourself.`,
        );
    }

    const local = await git.localTags();
    const remote = await git.remoteTags(UPSTREAM_REMOTE);
    const missing = tags.filter((tag) => local.has(tag) && !remote.has(tag));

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
    store: PublishedStore,
    settled: Map<string, SettledDependency>,
    problems: ReleaseProblem[],
    base: { repository: string; indexPath: string; publishedIn: PublishedStore["form"]; dryRun: boolean },
    now: Date | undefined,
): Promise<RepoReleaseResult> {
    const reporter = tools.reporter;

    reporter.operationStart(store.form === "tags" ? "Checking the versions to publish" : "Checking the published data");

    const existing = readExistingPublished(tools, store, validation);
    const result = await buildIndex(tools, git, {
        validation,
        ...(existing === undefined ? {} : { existing }),
        sousVersion: tools.sousVersion,
        settled,
        currentOnly: store.form === "tags",
        label: store.label,
        ...(now === undefined ? {} : { now }),
    });

    reportProblems(tools, result.problems);
    stopOnErrors(result.problems);
    problems.push(...result.problems);

    // What the release after the merge would write first. In a repository that publishes through
    // its tags, '--ci' writes nothing, so each of those is an error here, on the pull request.
    const pending: PlannedRelease[] = result.pending.map((entry) => {
        const recipe = validation.recipes.find((candidate) => candidate.key === entry.key);

        return {
            key: entry.key,
            path: entry.path,
            manifestPath: recipe?.manifestPath ?? path.join(validation.rootDir, entry.path),
            from: entry.version,
            to: entry.version,
            tag: entry.tag,
            reason: "changed",
            ...(recipe?.versionMissing === true ? { writesVersion: true } : {}),
        };
    });
    const namespaceFiles = namespaceFilesToWrite(validation, pending);
    const refused = [...namespaceFiles.problems, ...(store.form === "tags" ? tagsOnlyCiProblems(validation, pending, namespaceFiles) : [])];

    reportProblems(tools, refused);
    stopOnErrors(refused);

    const differs = result.stale && !(existing === undefined && Object.keys(result.index.recipes).length === 0 && result.index.retired === undefined);
    const drift = store.form !== "tags" && differs ? describeIndexDrift(existing, result.index, store.label) : [];

    if (drift.length > 0) {
        tools.results.push(listOutput(drift, { title: `Merging rewrites ${store.label}, because:` }));
    } else if (store.form !== "tags") {
        reporter.detail(`${store.label} is current, and so are the dependencies it records for every version it publishes.`);
    }

    if (namespaceFiles.files.length > 0) {
        tools.results.push(
            listOutput(
                namespaceFiles.files.map((file) => `${relative(validation.rootDir, file.file)}, naming the namespace '${file.namespace}' (${file.keys.join(", ")})`),
                { title: "Merging writes these namespace files first, so the published keys never change:" },
            ),
        );
    }

    if (result.pending.length > 0) {
        tools.results.push(
            listOutput(
                result.pending.map((entry) => `${entry.key}: ${entry.version} (the tag would be ${entry.tag})`),
                { title: "These versions have no tag yet; they publish when this merges:" },
            ),
        );
    }

    // What each recipe's copies bring in, so an author sees the files a merge publishes.
    const copies = describeRecipeCopies(tools, validation);

    tools.results.push(...copiesReportOutputs(copies));

    // A pull request can be opened without `repo submit`, so this is the one gate every change passes.
    reporter.operationStart("Checking the recipes that take no proposals");

    const submissions = await checkSubmissions(git, validation, tools);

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
        ...(store.form === "tags" ? {} : { index: result.index }),
        indexChanged: drift.length > 0,
        tagged: [],
        pushed: false,
        drift,
        ...(copies.length === 0 ? {} : { copies }),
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

/** The published data as it stands, or a fresh start with a warning when it cannot be read. */
function readExistingPublished(tools: AuthoringTools, store: PublishedStore, validation: RepoValidation): IndexFile | undefined {
    try {
        return readPublished(tools, store, validation);
    } catch (error) {
        tools.reporter.problem(`The published data in ${store.label} could not be read, so it will be regenerated from the recipe manifests and the release tags.`, {
            cause: describeError(error),
            subject: store.label,
        });

        return undefined;
    }
}

/**
 * What reading left out because this Sous does not know it, since the last call (`formats.ignored`),
 * as release problems at `level`: each item in the repository manifest, a namespace manifest, or
 * the manifest of a recipe the repository publishes. Every other item taken (the lockfile, a
 * subscribed recipe, an older tag) is reported as any command reports it, since the release took it.
 *
 * ```ts
 * ignoredProblems(tools, validation, "warning");
 * // -> [{ level: "warning", recipe: "tooling/lint", where: "tooling/lint",
 * //       message: 'the key "exlude" in contents[0] is not known to this version of Sous (1.8.3). It is a typo, ...' }]
 * ```
 */
function ignoredProblems(tools: AuthoringTools, validation: RepoValidation, level: ReleaseProblem["level"]): ReleaseProblem[] {
    const recipes = new Map(validation.recipes.map((recipe) => [path.resolve(recipe.manifestPath), recipe.key]));
    const files = new Set([path.resolve(validation.manifestPath), ...validation.namespaceFiles.map((file) => path.resolve(file.file))]);
    const problems: ReleaseProblem[] = [];
    const others = [];

    for (const item of tools.ignored.takeNew()) {
        const file = path.isAbsolute(item.file) ? path.resolve(item.file) : undefined;
        const recipe = file === undefined ? undefined : recipes.get(file);
        const message = describeIgnoredInFile(item, tools.sousVersion);

        if (recipe !== undefined) {
            problems.push({ level, recipe, where: recipe, file: relative(validation.rootDir, file!), message });
        } else if (file !== undefined && files.has(file)) {
            problems.push({ level, where: relative(validation.rootDir, file), file: relative(validation.rootDir, file), message });
        } else {
            others.push(item);
        }
    }

    reportIgnored(others, tools.reporter, { sousVersion: tools.sousVersion, root: tools.projectRoot() ?? validation.rootDir });

    return problems;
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
/** What `reportPlan` says the run would do besides the plan itself. */
interface PlanContext {
    readonly willTag: boolean;
    readonly branch: string | undefined;
    readonly push: boolean;
    readonly store: PublishedStore;
    readonly namespaceFiles: readonly NamespaceFileToWrite[];
    readonly rootDir: string;
    readonly ci: boolean;
    /** True when this run already wrote the repository manifest (created it, or listed a dependency). */
    readonly written: boolean;
}

function reportPlan(tools: AuthoringTools, plan: ReleasePlan, context: PlanContext): void {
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

    const firstVersions = plan.releases.filter((release) => release.writesVersion === true).map((release) => release.key);
    const writesFiles = raise.length > 0 || firstVersions.length > 0 || context.namespaceFiles.length > 0 || context.written;
    const store = context.store;

    tools.results.push(
        listOutput(
            [
                ...raise,
                ...(firstVersions.length === 0 ? [] : [`Write the first version into the manifests that name none: ${firstVersions.join(", ")}.`]),
                ...context.namespaceFiles.map(
                    (file) =>
                        `Write ${relative(context.rootDir, file.file)}, naming the namespace '${file.namespace}', so the published key of ` +
                        `${file.keys.join(", ")} never changes.`,
                ),
                store.form === "tags"
                    ? "Write no index: this repository publishes through its release tags alone."
                    : `Write the published data into ${store.label}, with each version's dependencies resolved.`,
                store.form === "tags"
                    ? writesFiles
                        ? "Commit the changed recipe files."
                        : "Commit nothing."
                    : "Commit the changed files and the published data together.",
                context.willTag
                    ? "Cut one annotated tag per version, dependency-first, each carrying its content hash."
                    : `Cut no tags: this is the branch '${context.branch}', not the default one.`,
                context.push
                    ? store.form === "tags" && context.ci
                        ? `Push the tags to ${UPSTREAM_REMOTE}, with any release tags still missing there, and leave the branch alone.`
                        : `Push the commit${context.willTag ? " and the tags" : ""} to ${UPSTREAM_REMOTE}, with any release tags still missing there.`
                    : "Push nothing; pass '--push' to push what it makes.",
            ],
            { title: "This run would" },
        ),
    );
}

function describeRelease(release: PlannedRelease): string {
    if (release.writesVersion === true) {
        return `${release.key}: ${release.to}  (the first version; its manifest names none, so ${release.to} is written into it; the tag would be ${release.tag})`;
    }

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
 * The files a release publishes or writes, relative to the repository root: every recipe folder it
 * publishes, the repository manifest, the index file when the published data is one, and `extra`
 * (absolute: the namespace files it is about to write).
 */
function publishedPaths(validation: RepoValidation, store: PublishedStore, extra: readonly string[]): string[] {
    const relativePath = (absolute: string) => toPosix(path.relative(validation.rootDir, absolute));

    return [
        ...validation.recipes.map((recipe) => relativePath(recipe.dir)),
        relativePath(validation.manifestPath),
        ...(store.form === "file" && store.path !== undefined ? [relativePath(store.path)] : []),
        ...extra.map(relativePath),
    ];
}

/**
 * A tag names one commit, and the published data records each folder as it stands, so an
 * uncommitted edit to anything published would be published by hash and absent from the tag.
 * Changes anywhere else (a project file a sous migration rewrote in a continuous integration
 * checkout, for example) are left alone: sous commits its own changes, nothing else. A path this
 * run wrote itself (`written`, relative) does not count.
 *
 * A recipe folder is hashed as it is on disk, so any change inside one counts, an untracked file
 * included. The files a recipe's copies bring in are only the ones git tracks, so there a change
 * to a tracked file counts (staged, unstaged, or a new file already added), and an untracked file
 * does not: it is neither hashed nor tagged.
 */
async function assertPublishedFilesCommitted(tools: AuthoringTools, git: RepoGit, validation: RepoValidation, paths: readonly string[], written: ReadonlySet<string>): Promise<void> {
    const inFolders = (await git.uncommittedChangesWithin(paths)).filter((entry) => !written.has(entry.path));
    const copied = (await uncommittedCopiedFiles(tools, git, validation)).filter((entry) => !written.has(entry.path) && !inFolders.some((seen) => seen.path === entry.path));

    if (inFolders.length === 0 && copied.length === 0) {
        return;
    }

    throw new ConfigError(
        "Cannot release while files it publishes have uncommitted changes.\n\n" +
            `${[...inFolders.map((entry) => `  ${entry.path}`), ...copied.map((entry) => `  ${entry.path} (copied into ${entry.recipes.join(", ")})`)].join("\n")}\n\n` +
            "  A tag names one commit, and the published data this writes records what each recipe folder holds right now, " +
            "so every recipe folder, every file a recipe's copies bring in from elsewhere in the repository, the repository " +
            "manifest and the index file have to be committed first. Changes to other files do not stop a release, and the " +
            "release commit leaves them out.\n" +
            "  Commit these, then run the command again; sous commits the changes it makes itself.",
    );
}

/**
 * The uncommitted changes to files git tracks that a recipe's copies take, each with the recipes
 * that own it (`recipes.copies` `owners`). Nothing is asked of git when no recipe has copies.
 */
async function uncommittedCopiedFiles(tools: AuthoringTools, git: RepoGit, validation: RepoValidation): Promise<{ path: string; recipes: string[] }[]> {
    const candidates = validation.recipes.filter(hasCopies).map((recipe) => ({ recipe: recipe.key, recipePath: toPosix(recipe.path), copies: copiesOf(recipe) }));

    if (candidates.length === 0) {
        return [];
    }

    const found: { path: string; recipes: string[] }[] = [];

    for (const entry of await git.uncommittedChangesWithin([""])) {
        // An untracked file is not copied, so it is neither hashed nor missing from the tag.
        if (entry.status === "??") {
            continue;
        }

        const recipes = [...new Set([entry.path, ...(entry.from === undefined ? [] : [entry.from])].flatMap((one) => tools.copies.owners(one, candidates)))].sort();

        if (recipes.length > 0) {
            found.push({ path: entry.path, recipes });
        }
    }

    return found;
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
