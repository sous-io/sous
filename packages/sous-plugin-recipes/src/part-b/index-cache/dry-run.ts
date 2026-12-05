/**
 * The index cache's dry-run mode. A dry run (any intent run with `dryRun: true`) reads upstream
 * exactly when the real run would, and writes nothing on this machine: while one is under way,
 * every index read upstream is kept in memory instead of the cache (and every later read in the
 * same run sees it), recipe downloads go to a temporary directory instead of the store, and the
 * read-strategy memory and the tags cache are left as they were. The temporary directory is
 * removed when the dry run ends, and at the latest when the process exits, even after a failure.
 *
 * The mode is switched on for the whole process while any dry run is under way: the `*.before`
 * listener of part B enters it for every intent whose input has `dryRun: true`, and its `*.after`
 * and `*.error` listeners leave it. A config built for a command line that asks for a dry run
 * (`RunPlan.dryRun`) enters it before the intent starts, so what that build downloads is kept out
 * of the store too; the intent's own dry run takes it over.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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

/** The dry runs under way in this process. */
export class DryRuns {
    private depth = 0;
    private state: DryRunState | undefined;

    /** @param temporaryRoot - Where temporary download directories are made. Default: the system's temporary directory. */
    constructor(private readonly temporaryRoot: () => string = () => os.tmpdir()) {}

    /** The dry run under way, or `undefined` when none is. */
    current(): DryRunState | undefined {
        return this.state;
    }

    /** Enters a dry run: the one under way, or a new one. Every `enter` is matched by one {@link leave}. */
    enter(): DryRunState {
        this.depth += 1;
        this.state ??= new DryRunState(this.temporaryRoot());

        return this.state;
    }

    /** Leaves a dry run; leaving the outermost one ends it. */
    leave(): void {
        if (this.depth === 0) {
            return;
        }

        this.depth -= 1;

        if (this.depth === 0) {
            this.state?.end();
            this.state = undefined;
        }
    }

    /**
     * Starts the dry run a command line plans, before its intent runs: the intent's own dry run
     * takes it over and ends it, and a process that never runs one removes its directory on exit.
     */
    plan(): DryRunState {
        this.state ??= new DryRunState(this.temporaryRoot());

        return this.state;
    }
}
