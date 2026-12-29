/**
 * Finding files for the `getFiles` and `listFiles` tags, through `host.globs`.
 */

import path from "node:path";
import type { HostGlobs } from "@sous-io/sous-plugin-host/types";
import { SourceFiles } from "../source-files.js";

/** One file found. */
export interface GlobFile {
    /** Absolute path. */
    path: string;
    /** Absolute path of its directory. */
    dir: string;
    /** Its path under the search root, `/`-separated. */
    relPath: string;
    /** Its base name (`get-thing.mjs`). */
    name: string;
}

/** What to search. */
export interface GlobFilesOptions {
    /** The absolute directory to search. */
    root: string;
    /** Patterns to include, relative to `root`. Default: everything (`**\/*`). */
    include?: string[];
    /** Patterns to leave out. */
    exclude?: string[];
}

/**
 * Every file under a root matching the include patterns and none of the exclude patterns, files
 * only, sorted by their path under the root: the files on disk and the virtual files of `files`.
 */
export async function globFiles(globs: Pick<HostGlobs, "match" | "isMatch">, options: GlobFilesOptions, files: SourceFiles = SourceFiles.disk): Promise<GlobFile[]> {
    const include = options.include?.length ? options.include : ["**/*"];
    const exclude = options.exclude ?? [];
    const matches = await globs.match(include, { cwd: options.root, ignore: exclude, onlyFiles: true, dot: true });
    const virtual = files.hasLookup ? matchingVirtualFiles(globs, files, path.resolve(options.root), include, exclude) : [];
    const unique = [...new Set([...matches.map((match) => match.split(path.sep).join("/")), ...virtual])].sort((a, b) => a.localeCompare(b));

    return unique.map((relPath) => {
        const absPath = path.resolve(options.root, relPath);

        return { path: absPath, dir: path.dirname(absPath), relPath, name: path.basename(absPath) };
    });
}

/** The paths under a root, `/`-separated, of the virtual files inside it that match the patterns. */
function matchingVirtualFiles(globs: Pick<HostGlobs, "isMatch">, files: SourceFiles, root: string, include: string[], exclude: string[]): string[] {
    return files
        .virtualFilesUnder(root)
        .map((file) => path.relative(root, file).split(path.sep).join("/"))
        .filter((relPath) => globs.isMatch(relPath, include, { dot: true }) && (exclude.length === 0 || !globs.isMatch(relPath, exclude, { dot: true })));
}

/**
 * Splits a comma-separated glob attribute (`"*.mjs, !x.mjs"`) into trimmed, non-empty patterns.
 */
export function parseGlobList(value: string | undefined): string[] {
    if (!value) {
        return [];
    }

    return value
        .split(",")
        .map((pattern) => pattern.trim())
        .filter((pattern) => pattern.length > 0);
}
