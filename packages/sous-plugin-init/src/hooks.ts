/**
 * The text of the files `sous init hooks` writes once into a project, beside the worktree script
 * (`worktree-script.ts`): the git hooks, the package script that runs after an install, and the
 * `conf.d` layer that declares the edits to Claude Code's project settings. Pure functions over
 * strings, so the plan and the dry run are exactly what a real run writes.
 *
 * Every caller runs the one script, which decides what is needed:
 *
 * ```text
 * git worktree add / checkout / pull / rebase -> .githooks/<hook>     -> node scripts/init-new-worktree.mjs <hook> ...
 * pnpm install (a fresh clone)                -> the "prepare" script -> node scripts/init-new-worktree.mjs after-install
 * a Claude Code session starts                -> SessionStart hook    -> node .../init-new-worktree.mjs session-start
 * ```
 */

import type { GitHookName } from "./types.js";

/** The tracked folder the hooks go in, unless the project already points git at a folder of its own. */
export const HOOKS_FOLDER = ".githooks";

/** The script every hook runs, relative to the project root. */
export const WORKTREE_SCRIPT = "scripts/init-new-worktree.mjs";

/** The `conf.d` layer that declares the edits to Claude Code's project settings, relative to `.sous/`. */
export const SETTINGS_LAYER = "conf.d/300-worktree-setup.jsonc";

/**
 * Where agents create worktrees of their own; Claude Code may read and edit there. It goes into
 * `permissions.additionalDirectories` as written: Claude Code expands `~/` there (verified with
 * Claude Code 2.1.337: a file under a `~/` entry was readable without a prompt), and a project
 * file's entries apply once the folder is trusted.
 */
export const WORKTREES_DIRECTORY = "~/worktrees";

/** The hooks installed by default: after a checkout (a new worktree, a clone), a merge (a pull) and a rebase. */
export const DEFAULT_HOOKS: readonly GitHookName[] = ["post-checkout", "post-merge", "post-rewrite"];

/** The hooks `--no-pull-hooks` leaves out. */
export const PULL_HOOKS: readonly GitHookName[] = ["post-merge", "post-rewrite"];

/** What git does before it runs each hook, in the hook's comment. */
const EVENTS: Readonly<Record<GitHookName, string>> = {
    "post-checkout": "a checkout (a branch checkout, a new worktree, a clone's first checkout)",
    "post-merge": "a merge (which includes a pull)",
    "post-rewrite": "a rebase or an amend",
};

/**
 * One hook file: find Node, then run the script with the hook's name and git's arguments. It never
 * stops git: when Node or the script is missing, it says so (or nothing) and exits 0. POSIX sh, which
 * Git for Windows runs with the shell it bundles.
 */
export function hookFile(hook: GitHookName): string {
    return `#!/bin/sh
# Git runs this after ${EVENTS[hook]}. It runs ${WORKTREE_SCRIPT}, which installs the
# dependencies and builds the agent files when they need it. \`sous init hooks\` wrote this file once;
# it belongs to the project now. It never stops git: when something fails, it says so and exits 0.

[ -f ${WORKTREE_SCRIPT} ] || exit 0

# Find Node: on the PATH (Volta, asdf and mise put their shims there), else through nvm.
if ! command -v node >/dev/null 2>&1 && [ -s "\${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]; then
  . "\${NVM_DIR:-$HOME/.nvm}/nvm.sh" >/dev/null 2>&1
fi

if command -v node >/dev/null 2>&1; then
  node ${WORKTREE_SCRIPT} ${hook} "$@" || true
else
  echo "Node was not found, so this checkout was not set up. Run 'node ${WORKTREE_SCRIPT}' once Node is on the PATH." >&2
fi

exit 0
`;
}

/** The line every package script gains: set the checkout up after an install. */
export const AFTER_INSTALL_COMMAND = `node ${WORKTREE_SCRIPT} after-install`;

/**
 * The package script that runs after an install, with the script's call added after what it
 * already runs. The script exits 0 whatever happens, so it never fails the install. Returns
 * `undefined` when the script already calls it, or already runs `sous build` (a project set up by
 * an older sous, through Husky).
 *
 * ```ts
 * composeAfterInstall(undefined);                          // "node scripts/init-new-worktree.mjs after-install"
 * composeAfterInstall("tsc -b");                           // "tsc -b && node scripts/init-new-worktree.mjs after-install"
 * composeAfterInstall("husky && sous build || exit 0");    // undefined
 * ```
 */
export function composeAfterInstall(existing: string | undefined): string | undefined {
    const current = existing?.trim() ?? "";

    if (current.includes(WORKTREE_SCRIPT) || /\bsous build\b/.test(current)) {
        return undefined;
    }

    return current === "" ? AFTER_INSTALL_COMMAND : `${current} && ${AFTER_INSTALL_COMMAND}`;
}

/** Claude Code's SessionStart hook entry, as it goes into `hooks.SessionStart` in `.claude/settings.json`. */
export const SESSION_START_HOOK = {
    matcher: "startup",
    hooks: [{ type: "command", command: `node "$CLAUDE_PROJECT_DIR/${WORKTREE_SCRIPT}" session-start`, timeout: 60 }],
} as const;

/**
 * The `conf.d` layer declaring the edits to Claude Code's project settings, which every build
 * applies through the editor: the SessionStart hook that sets up a checkout whose agent files are
 * missing, and the worktrees directory as a directory Claude Code may work in. JSONC, so it
 * explains itself; the project owns it after it is written.
 */
export function settingsLayer(): string {
    const edits = [
        {
            file: ".claude/settings.json",
            ensureIncludes: { path: "hooks.SessionStart", items: [SESSION_START_HOOK] },
        },
        {
            file: ".claude/settings.json",
            ensureIncludes: { path: "permissions.additionalDirectories", items: [WORKTREES_DIRECTORY] },
        },
    ];
    const body = JSON.stringify({ editor: { edits } }, null, 2);

    return `// Edits sous makes to Claude Code's project settings (.claude/settings.json) on every build.
//
// - A SessionStart hook: when a session starts in a checkout whose agent files are missing (a
//   fresh clone, or a worktree git's hooks did not reach), ${WORKTREE_SCRIPT} builds
//   them in the background and tells the agent so.
// - ${WORKTREES_DIRECTORY} as an additional directory, where agents create worktrees of their own, so
//   Claude Code may read and edit there.
//
// \`sous init hooks\` wrote this file once; it belongs to the project now. Change or delete it as you
// like: a build undoes an edit that is no longer declared here.
${body}
`;
}
