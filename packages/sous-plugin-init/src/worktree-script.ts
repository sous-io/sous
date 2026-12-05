/**
 * The text of `scripts/init-new-worktree.mjs`, the script `sous init hooks` (and
 * `sous init --worktree-script`) writes once into a project. Git's hooks, the package script that
 * runs after an install, and Claude Code's session start all call it; it does everything those
 * moments need (copy the files git leaves out of a new worktree, install, build) and decides for
 * itself what is needed, so each caller is one line.
 *
 * The script is generated for the project's package manager and build command, then belongs to the
 * project: sous never changes it again. It is written for a reader new to the project, so it uses
 * only Node's own modules and explains each step.
 */

/** The package managers the script knows how to run. */
export type ScriptPackageManager = "npm" | "pnpm" | "yarn" | "bun";

/** What the generated script is set up for. */
export interface WorktreeScriptOptions {
    /** The project's package manager, or `null` for a project without a `package.json`. */
    readonly manager: ScriptPackageManager | null;
    /** The command that builds the agent files, as words: `["pnpm", "exec", "sous", "build"]`. */
    readonly build: readonly string[];
    /** Gitignored files copied from the main checkout into a new worktree. */
    readonly copy: readonly { readonly path: string; readonly comment: string }[];
    /** Files the build writes; a Claude Code session start builds them when one is missing. */
    readonly agentFiles: readonly string[];
    /** The folder holding the project's git hooks, relative to the project root. */
    readonly hooksFolder: string;
}

/** Files whose change means the dependencies must be installed again, for each package manager. */
const DEPENDENCY_FILES: Readonly<Record<ScriptPackageManager, readonly string[]>> = {
    npm: ["package.json", "package-lock.json", "npm-shrinkwrap.json"],
    pnpm: ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"],
    yarn: ["package.json", "yarn.lock", ".yarnrc.yml"],
    bun: ["package.json", "bun.lock", "bun.lockb"],
};

/** The copy list sous starts a project with: the machine's own answers to sous's questions. */
export const DEFAULT_COPY: WorktreeScriptOptions["copy"] = [
    {
        path: ".sous/.env.local",
        comment: "This machine's own answers to sous's questions (a login, a folder). Without it, `sous build`\n    // still works, but leaves those answers empty in the agent files.",
    },
];

/** The file a build writes that tells whether a checkout has its agent files. */
export const DEFAULT_AGENT_FILES: readonly string[] = [".claude/rules/SOUS-MEMORIES.md"];

/**
 * The words of the command that builds the agent files: a package script that runs `sous build`
 * when the project has one (this repository's own `sous:build`), sous through the package manager
 * when the project depends on it, else `sous build` from the PATH.
 *
 * ```ts
 * buildCommand("pnpm", { "sous:build": "./bin/sous build" }, true);   // ["pnpm", "run", "sous:build"]
 * buildCommand("npm", {}, true);                                       // ["npm", "exec", "--", "sous", "build"]
 * buildCommand(null, {}, false);                                       // ["sous", "build"]
 * ```
 */
export function buildCommand(manager: ScriptPackageManager | null, scripts: Readonly<Record<string, unknown>>, dependsOnSous: boolean): string[] {
    const lifecycle = new Set(["preinstall", "install", "postinstall", "prepare", "preprepare", "postprepare"]);
    const script = Object.entries(scripts).find(([name, text]) => !lifecycle.has(name) && typeof text === "string" && RUNS_SOUS_BUILD.test(text))?.[0];

    if (manager !== null && script !== undefined) {
        return [manager, "run", script];
    }

    if (manager === null || !dependsOnSous) {
        return ["sous", "build"];
    }

    switch (manager) {
        case "npm":
            return ["npm", "exec", "--", "sous", "build"];
        case "bun":
            return ["bun", "x", "sous", "build"];
        case "yarn":
            return ["yarn", "sous", "build"];
        default:
            return ["pnpm", "exec", "sous", "build"];
    }
}

/**
 * A package script that runs `sous build`: the word `sous` alone or at the end of a path
 * (`./bin/sous build`), never the end of a package name (`pnpm --filter @sous-io/sous build`).
 */
const RUNS_SOUS_BUILD = /(?:^|[\s;&|(])(?:[.\w-]*\/)*sous build\b/;

/** A JavaScript array literal of strings, on one line. */
function list(items: readonly string[]): string {
    return `[${items.map((item) => JSON.stringify(item)).join(", ")}]`;
}

/** The copy list's lines, each with its comment above it. */
function copyLines(copy: WorktreeScriptOptions["copy"]): string {
    return copy.map((file) => `    // ${file.comment}\n    ${JSON.stringify(file.path)},`).join("\n");
}

/** The script's text. */
export function worktreeScript(options: WorktreeScriptOptions): string {
    const dependencyFiles = options.manager === null ? [] : DEPENDENCY_FILES[options.manager];

    return `#!/usr/bin/env node
// Gets this checkout of the repository ready to work in:
//
//   1. copies the files git leaves out of a new worktree (they are gitignored) from the main checkout,
//   2. installs the dependencies, when they changed or are missing,
//   3. builds the agent files (the instructions and skills a coding agent reads), when their sources
//      changed or they are missing.
//
// It runs by itself:
//
//   - after git creates a worktree, checks out a branch, merges (a pull) or rebases, through the
//     hooks in ${options.hooksFolder}/;
//   - after the package manager installs the dependencies, through the package script, which is how
//     a fresh clone gets set up by its first install;
//   - when a Claude Code session starts in a checkout whose agent files are missing.
//
// You can also run it by hand from anywhere in the checkout: node scripts/init-new-worktree.mjs
//
// Running it again is safe, and quick when there is nothing to do. \`sous init hooks\` wrote this file
// once; it belongs to the project now, and sous never changes it again. Change it as you like.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ------------------------------------------------------------------------------------------------
// Settings
// ------------------------------------------------------------------------------------------------

// Gitignored files that a new worktree needs and nothing can rebuild, copied from the main checkout.
// Paths are relative to the top of the repository. A file the worktree already has is never
// overwritten, and the main checkout itself is never copied into.
const COPY_FROM_MAIN_CHECKOUT = [
${copyLines(options.copy)}
];

// The package manager that installs the dependencies, or null when the project has none.
const PACKAGE_MANAGER = ${JSON.stringify(options.manager)};

// The command that builds the agent files.
const BUILD_COMMAND = ${list(options.build)};

// Files the build writes. When one is missing, a Claude Code session start builds them.
const AGENT_FILES = ${list(options.agentFiles)};

// The folder holding this project's git hooks. Git runs them once \`core.hooksPath\` points at it.
const HOOKS_FOLDER = ${JSON.stringify(options.hooksFolder)};

// Files whose change means the dependencies must be installed again.
const DEPENDENCY_FILES = ${list(dependencyFiles)};

// Files and folders whose change means the agent files must be built again.
const BUILD_INPUTS = [".sous", ...DEPENDENCY_FILES];

// ------------------------------------------------------------------------------------------------
// Helpers
// ------------------------------------------------------------------------------------------------

const SCRIPT = fileURLToPath(import.meta.url);

// Set while this script runs, so the install it starts (whose package script calls this script
// again) does not set the checkout up a second time.
const RUNNING = "INIT_NEW_WORKTREE_RUNNING";

// Git's name for "no commit": the previous commit a hook gets for a new worktree or a clone.
const NO_COMMIT = /^0+$/;

function say(line) {
    console.log(line);
}

// Runs git and returns what it printed, or null when it failed.
function git(args, cwd = process.cwd()) {
    const result = spawnSync("git", args, { cwd, encoding: "utf8" });

    return result.status === 0 ? result.stdout.trim() : null;
}

// Runs a command with its output shown, and returns whether it succeeded. On Windows the package
// managers are .cmd files, which only start through the shell.
function run(command, cwd) {
    say(\`> \${command.join(" ")}\`);
    const result = spawnSync(command[0], command.slice(1), { cwd, stdio: "inherit", shell: process.platform === "win32" });

    if (result.status !== 0) {
        say(\`'\${command.join(" ")}' failed\${result.status === null ? "" : \` with exit code \${result.status}\`}.\`);
    }

    return result.status === 0;
}

// Whether a command can be started at all.
function exists(command) {
    return spawnSync(command, ["--version"], { stdio: "ignore", shell: process.platform === "win32" }).status === 0;
}

// The words that start the package manager: itself when it is on the PATH, otherwise through
// corepack, which comes with Node and runs the version named in package.json's packageManager field.
function packageManager() {
    if (exists(PACKAGE_MANAGER)) {
        return [PACKAGE_MANAGER];
    }

    if ((PACKAGE_MANAGER === "pnpm" || PACKAGE_MANAGER === "yarn") && exists("corepack")) {
        process.env.COREPACK_ENABLE_DOWNLOAD_PROMPT = "0";

        return ["corepack", PACKAGE_MANAGER];
    }

    return null;
}

// The command with the package manager's words in front, when it starts with the package manager.
function withPackageManager(command, manager) {
    return command[0] === PACKAGE_MANAGER ? [...manager, ...command.slice(1)] : command;
}

// Where this checkout is, and whether it is the main checkout or a linked worktree.
function readCheckout() {
    const top = git(["rev-parse", "--show-toplevel"]);

    if (top === null) {
        return null;
    }

    const gitDir = path.resolve(top, git(["rev-parse", "--git-dir"], top));
    const commonDir = path.resolve(top, git(["rev-parse", "--git-common-dir"], top));

    // Every worktree shares the main checkout's .git folder, so its parent is the main checkout.
    return { top, gitDir, isMain: gitDir === commonDir, mainCheckout: path.dirname(commonDir) };
}

// Whether any of the paths differ between two commits. Unknown commits count as a change.
function changed(from, to, paths, cwd) {
    if (paths.length === 0) {
        return false;
    }

    const result = spawnSync("git", ["diff", "--quiet", from, to, "--", ...paths], { cwd });

    return result.status !== 0;
}

function missingAgentFiles(top) {
    return AGENT_FILES.filter((file) => !fs.existsSync(path.join(top, file)));
}

// ------------------------------------------------------------------------------------------------
// Steps
// ------------------------------------------------------------------------------------------------

// Points git at the project's hooks folder, so its hooks run in this clone. A clone keeps its own
// git settings, so every new clone needs this once. Another folder set on purpose is left alone.
function turnOnHooks(top) {
    const current = git(["config", "--local", "core.hooksPath"], top);

    if (current === null && fs.existsSync(path.join(top, HOOKS_FOLDER))) {
        git(["config", "core.hooksPath", HOOKS_FOLDER], top);
        say(\`Git now runs the hooks in \${HOOKS_FOLDER}/ in this clone.\`);
    }
}

function copyFromMainCheckout(checkout) {
    if (checkout.isMain) {
        return;
    }

    for (const file of COPY_FROM_MAIN_CHECKOUT) {
        const from = path.join(checkout.mainCheckout, file);
        const to = path.join(checkout.top, file);

        if (fs.existsSync(to) || !fs.existsSync(from)) {
            continue;
        }

        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.cpSync(from, to, { recursive: true, preserveTimestamps: true });
        say(\`Copied \${file} from the main checkout.\`);
    }
}

// Copies, installs and builds, as asked. Returns whether every step that ran succeeded.
function setUp(checkout, { install, build }) {
    process.env[RUNNING] = "1";

    // Git sets these for its hooks; the install and the build must find the repository themselves.
    for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX"]) {
        delete process.env[name];
    }

    copyFromMainCheckout(checkout);

    const needsInstall = PACKAGE_MANAGER !== null && (install || !fs.existsSync(path.join(checkout.top, "node_modules")));
    const needsBuild = build || needsInstall || missingAgentFiles(checkout.top).length > 0;

    if (!needsInstall && !needsBuild) {
        return true;
    }

    const manager = PACKAGE_MANAGER === null ? [] : packageManager();

    if (manager === null) {
        say(\`\${PACKAGE_MANAGER} was not found (nor corepack, which can run it), so the dependencies were not installed and the agent files were not built.\`);

        return false;
    }

    if (needsInstall && !run([...manager, "install"], checkout.top)) {
        return false;
    }

    if (needsBuild && !run(withPackageManager(BUILD_COMMAND, manager), checkout.top)) {
        return false;
    }

    say("This checkout is ready.");

    return true;
}

// Claude Code runs this when a session starts. Building can take minutes, and Claude Code waits for
// this hook before the session begins, so the work runs in the background, and what is printed
// here goes into the agent's context.
function sessionStart(checkout) {
    const missing = missingAgentFiles(checkout.top);

    if (missing.length === 0) {
        return;
    }

    const lock = path.join(checkout.gitDir, "init-new-worktree.lock");
    const log = path.join(checkout.gitDir, "init-new-worktree.log");
    const fifteenMinutes = 15 * 60 * 1000;

    if (fs.existsSync(lock) && Date.now() - fs.statSync(lock).mtimeMs < fifteenMinutes) {
        say(\`The agent files of this checkout (\${missing.join(", ")}) are missing, and scripts/init-new-worktree.mjs is already building them; its log is \${log}. Read \${AGENT_FILES[0]} once the log ends with "This checkout is ready."\`);

        return;
    }

    fs.writeFileSync(lock, String(process.pid));

    const output = fs.openSync(log, "w");
    const child = spawn(process.execPath, [SCRIPT, "background"], { cwd: checkout.top, detached: true, stdio: ["ignore", output, output], windowsHide: true });

    child.unref();
    say(\`The agent files of this checkout (\${missing.join(", ")}) are missing, so scripts/init-new-worktree.mjs is building them in the background; this usually takes a minute or two. Until then this session has none of the project's own instructions. Its log is \${log}: once it ends with "This checkout is ready.", read \${AGENT_FILES[0]} before starting work.\`);
}

// ------------------------------------------------------------------------------------------------
// Main: what to do depends on who started the script.
// ------------------------------------------------------------------------------------------------

function main(argv) {
    const [caller, ...args] = argv;

    // The install this script started runs the package script, which starts this script again.
    if (process.env[RUNNING] === "1") {
        return true;
    }

    const checkout = readCheckout();

    if (checkout === null) {
        say("This folder is not inside a git checkout, so there is nothing to set up.");

        return caller === undefined ? false : true;
    }

    turnOnHooks(checkout.top);

    switch (caller) {
        // By hand: everything.
        case undefined:
            return setUp(checkout, { install: true, build: true });

        // git checkout, git switch, git worktree add, and a clone's first checkout. The third
        // argument is 1 for a branch checkout and 0 for a checkout of single files.
        case "post-checkout": {
            const [previous, current, isBranch] = args;
            const rebasing = ["rebase-merge", "rebase-apply"].some((folder) => fs.existsSync(path.join(checkout.gitDir, folder)));

            if (isBranch !== "1" || rebasing) {
                return true;
            }

            if (NO_COMMIT.test(previous ?? "")) {
                return setUp(checkout, { install: true, build: true });
            }

            return setUp(checkout, { install: changed(previous, current, DEPENDENCY_FILES, checkout.top), build: changed(previous, current, BUILD_INPUTS, checkout.top) });
        }

        // git merge and git pull: ORIG_HEAD is where the branch was before.
        // git rebase (but not git commit --amend, which changes no files).
        case "post-merge":
        case "post-rewrite": {
            if (caller === "post-rewrite" && args[0] !== "rebase") {
                return true;
            }

            return setUp(checkout, { install: changed("ORIG_HEAD", "HEAD", DEPENDENCY_FILES, checkout.top), build: changed("ORIG_HEAD", "HEAD", BUILD_INPUTS, checkout.top) });
        }

        // The package script, after the dependencies were installed. In CI, and when a package is
        // being packed or published, there is nothing to set up.
        case "after-install": {
            if (process.env.CI || ["pack", "publish"].includes(process.env.npm_command ?? "")) {
                return true;
            }

            return setUp(checkout, { install: false, build: true });
        }

        case "session-start":
            sessionStart(checkout);

            return true;

        // Started by sessionStart, with its output going to the log.
        case "background":
            try {
                return setUp(checkout, { install: true, build: true });
            } finally {
                fs.rmSync(path.join(checkout.gitDir, "init-new-worktree.lock"), { force: true });
            }

        default:
            say(\`Unknown caller '\${caller}'. Run the script with no arguments to set this checkout up.\`);

            return false;
    }
}

// Only a run by hand reports a failure through its exit code: a hook must never stop git, and the
// package script must never fail an install.
const succeeded = main(process.argv.slice(2));

process.exitCode = succeeded || process.argv.length > 2 ? 0 : 1;
`;
}
