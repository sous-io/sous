import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { testGlobs } from "../test/stand-ins.js";
import { makeTmpDir, type TmpDir } from "../test/tmp.js";
import { expandPattern } from "./globs.js";
import { SourceFiles } from "./source-files.js";
import type { CompilerFileLookup, VirtualFile } from "./types.js";

let tmp: TmpDir;

beforeEach(() => {
    tmp = makeTmpDir("sous-source-files-");
});

afterEach(() => {
    tmp.cleanup();
});

/** Writes a file under the temporary directory; returns its path. */
function write(rel: string, content: string): string {
    const file = path.join(tmp.path, rel);

    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);

    return file;
}

/** A lookup over a fixed map of virtual paths. */
function lookupOf(files: Record<string, VirtualFile>): CompilerFileLookup {
    return {
        virtualFile: (file) => files[file],
        virtualFilesUnder: (dir) => Object.keys(files).filter((file) => file.startsWith(dir + path.sep)),
    };
}

describe("SourceFiles", () => {
    /**
     * A virtual path reads, stats and exists as its real file; any other path is the disk's.
     *
     * new SourceFiles(lookup).read("/r/v/x.md") // -> the bytes of /repo/x.md
     */
    it("should read a virtual path from its real file", () => {
        const real = write("repo/x.md", "REAL");
        const virtualPath = path.join(tmp.path, "r/v/x.md");
        const files = new SourceFiles(lookupOf({ [virtualPath]: { realPath: real, verbatim: false } }));

        expect(files.exists(virtualPath)).toBe(true);
        expect(files.isFile(virtualPath)).toBe(true);
        expect(files.read(virtualPath).toString()).toBe("REAL");
        expect(files.mode(virtualPath)).toBe(fs.statSync(real).mode);
        expect(files.diskPath(virtualPath)).toBe(real);
        expect(files.realPath(virtualPath)).toBe(real);
        expect(files.describe(virtualPath)).toBe(`${virtualPath} (copied from ${real})`);
        expect(files.isVerbatim(virtualPath)).toBe(false);
    });

    /**
     * With no lookup, every method is the disk's, and nothing is virtual.
     *
     * SourceFiles.disk.exists("/missing.md") // -> false
     */
    it("should read the disk alone without a lookup", () => {
        const real = write("a.md", "A");

        expect(SourceFiles.disk.hasLookup).toBe(false);
        expect(SourceFiles.disk.exists(real)).toBe(true);
        expect(SourceFiles.disk.exists(path.join(tmp.path, "missing.md"))).toBe(false);
        expect(SourceFiles.disk.isFile(tmp.path)).toBe(false);
        expect(SourceFiles.disk.mode(path.join(tmp.path, "missing.md"))).toBeUndefined();
        expect(SourceFiles.disk.realPath(path.join(tmp.path, "missing.md"))).toBe(path.join(tmp.path, "missing.md"));
        expect(SourceFiles.disk.describe(real)).toBe(real);
        expect(SourceFiles.disk.virtualFilesUnder(tmp.path)).toEqual([]);
    });

    /**
     * A virtual file is inside a folder when its own path is, whatever its real file or a link at
     * its path; a real file only when its real path is.
     *
     * isInside("/r/w/docs/x.md" (virtual, real file /repo/x.md), "/r/w") // -> true
     */
    it("should judge a virtual file inside a folder by its own path", () => {
        const real = write("repo/x.md", "X");
        const recipe = path.join(tmp.path, "r/w");
        const virtualPath = path.join(recipe, "docs/x.md");
        const link = path.join(recipe, "link.md");

        fs.mkdirSync(recipe, { recursive: true });
        fs.symlinkSync(real, link);

        const files = new SourceFiles(lookupOf({ [virtualPath]: { realPath: real, verbatim: true } }));
        // As `host.globs` does it: `undefined` for a path that cannot be followed.
        const realPathInside = (file: string, dir: string): string | undefined => {
            try {
                const real = fs.realpathSync(file);

                return real.startsWith(fs.realpathSync(dir) + path.sep) ? real : undefined;
            } catch {
                return undefined;
            }
        };

        expect(files.isInside(virtualPath, recipe, realPathInside)).toBe(true);
        expect(files.isInside(path.join(tmp.path, "r/w-other/x.md"), recipe, realPathInside)).toBe(false);
        expect(files.isInside(link, recipe, realPathInside)).toBe(false);
        expect(files.isVerbatim(virtualPath)).toBe(true);
    });
});

describe("expandPattern()", () => {
    /**
     * A glob matches virtual files with the real ones, once each, in include order; with no lookup
     * only the real ones.
     *
     * "/d/*.md" over real b.md and virtual a.md, b.md, sub/c.md // -> [a.md, b.md]
     */
    it("should merge matching virtual files with real ones", () => {
        const b = write("d/b.md", "B");
        const real = write("repo/x.md", "X");
        const dir = path.join(tmp.path, "d");
        const a = path.join(dir, "a.md");
        const files = new SourceFiles(
            lookupOf({
                [a]: { realPath: real, verbatim: false },
                [b]: { realPath: real, verbatim: false },
                [path.join(dir, "sub/c.md")]: { realPath: real, verbatim: false },
            }),
        );

        expect(expandPattern(testGlobs, `${dir}/*.md`, { files })).toEqual([a, b]);
        expect(expandPattern(testGlobs, `${dir}/**/*.md`, { files })).toEqual([a, b, path.join(dir, "sub/c.md")]);
        expect(expandPattern(testGlobs, `${dir}/*.md`)).toEqual([b]);
        expect(expandPattern(testGlobs, a, { files })).toEqual([a]);
    });

    /**
     * A glob over a folder that exists only as virtual files still matches them.
     *
     * "/v/**\/*.md" where /v is not on disk // -> the virtual files under /v
     */
    it("should match virtual files in a folder that is not on disk", () => {
        const real = write("repo/x.md", "X");
        const virtualPath = path.join(tmp.path, "v/deep/x.md");
        const files = new SourceFiles(lookupOf({ [virtualPath]: { realPath: real, verbatim: false } }));

        expect(expandPattern(testGlobs, `${path.join(tmp.path, "v")}/**/*.md`, { files })).toEqual([virtualPath]);
    });
});
