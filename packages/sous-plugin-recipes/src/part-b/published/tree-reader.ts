/**
 * Reading the files of one repository tree, from either place a repository's files can be: a working
 * tree on disk, or a commit (a tag, a branch, a hash) in the git object store, read without a
 * checkout. Both answer the same questions, so the code describing what a repository publishes reads
 * a release's working tree and an old tag the same way.
 *
 * Paths are relative to the repository root, with forward slashes.
 */

import fs from "node:fs";
import path from "node:path";
import { ConfigError } from "@sous-io/sous-plugin-api";
import type { GitRunner } from "@sous-io/sous-plugin-git/types";
import type { TreeReader } from "../../types.js";

/** A path relative to the root, with forward slashes and no `./` or trailing slash. */
export function normalizeTreePath(relativePath: string): string {
    const posix = relativePath.split(path.sep).join("/");
    const normalized = path.posix.normalize(posix === "" ? "." : posix).replace(/\/+$/, "");

    return normalized === "." ? "" : normalized.replace(/^\.\//, "");
}

/** Whether a normalized path is `prefix` or below it. */
function isBelow(file: string, prefix: string): boolean {
    return prefix === "" || file === prefix || file.startsWith(`${prefix}/`);
}

// --- The working tree ---------------------------------------------------------------------------

/**
 * Reads a working tree on disk. Every answer is read when asked, so a file written after the reader
 * was made is seen.
 *
 * ```ts
 * const reader = workingTreeReader("/work/widget");
 * reader.isFile(".sous/sous.repo.yaml"); // -> true
 * await reader.readText("recipes/review/checklist/sous.recipe.yaml"); // -> "name: checklist\n..."
 * ```
 */
export function workingTreeReader(root: string): TreeReader {
    const resolvedRoot = path.resolve(root);
    const absolute = (relativePath: string) => path.join(resolvedRoot, ...normalizeTreePath(relativePath).split("/").filter(Boolean));
    const stat = (relativePath: string) => {
        try {
            return fs.statSync(absolute(relativePath));
        } catch {
            return undefined;
        }
    };

    const readText = async (relativePath: string): Promise<string | undefined> => {
        try {
            return await fs.promises.readFile(absolute(relativePath), "utf8");
        } catch {
            return undefined;
        }
    };

    return {
        root: resolvedRoot,
        label: resolvedRoot,
        nameOf: (relativePath) => absolute(relativePath),
        isFile: (relativePath) => stat(relativePath)?.isFile() === true,
        isDirectory: (relativePath) => stat(relativePath)?.isDirectory() === true,
        readText,
        async readTexts(paths) {
            const texts = new Map<string, string>();

            for (const file of paths) {
                const text = await readText(file);

                if (text !== undefined) {
                    texts.set(normalizeTreePath(file), text);
                }
            }

            return texts;
        },
        listFiles(relativeDir = "") {
            const start = normalizeTreePath(relativeDir);
            const files: string[] = [];
            const walk = (dir: string): void => {
                let entries: fs.Dirent[];

                try {
                    entries = fs.readdirSync(absolute(dir), { withFileTypes: true });
                } catch {
                    return;
                }

                for (const entry of entries) {
                    if (entry.name === ".git") {
                        continue;
                    }

                    const child = dir === "" ? entry.name : `${dir}/${entry.name}`;

                    if (entry.isDirectory()) {
                        walk(child);
                    } else if (entry.isFile()) {
                        files.push(child);
                    }
                }
            };

            walk(start);

            return files.sort();
        },
    };
}

// --- A commit in the git object store -----------------------------------------------------------

/** One file of a commit's tree. */
interface TreeBlob {
    readonly object: string;
}

/**
 * Reads the tree of a commit from the git object store of the repository at `root`, with no
 * checkout: one `git ls-tree` lists every file when the reader is made, and file contents are read
 * with `git cat-file --batch`, several in one process.
 *
 * ```ts
 * const reader = await gitTreeReader(git, "/work/widget", "review/checklist@1.2.0");
 * reader.isFile("sous.repo.yaml"); // -> true, as the tag's commit has it
 * ```
 *
 * @throws ConfigError when `ref` names no commit in that repository.
 */
export async function gitTreeReader(git: GitRunner, root: string, ref: string): Promise<TreeReader> {
    const resolvedRoot = path.resolve(root);
    const listing = await git.run(["ls-tree", "-r", "-z", "--full-tree", `${ref}^{tree}`], { cwd: resolvedRoot, reject: false });

    if (listing.exitCode !== 0) {
        throw new ConfigError(`Sous could not read the files of '${ref}' in the repository at ${resolvedRoot}.\n  ${listing.stderr.trim() || "git listed nothing."}`);
    }

    const files = new Map<string, TreeBlob>();
    const directories = new Set<string>([""]);

    for (const line of listing.stdout.split("\0")) {
        // `<mode> <type> <object>\t<path>`; a submodule is a commit, not a file.
        const match = /^(\d+) (\w+) ([0-9a-f]+)\t(.*)$/s.exec(line);

        if (match === null || match[2] !== "blob") {
            continue;
        }

        const file = match[4]!;

        files.set(file, { object: match[3]! });

        for (let slash = file.lastIndexOf("/"); slash > 0; slash = file.lastIndexOf("/", slash - 1)) {
            directories.add(file.slice(0, slash));
        }
    }

    const readTexts = async (paths: readonly string[]): Promise<Map<string, string>> => {
        const wanted = paths.map(normalizeTreePath).filter((file) => files.has(file));
        const texts = new Map<string, string>();

        if (wanted.length === 0) {
            return texts;
        }

        const input = `${wanted.map((file) => files.get(file)!.object).join("\n")}\n`;
        const result = await git.run(["cat-file", "--batch"], { cwd: resolvedRoot, input });
        // Each object: `<object> blob <size>\n<content>\n`; the runner removes the last newline.
        const output = Buffer.from(`${result.stdout}\n`, "utf8");
        let offset = 0;

        for (const file of wanted) {
            const headerEnd = output.indexOf(0x0a, offset);
            const header = output.subarray(offset, headerEnd).toString("utf8");
            const size = Number(/ blob (\d+)$/.exec(header)?.[1]);

            /* c8 ignore next 3: git always answers a blob ls-tree listed */
            if (!Number.isInteger(size)) {
                throw new ConfigError(`git could not read '${file}' at '${ref}' in ${resolvedRoot}: ${header}`);
            }

            texts.set(file, output.subarray(headerEnd + 1, headerEnd + 1 + size).toString("utf8"));
            offset = headerEnd + 1 + size + 1;
        }

        return texts;
    };

    return {
        root: resolvedRoot,
        label: `${resolvedRoot} at '${ref}'`,
        nameOf: (relativePath) => `${ref}:${normalizeTreePath(relativePath)}`,
        isFile: (relativePath) => files.has(normalizeTreePath(relativePath)),
        isDirectory: (relativePath) => directories.has(normalizeTreePath(relativePath)),
        async readText(relativePath) {
            return (await readTexts([relativePath])).get(normalizeTreePath(relativePath));
        },
        readTexts,
        listFiles(relativeDir = "") {
            const start = normalizeTreePath(relativeDir);

            return [...files.keys()].filter((file) => isBelow(file, start) && file !== start).sort();
        },
    };
}
