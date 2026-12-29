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
    const pinned = path.resolve("/store/acme/widget/1.0.0");

    /** A lookup over two recipes' copied files. */
    function lookup() {
        const ofVersions = vi.fn(() => [
            { dir: gadget, listing: listing([{ path: "partials/p.md", source: "/r/shared/p.md" }]) },
            { dir: widget, listing: listing([{ path: "skills/w/references/install.md", source: "/r/docs/install.md", verbatim: true }]) },
            { dir: pinned, listing: listing([{ path: "skills/w/references/install.md", source: "/r/old/docs/install.md" }]) },
        ]);

        return { lookup: new CopiedFileLookup({ entries: () => [entry("acme/widget", widget), entry("acme/gadget", gadget)], ofVersions }), ofVersions };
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

    /**
     * A version pinned for some holders alone has its own folder, and its copied files are virtual
     * files there, beside the shared version's.
     *
     * virtualFile("/store/acme/widget/1.0.0/skills/w/references/install.md") // -> { realPath: "/r/old/docs/install.md", verbatim: false }
     */
    it("should answer a pinned version's copied files in that version's folder", () => {
        const { lookup: files } = lookup();

        expect(files.virtualFile(path.join(pinned, "skills/w/references/install.md"))).toEqual({ realPath: "/r/old/docs/install.md", verbatim: false });
        expect(files.virtualFile(path.join(widget, "skills/w/references/install.md"))).toEqual({ realPath: "/r/docs/install.md", verbatim: true });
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
        const { lookup: files, ofVersions } = lookup();

        expect(ofVersions).not.toHaveBeenCalled();
        files.virtualFile("/a");
        files.virtualFilesUnder("/b");
        expect(ofVersions).toHaveBeenCalledTimes(1);
    });

    /** With no recipes.copies entry nothing is listed. */
    it("should list nothing when no recipe has copies", () => {
        const ofVersions = vi.fn(() => []);
        const files = new CopiedFileLookup({ entries: () => [], ofVersions });

        expect(files.virtualFile("/r/x")).toBeUndefined();
        expect(files.virtualFilesUnder("/r")).toEqual([]);
        expect(ofVersions).not.toHaveBeenCalled();
    });
});
