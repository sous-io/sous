/**
 * `compiler.file-lookup`, answered from `recipes.copies`: each file a recipe's copies bring in is a
 * virtual file at its landing path inside the folder of the version it belongs to (the shared one,
 * or one pinned for some holders alone), with its bytes in the real file. The
 * compiler asks about every file it reads, so each answer is one map lookup; the map is made on
 * the first question, from the config's `recipes.copies` entries, and is empty, at the cost of
 * one config read, when no recipe has copies.
 *
 * ```ts
 * lookup.virtualFile("/r/acme/widget/references/install.md");  // -> { realPath: "/r/docs/install.md", verbatim: false }
 * ```
 */

import path from "node:path";
import type { CompilerFileLookup, VirtualFile } from "@sous-io/sous-plugin-compiler/types";
import type { CopiesVersionListing, RecipeCopiesEntry } from "../types.js";

/** What the lookup reads: whether any recipe has copies, and the listing of each version with copies, with its folder. */
export interface CopyLookupSource {
    entries(): readonly RecipeCopiesEntry[];
    ofVersions(): readonly Pick<CopiesVersionListing, "dir" | "listing">[];
}

/** `compiler.file-lookup` over the active recipes' copied files. */
export class CopiedFileLookup implements CompilerFileLookup {
    private files: Map<string, VirtualFile> | undefined;

    constructor(private readonly source: CopyLookupSource) {}

    virtualFile(file: string): VirtualFile | undefined {
        return this.map().get(file);
    }

    virtualFilesUnder(dir: string): string[] {
        const map = this.map();

        if (map.size === 0) {
            return [];
        }

        const prefix = dir.endsWith(path.sep) ? dir : `${dir}${path.sep}`;

        return [...map.keys()].filter((file) => file.startsWith(prefix));
    }

    /** Every virtual file by its absolute path, made once. */
    private map(): Map<string, VirtualFile> {
        if (this.files !== undefined) {
            return this.files;
        }

        const files = new Map<string, VirtualFile>();
        const entries = this.source.entries();

        if (entries.length > 0) {
            // A version pinned for some holders alone has its own folder, so its files are found there.
            for (const { dir, listing } of this.source.ofVersions()) {
                for (const file of listing.files) {
                    files.set(path.resolve(dir, ...file.path.split("/")), { realPath: file.source, verbatim: file.verbatim });
                }
            }
        }

        this.files = files;

        return files;
    }
}
