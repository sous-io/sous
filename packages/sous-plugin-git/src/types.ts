/**
 * The contract of sous-plugin-git: the one git runner, used by every
 * caller (providers, releases, links, the runtime context). Other plugins import this file type-only.
 */

import type { Environment } from "@sous-io/sous-plugin-api";

/** How to run one git command. */
export interface GitRunOptions {
    /** The working tree or repository the command runs in. */
    cwd: string;
    /** More environment variables (`GIT_TERMINAL_PROMPT=0` is always set). */
    env?: Environment;
    /** Text for standard input. */
    input?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
    /** Throws a `GitError`-shaped `SousError` when git exits non-zero. Default `true`. */
    reject?: boolean;
}

/** What one git command gave back. */
export interface GitResult {
    readonly args: readonly string[];
    readonly exitCode: number;
    /** Standard output, trailing newline removed. */
    readonly stdout: string;
    readonly stderr: string;
    readonly durationMs: number;
}

/** One entry of `git status --porcelain`. */
export interface GitStatusEntry {
    /** The path, relative to the working tree root. */
    readonly path: string;
    /** The two status letters (`M `, `??`, ` D`). */
    readonly code: string;
    /** The old path of a rename. */
    readonly from?: string;
}

/** Options for cloning. */
export interface GitCloneOptions {
    /** A branch or tag to check out. */
    branch?: string;
    /** Clone only this many commits. */
    depth?: number;
    /**
     * Only these folders, through a sparse checkout in cone mode: each folder whole, plus the files
     * directly in the root (and in each folder's parents), whatever git version runs. `[]` checks
     * out the root's own files alone; leave it out for the whole tree.
     */
    sparsePaths?: readonly string[];
    /** Skips checking files out (`--no-checkout`). */
    noCheckout?: boolean;
    env?: Environment;
    /** How long the clone may take, in milliseconds. Default 120 seconds (`GIT_DOWNLOAD_TIMEOUT_MS`). */
    timeoutMs?: number;
    signal?: AbortSignal;
}

/** Options for reading one file from a remote without a full clone (the `git` read strategy). */
export interface GitReadRemoteFileOptions {
    /** A branch, tag or `HEAD`. Default `HEAD`. */
    ref?: string;
    env?: Environment;
    timeoutMs?: number;
    signal?: AbortSignal;
}

/**
 * The one git runner: every call is timed and runs through
 * `host.processes`. Replaces both of today's `runGit` functions.
 */
export interface GitRunner {
    /** Runs git with arguments, asynchronously. */
    run(args: readonly string[], options: GitRunOptions): Promise<GitResult>;
    /** The same, blocking, for callers whose own interface is synchronous. */
    runSync(args: readonly string[], options: GitRunOptions): GitResult;
    /** Whether git is installed. */
    available(): Promise<boolean>;
    /** The installed git's version, such as `2.47.1`. */
    version(): Promise<string | undefined>;
    /** The top of the working tree holding `cwd`, or `undefined` outside one. */
    root(cwd: string): Promise<string | undefined>;
    /** The current branch, or `undefined` on a detached head. */
    currentBranch(cwd: string): Promise<string | undefined>;
    /** The commit a ref names. */
    revParse(ref: string, cwd: string): Promise<string | undefined>;
    /** The working tree's changes. */
    status(cwd: string): Promise<GitStatusEntry[]>;
    /** Every tag, optionally matching a pattern. */
    tags(cwd: string, pattern?: string): Promise<string[]>;
    /** The URL of a remote, or `undefined` when it does not exist. */
    remoteUrl(cwd: string, remote?: string): Promise<string | undefined>;
    /** Clones a repository into a directory. */
    clone(url: string, directory: string, options?: GitCloneOptions): Promise<void>;
    /**
     * Runs a git command that reaches a remote (`ls-remote`, `fetch`) the way every download does:
     * ssh never asks on the terminal, and the command may take up to the download timeout (120
     * seconds, `GIT_DOWNLOAD_TIMEOUT_MS`) unless `timeoutMs` says otherwise.
     */
    download(args: readonly string[], options: GitRunOptions): Promise<GitResult>;
    /** Reads one file from a remote repository, with the user's own credentials. */
    readRemoteFile(url: string, path: string, options?: GitReadRemoteFileOptions): Promise<string>;
}

/**
 * The git checkout a directory is in, found by reading files (no git process). A linked worktree's
 * `.git` is a file, `gitdir: <main>/.git/worktrees/<name>`, whose folder holds `commondir`: the
 * path to the main repository's `.git`.
 */
export interface GitCheckout {
    /** The checkout's root: the nearest folder, at or above the directory, holding `.git`. */
    readonly root: string;
    /** True when the checkout is a linked worktree (`git worktree add`), not the main checkout. */
    readonly isWorktree: boolean;
    /**
     * The main checkout's root: the folder holding the shared `.git`, or, for a bare main
     * repository (its folder is not named `.git`), the bare repository's folder. Equals `root`
     * outside a linked worktree.
     */
    readonly mainRoot: string;
    /**
     * The directory's counterpart in the main checkout: `mainRoot` plus the directory's path inside
     * `root`. For a project at `<worktree>/apps/web` it is `<main>/apps/web`; for a project at the
     * checkout's root it is `mainRoot`.
     */
    readonly mainPath: string;
}

/** Finding the git checkout a directory is in, and its main checkout. */
export interface GitCheckouts {
    /**
     * The checkout holding `directory` (resolved to an absolute path), or `undefined` when no git
     * checkout holds it. Reads files only, and caches the answer per directory.
     */
    find(directory: string): GitCheckout | undefined;
}

declare module "@sous-io/sous-plugin-api" {
    interface SousServices {
        /** The one git runner. */
        "git.runner": GitRunner;
        /** The checkout a directory is in, and its main checkout. */
        "git.checkouts": GitCheckouts;
    }
}
