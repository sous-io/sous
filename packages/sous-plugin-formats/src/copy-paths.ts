/**
 * The path rule of a recipe manifest's `copies`: which repository paths a copy's patterns name,
 * how `modifyPath` changes a path, and where each copied file lands inside the recipe. Pure
 * functions over the values the manifest holds; listing the files on disk is the caller's.
 *
 * Every path here is relative and uses `/` separators. A repository path is relative to the
 * repository's root; a recipe path (`recipePath`) is the recipe folder's repository path, `""` or
 * `"."` for a recipe at the root.
 */

import path from "node:path";
import { ConfigError } from "@sous-io/sous-plugin-api";
import { compileRegexSpelling, hasGlob, hostGlobs, staticBase } from "@sous-io/sous-plugin-host";
import { leadingParentCount } from "./formats/common.js";
import { bytewiseCompare } from "./recipe-hash.js";
import type { CopyGitPaths, CopySource, PathModification, RecipeCopy } from "./types.js";

/** What names a copy in messages when the caller gives no label. */
const DEFAULT_LABEL = "a copy";

/** How a copy's patterns match a path: dotted names like any other. */
const MATCH_OPTIONS = { dot: true } as const;

/**
 * A copy's patterns as repository-relative patterns, in the order written: as they are for
 * `relativeTo: repo`; joined to the recipe's path, with their leading `..` segments resolved, for
 * `relativeTo: recipe`. This is what the index records as the copy's source.
 *
 * ```ts
 * copySourceOf({ relativeTo: "recipe", include: ["../../docs/**\/*"], exclude: ["../../docs/adrs/**"] }, "recipes/widget");
 * // -> { include: ["docs/**\/*"], exclude: ["docs/adrs/**"] }
 * ```
 *
 * @param copy - The copy, read.
 * @param recipePath - The recipe folder's repository path.
 * @param label - What names the copy in an error: `acme/widget copies[0]`.
 * @throws ConfigError when a pattern climbs above the repository's root, or holds a `..` that is
 *   not a leading segment; the message names the pattern.
 */
export function copySourceOf(copy: Pick<RecipeCopy, "relativeTo" | "include" | "exclude">, recipePath: string, label = DEFAULT_LABEL): CopySource {
    const start = copy.relativeTo === "recipe" ? recipeSegments(recipePath, label) : [];
    const resolve = (pattern: string) => resolvePattern(pattern, start, label);
    const include = copy.include.map(resolve);

    return copy.exclude === undefined ? { include } : { include, exclude: copy.exclude.map(resolve) };
}

/**
 * Compiles `modifyPath` steps into one function that applies them in order, each on the result of
 * the one before. A step's `find` is a plain string, which is replaced only where the path starts
 * with it, or a regular expression written between slashes with optional flags, whose match is
 * replaced (every match with `g`, otherwise the first) by `replace`, which may use captured groups
 * (`$1`). A plain `find` takes `replace` literally.
 *
 * ```ts
 * compileModifyPath([{ find: "docs/", replace: "" }, { find: "/-draft(\\.md)$/", replace: "$1" }])("docs/guides/install-draft.md");
 * // -> "guides/install.md"
 * ```
 *
 * @param steps - The steps, as a copy holds them.
 * @param label - What names the copy in an error.
 * @throws ConfigError when a `find` is written as a regular expression that does not compile.
 */
export function compileModifyPath(steps: readonly PathModification[], label = DEFAULT_LABEL): (relativePath: string) => string {
    const compiled = steps.map((step) => compileStep(step, label));

    return (relativePath) => compiled.reduce((current, apply) => apply(current), relativePath);
}

/**
 * Applies `modifyPath` steps to one path; see `compileModifyPath`, which compiles the steps once
 * for many paths.
 *
 * ```ts
 * modifyPath("docs/guides/install.md", [{ find: "docs/", replace: "" }]);   // -> "guides/install.md"
 * modifyPath("guides/docs/x.md", [{ find: "docs/", replace: "" }]);         // -> "guides/docs/x.md"
 * ```
 */
export function modifyPath(relativePath: string, steps: readonly PathModification[], label = DEFAULT_LABEL): string {
    return compileModifyPath(steps, label)(relativePath);
}

/**
 * Whether a repository file belongs to one copy source: some `include` pattern matches it and no
 * `exclude` pattern does. Dotted names match like any other (`docs/.config/x.md` is matched by
 * `docs/**`). This is the one matching rule for a copy's files, wherever they are listed.
 *
 * ```ts
 * copySourceMatches({ include: ["docs/**\/*"], exclude: ["docs/adrs/**"] }, "docs/guides/install.md");  // -> true
 * copySourceMatches({ include: ["docs/**\/*"], exclude: ["docs/adrs/**"] }, "docs/adrs/0001.md");       // -> false
 * ```
 *
 * @param source - The source's repository-relative patterns, as the index records them.
 * @param repoFile - The file's repository path, posix, relative.
 */
export function copySourceMatches(source: { include: readonly string[]; exclude?: readonly string[] }, repoFile: string): boolean {
    const matches = (pattern: string) => hostGlobs.isMatch(repoFile, pattern, MATCH_OPTIONS);

    return source.include.some(matches) && !(source.exclude ?? []).some(matches);
}

/**
 * Compiles where a copy's files land in the recipe: a function from a file's repository path to
 * its path inside the recipe folder, `destination` followed by the file's path from there.
 *
 * Without `modifyPath`, that path is the file's path below the static base of the first include
 * pattern that matches it (`docs/**\/*` keeps `guides/install.md` of `docs/guides/install.md`), or
 * below the pattern's folder for a pattern with no wildcard. With `modifyPath`, it is the file's
 * whole path from where the patterns start (the repository's root for `relativeTo: repo`, the
 * recipe's folder for `relativeTo: recipe`, so `../../docs/x.md`), changed by the steps.
 *
 * ```ts
 * const landing = copyLanding({ relativeTo: "repo", include: ["docs/**\/*"], destination: "references", verbatim: false }, "recipes/widget");
 * landing("docs/guides/install.md");  // -> "references/guides/install.md"
 * ```
 *
 * @param copy - The copy, read.
 * @param recipePath - The recipe folder's repository path.
 * @param label - What names the copy in an error: `acme/widget copies[0]`.
 * @throws ConfigError, from the function returned, when no include pattern matches the file, or
 *   when the path it would land at is empty, starts with `/` or holds a `..` segment; the message
 *   names the file. From `copyLanding` itself, what `copySourceOf` and `compileModifyPath` throw.
 */
export function copyLanding(copy: RecipeCopy, recipePath: string, label = DEFAULT_LABEL): (repoFile: string) => string {
    const source = copySourceOf(copy, recipePath, label);
    const start = copy.relativeTo === "recipe" ? recipeSegments(recipePath, label) : [];
    const modify = copy.modifyPath === undefined ? undefined : compileModifyPath(copy.modifyPath, label);

    return (repoFile) => {
        const placed = modify === undefined ? belowBase(repoFile, source.include, label) : modify(relativeFrom(start, repoFile));
        const problem = landingProblem(placed);

        if (problem !== undefined) {
            throw new ConfigError(
                `The file '${repoFile}' of ${label} would land at '${placed}' under '${copy.destination}', ${problem}.\n` +
                    "  Change the copy's 'modifyPath' so every file it copies keeps a relative path with no '..' segment."
            );
        }

        return path.posix.join(copy.destination, placed);
    };
}

/** The recipe path as segments; `[]` for the repository's root. */
function recipeSegments(recipePath: string, label: string): string[] {
    const normalized = path.posix.normalize(recipePath.length === 0 ? "." : recipePath).replace(/\/+$/, "");

    if (normalized === ".") {
        return [];
    }

    if (normalized.startsWith("/") || normalized === ".." || normalized.startsWith("../")) {
        throw new ConfigError(`The recipe of ${label} is at '${recipePath}', which is not a path inside its repository.`);
    }

    return normalized.split("/");
}

/** One pattern as a repository pattern, its leading `..` segments taken off the end of `start`. */
function resolvePattern(pattern: string, start: readonly string[], label: string): string {
    const segments = pattern.split("/");
    const parents = leadingParentCount(segments);
    const rest = segments.slice(parents);

    if (rest.includes("..")) {
        throw new ConfigError(`The pattern '${pattern}' of ${label} holds '..' after its first segment; '..' may only lead a pattern.`);
    }

    if (parents > start.length) {
        const where = start.length === 0 ? "the repository's root" : `'${start.join("/")}'`;

        throw new ConfigError(
            `The pattern '${pattern}' of ${label} climbs above the repository's root: it goes up ${parents} ` +
                `folder${parents === 1 ? "" : "s"} from ${where}.\n  A copy can only take files inside its own repository.`
        );
    }

    return [...start.slice(0, start.length - parents), ...rest].join("/");
}

/** A path relative to the folder `start` (segments), written with leading `..` where it lies outside it. */
function relativeFrom(start: readonly string[], repoFile: string): string {
    const target = repoFile.split("/");
    let shared = 0;

    while (shared < start.length && shared < target.length - 1 && start[shared] === target[shared]) {
        shared++;
    }

    return [...start.slice(shared).map(() => ".."), ...target.slice(shared)].join("/");
}

/** The file's path below the static base of the first include pattern that matches it. */
function belowBase(repoFile: string, include: readonly string[], label: string): string {
    const pattern = include.find((candidate) => hostGlobs.isMatch(repoFile, candidate, MATCH_OPTIONS));

    if (pattern === undefined) {
        throw new ConfigError(`The file '${repoFile}' is not matched by any include pattern of ${label}.`);
    }

    const base = patternBase(pattern);

    return base.length === 0 ? repoFile : repoFile.slice(base.length + 1);
}

/**
 * The folder a copy pattern's files are kept below: its static base, or its own folder for a
 * pattern with no wildcard; `""` for the repository's root. A copied file's default landing path
 * is its path below this folder, and git is asked about the files below it.
 *
 * ```ts
 * patternBase("docs/**\/*");          // -> "docs"
 * patternBase("shared/layer.yaml");   // -> "shared"
 * patternBase("README.md");           // -> ""
 * patternBase("**\/*.md");            // -> ""
 * ```
 */
export function patternBase(pattern: string): string {
    const base = (hasGlob(pattern) ? staticBase(pattern) : path.posix.dirname(pattern)).replace(/\/+$/, "");

    return base === "/" || base === "." ? "" : base;
}

/**
 * What git is given to reach every file a set of copy sources can match, without the whole tree
 * where it can be avoided:
 *
 * - `sparseFolders`: the folders of a cone-mode sparse checkout, bytewise. Cone mode always holds
 *   the root's own files, so a pattern that names only root files adds no folder. `undefined`
 *   when a pattern can match below the root from the root (`**\/*.md`, `*\/README.md`): the
 *   whole tree is checked out.
 * - `pathspecs`: the paths `git ls-files` and `git checkout <commit> --` are given, read as
 *   literal paths (`--literal-pathspecs`), bytewise: a pattern's base folder, or the file itself
 *   for a pattern with no wildcard. `[]`, meaning everything, when a pattern with a wildcard
 *   starts at the root, since a literal path cannot say `*.md`.
 *
 * Patterns are repository-relative (`copySourceOf`). Only `include` counts: `exclude` is applied
 * to the files listed.
 *
 * ```ts
 * copyGitPaths([{ include: ["docs/**\/*", "README.md", "shared/layer.yaml"] }]);
 * // -> { sparseFolders: ["docs", "shared"], pathspecs: ["README.md", "docs", "shared/layer.yaml"] }
 * copyGitPaths([{ include: ["*.md"] }]);     // -> { sparseFolders: [], pathspecs: [] }
 * copyGitPaths([{ include: ["**\/*.md"] }]);  // -> { sparseFolders: undefined, pathspecs: [] }
 * ```
 */
export function copyGitPaths(sources: readonly Pick<CopySource, "include">[]): CopyGitPaths {
    const folders = new Set<string>();
    const pathspecs = new Set<string>();
    let wholeTree = false;
    let everything = false;

    for (const pattern of sources.flatMap((source) => source.include)) {
        const base = patternBase(pattern);
        const wildcard = hasGlob(pattern);

        if (base !== "") {
            folders.add(base);
            pathspecs.add(wildcard ? base : pattern);
        } else if (!wildcard) {
            pathspecs.add(pattern);
        } else {
            everything = true;
            // A wildcard pattern at the root reaches below it when it can cross a `/`.
            wholeTree ||= pattern.includes("/") || pattern.includes("**");
        }
    }

    return {
        sparseFolders: wholeTree ? undefined : [...folders].sort(bytewiseCompare),
        pathspecs: everything ? [] : [...pathspecs].sort(bytewiseCompare),
    };
}

/** Why a path cannot be placed under the destination, or `undefined` when it can. */
function landingProblem(placed: string): string | undefined {
    if (placed.length === 0) {
        return "which is empty";
    }

    if (placed.startsWith("/")) {
        return "which starts with '/'";
    }

    if (placed.split("/").includes("..")) {
        return "which holds a '..' segment";
    }

    return undefined;
}

/** One step as a function on a path. */
function compileStep(step: PathModification, label: string): (current: string) => string {
    let expression: RegExp | undefined;

    try {
        expression = compileRegexSpelling(step.find);
    } catch (error) {
        throw new ConfigError(
            `The 'modifyPath' of ${label} holds ${JSON.stringify(step.find)}, which is written as a regular expression but is not a valid one: ${(error as Error).message}`
        );
    }

    if (expression === undefined) {
        return (current) => (current.startsWith(step.find) ? step.replace + current.slice(step.find.length) : current);
    }

    const regex = expression;

    return (current) => {
        // A sticky expression starts where the last use left off; every path starts afresh.
        regex.lastIndex = 0;

        return current.replace(regex, step.replace);
    };
}
