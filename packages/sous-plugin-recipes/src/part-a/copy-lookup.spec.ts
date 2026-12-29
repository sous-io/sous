import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { CopiesListing, RecipeCopiesEntry } from "../types.js";
import { CopiedFileLookup } from "./copy-lookup.js";

/** One `recipes.copies` entry of a recipe at a folder. */
function entry(recipe: string, dir: string): RecipeCopiesEntry {
    return { recipe, dir, repository: { root: "/r", recipePath: "x" }, tracked: true, index: 0, copy: { relativeTo: "repo", include: ["docs/*"], destination: "d", verbatim: false } };
}

/** A listing of files landing at the given paths. */
function listing(files: Array<{ path: string; source: string; verbatim?: boolean }>): CopiesListing {
    const all = files.map((file) => ({ repoPath: path.basename(file.source), source: file.source, path: file.path, verbatim: file.verbatim ?? false, copy: 0 }));

    return { files: all, matched: all, collisions: [] };
}

describe("CopiedFileLookup", () => {
    const widget = path.resolve("/r/acme/widget");
    const gadget = path.resolve("/r/acme/gadget");

    /** A lookup over two recipes' copied files. */
    function lookup() {
        const ofAll = vi.fn(
            () =>
                new Map([
                    ["acme/gadget", listing([{ path: "partials/p.md", source: "/r/shared/p.md" }])],
                    ["acme/widget", listing([{ path: "skills/w/references/install.md", source: "/r/docs/install.md", verbatim: true }])],
                ]),
        );

        return { lookup: new CopiedFileLookup({ entries: () => [entry("acme/widget", widget), entry("acme/gadget", gadget)], ofAll }), ofAll };
    }

    /**
     * A copied file is a virtual file at its landing path inside its recipe's folder.
     *
     * virtualFile("/r/acme/widget/skills/w/references/install.md") // -> { realPath: "/r/docs/install.md", verbatim: true }
     */
    it("should answer a copied file's landing path with its real file and verbatim", () => {
        const { lookup: files } = lookup();

        expect(files.virtualFile(path.join(widget, "skills/w/references/install.md"))).toEqual({ realPath: "/r/docs/install.md", verbatim: true });
        expect(files.virtualFile(path.join(gadget, "partials/p.md"))).toEqual({ realPath: "/r/shared/p.md", verbatim: false });
        expect(files.virtualFile(path.join(widget, "partials/p.md"))).toBeUndefined();
    });

    /** virtualFilesUnder lists the virtual files at any depth inside a folder, and none in a folder that only shares a prefix. */
    it("should list the virtual files inside a folder", () => {
        const { lookup: files } = lookup();

        expect(files.virtualFilesUnder(path.join(widget, "skills"))).toEqual([path.join(widget, "skills/w/references/install.md")]);
        expect(files.virtualFilesUnder(`${widget}${path.sep}`)).toEqual([path.join(widget, "skills/w/references/install.md")]);
        expect(files.virtualFilesUnder(path.join(widget, "skill"))).toEqual([]);
    });

    /** The map is made once, on the first question. */
    it("should list the copies once, on the first question", () => {
        const { lookup: files, ofAll } = lookup();

        expect(ofAll).not.toHaveBeenCalled();
        files.virtualFile("/a");
        files.virtualFilesUnder("/b");
        expect(ofAll).toHaveBeenCalledTimes(1);
    });

    /** With no recipes.copies entry nothing is listed. */
    it("should list nothing when no recipe has copies", () => {
        const ofAll = vi.fn(() => new Map());
        const files = new CopiedFileLookup({ entries: () => [], ofAll });

        expect(files.virtualFile("/r/x")).toBeUndefined();
        expect(files.virtualFilesUnder("/r")).toEqual([]);
        expect(ofAll).not.toHaveBeenCalled();
    });
});
