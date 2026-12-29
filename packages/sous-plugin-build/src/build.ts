import fs from "node:fs";
import "@sous-io/sous-plugin-memories/types";
import path from "node:path";
import { commandVariables, ConfigError, type Context, IntentOutput, IntentOutputs, ItemList, LogLevel, NotFoundError, ReportEntryStyle, SousError, VariableSet } from "@sous-io/sous-plugin-api";
import type { CompileResult, CompilerPruneResult, WrittenFile } from "@sous-io/sous-plugin-compiler/types";
import type { RetiredRecipe, SkippedRecipe, SubscriptionUpdateResult } from "@sous-io/sous-plugin-recipes/types";
import { checkRequiredPlugins } from "@sous-io/sous-plugin-recipes";
import type { EditorApplyResult } from "@sous-io/sous-plugin-editor/types";
import { checksFailedError, runHandlerPurpose } from "@sous-io/sous-plugin-handlers";
import type { HandlerRunResult } from "@sous-io/sous-plugin-handlers/types";
import { projectLabel } from "./pid.js";
import { NO_CHANGE, NOTHING_RESTORED } from "./prepare.js";
import { filesSummaryLine, prunedForSkippedLine, reportLinkedRepos, reportPrepared, reportRetired, reportUnincludedMemories, skippedLine } from "./report.js";
import type {
    BuildInput,
    BuildPrepareResult,
    BuildResult,
    BuildWatchInput,
    ClearInput,
    ClearResult,
    CompileCommandInput,
    CompileCommandResult,
    PruneInput,
} from "./types.js";

/**
 * `build`: the one build path, used by `build`, `prune`, `launch`, `init` and every intent
 * that changes recipes. In order: announce linked repositories, prepare (`build.prepare`), report
 * what preparing did, run the `check` handlers (a failed one stops the build here, before anything
 * in the project is written), run the `beforeBuild` handlers, write the runtime context file,
 * compile (`compiler.compile`), prune (`compiler.prune`), apply the declared edits
 * (`editor.apply`), run the `afterBuild` handlers, and say which locked recipes were skipped and
 * what of theirs was pruned. With `watch`, it then starts `build.watch`.
 *
 * The handlers and the editor run only when their plugins are loaded, and not when the build
 * compiles nothing (`prune`). A dry run runs the `check` handlers, which only report, and no
 * `beforeBuild` or `afterBuild` handler, which act; the editor works out its changes and writes
 * nothing.
 *
 * A partial rebuild (`changedFiles`, from watch mode) prepares nothing: the config did not change,
 * so neither did the recipes it needs.
 *
 * With `latest`, preparing reads every trusted index upstream first, whatever its age. With
 * `update`, the `update` intent runs first (the same update `sous update` runs, answering its
 * questions from the flags given here), then this build; the update reads every index upstream, so
 * `latest` is implied (ADR 0053).
 */
export async function build(input: BuildInput, ctx: Context): Promise<IntentOutputs<BuildResult>> {
    checkUpdateFlags(input);
    reportCommandVariables(input, ctx, "build");

    if (input.update !== true) {
        return buildOutputs(await runBuild(input, ctx));
    }

    // `--update`: the update intent runs first, with no build of its own, then this build. Its
    // outputs (the lockfile changes, the questions answered, the recommendations) come first.
    const updated = await runUpdate(input, ctx);
    const result = await runBuild(input, ctx, { afterUpdate: true });
    const data: BuildResult = { ...result, update: updated.toPlain() };

    return new IntentOutputs<BuildResult>([...updated.toArray(), new IntentOutput<BuildResult>({ data })], result.ok && (updated.exitCode ?? 0) === 0 ? {} : { exitCode: 1 });
}

/** The flags that only mean something with `--update`, by input name and by flag. */
const UPDATE_ONLY_FLAGS: ReadonlyArray<readonly [keyof BuildInput, string]> = [
    ["yes", "--yes"],
    ["answer", "--answer"],
    ["answersFile", "--answers-file"],
    ["acceptRecommendations", "--accept-recommendations"],
    ["declineRecommendations", "--decline-recommendations"],
    ["acceptFirst", "--accept-first"],
];

/**
 * Refuses an update's flag given without `--update`, and `--update` with a flag it cannot honor:
 * each answers a question only the update asks.
 *
 * ```ts
 * checkUpdateFlags({ yes: true }); // throws: "'--yes' answers the update's questions, so it needs '--update'."
 * ```
 */
export function checkUpdateFlags(input: BuildInput): void {
    if (input.update === true) {
        if (input.changedFiles !== undefined) {
            throw new SousError("'--update' cannot be combined with a partial rebuild of changed files.");
        }

        return;
    }

    const given = UPDATE_ONLY_FLAGS.filter(([key]) => input[key] !== undefined && input[key] !== false).map(([, flag]) => `'${flag}'`);

    if (given.length > 0) {
        throw new SousError(`${given.join(", ")} ${given.length === 1 ? "answers" : "answer"} the questions an update asks, so ${given.length === 1 ? "it needs" : "they need"} '--update'.`);
    }
}

/**
 * Runs the `update` intent for `--update`, passing on its flags and `--dry-run`, and telling it the
 * build follows, so it runs none of its own. Once it has written, the config is rebuilt, so this
 * build compiles the versions it now pins.
 */
async function runUpdate(input: BuildInput, ctx: Context): Promise<IntentOutputs<SubscriptionUpdateResult>> {
    const passed: Record<string, unknown> = { buildFollows: true };

    for (const key of ["yes", "answer", "answersFile", "acceptRecommendations", "declineRecommendations", "acceptFirst", "dryRun"] as const) {
        if (input[key] !== undefined) {
            passed[key] = input[key];
        }
    }

    const updated = (await ctx.run("update", passed)) as IntentOutputs<SubscriptionUpdateResult>;
    const result = updated.toPlain();
    const wrote = result.applied || result.trusted.length > 0 || (result.recommendations?.accepted.length ?? 0) > 0;

    if (wrote && input.dryRun !== true && ctx.chain !== undefined && !ctx.chain.parallel) {
        await ctx.refreshConfig();
    }

    return updated;
}

/** What `build` and `compile` return: the result as data. A build with errors ends with exit code 1. */
function buildOutputs<T extends { readonly ok: boolean }>(result: T): IntentOutputs<T> {
    return new IntentOutputs<T>([new IntentOutput<T>({ data: result })], result.ok ? {} : { exitCode: 1 }) as IntentOutputs<T>;
}

/**
 * Reports the "Command Variables" block (with the flags that change the run) before anything else,
 * when the build is the command itself: a build's output is all progress, so the block opens it
 * rather than following `Done.`. A build another command runs reports none; that command has its own.
 */
function reportCommandVariables(input: BuildInput | CompileCommandInput, ctx: Context, command: "build" | "compile"): void {
    if (ctx.chain?.intent !== command || (input as BuildInput).changedFiles !== undefined) {
        return;
    }

    const flags: Record<string, unknown> = {};
    const given = input as Record<string, unknown>;

    for (const [label, key] of [
        ["Rebuild", "rebuild"],
        ["Dry Run", "dryRun"],
        ["Latest", "latest"],
        ["Update", "update"],
        ["No Compile", "noCompile"],
        ["No Prune", "noPrune"],
        ["Keep Going", "keepGoing"],
        ["Ignore Failed Assertions", "ignoreFailedAssertions"],
        ["Ignore Failed Checks", "ignoreFailedChecks"],
    ] as const) {
        if (given[key] === true) {
            flags[label] = true;
        }
    }

    const block = commandVariables(ctx, flags).result;

    if (block instanceof VariableSet) {
        ctx.reporter.commandVariables(block.entries);
    }
}

/** Runs a build and gives its result. */
async function runBuild(input: BuildInput, ctx: Context, options: { afterUpdate?: boolean } = {}): Promise<BuildResult> {
    const dryRun = input.dryRun === true;
    const report = input.reportRemoved === false ? { report: false } : {};
    const partial = (input.changedFiles?.length ?? 0) > 0 && input.rebuild !== true;
    // The update has just read every index upstream (`--update` implies `--latest`), so reading
    // them again here would only repeat it.
    const latest = input.latest === true && options.afterUpdate !== true;

    if (input.watch) {
        ensureNoWatcher(ctx);
    }

    // Before anything is written: a plugin the active recipes or the project require is missing.
    checkRequiredPlugins(ctx);

    const heading = options.afterUpdate === true ? "Building the project" : nestedBuildHeading(ctx);

    if (heading !== undefined && !partial) {
        ctx.reporter.operationStart(heading);
    }

    let prepared: BuildPrepareResult;

    if (partial) {
        prepared = nothingPrepared();
    } else {
        reportLinkedRepos(ctx.services.get("recipes.links").all(), ctx.reporter, LogLevel.Warning);

        prepared = (await ctx.run("build.prepare", { dryRun, ...(latest ? { latest: true } : {}) })).toPlain();
        reportPrepared(prepared, ctx.reporter, dryRun);

        // A retired recipe the project subscribes to by name: in a terminal, its replacements are
        // offered; anywhere else the warning names the commands that swap it.
        const asking = !dryRun && input.watch !== true && ctx.prompter.interactive;

        reportRetired(prepared.retired, ctx.reporter, asking);

        const swapped = asking && (await offerReplacements(ctx, prepared.retired ?? []));

        // The lockfile now pins other recipes: rebuild the config, so this build compiles them.
        if ((swapped || !prepared.locked.unchanged) && !dryRun) {
            if (ctx.chain && !ctx.chain.parallel) {
                await ctx.refreshConfig();
                // The recipes now pinned may require plugins the ones before did not.
                checkRequiredPlugins(ctx);
                // What is skipped was worked out before the new pins were fetched: work it out again.
                prepared = { ...prepared, skipped: ctx.services.get("recipes.active").skipped() };
            } else {
                ctx.reporter.notice("The lockfile changed while preparing; the recipes it now pins are compiled from the next build on.");
            }
        }
    }

    // What each skipped recipe had written, read before anything is removed.
    const skipped = partial ? [] : prepared.skipped;
    const skippedFiles = filesOfSkipped(ctx, skipped);
    const ignoreFailedChecks = input.ignoreFailedChecks === true || input.keepGoing === true;
    const ignoreFailedAssertions = input.ignoreFailedAssertions === true || input.keepGoing === true;
    const compiling = input.noCompile !== true;

    let checks: HandlerRunResult | undefined;
    let beforeBuild: HandlerRunResult | undefined;

    if (compiling) {
        // The checks come after preparing, since a recipe's handlers are in its fetched files, and
        // before anything in the project is written.
        checks = await runHandlers(ctx, "check", ignoreFailedChecks ? { ignoreFailedChecks: true } : {});

        if (checks?.failed) {
            throw checksFailedError(checks);
        }

        beforeBuild = dryRun ? undefined : await runHandlers(ctx, "beforeBuild");
    }

    let ok = true;
    let compiled: BuildResult["compiled"];
    let runtimeContext: WrittenFile | undefined;
    let cleared: CompilerPruneResult | undefined;

    if (compiling) {
        // --rebuild starts from a clean slate: everything written before is removed first.
        if (input.rebuild && !dryRun) {
            cleared = (await ctx.run("compiler.prune", { all: true, ...report })).toPlain();
        }

        runtimeContext = await writeRuntimeContext(ctx, dryRun);
        compiled = (
            await ctx.run("compiler.compile", {
                ...(input.strict ? { strict: true } : {}),
                ...(input.rebuild ? { rebuild: true } : {}),
                ...(dryRun ? { dryRun: true } : {}),
                ...(partial ? { changedFiles: input.changedFiles } : {}),
                // "Done." is printed below, after the outputs this build removes.
                reportEnd: false,
            })
        ).toPlain();
        ok = compiled.ok;

        if (!partial) {
            warnUnincludedMemories(ctx, compiled);
        }
    }

    let pruned: CompilerPruneResult | undefined;

    if (!input.noPrune && ok) {
        pruned = (await ctx.run("compiler.prune", { dryRun, ...report })).toPlain();
    }

    // The editor runs after the compiler, because a recipe may edit a file the compiler writes. A
    // failed assertion at level error leaves that file unwritten and fails the build; the other
    // files are written.
    let edits: EditorApplyResult | undefined;
    let afterBuild: HandlerRunResult | undefined;

    if (compiling && ok) {
        if (hasIntent(ctx, "editor.apply")) {
            edits = (await ctx.run("editor.apply", { dryRun, ignoreFailedAssertions })).toPlain();
            ok = edits.ok;
        }

        afterBuild = dryRun ? undefined : await runHandlers(ctx, "afterBuild");
    }

    reportSkipped(ctx, skipped, skippedFiles, [...(cleared?.removed ?? []), ...(pruned?.removed ?? [])], dryRun);

    // A switched-off recipe that switched-on recipes depend on is built anyway: say so, once each.
    if (!partial) {
        for (const recipe of ctx.services.get("recipes.active").switchedOffButBuilt?.() ?? []) {
            ctx.reporter.notice(recipe.message);
        }

        // A subscribed recipe the project's own recipe of the same key replaces; `core` is replaced quietly.
        for (const recipe of ctx.services.get("recipes.active").replacedByProject?.() ?? []) {
            if (!recipe.quiet) {
                ctx.reporter.notice(recipe.message);
            }
        }
    }

    if (compiled) {
        const errors = compiled.problems.filter((problem) => problem.level === "error").length;
        const failedAssertions = edits === undefined || edits.ok ? 0 : failedAssertionCount(edits);

        ctx.reporter.operationSummary(
            filesSummaryLine({
                outputs: compiled.outputs,
                notWritten: compiled.notWritten ?? [],
                removed: [...(cleared?.removed ?? []), ...(pruned?.removed ?? [])],
                dryRun,
            }),
        );

        if (errors > 0) {
            ctx.reporter.operationEnd(`Done with ${errors} error(s).`, false);
        } else if (failedAssertions > 0) {
            ctx.reporter.operationEnd(
                `Done, but ${failedAssertions === 1 ? "an assertion" : `${failedAssertions} assertions`} failed, and the file${failedAssertions === 1 ? " it checks was" : "s they check were"} not written.`,
                false,
            );
        } else {
            ctx.reporter.operationEnd("Done.", true);
        }
    }

    const watching = input.watch === true;

    if (watching) {
        startWatch(ctx, {
            ...(input.strict ? { strict: true } : {}),
            ...(input.rebuild ? { rebuild: true } : {}),
            ...(input.noPrune ? { noPrune: true } : {}),
            ...(dryRun ? { dryRun: true } : {}),
            ...(ignoreFailedChecks ? { ignoreFailedChecks: true } : {}),
            ...(ignoreFailedAssertions ? { ignoreFailedAssertions: true } : {}),
        });
    }

    return {
        ok,
        prepared,
        ...(compiled ? { compiled } : {}),
        ...(pruned ? { pruned } : {}),
        ...(runtimeContext ? { runtimeContext } : {}),
        ...(checks ? { checks } : {}),
        ...(beforeBuild ? { beforeBuild } : {}),
        ...(edits ? { edits } : {}),
        ...(afterBuild ? { afterBuild } : {}),
        dryRun,
        watching,
    };
}

/** Whether an intent is loaded and active: the handlers and the editor are plugins a build can be without. */
function hasIntent(ctx: Context, intent: string): boolean {
    return ctx.engine.intents.get(intent) !== undefined;
}

/** How many assertions at level error failed in an editor run that did not ignore them. */
function failedAssertionCount(edits: EditorApplyResult): number {
    return edits.assertions.filter((outcome) => !outcome.passed && outcome.silenced !== true && outcome.level === "error").length;
}

/** Runs one purpose's handlers when the handlers plugin is loaded. */
async function runHandlers(
    ctx: Context,
    purpose: "check" | "beforeBuild" | "afterBuild",
    input: { ignoreFailedChecks?: boolean } = {},
): Promise<HandlerRunResult | undefined> {
    if (!hasIntent(ctx, `handlers.${purpose}`)) {
        return undefined;
    }

    return runHandlerPurpose(ctx, purpose, input);
}

/** The commands whose own output already says a build is happening, or that are a build. */
const OWN_BUILD_COMMANDS = new Set(["build", "compile", "prune", "build.watch", "upgrade"]);

/**
 * The heading a build started by another command prints first, worded as before the refactor:
 * `sous launch` said "Building", and the commands that change recipes (`subscription add`,
 * `repo remove`, `init`) said "Building the project". A build that is the command itself, or whose
 * command announces it already (`upgrade`), prints none.
 */
export function nestedBuildHeading(ctx: Pick<Context, "chain">): string | undefined {
    const command = ctx.chain?.intent;

    if (command === undefined || OWN_BUILD_COMMANDS.has(command)) {
        return undefined;
    }

    return command === "launch" ? "Building" : "Building the project";
}

/**
 * `compile`: compiles every target in the config without preparing recipes or pruning. Recipe
 * targets are compiled too, since they are part of the config; what this leaves out is seeding,
 * locking, restoring and checking upstream.
 */
export async function compile(input: CompileCommandInput, ctx: Context): Promise<IntentOutputs<CompileCommandResult>> {
    reportCommandVariables(input, ctx, "compile");

    return buildOutputs(await runCompile(input, ctx));
}

/** Compiles every target and gives the result. */
async function runCompile(input: CompileCommandInput, ctx: Context): Promise<CompileCommandResult> {
    const dryRun = input.dryRun === true;
    const targets = ctx.config.get("compilation")?.targets ?? [];

    if (targets.length === 0) {
        throw new ConfigError(`No compilation config found in ${ctx.project?.configPath ?? "the config"}.`);
    }

    if (input.watch) {
        ensureNoWatcher(ctx);
    }

    reportLinkedRepos(ctx.services.get("recipes.links").all(), ctx.reporter, LogLevel.Notice);

    const runtimeContext = await writeRuntimeContext(ctx, dryRun);
    const partial = (input.changedFiles?.length ?? 0) > 0 && input.rebuild !== true;
    const compiled = (
        await ctx.run("compiler.compile", {
            ...(input.strict ? { strict: true } : {}),
            ...(input.rebuild ? { rebuild: true } : {}),
            ...(dryRun ? { dryRun: true } : {}),
            ...(partial ? { changedFiles: input.changedFiles } : {}),
            // "Done." is printed below, after the summary of the files.
            reportEnd: false,
        })
    ).toPlain();

    if (!partial) {
        warnUnincludedMemories(ctx, compiled);
    }

    const errors = compiled.problems.filter((problem) => problem.level === "error").length;

    ctx.reporter.operationSummary(filesSummaryLine({ outputs: compiled.outputs, notWritten: compiled.notWritten ?? [], dryRun }));
    ctx.reporter.operationEnd(errors > 0 ? `Done with ${errors} error(s).` : "Done.", errors === 0);

    const watching = input.watch === true;

    if (watching) {
        startWatch(ctx, {
            compileOnly: true,
            ...(input.strict ? { strict: true } : {}),
            ...(input.rebuild ? { rebuild: true } : {}),
            ...(dryRun ? { dryRun: true } : {}),
        });
    }

    return { ok: compiled.ok, compiled, ...(runtimeContext ? { runtimeContext } : {}), dryRun, watching };
}

/**
 * After a full compile that went cleanly, warns about memories no output read. Only a full compile
 * knows every route an include can take, so a partial one (watch mode) and a failed one say nothing.
 */
function warnUnincludedMemories(ctx: Context, compiled: CompileResult): void {
    if (!compiled.ok || compiled.included === undefined || !ctx.services.has("memories.selection")) {
        return;
    }

    const included = new Set(compiled.included);
    const missing = ctx.services
        .get("memories.selection")
        .selected()
        // The compiler records a copied memory by its real file.
        .filter((memory) => !included.has(realPath(memory.source ?? memory.path)));

    reportUnincludedMemories(missing, ctx.reporter);
}

/** The path with symbolic links resolved, or the path itself when it cannot be read. */
function realPath(file: string): string {
    try {
        return fs.realpathSync(file);
    } catch {
        return file;
    }
}

/**
 * `prune`: the build path with the compile step switched off. What counts as current depends on
 * the recipes the lockfile pins, so they are prepared first, or a recipe missing from the store
 * would have its outputs pruned as if it were gone.
 */
export async function prune(input: PruneInput, ctx: Context): Promise<IntentOutputs<CompilerPruneResult>> {
    const dryRun = input.dryRun === true;
    const result = (await ctx.run("build", { noCompile: true, reportRemoved: false, ...(dryRun ? { dryRun: true } : {}) })).toPlain();

    return removalOutputs(result.pruned ?? { removed: [], dirsRemoved: [], dryRun });
}

/**
 * What `prune` and `clear` return: the files (and directories) removed, or that would be, as lists,
 * then one sentence saying how much; the result is the data.
 */
function removalOutputs<T extends CompilerPruneResult>(result: T): IntentOutputs<T> {
    const files = `${result.removed.length} ${result.removed.length === 1 ? "file" : "files"}`;
    const directories = `${result.dirsRemoved.length} ${result.dirsRemoved.length === 1 ? "directory" : "directories"}`;
    const what = result.dirsRemoved.length === 0 ? files : `${files} and ${directories}`;
    const nothing = result.removed.length === 0 && result.dirsRemoved.length === 0;
    const summary = nothing ? "Nothing to remove." : `${result.dryRun ? "Would remove" : "Removed"} ${what}.`;
    const outputs: IntentOutput[] = [];

    if (result.removed.length > 0) {
        outputs.push(new IntentOutput({ result: new ItemList(result.removed, { title: result.dryRun ? "Files that would be removed" : "Files removed" }) }));
    }

    if (result.dirsRemoved.length > 0) {
        outputs.push(new IntentOutput({ result: new ItemList(result.dirsRemoved, { title: result.dryRun ? "Directories that would be removed" : "Directories removed" }) }));
    }

    outputs.push(new IntentOutput({ summary }));

    return new IntentOutputs(outputs).withData(result);
}

/**
 * `clear`: removes every file sous wrote for the project, after asking (`--force` answers ahead of
 * time). The compiler removes them (`compiler.prune` with `all`), so linked checkouts and the
 * shared store stay protected.
 */
export async function clear(input: ClearInput, ctx: Context): Promise<IntentOutputs<ClearResult>> {
    const dryRun = input.dryRun === true;
    const state = ctx.services.get("compiler.state");
    const stateFile = state.path();

    if (!fs.existsSync(stateFile)) {
        throw new NotFoundError("state file", stateFile, `No state file found at ${stateFile}. Run 'sous build' first, then 'sous clear' to recover.`);
    }

    const { files, dirs } = state.read();

    if (!input.force && !dryRun) {
        const confirmed = await ctx.prompter.confirm({
            message: `Delete ${files.length} file(s) and ${dirs.length} director(ies) for '${projectLabel(ctx.project, stateFile)}'?`,
            default: false,
            answeredBy: "--force",
        });

        if (!confirmed) {
            const aborted: ClearResult = { removed: [], dirsRemoved: [], dryRun, confirmed: false };

            return new IntentOutputs<ClearResult>(new IntentOutput<ClearResult>({ summary: "Aborted.", data: aborted, style: ReportEntryStyle.Note }));
        }
    }

    const result = (await ctx.run("compiler.prune", { all: true, report: false, ...(dryRun ? { dryRun: true } : {}) })).toPlain();

    return removalOutputs<ClearResult>({ ...result, confirmed: true });
}

/**
 * Offers the replacements of each retired recipe the project subscribes to by name, one question
 * each; nothing changes on a no. A yes subscribes to it (`subscription.add`, which asks before
 * adding a repository the project has not added, as `sous repo add` does). Once one is added, the
 * old subscription may be removed, unless a replacement under the same name took its place.
 * Returns whether any subscription changed.
 */
async function offerReplacements(ctx: Context, retired: readonly RetiredRecipe[]): Promise<boolean> {
    let changed = false;

    for (const recipe of retired) {
        const subscription = recipe.subscription;

        if (subscription === undefined || recipe.replacements.length === 0) {
            continue;
        }

        let added = 0;
        let sameName = false;

        for (const replacement of recipe.replacements) {
            const take = await ctx.prompter.confirm({ message: `Subscribe to '${replacement.ref}' in place of '${recipe.key}'?`, default: false });

            if (!take) {
                continue;
            }

            try {
                // Already answered; only a repository the project has not added is asked about again.
                await ctx.run("subscription.add", { ref: replacement.ref, noBuild: true, ...(replacement.repo === undefined ? {} : { yes: true }) });
                ctx.reporter.notice(`Subscribed to '${replacement.ref}' in place of '${recipe.key}'.`);
                added += 1;
                sameName ||= replacement.key === recipe.key;
                changed = true;
            } catch (error) {
                ctx.reporter.problem(`Sous did not subscribe to '${replacement.ref}'.`, { subject: replacement.ref, cause: error instanceof Error ? error.message : String(error) });
            }
        }

        if (added === 0 || sameName) {
            continue;
        }

        if (await ctx.prompter.confirm({ message: `Remove the subscription to '${subscription}'?`, default: true })) {
            await ctx.run("subscription.remove", { ref: subscription, noBuild: true });
            ctx.reporter.notice(`Removed the subscription to '${subscription}'.`);
        }
    }

    return changed;
}

/** The result of preparing nothing, for a partial rebuild. */
function nothingPrepared(): BuildPrepareResult {
    return { seeded: [], locked: NO_CHANGE, restored: NOTHING_RESTORED, newer: [], checkedUpstream: false, skipped: [], unanswered: [], unanswerable: [] };
}

/**
 * Writes the runtime context file when any compilation target asks for it, before anything
 * compiles. Says so when a target asks but no `runtimeContext` is set, or git cannot tell the branch.
 */
export async function writeRuntimeContext(ctx: Context, dryRun: boolean): Promise<WrittenFile | undefined> {
    const targets = ctx.config.get("compilation")?.targets ?? [];

    if (!targets.some((target) => target.generateRuntimeContext === true)) {
        return undefined;
    }

    const service = ctx.services.get("build.runtime-context");

    if (!service.settings()) {
        ctx.reporter.warn("A compilation target asks for the runtime context (generateRuntimeContext), but the config sets no runtimeContext, so none was written.");

        return undefined;
    }

    const generated = await service.generate();

    if (generated && generated.branch === undefined) {
        ctx.reporter.warn(`Sous could not read the current git branch, so the runtime context says "unknown".${generated.branchProblem === undefined ? "" : ` Git said: ${generated.branchProblem}`}`);
    }

    const written = await service.write({ dryRun, ...(ctx.chain === undefined ? {} : { run: ctx.chain.id }) });

    if (written?.backup !== undefined) {
        ctx.reporter.operation(dryRun ? "would-back-up" : "backed-up", written.file, {
            note: `${dryRun ? "would back up" : "backed up"} to ${written.backup}`,
        });
    }

    await ctx.services.get("compiler.writer").commit({ dryRun });

    return written;
}

/** The built files of each skipped recipe, by key. */
function filesOfSkipped(ctx: Context, skipped: readonly SkippedRecipe[]): Map<string, Set<string>> {
    const files = new Map<string, Set<string>>();

    if (skipped.length === 0) {
        return files;
    }

    const state = ctx.services.get("compiler.state");

    for (const recipe of skipped) {
        files.set(recipe.key, new Set(state.filesFrom({ recipe: recipe.key }).map((entry) => path.resolve(entry.dest))));
    }

    return files;
}

/** One line per skipped recipe, and how many of its outputs were pruned. */
function reportSkipped(
    ctx: Context,
    skipped: readonly SkippedRecipe[],
    files: Map<string, Set<string>>,
    removedFiles: readonly string[],
    dryRun: boolean,
): void {
    const removed = new Set(removedFiles.map((file) => path.resolve(file)));

    for (const recipe of skipped) {
        const own = files.get(recipe.key) ?? new Set<string>();
        const count = [...own].filter((file) => removed.has(file)).length;

        ctx.reporter.notice(skippedLine(recipe));

        if (count > 0) {
            ctx.reporter.detail(prunedForSkippedLine(count, dryRun), LogLevel.Notice);
        }
    }
}

/** Fails when a watcher already runs for this project, before anything is built. */
function ensureNoWatcher(ctx: Context): void {
    const pid = ctx.services.get("build.pid");
    const recorded = pid.read();

    if (recorded !== undefined && recorded !== process.pid && pid.isRunning()) {
        throw watcherRunningError(projectLabel(ctx.project, pid.path()), recorded, pid.path());
    }
}

/** The error for a second watcher on one project. */
export function watcherRunningError(label: string, pid: number, file: string): SousError {
    return new SousError(`A watcher is already running for project '${label}' (PID ${pid}). Stop it first or delete ${file}.`);
}

/**
 * Starts `build.watch` as a background intent: it runs outside the scheduler, so the chain that
 * started it finishes, and it submits a chain of its own for each change.
 */
function startWatch(ctx: Context, input: BuildWatchInput): void {
    ctx.engine
        .submit({ intent: "build.watch", input }, { reporter: ctx.reporter, prompter: ctx.prompter, globals: ctx.globals })
        .catch((error: unknown) => {
            ctx.reporter.error(`Watch mode stopped: ${error instanceof Error ? error.message : String(error)}`);
        });
}
