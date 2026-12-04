import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { commitAll, makeGitRepo, runGit, testTools, writeFiles } from "../../../test/published/standins.js";
import { cleanTemp } from "../../../test/part-b/helpers.js";
import type { RecipePathExpander } from "../../types.js";
import { literalRecipePaths, readRepoSnapshot } from "./snapshot.js";
import { gitTreeReader, workingTreeReader } from "./tree-reader.js";

/**
 * Unit tests for reading a repository from one tree. Every repository is built in a temporary
 * directory by the test, and read both from the working tree and from the git object store.
 */

afterEach(() => {
    cleanTemp();
});

const tools = testTools();

/** A repository with two recipes, its manifest at `manifestAt` (`sous.repo.yaml` or `.sous/sous.repo.yaml`). */
function twoRecipes(manifestAt = "sous.repo.yaml"): string {
    const root = makeGitRepo();

    writeFiles(root, {
        [manifestAt]: "name: widget\nnamespaces:\n  core: {}\nrecipes:\n  - recipes/core/a\n  - recipes/core/b\n",
        "recipes/core/a/sous.recipe.yaml": "formatVersion: 1\nnamespace: core\nname: a\nversion: 1.0.0\ndepends:\n  - core/b\nx-note: kept\n",
        "recipes/core/b/sous.recipe.json": '{ "formatVersion": 1, "namespace": "core", "name": "b" }\n',
    });
    commitAll(root, "two recipes");

    return root;
}

describe("readRepoSnapshot()", () => {
    /**
     * It reads the manifest and every recipe it lists, in order, from a working tree and from a
     * commit alike; a recipe with no version is kept.
     *
     * (await readRepoSnapshot(tools, reader)).recipes.map((recipe) => recipe.key) // -> ["core/a", "core/b"]
     */
    it.each([
        ["a working tree", (root: string) => Promise.resolve(workingTreeReader(root))],
        ["a commit", (root: string) => gitTreeReader(tools.git, root, "HEAD")],
    ])("should read the manifest and every recipe from %s", async (_name, open) => {
        const root = twoRecipes();
        const reader = await open(root);
        const snapshot = await readRepoSnapshot(tools, reader);

        expect(snapshot.problems).toEqual([]);
        expect(snapshot.rootDir).toBe(reader.root);
        expect(snapshot.manifestPath).toBe(path.join(reader.root, "sous.repo.yaml"));
        expect(snapshot.location).toEqual({ path: snapshot.manifestPath, directory: reader.root, root: reader.root });
        expect(snapshot.manifest.name).toBe("widget");
        expect(snapshot.recipes.map((recipe) => [recipe.key, recipe.path, path.basename(recipe.manifestPath), recipe.manifest.version])).toEqual([
            ["core/a", "recipes/core/a", "sous.recipe.yaml", "1.0.0"],
            ["core/b", "recipes/core/b", "sous.recipe.json", undefined],
        ]);
        expect(snapshot.recipes[0]!.dir).toBe(path.join(reader.root, "recipes", "core", "a"));
        expect(snapshot.recipes[0]!.raw).toMatchObject({ "x-note": "kept" });
    });

    /**
     * With no manifest at the root, it reads the one in `.sous/`.
     *
     * (await readRepoSnapshot(tools, reader)).location.directory // -> "<root>/.sous"
     */
    it("should find the manifest in .sous/ when the root has none", async () => {
        const root = twoRecipes(".sous/sous.repo.yaml");
        const reader = await gitTreeReader(tools.git, root, "HEAD");
        const snapshot = await readRepoSnapshot(tools, reader);

        expect(snapshot.location.directory).toBe(path.join(reader.root, ".sous"));
        expect(snapshot.recipes.map((recipe) => recipe.key)).toEqual(["core/a", "core/b"]);
    });

    /**
     * It reads the repository as the commit holds it, not as the working tree does.
     *
     * readRepoSnapshot(tools, await gitTreeReader(git, root, "core/a@1.0.0")) // -> the recipes at that tag
     */
    it("should read the repository at a tag", async () => {
        const root = twoRecipes();

        runGit(root, "tag", "-a", "core/a@1.0.0", "-m", "core/a 1.0.0");
        writeFiles(root, { "sous.repo.yaml": "recipes:\n  - recipes/core/a\n" });
        commitAll(root, "drop b");

        const atTag = await readRepoSnapshot(tools, await gitTreeReader(tools.git, root, "core/a@1.0.0"));
        const now = await readRepoSnapshot(tools, workingTreeReader(root));

        expect(atTag.recipes.map((recipe) => recipe.key)).toEqual(["core/a", "core/b"]);
        expect(now.recipes.map((recipe) => recipe.key)).toEqual(["core/a"]);
    });

    /**
     * Every entry it cannot read is an error, and the rest are still read: a missing folder, a folder
     * with no manifest, a manifest that does not parse, one with no namespace, and a glob pattern.
     *
     * readRepoSnapshot(tools, reader).problems.map((problem) => problem.where)
     * // -> ["recipes/*", "recipes/missing", "recipes/empty", "recipes/broken/sous.recipe.yaml", "recipes/nameless/sous.recipe.yaml"]
     */
    it("should report every entry it cannot read", async () => {
        const root = makeGitRepo();

        writeFiles(root, {
            "sous.repo.yaml": "recipes:\n  - recipes/missing\n  - recipes/empty\n  - recipes/broken\n  - recipes/nameless\n  - recipes/good\n  - recipes/*\n",
            "recipes/empty/notes.md": "no manifest\n",
            "recipes/broken/sous.recipe.yaml": "name: [unclosed\n",
            "recipes/nameless/sous.recipe.yaml": "formatVersion: 1\nname: nameless\n",
            "recipes/good/sous.recipe.yaml": "formatVersion: 1\nnamespace: core\nname: good\n",
        });
        commitAll(root, "mixed");

        for (const reader of [workingTreeReader(root), await gitTreeReader(tools.git, root, "HEAD")]) {
            const snapshot = await readRepoSnapshot(tools, reader);

            expect(snapshot.recipes.map((recipe) => recipe.key)).toEqual(["core/good"]);
            expect(snapshot.problems.map((problem) => [problem.level, problem.where])).toEqual([
                ["error", "recipes/*"],
                ["error", "recipes/missing"],
                ["error", "recipes/empty"],
                ["error", "recipes/broken/sous.recipe.yaml"],
                ["error", "recipes/nameless/sous.recipe.yaml"],
            ]);
            expect(snapshot.problems[0]!.message).toContain("glob pattern");
            expect(snapshot.problems[4]!.message).toContain("names no 'namespace'");
        }
    });

    /**
     * A caller may expand the `recipes` entries itself; what it returns is read.
     *
     * readRepoSnapshot(tools, reader, { expand: everyFolderUnder("recipes") }) // -> every recipe folder
     */
    it("should read the folders a given expansion returns", async () => {
        const root = makeGitRepo();

        writeFiles(root, {
            "sous.repo.yaml": "recipes: recipes/core/*\n",
            "recipes/core/a/sous.recipe.yaml": "formatVersion: 1\nnamespace: core\nname: a\n",
            "recipes/core/b/sous.recipe.yaml": "formatVersion: 1\nnamespace: core\nname: b\n",
        });
        commitAll(root, "globbed");

        const seen: string[][] = [];
        const expand: RecipePathExpander = (entries, { reader, manifestName }) => {
            seen.push([...entries, manifestName]);

            return { paths: ["recipes/core/a", "recipes/core/b"].filter((folder) => reader.isDirectory(folder)), problems: [] };
        };
        const snapshot = await readRepoSnapshot(tools, await gitTreeReader(tools.git, root, "HEAD"), { expand });

        expect(seen).toEqual([["recipes/core/*", "sous.repo.yaml"]]);
        expect(snapshot.problems).toEqual([]);
        expect(snapshot.recipes.map((recipe) => recipe.key)).toEqual(["core/a", "core/b"]);
    });

    /**
     * A tree with no repository manifest is an error naming what was read.
     *
     * await readRepoSnapshot(tools, reader) // throws "<root> at 'HEAD' holds no 'sous.repo.yaml'..."
     */
    it("should refuse a tree with no repository manifest", async () => {
        const root = makeGitRepo();

        writeFiles(root, { "README.md": "nothing here\n" });
        commitAll(root, "no manifest");

        await expect(readRepoSnapshot(tools, await gitTreeReader(tools.git, root, "HEAD"))).rejects.toThrow(/at 'HEAD' holds no 'sous\.repo\.yaml'/);
    });
});

describe("literalRecipePaths()", () => {
    /**
     * Each entry is a folder; a glob pattern is an error naming the manifest.
     *
     * literalRecipePaths(["recipes/a", "recipes/{b,c}"], ...) // -> { paths: ["recipes/a"], problems: [one error] }
     */
    it("should keep folders and refuse glob patterns", () => {
        const result = literalRecipePaths(["recipes/a", "recipes/{b,c}"], { reader: workingTreeReader("."), manifestName: "sous.repo.json" });

        expect(result.paths).toEqual(["recipes/a"]);
        expect(result.problems).toHaveLength(1);
        expect(result.problems[0]!.message).toContain("in sous.repo.json");
    });
});
