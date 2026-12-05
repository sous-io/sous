/**
 * The index cache's dry-run mode. A dry run (any intent run with `dryRun: true`) reads upstream
 * exactly when the real run would, and writes nothing on this machine: while one is under way,
 * every index read upstream is kept in memory instead of the cache (and every later read in the
 * same run sees it), recipe downloads go to a temporary directory instead of the store, and the
 * read-strategy memory and the tags cache are left as they were. The temporary directory is
 * removed when the dry run ends, and at the latest when the process exits, even after a failure.
 *
 * The mode covers only the run that asked for it: code runs in a dry run when an intent it runs
 * inside (`sous.intents.running()`, which the engine keeps per chain) has `dryRun: true`, so a
 * real command running beside a dry run in one process (an MCP server) writes as usual. The
 * outermost such intent owns the dry run; its `*.after` and `*.error` listeners end it. A config
 * built for a command line that asks for a dry run (`RunPlan.dryRun`), before any intent runs,
 * is a planned dry run, which the intent's own dry run takes over.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RunningIntent } from "@sous-io/sous-plugin-api";
import type { IndexFile } from "@sous-io/sous-plugin-formats/types";
import type { IndexMeta } from "../../types.js";

/** The prefix of every dry run's temporary download directory. */
export const DRY_RUN_DIRECTORY_PREFIX = "sous-dry-run-";

/** The temporary directories of dry runs still under way, removed when the process exits. */
const openDirectories = new Set<string>();
let exitHookInstalled = false;

/** Removes every temporary directory still open, once, as the process exits. */
function installExitHook(): void {
    if (exitHookInstalled) {
        return;
    }

    exitHookInstalled = true;
    process.once("exit", () => {
        for (const directory of openDirectories) {
            fs.rmSync(directory, { recursive: true, force: true });
        }

        openDirectories.clear();
    });
}

/** What one dry run has read and downloaded so far. */
export class DryRunState {
    /** Indexes read upstream during the dry run, by identity, as the cache would have written them. */
    readonly indexes = new Map<string, IndexFile>();
    /** Their sidecars, by identity. */
    readonly metas = new Map<string, IndexMeta>();
    /** Identities whose cached index the dry run forgot. */
    readonly forgotten = new Set<string>();
    private directory: string | undefined;

    constructor(private readonly temporaryRoot: string) {}

    /** The temporary directory recipe downloads go to, made on first use. */
    downloads(): string {
        if (this.directory === undefined) {
            fs.mkdirSync(this.temporaryRoot, { recursive: true });
            this.directory = fs.mkdtempSync(path.join(this.temporaryRoot, DRY_RUN_DIRECTORY_PREFIX));
            openDirectories.add(this.directory);
            installExitHook();
        }

        return this.directory;
    }

    /** The temporary directory, when anything was downloaded. */
    get downloadDirectory(): string | undefined {
        return this.directory;
    }

    /** Removes the temporary directory and forgets everything read. */
    end(): void {
        if (this.directory !== undefined) {
            fs.rmSync(this.directory, { recursive: true, force: true });
            openDirectories.delete(this.directory);
            this.directory = undefined;
        }

        this.indexes.clear();
        this.metas.clear();
        this.forgotten.clear();
    }
}

/** Whether an intent run, or an intent's event, has `dryRun: true` in its input. */
export function asksForDryRun(run: { readonly input?: unknown }): boolean {
    const input = run.input;

    return typeof input === "object" && input !== null && (input as { dryRun?: unknown }).dryRun === true;
}

/** The dry runs under way in this process, each scoped to the intent run that asked for it. */
export class DryRuns {
    /** The dry run of each owning intent run; one never ended (a cancelled run) is dropped with it. */
    private readonly states = new WeakMap<RunningIntent, DryRunState>();
    private planned: DryRunState | undefined;

    /**
     * @param running - The intents the calling code runs inside, outermost first (`sous.intents.running`).
     * @param temporaryRoot - Where temporary download directories are made. Default: the system's temporary directory.
     */
    constructor(
        private readonly running: () => readonly RunningIntent[],
        private readonly temporaryRoot: () => string = () => os.tmpdir(),
    ) {}

    /**
     * The dry run the calling code is in: that of the outermost intent it runs inside that asked for
     * one; outside any intent, the planned one; otherwise `undefined`.
     */
    current(): DryRunState | undefined {
        const running = this.running();
        const owner = running.find(asksForDryRun);

        if (owner === undefined) {
            return running.length === 0 ? this.planned : undefined;
        }

        let state = this.states.get(owner);

        if (state === undefined) {
            state = this.planned ?? new DryRunState(this.temporaryRoot());
            this.planned = undefined;
            this.states.set(owner, state);
        }

        return state;
    }

    /**
     * Ends the dry run the innermost running intent owns, if it owns one: called from its `.after`
     * and `.error` listeners. A nested intent with `dryRun: true` owns none, so it ends nothing.
     */
    endOwned(): void {
        const running = this.running();
        const innermost = running.at(-1);

        if (innermost === undefined || running.find(asksForDryRun) !== innermost) {
            return;
        }

        this.states.get(innermost)?.end();
        this.states.delete(innermost);
    }

    /**
     * Starts the dry run a command line plans, seen only outside any intent (the config built before
     * the intent runs): the intent's own dry run takes it over and ends it, and a process that never
     * runs one removes its directory on exit.
     */
    plan(): DryRunState {
        this.planned ??= new DryRunState(this.temporaryRoot());

        return this.planned;
    }
}
