/**
 * `sous doctor`'s check that a project's git hooks are on in this clone.
 *
 * `sous init hooks` commits the hooks in `.githooks/`, but git runs them only once the clone's own
 * `core.hooksPath` points there, and a clone does not copy that setting. The worktree script sets it
 * on its first run (a fresh clone's first install runs it); until then the hooks are off. That is
 * the only thing this check reports. A project without a `.githooks/` folder gets no message, and the
 * fix only sets `core.hooksPath`: it never writes a hook file.
 */

import fs from "node:fs";
import path from "node:path";
import type { Context } from "@sous-io/sous-plugin-api";
import type { GitRunner } from "@sous-io/sous-plugin-git/types";
import { DOCTOR_CHECK_ORDER, type DoctorCheckEntity, type DoctorCheckResult } from "@sous-io/sous-plugin-doctor";
import { HOOKS_FOLDER } from "./hooks.js";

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

/** What the check finds. */
export async function checkGitHooks(ctx: Context): Promise<DoctorCheckResult> {
    const root = ctx.project?.root;
    const git = gitOf(ctx);

    if (root === undefined || git === undefined || !fs.statSync(path.join(root, HOOKS_FOLDER), { throwIfNoEntry: false })?.isDirectory()) {
        return { status: "ok" };
    }

    const tracked = await git.run(["ls-files", "--", HOOKS_FOLDER], { cwd: root, reject: false });

    if (tracked.exitCode !== 0 || tracked.stdout.trim() === "") {
        return { status: "ok" };
    }

    const setting = (await git.run(["config", "core.hooksPath"], { cwd: root, reject: false })).stdout.trim();

    if (setting !== "" && real(path.resolve(root, setting)) === real(path.join(root, HOOKS_FOLDER))) {
        return { status: "ok" };
    }

    return {
        status: "problem",
        summary: `This project has git hooks in ${HOOKS_FOLDER}/, but they are off in this clone.`,
        details: [setting === "" ? "Git's core.hooksPath setting is not set in this clone, so git runs no hooks from the project." : `Git's core.hooksPath setting names ${setting}, so git runs the hooks there instead.`],
        fix: `Point git at ${HOOKS_FOLDER}/ in this clone`,
        hint: `Run 'git config core.hooksPath ${HOOKS_FOLDER}'.`,
    };
}

/** The check, at its reserved place. */
export const gitHooksCheck: DoctorCheckEntity = {
    id: "git-hooks",
    order: DOCTOR_CHECK_ORDER.gitHooks,
    description: "The project's git hooks are on in this clone",
    check: (ctx) => checkGitHooks(ctx),
    async fix(ctx) {
        await gitOf(ctx)!.run(["config", "core.hooksPath", HOOKS_FOLDER], { cwd: ctx.project!.root });

        return { summary: `Git runs the hooks in ${HOOKS_FOLDER}/ in this clone.` };
    },
};
