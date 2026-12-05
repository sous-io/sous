/**
 * The `init.hooks` intent (`sous init hooks`), and the worktree setup it shares with `sous init`:
 * the files that get each new checkout of a project (a worktree, a clone, a checked-out branch, a
 * pull, a rebase) its dependencies and its agent files, with nothing to remember.
 *
 * - `scripts/init-new-worktree.mjs`, generated for the project's package manager, which does the
 *   work and decides what is needed (`worktree-script.ts`).
 * - A hook per event in the tracked `.githooks/` folder, and `core.hooksPath` pointing git at it in
 *   this clone. When the project already points git at a folder of its own (its own Husky,
 *   lefthook), the hooks go there instead and the setting is left alone.
 * - The package script the manager runs after an install (`prepare`, `postinstall` for Yarn), which
 *   runs the script, so a fresh clone's first install turns the hooks on and builds.
 * - A `conf.d` layer declaring the edits to Claude Code's `.claude/settings.json`: a SessionStart hook
 *   that runs the script when the agent files are missing, and the worktrees directory.
 *
 * Every file is written once: one that exists is kept and reported, and `overwrite` replaces it,
 * asking before each one unless `yes`. After that the project owns the files, and sous never
 * touches them again. Only a project whose `.sous/` is at the top of its git repository is
 * supported. Every question has a flag, and nothing prints or prompts directly.
 */

import fs from "node:fs";
import path from "node:path";
import { ConfigError, type Context, IntentOutput, IntentOutputs, VariableSet } from "@sous-io/sous-plugin-api";
import "@sous-io/sous-plugin-config-files/types";
import type { GitRunner } from "@sous-io/sous-plugin-git/types";
import { ownerOf } from "@sous-io/sous-plugin-update";
import { composeAfterInstall, DEFAULT_HOOKS, HOOKS_FOLDER, hookFile, PULL_HOOKS, SETTINGS_LAYER, settingsLayer, WORKTREE_SCRIPT } from "./hooks.js";
import { planHooksPackageJson, readPackageScripts } from "./package-json.js";
import { sousDirFor } from "./scaffold.js";
import type { GitHookName, HookFileChange, InitHooksInput, InitHooksResult, WorktreeSetupParts } from "./types.js";
import { buildCommand, DEFAULT_AGENT_FILES, DEFAULT_COPY, type ScriptPackageManager, worktreeScript } from "./worktree-script.js";

/** The package sous is installed under, for the build command. */
const SOUS_PACKAGE_NAME = "@sous-io/sous";

/** The package managers the worktree script can run. */
const SCRIPT_MANAGERS: readonly ScriptPackageManager[] = ["npm", "pnpm", "yarn", "bun"];

/** The flag that answers every overwrite question. */
const OVERWRITE_ANSWERED_BY = "--yes (with --overwrite, replaces every existing file without asking)";

/** The package manager the script runs, and the package script that runs after its install. */
export interface ScriptManager {
    /** `null` for a project without a `package.json`. */
    readonly manager: ScriptPackageManager | null;
    /** The package script the manager runs after an install, with a `package.json`. */
    readonly afterInstallScript?: string;
}

/** Whether the worktree setup can be installed for a project, and if not, why. */
export type HooksSupport = { readonly supported: true; readonly run: ScriptManager } | { readonly supported: false; readonly reason: string; readonly manual: readonly string[] };

/** The real path of a directory, or the path itself when it cannot be resolved. */
function real(directory: string): string {
    try {
        return fs.realpathSync(directory);
    } catch {
        return path.resolve(directory);
    }
}

/** The git runner, when the git plugin is loaded. */
function gitOf(ctx: Context): GitRunner | undefined {
    return ctx.services.has("git.runner") ? (ctx.services.get("git.runner") as GitRunner) : undefined;
}

/**
 * The package manager the script runs: none without a `package.json`, otherwise the one that claims
 * the project.
 *
 * @throws ConfigError when there is a `package.json` but no package-manager plugin claims the project.
 */
export async function planRun(ctx: Context, root: string): Promise<ScriptManager> {
    if (!fs.existsSync(path.join(root, "package.json"))) {
        return { manager: null };
    }

    const owner = await ownerOf(root, ctx.entities.list("package-manager"), ctx);
    const id = owner?.detection.id.split(/[@-]/)[0] as ScriptPackageManager | undefined;

    if (owner === undefined || id === undefined || !SCRIPT_MANAGERS.includes(id)) {
        throw new ConfigError(`${root} has a package.json, but ${owner === undefined ? "no package-manager plugin claims the project" : `the worktree script cannot run ${owner.detection.id}`}, so sous cannot tell how the script should install the dependencies.`, {
            details: ["The script knows npm, pnpm, Yarn and Bun. Write the hooks by hand, or load a plugin for your package manager."],
        });
    }

    return { manager: id, afterInstallScript: owner.entity.afterInstallScript ?? "prepare" };
}

/**
 * Whether the setup can be installed: only when `.sous/` is at the top of the git repository, since
 * the hooks and the script run there.
 */
export async function hooksSupport(ctx: Context, root: string): Promise<HooksSupport> {
    const git = gitOf(ctx);
    const top = git === undefined ? undefined : await git.run(["rev-parse", "--show-toplevel"], { cwd: root, reject: false });

    if (top === undefined || top.exitCode !== 0 || top.stdout.trim() === "") {
        return {
            supported: false,
            reason: `${root} is not inside a git repository, so there is no checkout for the hooks to set up. Run 'git init' there first.`,
            manual: [],
        };
    }

    const topLevel = path.resolve(root, top.stdout.trim());

    if (real(topLevel) === real(root)) {
        return { supported: true, run: await planRun(ctx, root) };
    }

    const relative = path.relative(real(topLevel), real(root)).split(path.sep).join("/");

    return {
        supported: false,
        reason: `The git repository's top is ${topLevel}, but this project's .sous/ is in ${relative}/. Sous sets up hooks only for a project at the top of its repository, because the hooks, the install and the build would each run in a different folder.`,
        manual: [`Call 'sous build' from ${relative}/ in the repository's own post-checkout, post-merge and post-rewrite hooks.`],
    };
}

/** Where the hooks go, and whether `core.hooksPath` must be set to point git at them. */
export interface HooksFolderChoice {
    /** Relative to the project root, with `/` separators. */
    readonly folder: string;
    readonly setPath: boolean;
}

/**
 * The folder the hooks go in. A `core.hooksPath` the project set to a folder of its own is kept
 * (Husky's `.husky/_` means its `.husky/`); otherwise `.githooks/`, which git must be pointed at.
 * A setting that names a folder outside the project, or git's own `.git/hooks`, is not the
 * project's own, so it is replaced in this clone.
 */
export async function chooseHooksFolder(ctx: Context, root: string): Promise<HooksFolderChoice> {
    const git = gitOf(ctx)!;
    const current = (await git.run(["config", "core.hooksPath"], { cwd: root, reject: false })).stdout.trim();

    if (current === "") {
        return { folder: HOOKS_FOLDER, setPath: true };
    }

    const resolved = path.resolve(root, current.replace(/^~(?=$|[\\/])/, process.env.HOME ?? "~"));
    const relative = path.relative(real(root), real(resolved)).split(path.sep).join("/");

    if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative) || relative === ".git" || relative.startsWith(".git/")) {
        return { folder: HOOKS_FOLDER, setPath: true };
    }

    const folder = relative.endsWith(".husky/_") || relative === ".husky/_" ? relative.slice(0, -2) : relative;

    return { folder, setPath: false };
}

/** One file the setup writes. */
interface PlannedFile {
    /** Relative to the project root. */
    readonly relative: string;
    readonly contents: string;
    readonly executable: boolean;
}

/**
 * Whether to replace an existing file: yes under `yes` or in a dry run, else the user's answer.
 *
 * @throws NonInteractiveError when it has to ask and cannot, naming `--yes`.
 */
async function askOverwrite(ctx: Context, relative: string, yes: boolean, dryRun: boolean): Promise<boolean> {
    if (yes || dryRun) {
        return true;
    }

    return ctx.prompter.confirm({
        message: `Replace ${relative}? It already exists, and differs from the file sous would write.`,
        default: true,
        answeredBy: OVERWRITE_ANSWERED_BY,
    });
}

/** Options for {@link installWorktreeSetup}. */
export interface WorktreeSetupOptions {
    readonly parts: WorktreeSetupParts;
    readonly pullHooks?: boolean;
    readonly overwrite?: boolean;
    readonly yes?: boolean;
    readonly dryRun: boolean;
}

/** The note beside one file in the report. */
function changeNote(change: HookFileChange["change"], relative: string, dryRun: boolean): string | undefined {
    switch (change) {
        case "overwritten":
            return dryRun ? "would replace the file that is there" : "replaced the file that was there";
        case "kept":
            return relative.startsWith(".sous/") || relative === WORKTREE_SCRIPT ? "kept, because it already exists" : `kept, because it already exists; it should run 'node ${WORKTREE_SCRIPT} <the hook's name> "$@"'`;
        default:
            return undefined;
    }
}

/**
 * Writes the worktree setup (or, with `parts: "script"`, only the script): plans every file, asks
 * about each existing one that `overwrite` would replace, then writes. Nothing is written before
 * every question is answered.
 *
 * @throws ConfigError where the setup is not supported, and NonInteractiveError when it has to ask and cannot.
 */
export async function installWorktreeSetup(ctx: Context, root: string, options: WorktreeSetupOptions): Promise<{ result: InitHooksResult; outputs: IntentOutput<InitHooksResult>[] }> {
    const { dryRun, parts } = options;
    const support = await hooksSupport(ctx, root);

    if (!support.supported) {
        return { result: { installed: false, root, reason: support.reason, manual: support.manual, dryRun }, outputs: [] };
    }

    const { manager, afterInstallScript } = support.run;
    const choice = parts === "all" ? await chooseHooksFolder(ctx, root) : undefined;
    const hooksFolder = choice?.folder ?? HOOKS_FOLDER;
    const hooks: GitHookName[] = parts === "script" ? [] : DEFAULT_HOOKS.filter((hook) => options.pullHooks !== false || !PULL_HOOKS.includes(hook));
    const packageScripts = manager === null ? { scripts: {}, dependsOnSous: false } : readPackageScripts(root, SOUS_PACKAGE_NAME);
    const build = buildCommand(manager, packageScripts.scripts, packageScripts.dependsOnSous);
    const planned: PlannedFile[] = [
        {
            relative: WORKTREE_SCRIPT,
            contents: worktreeScript({ manager, build, copy: DEFAULT_COPY, agentFiles: DEFAULT_AGENT_FILES, hooksFolder }),
            executable: true,
        },
        ...hooks.map((hook) => ({ relative: `${hooksFolder}/${hook}`, contents: hookFile(hook), executable: true })),
        ...(parts === "all" ? [{ relative: `.sous/${SETTINGS_LAYER}`, contents: settingsLayer(), executable: false }] : []),
    ];

    // Plan and ask first, so a "no" or a missing flag writes nothing.
    const decided: Array<{ file: PlannedFile; change: HookFileChange["change"] }> = [];

    for (const file of planned) {
        const absolute = path.join(root, file.relative);
        const existing = fs.existsSync(absolute) ? fs.readFileSync(absolute, "utf8") : undefined;
        const change: HookFileChange["change"] =
            existing === undefined ? "created" : existing === file.contents ? "unchanged" : options.overwrite === true && (await askOverwrite(ctx, file.relative, options.yes === true, dryRun)) ? "overwritten" : "kept";

        decided.push({ file, change });
    }

    const pkg = parts === "all" && manager !== null ? planHooksPackageJson(root, afterInstallScript!, composeAfterInstall) : undefined;

    if (!dryRun) {
        for (const { file, change } of decided) {
            if (change === "created" || change === "overwritten") {
                const absolute = path.join(root, file.relative);

                fs.mkdirSync(path.dirname(absolute), { recursive: true });
                fs.writeFileSync(absolute, file.contents, "utf8");

                if (file.executable) {
                    fs.chmodSync(absolute, 0o755);
                }
            }
        }

        if (pkg?.contents !== undefined) {
            fs.writeFileSync(pkg.file, pkg.contents, "utf8");
        }

        if (choice?.setPath === true) {
            await gitOf(ctx)!.run(["config", "core.hooksPath", hooksFolder], { cwd: root });
        }
    }

    ctx.reporter.operationStart(parts === "script" ? "Writing the worktree script" : "Setting up new checkouts");

    for (const { file, change } of decided) {
        const note = changeNote(change, file.relative, dryRun);
        const operation = change === "unchanged" || change === "kept" ? (change === "kept" ? "skipped" : "unchanged") : dryRun ? "would-write" : "written";

        ctx.reporter.operation(operation, file.relative, note === undefined ? {} : { note });
    }

    if (pkg?.contents !== undefined) {
        ctx.reporter.operation(dryRun ? "would-write" : "written", "package.json", { note: `${dryRun ? "would set" : "set"} the "${pkg.script.name}" script: ${pkg.script.text}` });
    }

    const result: Extract<InitHooksResult, { installed: true }> = {
        installed: true,
        root,
        parts,
        ...(parts === "all" ? { hooksFolder } : {}),
        hooks,
        hooksPathSet: choice?.setPath === true,
        files: [...decided.map(({ file, change }) => ({ file: path.join(root, file.relative), change })), ...(pkg?.contents === undefined ? [] : [{ file: pkg.file, change: "updated" as const }])],
        ...(manager === null ? {} : { manager }),
        buildCommand: build.join(" "),
        ...(pkg === undefined || pkg.script.text === "" ? {} : { script: { name: pkg.script.name, text: pkg.script.text } }),
        dryRun,
    };

    return { result, outputs: [summary(result)] };
}

/** The closing output: what was set up, carrying the result. */
function summary(result: Extract<InitHooksResult, { installed: true }>): IntentOutput<InitHooksResult> {
    const would = (done: string, planned: string) => (result.dryRun ? planned : done);

    return new IntentOutput<InitHooksResult>({
        title: result.parts === "script" ? "Worktree script" : "New checkouts",
        result: new VariableSet([
            { label: "Script", value: WORKTREE_SCRIPT, detail: `installs with ${result.manager ?? "no package manager"}, builds with '${result.buildCommand}'` },
            ...(result.parts === "script"
                ? []
                : [
                      { label: "Hooks", value: result.hooks.join(", "), detail: `in ${result.hooksFolder}/` },
                      {
                          label: "core.hooksPath",
                          value: result.hooksFolder!,
                          detail: result.hooksPathSet ? would("set in this clone", "would be set in this clone") : "already set by the project, left as it is",
                      },
                      ...(result.script === undefined ? [] : [{ label: "Package script", value: `${result.script.name}: ${result.script.text}`, detail: "sets up a fresh clone on its first install" }]),
                      { label: "Claude Code", value: `.sous/${SETTINGS_LAYER}`, detail: "the next build adds a SessionStart hook and ~/worktrees to .claude/settings.json" },
                  ]),
        ]),
        data: result,
    });
}

/** Runs the intent. */
export async function handle(input: InitHooksInput, ctx: Context): Promise<IntentOutputs<InitHooksResult>> {
    const dryRun = input.dryRun === true;
    const root = path.resolve(ctx.cwd, input.directory ?? ctx.project?.root ?? ".");

    if (!dryRun && ctx.services.get("config-files.loader").findMain(sousDirFor(root)) === undefined) {
        throw new ConfigError(`${root} is not set up for sous, so a hook that runs 'sous build' there would fail.`, {
            details: ["Run 'sous init --hooks' there instead; it sets the project up and installs the hooks."],
        });
    }

    if (input.install !== undefined) {
        ctx.reporter.warn(`--${input.install ? "" : "no-"}install no longer does anything: the hooks are on as soon as they are written, without an install.`);
    }

    const { result, outputs } = await installWorktreeSetup(ctx, root, { parts: "all", ...pick(input), dryRun });

    if (!result.installed) {
        throw new ConfigError(`Sous did not install the git hooks. ${result.reason}`, { details: [...result.manual] });
    }

    return new IntentOutputs<InitHooksResult>(outputs);
}

/** The options an input passes on. */
function pick(input: { pullHooks?: boolean; overwrite?: boolean; yes?: boolean }): Pick<WorktreeSetupOptions, "pullHooks" | "overwrite" | "yes"> {
    return {
        ...(input.pullHooks === undefined ? {} : { pullHooks: input.pullHooks }),
        ...(input.overwrite === undefined ? {} : { overwrite: input.overwrite }),
        ...(input.yes === undefined ? {} : { yes: input.yes }),
    };
}

export default handle;
