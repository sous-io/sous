/**
 * Reading source files: the one place the compiler asks whether a source exists, reads it, stats
 * it or lists a folder's files. A path `compiler.file-lookup` knows is a virtual file, read from its
 * real file; every other path is read from the disk. With no lookup registered, each method is the
 * plain `fs` call, so a project without virtual files pays nothing for them.
 */

import fs from "node:fs";
import path from "node:path";
import type { CompilerFileLookup, VirtualFile } from "./types.js";

/** Source files, through the lookup when one is registered. */
export class SourceFiles {
    /** Reads the disk only. */
    static readonly disk = new SourceFiles();

    constructor(private readonly lookup?: CompilerFileLookup) {}

    /** Whether a lookup is registered, so a caller can skip work for virtual files when none is. */
    get hasLookup(): boolean {
        return this.lookup !== undefined;
    }

    /** The virtual file at a path, or `undefined`. */
    virtual(file: string): VirtualFile | undefined {
        return this.lookup?.virtualFile(file);
    }

    /** The file on disk whose bytes a path has: a virtual file's real file, or the path itself. */
    diskPath(file: string): string {
        return this.virtual(file)?.realPath ?? file;
    }

    /** Whether something is at a path, a virtual file or anything on disk. */
    exists(file: string): boolean {
        return fs.existsSync(this.diskPath(file));
    }

    /** Whether a path is a regular file (links followed), a virtual file's real file included. */
    isFile(file: string): boolean {
        try {
            return fs.statSync(this.diskPath(file)).isFile();
        } catch {
            return false;
        }
    }

    /** A file's bytes. Throws as `fs.readFileSync` does. */
    read(file: string): Buffer {
        return fs.readFileSync(this.diskPath(file));
    }

    /** A file's mode, or `undefined` when it cannot be read. */
    mode(file: string): number | undefined {
        try {
            return fs.statSync(this.diskPath(file)).mode;
        } catch {
            return undefined;
        }
    }

    /** The real path of the file on disk a path reads (links followed), or that file's path when it has none. */
    realPath(file: string): string {
        const disk = this.diskPath(file);

        try {
            return fs.realpathSync(disk);
        } catch {
            return disk;
        }
    }

    /** Whether the lookup reports a path as a verbatim file. */
    isVerbatim(file: string): boolean {
        return this.virtual(file)?.verbatim === true;
    }

    /** Every virtual file inside a folder; `[]` with no lookup. */
    virtualFilesUnder(dir: string): string[] {
        return this.lookup?.virtualFilesUnder(dir) ?? [];
    }

    /** How a message names a file: its path, and for a virtual file the real file it is read from. */
    describe(file: string): string {
        const virtual = this.virtual(file);

        return virtual === undefined ? file : `${file} (copied from ${virtual.realPath})`;
    }

    /**
     * Whether a file lies inside a folder. A virtual file is inside when its own path is, wherever
     * its real file is; any other file when its real path is inside the folder's, links followed.
     */
    isInside(file: string, dir: string, realPathInside: (file: string, dir: string) => string | undefined): boolean {
        if (this.virtual(file) !== undefined) {
            const relative = path.relative(path.resolve(dir), file);

            return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
        }

        return realPathInside(file, dir) !== undefined;
    }
}
