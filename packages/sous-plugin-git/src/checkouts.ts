/**
 * `git.checkouts`: the git checkout a directory is in, and its main checkout, read from the files
 * git writes. No git process runs, so this is cheap enough to ask before the config exists.
 */

import fs from "node:fs";
import path from "node:path";
import type { GitCheckout, GitCheckouts } from "./types.js";

/** The prefix of the one line in a linked worktree's (or a submodule's) `.git` file. */
const GITDIR_PREFIX = "gitdir:";

/** What a directory's `.git` entry is: a folder, a file, or nothing. */
function gitEntryKind(directory: string): "folder" | "file" | undefined {
    try {
        const stat = fs.statSync(path.join(directory, ".git"));

        return stat.isDirectory() ? "folder" : stat.isFile() ? "file" : undefined;
    } catch {
        return undefined;
    }
}

/** The text of a file, trimmed, or `undefined` when it cannot be read. */
function readTrimmed(file: string): string | undefined {
    try {
        return fs.readFileSync(file, "utf8").trim();
    } catch {
        return undefined;
    }
}

/**
 * The main checkout's root for a checkout whose `.git` is a file, or `undefined` when the file
 * does not point at a linked worktree (a submodule's `.git` file has no `commondir`).
 */
function mainRootOfLinked(root: string): string | undefined {
    const line = readTrimmed(path.join(root, ".git"))
        ?.split(/\r?\n/)
        .find((text) => text.startsWith(GITDIR_PREFIX));

    if (line === undefined) {
        return undefined;
    }

    const gitDir = path.resolve(root, line.slice(GITDIR_PREFIX.length).trim());
    const commonDir = readTrimmed(path.join(gitDir, "commondir"));

    if (commonDir === undefined || commonDir === "") {
        return undefined;
    }

    const common = path.resolve(gitDir, commonDir);

    return path.basename(common) === ".git" ? path.dirname(common) : common;
}

/**
 * The checkout holding `directory`, or `undefined` when none does. Walks up from the directory to
 * the nearest folder holding `.git`; a `.git` file that points into another repository's
 * `worktrees` folder makes it a linked worktree.
 *
 * ```ts
 * findCheckout("/work/sous-feature/apps/web");
 * // -> { root: "/work/sous-feature", isWorktree: true, mainRoot: "/work/sous",
 * //      mainPath: "/work/sous/apps/web" }
 * ```
 */
export function findCheckout(directory: string): GitCheckout | undefined {
    const start = path.resolve(directory);

    for (let current = start; ; current = path.dirname(current)) {
        const kind = gitEntryKind(current);

        if (kind !== undefined) {
            const linkedMain = kind === "file" ? mainRootOfLinked(current) : undefined;
            const mainRoot = linkedMain ?? current;

            return {
                root: current,
                isWorktree: linkedMain !== undefined,
                mainRoot,
                mainPath: path.join(mainRoot, path.relative(current, start)),
            };
        }

        if (path.dirname(current) === current) {
            return undefined;
        }
    }
}

/** Makes the `git.checkouts` service, which caches each directory's answer for its lifetime. */
export function createGitCheckouts(): GitCheckouts {
    const cache = new Map<string, GitCheckout | undefined>();

    return {
        find(directory) {
            const key = path.resolve(directory);

            if (!cache.has(key)) {
                cache.set(key, findCheckout(key));
            }

            return cache.get(key);
        },
    };
}
