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
import { gitObjectId } from "./contents.js";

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

    const reader: TreeReader = {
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
        childDirectories(relativeDir) {
            let entries: fs.Dirent[];

            try {
                entries = fs.readdirSync(absolute(relativeDir), { withFileTypes: true });
            } catch {
                return [];
            }

            return entries
                .filter((entry) => entry.name !== ".git" && (entry.isDirectory() || (entry.isSymbolicLink() && stat(`${normalizeTreePath(relativeDir)}/${entry.name}`)?.isDirectory() === true)))
                .map((entry) => entry.name);
        },
        async objectIds(relativeDir) {
            const start = normalizeTreePath(relativeDir);
            const ids = new Map<string, string>();

            for (const file of reader.listFiles(start)) {
                ids.set(start === "" ? file : file.slice(start.length + 1), gitObjectId(await fs.promises.readFile(absolute(file))));
            }

            return ids;
        },
    };

    return reader;
}

// --- A commit in the git object store -----------------------------------------------------------

/** Every file of one commit's tree, with the object holding each, and every directory. */
export interface TreeListing {
    /** Each file's path, relative to the root, and its object id. */
    readonly files: ReadonlyMap<string, string>;
    /** Every directory, `""` (the root) included. */
    readonly directories: ReadonlySet<string>;
}

/**
 * Lists the tree of a commit with one `git ls-tree`, reading no file contents: in a repository
 * fetched without them, the listing is all there is until they are fetched.
 *
 * ```ts
 * const listing = await listTree(git, "/work/widget", "review/checklist@1.2.0");
 * listing.files.get("sous.repo.yaml"); // -> "9f3fa5bb..."
 * ```
 *
 * @throws ConfigError when `ref` names no commit in that repository.
 */
export async function listTree(git: GitRunner, root: string, ref: string): Promise<TreeListing> {
    const listing = await git.run(["ls-tree", "-r", "-z", "--full-tree", `${ref}^{tree}`], { cwd: root, reject: false });

    if (listing.exitCode !== 0) {
        throw new ConfigError(`Sous could not read the files of '${ref}' in the repository at ${root}.\n  ${listing.stderr.trim() || "git listed nothing."}`);
    }

    const files = new Map<string, string>();
    const directories = new Set<string>([""]);

    for (const line of listing.stdout.split("\0")) {
        // `<mode> <type> <object>\t<path>`; a submodule is a commit, not a file.
        const match = /^(\d+) (\w+) ([0-9a-f]+)\t(.*)$/s.exec(line);

        if (match === null || match[2] !== "blob") {
            continue;
        }

        const file = match[4]!;

        files.set(file, match[3]!);

        for (let slash = file.lastIndexOf("/"); slash > 0; slash = file.lastIndexOf("/", slash - 1)) {
            directories.add(file.slice(0, slash));
        }
    }

    return { files, directories };
}

/**
 * Reads objects' texts with one `git cat-file --batch`, keyed by object id.
 *
 * ```ts
 * await readObjects(git, "/work/widget", ["9f3fa5bb..."]); // -> Map { "9f3fa5bb..." => "name: widget\n..." }
 * ```
 */
export async function readObjects(git: GitRunner, root: string, objects: readonly string[]): Promise<Map<string, string>> {
    const wanted = [...new Set(objects)];
    const texts = new Map<string, string>();

    if (wanted.length === 0) {
        return texts;
    }

    const result = await git.run(["cat-file", "--batch"], { cwd: root, input: `${wanted.join("\n")}\n` });
    // Each object: `<object> blob <size>\n<content>\n`; the runner removes the last newline.
    const output = Buffer.from(`${result.stdout}\n`, "utf8");
    let offset = 0;

    for (const object of wanted) {
        const headerEnd = output.indexOf(0x0a, offset);
        const header = output.subarray(offset, headerEnd).toString("utf8");
        const size = Number(/ blob (\d+)$/.exec(header)?.[1]);

        /* c8 ignore next 3: git always answers a blob ls-tree listed */
        if (!Number.isInteger(size)) {
            throw new ConfigError(`git could not read the object ${object} in ${root}: ${header}`);
        }

        texts.set(object, output.subarray(headerEnd + 1, headerEnd + 1 + size).toString("utf8"));
        offset = headerEnd + 1 + size + 1;
    }

    return texts;
}

/** What a reader over a listed tree is made from. */
export interface ListedTreeOptions {
    readonly root: string;
    readonly label: string;
    /** How a file is named in messages: `<ref>:<path>`. */
    readonly ref: string;
    readonly listing: TreeListing;
    /** The texts of objects, by id; a reader asks only for objects its listing holds. */
    readonly readObjects: (objects: readonly string[]) => Promise<Map<string, string>>;
}

/**
 * A reader over a listed tree, its file contents read through `readObjects`: from git when the
 * objects are there, or from texts already read.
 */
export function listedTreeReader(options: ListedTreeOptions): TreeReader {
    const { files, directories } = options.listing;
    const readTexts = async (paths: readonly string[]): Promise<Map<string, string>> => {
        const wanted = paths.map(normalizeTreePath).filter((file) => files.has(file));
        const objects = await options.readObjects(wanted.map((file) => files.get(file)!));
        const texts = new Map<string, string>();

        for (const file of wanted) {
            const text = objects.get(files.get(file)!);

            if (text !== undefined) {
                texts.set(file, text);
            }
        }

        return texts;
    };

    return {
        root: options.root,
        label: options.label,
        nameOf: (relativePath) => `${options.ref}:${normalizeTreePath(relativePath)}`,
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
        childDirectories(relativeDir) {
            const parent = normalizeTreePath(relativeDir);

            return [...directories]
                .filter((dir) => dir !== "" && (parent === "" ? !dir.includes("/") : dir.startsWith(`${parent}/`) && !dir.slice(parent.length + 1).includes("/")))
                .map((dir) => dir.slice(dir.lastIndexOf("/") + 1));
        },
        async objectIds(relativeDir) {
            const start = normalizeTreePath(relativeDir);
            const ids = new Map<string, string>();

            for (const [file, object] of files) {
                if (start === "" || file.startsWith(`${start}/`)) {
                    ids.set(start === "" ? file : file.slice(start.length + 1), object);
                }
            }

            return ids;
        },
    };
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
    const listing = await listTree(git, resolvedRoot, ref);

    return listedTreeReader({
        root: resolvedRoot,
        label: `${resolvedRoot} at '${ref}'`,
        ref,
        listing,
        readObjects: (objects) => readObjects(git, resolvedRoot, objects),
    });
}
