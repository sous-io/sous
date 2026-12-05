/**
 * The contract of sous-plugin-init: scaffolding a project's `.sous/`
 * (`sous init`), then building it through the one build path. The project root is the directory
 * holding the new `.sous/`, so the scaffold writes no `projectRoot`.
 *
 * Other plugins import this file type-only.
 */

import type { BuildResult } from "@sous-io/sous-plugin-build/types";

/** What `init` did to the project's `package.json`. */
export type PackageJsonOutcome =
    | { readonly kind: "already-declared"; readonly section: "dependencies" | "devDependencies"; readonly range: string }
    | { readonly kind: "added"; readonly section: "devDependencies"; readonly range: string }
    | { readonly kind: "no-package-json" }
    /** A project already set up, given only the worktree setup: the dependency was not looked at. */
    | { readonly kind: "left-alone" };

/** `init`. */
export interface InitInput {
    /** The project root. Default the working directory. */
    directory?: string;
    /** The project's display name. */
    name?: string;
    /** Answers every question with its default, overwriting nothing that exists (`--yes`, `--force`). */
    yes?: boolean;
    /** Moves the files the existing instructions include into `.sous/includes/` (the default). */
    moveIncludes?: boolean;
    /** Copies the files the existing instructions include into `.sous/includes/`, keeping the originals. */
    copyIncludes?: boolean;
    /** Leaves the files the existing instructions include where they are. */
    leaveIncludes?: boolean;
    dryRun?: boolean;
    noBuild?: boolean;
    /**
     * Installs the git hooks, the worktree script and the Claude Code settings edits (`--hooks`) or
     * not (`--no-hooks`). Left out, init asks when the project has a `.git` folder, and `yes`
     * installs them. On a project already set up, it installs them and leaves `.sous/` alone.
     */
    hooks?: boolean;
    /**
     * Writes only `scripts/init-new-worktree.mjs` (`--worktree-script`). On a project already set
     * up, it writes the script and leaves `.sous/` alone.
     */
    worktreeScript?: boolean;
    /** Leaves out the hooks that run after a pull and a rebase (`--no-pull-hooks`); passed to `init.hooks`. */
    pullHooks?: boolean;
    /** Replaces the hook and script files that already exist, asking before each one unless `yes` (`--overwrite`). */
    overwrite?: boolean;
    /** No longer does anything: the hooks need no install to turn on. Kept so old command lines still run. */
    install?: boolean;
}

/** A git hook `sous init hooks` installs. */
export type GitHookName = "post-checkout" | "post-merge" | "post-rewrite";

/** `init.hooks` (`sous init hooks`). */
export interface InitHooksInput {
    /** The project root, which holds `.sous/`. Default: the project sous found, else the working directory. */
    directory?: string;
    /** Installs `post-merge` and `post-rewrite` too (the default); `false` leaves them out. */
    pullHooks?: boolean;
    /** Replaces the files that already exist, asking before each one unless `yes`. */
    overwrite?: boolean;
    /** Answers every question with yes: with `overwrite`, replaces every existing file without asking. */
    yes?: boolean;
    dryRun?: boolean;
    /** No longer does anything: the hooks need no install to turn on. Kept so old command lines still run. */
    install?: boolean;
}

/** One file `init.hooks` wrote, kept, or in a dry run would write. */
export interface HookFileChange {
    readonly file: string;
    /**
     * `created` for a new file, `overwritten` when an existing one was replaced (`--overwrite`),
     * `updated` when sous added to it (the package script), `kept` when it exists and was left as it
     * is, `unchanged` when it already held exactly what sous would write.
     */
    readonly change: "created" | "overwritten" | "updated" | "kept" | "unchanged";
}

/** Which of the worktree setup's files to write: all of them, or only the script. */
export type WorktreeSetupParts = "all" | "script";

/** What `init.hooks` did. */
export type InitHooksResult =
    | {
          readonly installed: true;
          readonly root: string;
          /** What was written: everything, or only the worktree script. */
          readonly parts: WorktreeSetupParts;
          /** The folder the hooks are in, relative to the project root; none when only the script was written. */
          readonly hooksFolder?: string;
          readonly hooks: readonly GitHookName[];
          /** Whether `core.hooksPath` was set (or, in a dry run, would be) to the hooks folder in this clone. */
          readonly hooksPathSet: boolean;
          readonly files: readonly HookFileChange[];
          /** The package manager the script runs, with a `package.json`. */
          readonly manager?: string;
          /** The command the script builds the agent files with. */
          readonly buildCommand: string;
          /** The package script that sets a checkout up after an install, and its text. */
          readonly script?: { readonly name: string; readonly text: string };
          readonly dryRun: boolean;
      }
    | {
          readonly installed: false;
          readonly root: string;
          /** Why it stopped. */
          readonly reason: string;
          /** The lines to add by hand. */
          readonly manual: readonly string[];
          readonly dryRun: boolean;
      };

/** The result of `init`. */
export interface InitResult {
    readonly root: string;
    readonly sousDir: string;
    readonly configPath: string;
    /** Every file written, absolute. */
    readonly files: readonly string[];
    /** Files left as they were because they existed. */
    readonly kept: readonly string[];
    /** The files the import wrote under `.sous/` (also in `files`), absolute. */
    readonly imported: readonly string[];
    /** Files and folders the import moved into `.sous/`, at their old places, absolute. */
    readonly removed: readonly string[];
    /** Paths git stopped tracking, relative to the project root. */
    readonly untracked: readonly string[];
    readonly packageJson: PackageJsonOutcome;
    /** What `init.hooks` did, when it ran. */
    readonly hooks?: InitHooksResult;
    readonly build?: BuildResult;
    readonly dryRun: boolean;
}

declare module "@sous-io/sous-plugin-api" {
    interface SousIntents {
        init: { input: InitInput; result: InitResult };
        "init.hooks": { input: InitHooksInput; result: InitHooksResult };
    }
}
