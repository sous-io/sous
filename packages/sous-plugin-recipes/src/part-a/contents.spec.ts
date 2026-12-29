import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { globSync } from "glob";
import { afterEach, describe, expect, it } from "vitest";
import { hostGlobs } from "@sous-io/sous-plugin-host";
import type { RecipeContentsEntry, RecipeCopiesEntry } from "../types.js";
import { RecipeContents } from "./contents.js";
import { RecipeCopiesService } from "./copies.js";

const dirs: string[] = [];

afterEach(() => {
    while (dirs.length > 0) {
        fs.rmSync(dirs.pop()!, { recursive: true, force: true });
    }
});

const globs = {
    matchSync: (pattern: string, options: { cwd: string; dot?: boolean; ignore?: readonly string[] }) =>
        globSync(pattern, { cwd: options.cwd, dot: options.dot ?? false, nodir: true, ignore: [...(options.ignore ?? [])] }),
    sortBytewise: (items: Iterable<string>) => [...items].sort(),
    isMatch: () => false,
    toPosix: (file: string) => file.split(path.sep).join("/"),
    hasGlob: (text: string) => /[*?{[]/.test(text),
    staticBase: (pattern: string) => {
        const parts = pattern.split("/");
        const stop = parts.findIndex((part) => /[*?{[]/.test(part));

        return parts.slice(0, stop).join("/") || "/";
    },
};

/** A built config holding one `recipes.contents` entry of kind `memories`. */
function config(dir: string, include: RecipeContentsEntry["include"], exclude?: string[]): { get(path: string): unknown } {
    const entries: RecipeContentsEntry[] = [
        { recipe: "a/b", dir, kind: "memories", include, ...(exclude ? { exclude } : {}) },
        { recipe: "a/b", dir, kind: "skills", include: ["**"] },
    ];

    return { get: (key: string) => (key === "recipes.contents" ? entries : undefined) };
}

function tree(files: string[]): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sous-contents-"));

    dirs.push(dir);

    for (const file of files) {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), "x");
    }

    return dir;
}

const contents = new RecipeContents({ get: () => globs } as never);

describe("recipes.contents", () => {
    /**
     * Each file carries the base of the include pattern that matched it, and a file two patterns
     * match is listed once, under the first.
     *
     * of([r], "memories") with include ["m/**", "m/x/*.md"]
     * // -> m/x/1.md has base <dir>/m
     */
    it("should give each file the base of its pattern, once", () => {
        const dir = tree(["m/x/1.md", "other/2.md", "lone.md"]);
        const [block] = contents.of(config(dir, ["m/**", "m/x/*.md", "other/*.md", "lone.md"]), "memories");

        expect(block?.files.map((file) => [file.path, path.relative(dir, file.base) || "."])).toEqual([
            ["m/x/1.md", "m"],
            ["other/2.md", "other"],
            ["lone.md", "."],
        ]);
    });

    /**
     * Dot files and excludes: dot files are listed, excluded ones are not.
     *
     * include ["m/**"], exclude ["m/skip.md"] -> m/.hidden.md, m/keep.md
     */
    it("should list dot files and leave out excluded ones", () => {
        const dir = tree(["m/.hidden.md", "m/keep.md", "m/skip.md"]);
        const [block] = contents.of(config(dir, ["m/**"], ["m/skip.md"]), "memories");

        expect(block?.files.map((file) => file.path)).toEqual(["m/.hidden.md", "m/keep.md"]);
    });

    /** Only the entries of the kind asked for, read from the config. */
    it("should read only the entries of one kind", () => {
        const dir = tree(["m/a.md"]);

        expect(contents.entries(config(dir, ["m/**"]), "memories").map((entry) => entry.kind)).toEqual(["memories"]);
        expect(contents.entries({ get: () => undefined }, "memories")).toEqual([]);
    });

    /**
     * Inline content is listed at its path, with its content, though no file exists there.
     *
     * include [{ $inline: "# Hi", path: "m/hi.md" }]  // -> { path: "m/hi.md", content: "# Hi" }
     */
    it("should list inline content at its path", () => {
        const dir = tree([]);
        const [block] = contents.of(config(dir, [{ $inline: "# Hi $${X}", path: "m/hi.md" }]), "memories");

        expect(block?.files).toEqual([{ path: "m/hi.md", file: path.join(dir, "m/hi.md"), base: path.join(dir, "m"), content: "# Hi ${X}" }]);
    });
});

describe("recipes.contents with copied files", () => {
    /** A recipe folder inside a repository whose docs a copy brings in, read through the real globs and copies service. */
    function setUp(contentsInclude: RecipeContentsEntry["include"], exclude?: string[]) {
        const root = fs.realpathSync(tree(["docs/install.md", "docs/guide.tpl.md", "docs/private/p.md", "recipes/widget/skills/w/SKILL.md", "recipes/widget/skills/w/references/install.md"]));
        const dir = path.join(root, "recipes/widget");
        const copiesEntry: RecipeCopiesEntry = {
            recipe: "a/b",
            dir,
            repository: { root, recipePath: "recipes/widget" },
            tracked: false,
            index: 0,
            copy: { relativeTo: "repo", include: ["docs/**/*"], destination: "skills/w/references", verbatim: true },
        };
        const entry: RecipeContentsEntry = { recipe: "a/b", dir, kind: "skills", include: contentsInclude, ...(exclude ? { exclude } : {}) };
        const values: Record<string, unknown> = { "recipes.contents": [entry], "recipes.copies": [copiesEntry] };
        const copies = new RecipeCopiesService({ globs: hostGlobs, trackedFiles: () => undefined });
        const service = new RecipeContents({ get: (name: string) => (name === "recipes.copies" ? copies : hostGlobs) } as never);

        return { root, dir, service, config: { get: (key: string) => values[key] }, entry };
    }

    /**
     * Copied files matching the entry's include are listed at their landing paths, bytewise among the
     * recipe's own, and a copied file replaces the recipe's own file at the same path.
     *
     * include ["skills/**"]; docs/** copied to skills/w/references
     * // -> skills/w/SKILL.md, skills/w/references/guide.tpl.md (copied), install.md (copied, replaces own), private/p.md (copied)
     */
    it("should list copied files at their landing paths, replacing the recipe's own file at the same path", () => {
        const { root, dir, service, config } = setUp(["skills/**"]);
        const [block] = service.of(config, "skills");

        expect(block?.files).toEqual([
            { path: "skills/w/SKILL.md", file: path.join(dir, "skills/w/SKILL.md"), base: path.join(dir, "skills") },
            { path: "skills/w/references/guide.tpl.md", file: path.join(dir, "skills/w/references/guide.tpl.md"), base: path.join(dir, "skills"), source: path.join(root, "docs/guide.tpl.md"), verbatim: true },
            { path: "skills/w/references/install.md", file: path.join(dir, "skills/w/references/install.md"), base: path.join(dir, "skills"), source: path.join(root, "docs/install.md"), verbatim: true },
            { path: "skills/w/references/private/p.md", file: path.join(dir, "skills/w/references/private/p.md"), base: path.join(dir, "skills"), source: path.join(root, "docs/private/p.md"), verbatim: true },
        ]);
    });

    /** The entry's exclude applies to copied files, and a pattern that does not match their landing paths leaves them out. */
    it("should apply the entry's include and exclude patterns to the landing paths", () => {
        const { service, config, entry } = setUp(["skills/w/references/*.md"], ["skills/w/references/guide*"]);

        expect(service.files(entry, config).map((file) => [file.path, file.source !== undefined])).toEqual([["skills/w/references/install.md", true]]);
    });

    /**
     * copiedFiles gives only the copied files among an entry's files, and with `dot: false` a
     * pattern does not match a dot name, as a glob that leaves dot names out would not.
     *
     * copiedFiles(entry, config, { dot: false }) // -> install.md and guide.tpl.md, never a copied .hidden.md
     */
    it("should give only the copied files of an entry, matching dot names only when asked", () => {
        const { root, dir, service, config, entry } = setUp(["skills/w/references/*"]);

        fs.writeFileSync(path.join(root, "docs/.hidden.md"), "");

        expect(service.copiedFiles(entry, config).map((file) => file.path)).toEqual([
            "skills/w/references/.hidden.md",
            "skills/w/references/guide.tpl.md",
            "skills/w/references/install.md",
        ]);
        expect(service.copiedFiles(entry, config, { dot: false })).toEqual([
            { path: "skills/w/references/guide.tpl.md", file: path.join(dir, "skills/w/references/guide.tpl.md"), base: path.join(dir, "skills/w/references"), source: path.join(root, "docs/guide.tpl.md"), verbatim: true },
            { path: "skills/w/references/install.md", file: path.join(dir, "skills/w/references/install.md"), base: path.join(dir, "skills/w/references"), source: path.join(root, "docs/install.md"), verbatim: true },
        ]);
    });

    /** Without the config, only the recipe's own files are listed. */
    it("should list only the recipe's own files without the config", () => {
        const { service, entry } = setUp(["skills/**"]);

        expect(service.files(entry).map((file) => file.path)).toEqual(["skills/w/SKILL.md", "skills/w/references/install.md"]);
        expect(service.files(entry).every((file) => file.source === undefined)).toBe(true);
    });

    /** A config with no recipes.copies entry never asks the copies service. */
    it("should never ask the copies service when the config has no copies", () => {
        const dir = tree(["m/a.md"]);
        const service = new RecipeContents({ get: (name: string) => (name === "recipes.copies" ? expect.fail("asked for copies") : globs) } as never);

        expect(service.of(config(dir, ["m/**"]), "memories")[0]?.files.map((file) => file.path)).toEqual(["m/a.md"]);
    });
});
