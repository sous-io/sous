/**
 * `compiler.file-lookup`, answered from `recipes.copies`: each file a recipe's copies bring in is a
 * virtual file at its landing path inside the recipe folder, with its bytes in the real file. The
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
import type { CopiesListing, RecipeCopiesEntry } from "../types.js";

/** What the lookup reads: each recipe's folder and its copies' listing. */
export interface CopyLookupSource {
    entries(): readonly RecipeCopiesEntry[];
    ofAll(): ReadonlyMap<string, CopiesListing>;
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
            const dirs = new Map(entries.map((entry) => [entry.recipe, entry.dir]));

            for (const [recipe, listing] of this.source.ofAll()) {
                for (const file of listing.files) {
                    files.set(path.resolve(dirs.get(recipe)!, ...file.path.split("/")), { realPath: file.source, verbatim: file.verbatim });
                }
            }
        }

        this.files = files;

        return files;
    }
}
