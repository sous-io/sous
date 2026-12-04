/**
 * `recipes.finder`: the one place recipe paths are expanded and namespaces inferred.
 *
 * A path is a folder or a glob pattern, relative to a root (a project, or a repository checkout).
 * Each folder it matches is a recipe when it holds a recipe manifest; a folder that does not is
 * searched for recipe folders beneath it, never inside a recipe, `node_modules` or a folder whose
 * name starts with a dot.
 *
 * A recipe's namespace is the one its manifest names. A manifest that names none gets the first
 * of: the nearest `sous.namespace.yaml` above the recipe that sets a `name`; the first folder
 * under the path that found it; the sous config's `name`; the nearest `package.json` name without
 * its npm scope; the repository name of the git `origin` remote; the root folder's name. Every
 * search stops at the root, and every inferred name is kebab-cased.
 */

import fs from "node:fs";
import path from "node:path";
import type { FormatsManifests, NamespaceManifest, RecipeManifest } from "@sous-io/sous-plugin-formats/types";
import type { HostGlobs } from "@sous-io/sous-plugin-host/types";
import type { CoveredRecipeFolder, FoundNamespaceFile, FoundRecipe, InferredNamespace, RecipeFindOptions, RecipeFindResult, RecipesFinder } from "../../types.js";
import { messageOf, sortKeys } from "../support.js";

/** What the finder reads through. */
export interface FinderDeps {
    readonly manifests: FormatsManifests;
    readonly globs: Pick<HostGlobs, "matchSync" | "hasGlob" | "staticBase" | "compareBytewise">;
    /** The URL of a git remote of the repository holding a folder, or `undefined`. */
    readonly remoteUrl?: (cwd: string, remote: string) => Promise<string | undefined>;
}

/** Folder names never searched for recipes. */
const NEVER_SEARCHED = new Set(["node_modules"]);

/**
 * A name as a namespace: lowercase kebab-case, starting with a letter; `undefined` when nothing of
 * it is left.
 *
 * ```ts
 * kebabName("Acme Widget"); // "acme-widget"
 * kebabName("reviewHelpers"); // "review-helpers"
 * kebabName("2024"); // undefined
 * ```
 */
export function kebabName(name: string): string | undefined {
    const kebab = name
        .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^[^a-z]+/, "")
        .replace(/-+$/, "");

    return kebab === "" ? undefined : kebab;
}

/**
 * An npm package name without its scope: `@acme/widget` gives `widget`.
 */
export function withoutNpmScope(name: string): string {
    return name.startsWith("@") && name.includes("/") ? name.slice(name.indexOf("/") + 1) : name;
}

/**
 * The repository name a git remote URL ends with: `git@github.com:acme/widget.git` gives `widget`.
 */
export function repositoryNameOfUrl(url: string): string | undefined {
    const trimmed = url.trim().replace(/\/+$/, "").replace(/\.git$/, "");
    const last = trimmed.split(/[/:\\]/).pop();

    return last === undefined || last === "" ? undefined : last;
}

/** The folders from `dir` up to `root`, both included, nearest first; just `root` when `dir` is outside it. */
export function foldersUpTo(dir: string, root: string): string[] {
    const folders: string[] = [];
    const top = path.resolve(root);
    let current = path.resolve(dir);

    if (path.relative(top, current).startsWith("..") || path.isAbsolute(path.relative(top, current))) {
        return [top];
    }

    for (;;) {
        folders.push(current);

        if (current === top) {
            return folders;
        }

        const parent = path.dirname(current);

        if (parent === current) {
            return folders;
        }

        current = parent;
    }
}

/** The namespace files one search read, by folder: `null` when a folder has none or it could not be read. */
type NamespaceFileCache = Map<string, Promise<FoundNamespaceFile | null>>;

/**
 * `recipes.finder`. Nothing is kept between calls: every call reads the working tree as it is now.
 */
export class RecipeFinder implements RecipesFinder {
    constructor(private readonly deps: FinderDeps) {}

    async expand(root: string, paths: readonly string[]): Promise<CoveredRecipeFolder[]> {
        const found = new Map<string, CoveredRecipeFolder>();

        for (const written of paths) {
            const pattern = written.trim();

            if (pattern === "") {
                continue;
            }

            const absolute = path.resolve(root, pattern);
            const base = this.deps.globs.hasGlob(pattern) ? path.resolve(root, this.deps.globs.staticBase(pattern)) : absolute;
            const matched = this.deps.globs.hasGlob(pattern)
                ? this.deps.globs.matchSync(toPosix(pattern), { cwd: root, absolute: true, onlyFiles: false })
                : [absolute];

            for (const folder of matched) {
                for (const dir of this.recipeFoldersAt(path.resolve(folder))) {
                    if (!found.has(dir)) {
                        found.set(dir, { dir, base, path: written });
                    }
                }
            }
        }

        return [...found.values()].sort((left, right) => this.deps.globs.compareBytewise(left.dir, right.dir));
    }

    namespaceOf(folder: CoveredRecipeFolder, manifest: RecipeManifest, options: Pick<RecipeFindOptions, "root" | "configName">): Promise<InferredNamespace> {
        return this.inferNamespace(folder, manifest, options, new Map(), []);
    }

    /** {@link namespaceOf}, reading namespace files through one search's cache, and noting the ones that could not be read. */
    private async inferNamespace(
        folder: CoveredRecipeFolder,
        manifest: RecipeManifest,
        options: Pick<RecipeFindOptions, "root" | "configName">,
        cache: NamespaceFileCache,
        problems: string[],
    ): Promise<InferredNamespace> {
        if (manifest.namespace !== undefined) {
            return { namespace: manifest.namespace, from: "manifest" };
        }

        const above = foldersUpTo(path.dirname(folder.dir), options.root);

        // 1. The nearest `sous.namespace.yaml` above the recipe that sets a `name`.
        for (const dir of above) {
            const file = await this.namespaceFileIn(dir, cache, problems);
            const name = file?.manifest.name === undefined ? undefined : kebabName(file.manifest.name);

            if (file !== null && name !== undefined) {
                return { namespace: name, from: "namespace-file", file: file.file };
            }
        }

        // 2. The first folder under the path that found it, when the recipe is not directly in it.
        const relative = path.relative(folder.base, folder.dir);
        const segments = relative.split(path.sep).filter((segment) => segment !== "");

        if (!relative.startsWith("..") && !path.isAbsolute(relative) && segments.length > 1) {
            const name = kebabName(segments[0]!);

            if (name !== undefined) {
                return { namespace: name, from: "folder" };
            }
        }

        // 3. The sous config's `name`.
        const configName = options.configName === undefined ? undefined : kebabName(options.configName);

        if (configName !== undefined) {
            return { namespace: configName, from: "config-name" };
        }

        // 4. The nearest `package.json` name, without its npm scope.
        for (const dir of above) {
            const file = path.join(dir, "package.json");
            const name = packageName(file);
            const kebab = name === undefined ? undefined : kebabName(withoutNpmScope(name));

            if (kebab !== undefined) {
                return { namespace: kebab, from: "package-json", file };
            }
        }

        // 5. The repository name of the git `origin` remote.
        const origin = await this.originName(options.root);

        if (origin !== undefined) {
            return { namespace: origin, from: "git-origin" };
        }

        // 6. The root folder's name.
        return { namespace: kebabName(path.basename(path.resolve(options.root))) ?? "project", from: "project-folder" };
    }

    async find(options: RecipeFindOptions): Promise<RecipeFindResult> {
        const folders = await this.expand(options.root, options.paths);
        const problems: string[] = [];
        const cache: NamespaceFileCache = new Map();
        const byKey = new Map<string, FoundRecipe>();

        for (const folder of folders) {
            let read;

            try {
                read = await this.deps.manifests.readRecipe(folder.dir);
            } catch (error) {
                problems.push(`Sous could not read the recipe manifest in ${folder.dir}, so that recipe is left out: ${messageOf(error)}`);
                continue;
            }

            if (read === undefined) {
                continue;
            }

            const inferred = await this.inferNamespace(folder, read.manifest, options, cache, problems);
            const key = `${inferred.namespace}/${read.manifest.name}`;
            const earlier = byKey.get(key);

            if (earlier !== undefined) {
                problems.push(`Two recipes are both ${key}, in ${earlier.dir} and in ${folder.dir}; only the first is used. Give one of them another name or namespace.`);
                continue;
            }

            byKey.set(key, {
                ...folder,
                key,
                namespace: inferred.namespace,
                name: read.manifest.name,
                manifestFile: read.path,
                manifest: read.manifest,
                namespaceFrom: inferred.from,
                ...(inferred.file === undefined ? {} : { namespaceFile: inferred.file }),
            });
        }

        const namespaceFiles: FoundNamespaceFile[] = [];

        // Every namespace file between a recipe and the root, read or not by the inference.
        for (const folder of folders) {
            for (const dir of foldersUpTo(path.dirname(folder.dir), options.root)) {
                const file = await this.namespaceFileIn(dir, cache, problems);

                if (file !== null && !namespaceFiles.some((known) => known.file === file.file)) {
                    namespaceFiles.push(file);
                }
            }
        }

        return {
            recipes: sortKeys(byKey.keys()).map((key) => byKey.get(key)!),
            namespaceFiles: namespaceFiles.sort((left, right) => this.deps.globs.compareBytewise(left.file, right.file)),
            problems,
        };
    }

    /** The recipe folders at a matched path: the path itself when it is a recipe, else every recipe beneath it. */
    private recipeFoldersAt(folder: string): string[] {
        if (!isDirectory(folder)) {
            return [];
        }

        if (this.deps.manifests.find(folder, "recipe") !== undefined) {
            return [folder];
        }

        const found: string[] = [];
        let entries: fs.Dirent[];

        try {
            entries = fs.readdirSync(folder, { withFileTypes: true });
        } catch {
            return found;
        }

        for (const entry of entries.sort((left, right) => this.deps.globs.compareBytewise(left.name, right.name))) {
            if (entry.name.startsWith(".") || NEVER_SEARCHED.has(entry.name)) {
                continue;
            }

            const child = path.join(folder, entry.name);

            if (entry.isDirectory() || (entry.isSymbolicLink() && isDirectory(child))) {
                found.push(...this.recipeFoldersAt(child));
            }
        }

        return found;
    }

    /**
     * The `sous.namespace.yaml` in one folder, read once per search. One that cannot be read counts
     * as none, and is noted once in `problems`.
     */
    private namespaceFileIn(dir: string, cache: NamespaceFileCache, problems: string[]): Promise<FoundNamespaceFile | null> {
        let read = cache.get(dir);

        if (read === undefined) {
            read = this.deps.manifests.readNamespace(dir).then(
                (found) => (found === undefined ? null : { file: found.path, dir, manifest: found.manifest as NamespaceManifest }),
                (error: unknown) => {
                    problems.push(`Sous could not read the namespace file in ${dir}, so it is left out: ${messageOf(error)}`);

                    return null;
                },
            );
            cache.set(dir, read);
        }

        return read;
    }

    /** The kebab-cased repository name of the git `origin` remote of the root, when there is one. */
    private async originName(root: string): Promise<string | undefined> {
        if (this.deps.remoteUrl === undefined) {
            return undefined;
        }

        try {
            const url = await this.deps.remoteUrl(root, "origin");
            const name = url === undefined ? undefined : repositoryNameOfUrl(url);

            return name === undefined ? undefined : kebabName(name);
        } catch {
            return undefined;
        }
    }
}

/** Whether a path is a directory, after links are followed. */
function isDirectory(file: string): boolean {
    try {
        return fs.statSync(file).isDirectory();
    } catch {
        return false;
    }
}

/** A path with `/` separators, for a glob. */
function toPosix(pattern: string): string {
    return pattern.split(path.sep).join("/");
}

/** The `name` of a `package.json`, or `undefined` when there is none or it cannot be read. */
function packageName(file: string): string | undefined {
    try {
        const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { name?: unknown };

        return typeof parsed.name === "string" && parsed.name.trim() !== "" ? parsed.name.trim() : undefined;
    } catch {
        return undefined;
    }
}
