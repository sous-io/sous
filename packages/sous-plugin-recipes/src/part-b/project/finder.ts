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
 *
 * Everything is read through a `TreeReader`, so a project's working tree, a release's working tree
 * and a repository at a tag (read from the git object store) are searched by the same code.
 */

import path from "node:path";
import { describeIgnored, inFile } from "@sous-io/sous-plugin-formats";
import type { FormatParser, FormatsManifests, NamespaceManifest, RecipeManifest } from "@sous-io/sous-plugin-formats/types";
import type { HostGlobs } from "@sous-io/sous-plugin-host/types";
import type {
    CoveredRecipeFolder,
    FoundNamespaceFile,
    FoundRecipe,
    InferredNamespace,
    RecipeFindOptions,
    RecipeFindResult,
    RecipesFinder,
    TreeFindOptions,
    TreeReader,
} from "../../types.js";
import { normalizeTreePath, workingTreeReader } from "../published/tree-reader.js";
import { messageOf, sortKeys } from "../support.js";

/** What the finder reads through. */
export interface FinderDeps {
    readonly manifests: Pick<FormatsManifests, "find" | "parseText">;
    readonly recipeManifest: FormatParser<RecipeManifest>;
    readonly namespaceManifest: FormatParser<NamespaceManifest>;
    readonly globs: Pick<HostGlobs, "isMatch" | "hasGlob" | "staticBase" | "compareBytewise">;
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

/** The namespace files one search read, by folder (absolute): `null` when a folder has none or it could not be read. */
type NamespaceFileCache = Map<string, Promise<FoundNamespaceFile | null>>;

/** One search: the tree it reads, and what it has read so far. */
interface Search {
    readonly reader: TreeReader;
    readonly cache: NamespaceFileCache;
    readonly problems: string[];
}

/**
 * `recipes.finder`. Nothing is kept between calls: every call reads the tree as it is now.
 */
export class RecipeFinder implements RecipesFinder {
    constructor(private readonly deps: FinderDeps) {}

    expand(root: string, paths: readonly string[]): Promise<CoveredRecipeFolder[]> {
        return Promise.resolve(this.expandIn(workingTreeReader(root), paths));
    }

    namespaceOf(folder: CoveredRecipeFolder, manifest: RecipeManifest, options: Pick<RecipeFindOptions, "root" | "configName">): Promise<InferredNamespace> {
        return this.inferNamespace({ reader: workingTreeReader(options.root), cache: new Map(), problems: [] }, folder, manifest, options.configName);
    }

    find(options: RecipeFindOptions): Promise<RecipeFindResult> {
        return this.findIn(workingTreeReader(options.root), options);
    }

    async findIn(reader: TreeReader, options: TreeFindOptions): Promise<RecipeFindResult> {
        const folders = this.expandIn(reader, options.paths);
        const search: Search = { reader, cache: new Map(), problems: [] };
        const byKey = new Map<string, FoundRecipe>();

        for (const folder of folders) {
            let read;

            try {
                read = await this.readRecipe(reader, folder.dir);
            } catch (error) {
                search.problems.push(`Sous could not read the recipe manifest in ${reader.nameOf(relativeIn(reader, folder.dir))}, so that recipe is left out: ${messageOf(error)}`);
                continue;
            }

            /* c8 ignore next 3: the folder was listed because it holds a manifest */
            if (read === undefined) {
                continue;
            }

            const inferred = await this.inferNamespace(search, folder, read.manifest, options.configName);
            const key = `${inferred.namespace}/${read.manifest.name}`;
            const earlier = byKey.get(key);

            if (earlier !== undefined) {
                search.problems.push(
                    `Two recipes are both ${key}, in ${reader.nameOf(relativeIn(reader, earlier.dir))} and in ${reader.nameOf(relativeIn(reader, folder.dir))}; only the first is used. ` +
                        `Give one of them another name or namespace.`,
                );
                continue;
            }

            byKey.set(key, {
                ...folder,
                key,
                namespace: inferred.namespace,
                name: read.manifest.name,
                manifestFile: read.path,
                manifest: read.manifest,
                raw: read.raw,
                ...(read.warnings.length === 0 ? {} : { warnings: read.warnings }),
                namespaceFrom: inferred.from,
                ...(inferred.file === undefined ? {} : { namespaceFile: inferred.file }),
            });
        }

        const namespaceFiles: FoundNamespaceFile[] = [];

        // Every namespace file between a recipe and the root, read or not by the inference.
        for (const folder of folders) {
            for (const dir of foldersUpTo(path.dirname(folder.dir), reader.root)) {
                const file = await this.namespaceFileIn(search, dir);

                if (file !== null && !namespaceFiles.some((known) => known.file === file.file)) {
                    namespaceFiles.push(file);
                }
            }
        }

        return {
            recipes: sortKeys(byKey.keys()).map((key) => byKey.get(key)!),
            namespaceFiles: namespaceFiles.sort((left, right) => this.deps.globs.compareBytewise(left.file, right.file)),
            problems: search.problems,
        };
    }

    /** Every recipe folder the paths cover in a tree, bytewise by folder; a folder covered twice is listed once, under the first path. */
    private expandIn(reader: TreeReader, paths: readonly string[]): CoveredRecipeFolder[] {
        const found = new Map<string, CoveredRecipeFolder>();

        for (const written of paths) {
            const pattern = normalizeTreePath(written.trim());

            if (written.trim() === "") {
                continue;
            }

            const glob = this.deps.globs.hasGlob(pattern);
            const base = glob ? normalizeTreePath(this.deps.globs.staticBase(pattern).replace(/^\/+/, "")) : pattern;
            const matched = glob ? this.matchFolders(reader, pattern, base) : [pattern];

            for (const folder of matched) {
                for (const relativeDir of this.recipeFoldersAt(reader, folder)) {
                    const dir = absoluteIn(reader, relativeDir);

                    if (!found.has(dir)) {
                        found.set(dir, { dir, base: absoluteIn(reader, base), path: written });
                    }
                }
            }
        }

        return [...found.values()].sort((left, right) => this.deps.globs.compareBytewise(left.dir, right.dir));
    }

    /**
     * The folders under a glob pattern's static base that match it. A matched folder is not searched
     * further (the recipes beneath it are found from it); a folder whose name starts with a dot, and
     * `node_modules`, are never entered.
     */
    private matchFolders(reader: TreeReader, pattern: string, base: string): string[] {
        const depthOf = (text: string) => (text === "" ? 0 : text.split("/").length);
        const limit = pattern.includes("**") ? Number.POSITIVE_INFINITY : depthOf(pattern) - depthOf(base);
        const matched: string[] = [];

        const walk = (dir: string, depth: number): void => {
            for (const name of this.childDirectories(reader, dir)) {
                if (name.startsWith(".") || NEVER_SEARCHED.has(name)) {
                    continue;
                }

                const child = dir === "" ? name : `${dir}/${name}`;

                if (this.deps.globs.isMatch(child, pattern)) {
                    matched.push(child);
                } else if (depth + 1 < limit) {
                    walk(child, depth + 1);
                }
            }
        };

        if (reader.isDirectory(base)) {
            walk(base, 0);
        }

        return matched;
    }

    /** The recipe folders at a matched path: the path itself when it is a recipe, else every recipe beneath it. */
    private recipeFoldersAt(reader: TreeReader, folder: string): string[] {
        if (!reader.isDirectory(folder)) {
            return [];
        }

        if (this.deps.manifests.find(absoluteIn(reader, folder), "recipe", isFileIn(reader)) !== undefined) {
            return [folder];
        }

        const found: string[] = [];

        for (const name of this.childDirectories(reader, folder)) {
            if (name.startsWith(".") || NEVER_SEARCHED.has(name)) {
                continue;
            }

            found.push(...this.recipeFoldersAt(reader, folder === "" ? name : `${folder}/${name}`));
        }

        return found;
    }

    /** The names of the folders directly in a folder of the tree, bytewise. */
    private childDirectories(reader: TreeReader, dir: string): string[] {
        let names: string[];

        if (reader.childDirectories !== undefined) {
            names = reader.childDirectories(dir);
        } else {
            const prefix = dir === "" ? "" : `${dir}/`;
            const set = new Set<string>();

            for (const file of reader.listFiles(dir)) {
                const rest = file.slice(prefix.length);
                const slash = rest.indexOf("/");

                if (slash > 0) {
                    set.add(rest.slice(0, slash));
                }
            }

            names = [...set];
        }

        return names.sort((left, right) => this.deps.globs.compareBytewise(left, right));
    }

    /** Reads and checks the recipe manifest in a folder (absolute) of the tree; `undefined` when there is none. */
    private async readRecipe(reader: TreeReader, dir: string): Promise<{ path: string; manifest: RecipeManifest; raw: unknown; warnings: string[] } | undefined> {
        const file = this.deps.manifests.find(dir, "recipe", isFileIn(reader));

        if (file === undefined) {
            return undefined;
        }

        const raw = await this.parseTreeFile(reader, file);
        const name = reader.nameOf(relativeIn(reader, file));
        const warnings: string[] = [];
        const manifest = this.deps.recipeManifest.parse(raw, name, (item) => warnings.push(describeIgnored(inFile(item, name, this.deps.recipeManifest.label))));

        return { path: file, manifest, raw, warnings };
    }

    /** Reads and parses one file (absolute) of the tree, unchecked. */
    private async parseTreeFile(reader: TreeReader, file: string): Promise<unknown> {
        const relative = relativeIn(reader, file);
        const text = await reader.readText(relative);

        /* c8 ignore next 3: the file was just found in the same tree */
        if (text === undefined) {
            throw new Error(`Sous could not read ${reader.nameOf(relative)}.`);
        }

        return this.deps.manifests.parseText(text, reader.nameOf(relative));
    }

    /** A recipe's namespace: the one its manifest names, else the first the inference order gives. */
    private async inferNamespace(search: Search, folder: CoveredRecipeFolder, manifest: RecipeManifest, configName: string | undefined): Promise<InferredNamespace> {
        if (manifest.namespace !== undefined) {
            return { namespace: manifest.namespace, from: "manifest" };
        }

        const root = search.reader.root;
        const above = foldersUpTo(path.dirname(folder.dir), root);

        // 1. The nearest `sous.namespace.yaml` above the recipe that sets a `name`.
        for (const dir of above) {
            const file = await this.namespaceFileIn(search, dir);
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
        const fromConfig = configName === undefined ? undefined : kebabName(configName);

        if (fromConfig !== undefined) {
            return { namespace: fromConfig, from: "config-name" };
        }

        // 4. The nearest `package.json` name, without its npm scope.
        for (const dir of above) {
            const file = path.join(dir, "package.json");
            const name = packageName(await search.reader.readText(relativeIn(search.reader, file)));
            const kebab = name === undefined ? undefined : kebabName(withoutNpmScope(name));

            if (kebab !== undefined) {
                return { namespace: kebab, from: "package-json", file };
            }
        }

        // 5. The repository name of the git `origin` remote.
        const origin = await this.originName(root);

        if (origin !== undefined) {
            return { namespace: origin, from: "git-origin" };
        }

        // 6. The root folder's name.
        return { namespace: kebabName(path.basename(root)) ?? "project", from: "project-folder" };
    }

    /**
     * The `sous.namespace.yaml` in one folder (absolute), read once per search. One that cannot be
     * read counts as none, and is noted once in the search's problems.
     */
    private namespaceFileIn(search: Search, dir: string): Promise<FoundNamespaceFile | null> {
        let read = search.cache.get(dir);

        if (read === undefined) {
            read = (async (): Promise<FoundNamespaceFile | null> => {
                try {
                    const file = this.deps.manifests.find(dir, "namespace", isFileIn(search.reader));

                    if (file === undefined) {
                        return null;
                    }

                    const raw = await this.parseTreeFile(search.reader, file);

                    const manifest = this.deps.namespaceManifest.parse(raw, search.reader.nameOf(relativeIn(search.reader, file)));
                    const namespace = kebabName(manifest.name ?? path.basename(dir));

                    return { file, dir, manifest, ...(namespace === undefined ? {} : { namespace }) };
                } catch (error) {
                    search.problems.push(`Sous could not read the namespace file in ${search.reader.nameOf(relativeIn(search.reader, dir))}, so it is left out: ${messageOf(error)}`);

                    return null;
                }
            })();
            search.cache.set(dir, read);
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

/** A path of the tree, relative to its root with forward slashes, from an absolute one. */
function relativeIn(reader: TreeReader, absolute: string): string {
    return normalizeTreePath(path.relative(reader.root, absolute));
}

/** An absolute path from a path of the tree. */
function absoluteIn(reader: TreeReader, relative: string): string {
    return path.join(reader.root, ...relative.split("/").filter(Boolean));
}

/** Whether an absolute path is a file of the tree. */
function isFileIn(reader: TreeReader): (file: string) => boolean {
    return (file) => reader.isFile(relativeIn(reader, file));
}

/** The `name` of a `package.json`'s text, or `undefined` when there is none or it cannot be read. */
function packageName(text: string | undefined): string | undefined {
    if (text === undefined) {
        return undefined;
    }

    try {
        const parsed = JSON.parse(text) as { name?: unknown };

        return typeof parsed.name === "string" && parsed.name.trim() !== "" ? parsed.name.trim() : undefined;
    } catch {
        return undefined;
    }
}
