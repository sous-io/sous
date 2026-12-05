/**
 * The contract of sous-plugin-build: the one build path every front end and
 * every other intent uses (`build`), compiling without recipes (`compile`), preparing for a build,
 * `prune` and `clear`, watch mode, the PID file and the runtime context file. It only runs intents;
 * every file it writes goes through `compiler.writer`.
 *
 * Other plugins import this file type-only.
 */

import type { CompileResult, CompilerPruneResult, WrittenFile } from "@sous-io/sous-plugin-compiler/types";
import type { DefinedVariable, EmptyAnswer } from "@sous-io/sous-plugin-recipe-answers/types";
import type { LockDiff, RestoreReport, RetiredRecipe, SkippedRecipe, SubscriptionUpdateResult, VersionChanges } from "@sous-io/sous-plugin-recipes/types";
import type { EditorApplyResult } from "@sous-io/sous-plugin-editor/types";
import type { HandlerRunResult } from "@sous-io/sous-plugin-handlers/types";

// ---------------------------------------------------------------------------------------------
// Config keys: watch, runtimeContext
// ---------------------------------------------------------------------------------------------

/** The `watch` config key, defaults filled in. */
export interface WatchSettings {
    /** How often watch mode checks upstream for newer recipes, in seconds; `0` never. Default: `store.watchPollSeconds`. */
    pollSeconds?: number;
    /** More files, directories or globs whose change triggers a full rebuild. Default `[]`. */
    paths: string[];
    /** How long to wait for more changes before building, in milliseconds. Default 200. */
    debounceMs: number;
}

/** The `runtimeContext` config key: the session context file a target may ask for. */
export interface RuntimeContextSettings {
    /** The git repository branch detection reads (`${var}` allowed). */
    gitRoot: string;
    /** Where the context file is written. */
    outputPath: string;
    /** The directory task files live in; the branch name is appended to find the active one. */
    taskFileRoot: string;
    /** A regular expression; only matching branches look for a task file. */
    branchPattern?: string;
}

// ---------------------------------------------------------------------------------------------
// Services
// ---------------------------------------------------------------------------------------------

/** The watcher's PID file. */
export interface BuildPid {
    /** Where it is (`_vars.pidFilePath`, or `.sous/sous.pid` as before the refactor). */
    path(): string;
    /** The PID recorded, or `undefined`. */
    read(): number | undefined;
    /** Records a PID; default this process's. */
    write(pid?: number): void;
    remove(): void;
    /** Whether the recorded process is still running. */
    isRunning(): boolean;
}

/** The facts the runtime context file holds. */
export interface RuntimeContext {
    readonly branch?: string;
    /** When `branch` is missing: the first line git printed on standard error, if it printed one. */
    readonly branchProblem?: string;
    /** The active task file, when the branch matches. */
    readonly taskFile?: string;
    readonly outputPath: string;
    /** The file's content. */
    readonly content: string;
}

/** The runtime context file: git branch and task file. */
export interface BuildRuntimeContext {
    /** The settings in force, `${var}` substituted, or `undefined` when none are set. */
    settings(): RuntimeContextSettings | undefined;
    /** Works out the context, writing nothing. */
    generate(): Promise<RuntimeContext | undefined>;
    /**
     * Writes the file through `compiler.writer`. `run` names the run (the chain's id), so a backup
     * of a hand-edited file goes in the same timestamp folder as the rest of the build's backups.
     */
    write(options?: { dryRun?: boolean; run?: number }): Promise<WrittenFile | undefined>;
}

// ---------------------------------------------------------------------------------------------
// Intents
// ---------------------------------------------------------------------------------------------

/** `build.prepare` (internal): seed core, lock new subscriptions, restore, check upstream. */
export interface BuildPrepareInput {
    dryRun?: boolean;
    /** Never goes upstream. */
    offline?: boolean;
    /**
     * Reads every trusted repository's index upstream first, whatever its age, and writes it to the
     * cache (`sous build --latest`); a dry run keeps what it read in memory.
     */
    latest?: boolean;
}

/** The result of `build.prepare`; reported by events, shown by the front end. */
export interface BuildPrepareResult {
    /** Core recipes seeded into the store. */
    readonly seeded: string[];
    /** What locking new subscriptions changed. */
    readonly locked: LockDiff;
    readonly restored: RestoreReport;
    /**
     * Newer in-range versions found upstream, not installed. `holder` names the holder a version
     * pinned for one holder alone belongs to; it is missing for the shared version. `staleIndex` is
     * set when the version comes from a cached index sous could not check upstream.
     */
    readonly newer: ReadonlyArray<{ readonly key: string; readonly from: string; readonly to: string; readonly holder?: string; readonly staleIndex?: true }>;
    readonly checkedUpstream: boolean;
    /** Locked recipes not built on this machine, and why. */
    readonly skipped: SkippedRecipe[];
    /** Required variables with no answer. */
    readonly unanswered: readonly DefinedVariable[];
    /**
     * Variables a version of a recipe defines that get no answer, because another version of the
     * same recipe is asked instead; each carries its warning (`unanswerable`).
     */
    readonly unanswerable: readonly DefinedVariable[];
    /**
     * Variables set to an empty value their definition does not allow (`allowEmpty`), which count as
     * unanswered; each with where the value was set. Present when there are any.
     */
    readonly emptyAnswers?: readonly EmptyAnswer[];
    /**
     * The pins held by a subscription sous provides itself (`core`), which follows the installed
     * sous: `version` is that subscription's range, the installed sous version. A pin moved to it
     * says why.
     */
    readonly followsSous?: ReadonlyArray<{ readonly key: string; readonly subscription: string; readonly version: string }>;
    /**
     * The versions the build moved because always-pull is on for the recipe, each with where that
     * setting came from (`recipes.versions`), as a noun phrase: `the subscription to the namespace
     * 'workflow'`, `'omakase/house', which brings it in`. Present when any moved.
     */
    readonly pulled?: ReadonlyArray<{ readonly key: string; readonly to: string; readonly holder?: string; readonly setBy: string }>;
    /**
     * The versions always-pull would have moved, which the build did not move because it runs in
     * continuous integration (`CI` is set; `inContinuousIntegration`): a CI build uses exactly the
     * pins the lockfile holds. Each with where the always-pull setting came from, as in `pulled`.
     * Present when there are any.
     */
    readonly heldInCI?: ReadonlyArray<{
        readonly key: string;
        readonly from: string;
        readonly to: string;
        readonly holder?: string;
        readonly setBy: string;
        readonly staleIndex?: true;
    }>;
    /**
     * The pinned recipes built here that their repository retired, with the replacements it offers,
     * as the cached indexes say. Absent when there are none.
     */
    readonly retired?: readonly RetiredRecipe[];
    /**
     * What each moved pin of `locked`, each version in `newer` and each version in `heldInCI`
     * changes (ADR 0052), one entry per recipe and pair of versions. Absent when nothing moved and
     * nothing newer was found.
     */
    readonly changes?: readonly VersionChanges[];
}

/** The warning for required variables nothing answered. */
export interface UnansweredWarning {
    readonly title: string;
    /** One entry per variable, with the recipe that asks it. */
    readonly items: readonly string[];
    /** What to do about it. */
    readonly footer: string;
}

/** `build`: the one build path. */
export interface BuildInput {
    /** Leaves outputs no target produces any more. */
    noPrune?: boolean;
    /** Prepares only, compiling nothing. */
    noCompile?: boolean;
    /** Writes every output, changed or not. */
    rebuild?: boolean;
    dryRun?: boolean;
    /** Reports each removed file as progress (`true` unless `false`); `prune` passes `false` and returns the files itself. */
    reportRemoved?: boolean;
    /** Warnings fail the build. */
    strict?: boolean;
    /** Keeps building on every change (starts `build.watch`). */
    watch?: boolean;
    /**
     * Only the targets whose sources include one of these files, preparing nothing (watch mode's
     * partial rebuild). Agent addition: watch mode needs a way to ask for one.
     */
    changedFiles?: string[];
    /** A failed assertion at level error is printed as a warning, and the build ends as successful. */
    ignoreFailedAssertions?: boolean;
    /** An error a `check` handler reports is printed as a warning, and the build goes on. */
    ignoreFailedChecks?: boolean;
    /** Both of the above. */
    keepGoing?: boolean;
    /**
     * Reads every trusted repository's index upstream before building, whatever its age, and
     * writes it to the cache, so the newer-version report and always-pull use what it read.
     */
    latest?: boolean;
    /**
     * Runs the `update` intent first (as `sous update` does, without its own build), then builds.
     * Implies `latest`: the update reads every index upstream.
     */
    update?: boolean;
    /** With `update`: answers yes to every confirmation the update asks, leaving recommendations pending. */
    yes?: boolean;
    /** With `update`: answers a recipe question ahead of time, as `<name>=<value>`. */
    answer?: string[];
    /** With `update`: a file of answers to recipe questions. */
    answersFile?: string;
    /** With `update`: subscribes to every recommendation offered, without asking. */
    acceptRecommendations?: boolean;
    /** With `update`: declines every recommendation offered, without asking. */
    declineRecommendations?: boolean;
    /** With `update`: when a ref matches several things, takes the first one listed. */
    acceptFirst?: boolean;
}

/** The result of `build`. */
export interface BuildResult {
    readonly ok: boolean;
    /** What the update did, with `update`. */
    readonly update?: SubscriptionUpdateResult;
    readonly prepared: BuildPrepareResult;
    readonly compiled?: CompileResult;
    readonly pruned?: CompilerPruneResult;
    readonly runtimeContext?: WrittenFile;
    /** What the `check` handlers found, when they ran. */
    readonly checks?: HandlerRunResult;
    /** What the `beforeBuild` and `afterBuild` handlers reported, when they ran. */
    readonly beforeBuild?: HandlerRunResult;
    readonly afterBuild?: HandlerRunResult;
    /** What `editor.apply` did, when it ran. */
    readonly edits?: EditorApplyResult;
    readonly dryRun: boolean;
    /** True when watch mode was started. */
    readonly watching: boolean;
}

/** `compile`: compiling without recipes. */
export interface CompileCommandInput {
    strict?: boolean;
    rebuild?: boolean;
    dryRun?: boolean;
    watch?: boolean;
    /** Only the targets whose sources include one of these files (agent addition, as on `build`). */
    changedFiles?: string[];
}

/** The result of `compile`. */
export interface CompileCommandResult {
    readonly ok: boolean;
    readonly compiled: CompileResult;
    readonly runtimeContext?: WrittenFile;
    readonly dryRun: boolean;
    readonly watching: boolean;
}

/** `prune`. */
export interface PruneInput {
    dryRun?: boolean;
}

/** `clear`: removes every file sous wrote for the project. */
export interface ClearInput {
    /** Removes without asking (`--force`, `-f`, `--yes`). */
    force?: boolean;
    dryRun?: boolean;
}

/** The result of `clear`. */
export interface ClearResult extends CompilerPruneResult {
    /** False when the person declined. */
    readonly confirmed: boolean;
}

/** `build.watch` (background): submits a `build` (or `compile`) chain for each change. */
export interface BuildWatchInput {
    /** Submits `compile` chains instead of `build` ones. */
    compileOnly?: boolean;
    strict?: boolean;
    /** Overrides `watch.pollSeconds`. */
    pollSeconds?: number;
    /**
     * Agent addition: the flags of the `build` or `compile` that started watch mode, passed on to
     * every chain it submits, as before the refactor.
     */
    rebuild?: boolean;
    noPrune?: boolean;
    dryRun?: boolean;
    ignoreFailedAssertions?: boolean;
    ignoreFailedChecks?: boolean;
}

/** The result of `build.watch`, when it stops. */
export interface BuildWatchResult {
    /** How many chains it submitted. */
    readonly builds: number;
    readonly failed: number;
    /** Why it stopped: `signal`, `closed`. */
    readonly stoppedBy: string;
}

/** The payload of `build.files-changed`: watch mode saw changes and is about to build. */
export interface BuildFilesChangedPayload {
    readonly files: readonly string[];
    /** True for a change that needs a full rebuild (the config, a template directory). */
    readonly full: boolean;
}

declare module "@sous-io/sous-plugin-api" {
    interface SousServices {
        "build.pid": BuildPid;
        "build.runtime-context": BuildRuntimeContext;
    }

    interface SousIntents {
        build: { input: BuildInput; result: BuildResult };
        compile: { input: CompileCommandInput; result: CompileCommandResult };
        "build.prepare": { input: BuildPrepareInput; result: BuildPrepareResult };
        prune: { input: PruneInput; result: CompilerPruneResult };
        clear: { input: ClearInput; result: ClearResult };
        "build.watch": { input: BuildWatchInput; result: BuildWatchResult };
    }

    interface SousEvents {
        /** Preparing for a build finished. */
        "build.prepared": BuildPrepareResult;
        /** Watch mode saw changes. */
        "build.files-changed": BuildFilesChangedPayload;
    }

    interface SousConfig {
        watch: WatchSettings;
        runtimeContext: RuntimeContextSettings;
    }
}
