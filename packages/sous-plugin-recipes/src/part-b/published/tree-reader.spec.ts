import { afterEach, describe, expect, it } from "vitest";
import { commitAll, makeGitRepo, runGit, testTools, writeFiles } from "../../../test/published/standins.js";
import { cleanTemp } from "../../../test/part-b/helpers.js";
import { gitTreeReader, normalizeTreePath, workingTreeReader } from "./tree-reader.js";

/**
 * Unit tests for reading a repository tree from a working tree and from the git object store. Every
 * repository is built in a temporary directory by the test.
 */

afterEach(() => {
    cleanTemp();
});

const git = testTools().git;

/** The files every test repository holds. */
const FILES = {
    "sous.repo.yaml": "recipes:\n  - recipes/core/a\n",
    "recipes/core/a/sous.recipe.yaml": "namespace: core\nname: a\n",
    "recipes/core/a/skills/a.md": "no newline at the end",
    "notes/ünïcödé.md": "ünïcödé\n",
};

describe("normalizeTreePath()", () => {
    /**
     * A path is relative to the root, with forward slashes, no `./` and no trailing slash; the root
     * itself is `""`.
     *
     * normalizeTreePath("./recipes/a/") // -> "recipes/a"
     * normalizeTreePath(".")            // -> ""
     */
    it("should normalize paths relative to the root", () => {
        expect(normalizeTreePath("./recipes/a/")).toBe("recipes/a");
        expect(normalizeTreePath("recipes//a")).toBe("recipes/a");
        expect(normalizeTreePath(".")).toBe("");
        expect(normalizeTreePath("")).toBe("");
    });
});

describe.each([
    ["workingTreeReader()", async (root: string) => workingTreeReader(root)],
    ["gitTreeReader()", async (root: string) => gitTreeReader(git, root, "HEAD")],
])("%s", (_name, open) => {
    /** A repository with `FILES` committed. */
    function repo(): string {
        const root = makeGitRepo();

        writeFiles(root, FILES);
        commitAll(root, "files");

        return root;
    }

    /**
     * It says which paths are files and which are directories, the root included.
     *
     * reader.isFile("recipes/core/a/sous.recipe.yaml") // -> true
     * reader.isDirectory("recipes/core")               // -> true
     */
    it("should tell files from directories", async () => {
        const reader = await open(repo());

        expect(reader.isFile("sous.repo.yaml")).toBe(true);
        expect(reader.isFile("./recipes/core/a/sous.recipe.yaml")).toBe(true);
        expect(reader.isFile("recipes/core")).toBe(false);
        expect(reader.isFile("missing.yaml")).toBe(false);
        expect(reader.isDirectory("recipes/core")).toBe(true);
        expect(reader.isDirectory("recipes/core/a/")).toBe(true);
        expect(reader.isDirectory("")).toBe(true);
        expect(reader.isDirectory("sous.repo.yaml")).toBe(false);
        expect(reader.isDirectory("missing")).toBe(false);
    });

    /**
     * A file's text comes back exactly, a missing last newline and non-ASCII text included; a missing
     * file is `undefined`.
     *
     * await reader.readText("recipes/core/a/skills/a.md") // -> "no newline at the end"
     */
    it("should read a file's exact text", async () => {
        const reader = await open(repo());

        expect(await reader.readText("recipes/core/a/skills/a.md")).toBe("no newline at the end");
        expect(await reader.readText("notes/ünïcödé.md")).toBe("ünïcödé\n");
        expect(await reader.readText("missing.yaml")).toBeUndefined();
    });

    /**
     * Several files are read at once, keyed by path; a missing one is left out.
     *
     * await reader.readTexts(["sous.repo.yaml", "missing"]) // -> Map { "sous.repo.yaml" => "recipes:..." }
     */
    it("should read several files at once", async () => {
        const reader = await open(repo());
        const texts = await reader.readTexts(["sous.repo.yaml", "missing", "recipes/core/a/skills/a.md", "notes/ünïcödé.md"]);

        expect([...texts.entries()]).toEqual([
            ["sous.repo.yaml", FILES["sous.repo.yaml"]],
            ["recipes/core/a/skills/a.md", FILES["recipes/core/a/skills/a.md"]],
            ["notes/ünïcödé.md", FILES["notes/ünïcödé.md"]],
        ]);
    });

    /**
     * It lists the files below a directory, sorted, and never the `.git` directory.
     *
     * reader.listFiles("recipes") // -> ["recipes/core/a/skills/a.md", "recipes/core/a/sous.recipe.yaml"]
     */
    it("should list the files below a directory", async () => {
        const reader = await open(repo());

        expect(reader.listFiles("recipes")).toEqual(["recipes/core/a/skills/a.md", "recipes/core/a/sous.recipe.yaml"]);
        expect(reader.listFiles()).toEqual(["notes/ünïcödé.md", "recipes/core/a/skills/a.md", "recipes/core/a/sous.recipe.yaml", "sous.repo.yaml"]);
        expect(reader.listFiles("missing")).toEqual([]);
    });

    /**
     * Names in messages say where a file is read from: its absolute path, or `<ref>:<path>`.
     *
     * reader.nameOf("sous.repo.yaml") // -> "/tmp/.../sous.repo.yaml" or "HEAD:sous.repo.yaml"
     */
    it("should name a file the way messages show it", async () => {
        const root = repo();
        const reader = await open(root);
        const name = reader.nameOf("./sous.repo.yaml");

        expect(name === `${reader.root}/sous.repo.yaml` || name === "HEAD:sous.repo.yaml").toBe(true);
        expect(reader.label.startsWith(reader.root)).toBe(true);
    });
});

describe("gitTreeReader()", () => {
    /**
     * It reads the tree of the commit a ref names, not the working tree: a file changed, added or
     * deleted since the tag reads as it was at the tag.
     *
     * await (await gitTreeReader(git, root, "core/a@1.0.0")).readText("sous.repo.yaml") // -> the tagged text
     */
    it("should read the tree at the ref, not the working tree", async () => {
        const root = makeGitRepo();

        writeFiles(root, FILES);
        commitAll(root, "files");
        runGit(root, "tag", "-a", "core/a@1.0.0", "-m", "core/a 1.0.0");
        writeFiles(root, { "sous.repo.yaml": "recipes: []\n", "added.md": "later\n" });
        runGit(root, "rm", "-q", "recipes/core/a/skills/a.md");
        commitAll(root, "later");

        const reader = await gitTreeReader(git, root, "core/a@1.0.0");

        expect(await reader.readText("sous.repo.yaml")).toBe(FILES["sous.repo.yaml"]);
        expect(reader.isFile("added.md")).toBe(false);
        expect(reader.isFile("recipes/core/a/skills/a.md")).toBe(true);
        expect(reader.label).toBe(`${reader.root} at 'core/a@1.0.0'`);
    });

    /**
     * A ref that names no commit is a readable error.
     *
     * await gitTreeReader(git, root, "nope@1.0.0") // throws "Sous could not read the files of 'nope@1.0.0'..."
     */
    it("should refuse a ref that names no commit", async () => {
        const root = makeGitRepo();

        writeFiles(root, FILES);
        commitAll(root, "files");

        await expect(gitTreeReader(git, root, "nope@1.0.0")).rejects.toThrow(/Sous could not read the files of 'nope@1\.0\.0'/);
    });
});
