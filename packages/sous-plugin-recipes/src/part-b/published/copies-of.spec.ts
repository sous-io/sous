import fs from "node:fs";
import path from "node:path";
import { ConfigError } from "@sous-io/sous-plugin-api";
import { hashDirectory } from "@sous-io/sous-plugin-formats";
import type { RecipeCopy, RecipeManifest } from "@sous-io/sous-plugin-formats/types";
import { afterEach, describe, expect, it } from "vitest";
import { commitAll, makeGitRepo, runGit, testTools, writeFiles } from "../../../test/published/standins.js";
import { cleanTemp, tempDir } from "../../../test/part-b/helpers.js";
import type { PublishedRecipe } from "../../types.js";
import { copySourcesOf, describeCopies } from "./copies-of.js";
import { PublishedData } from "./published-data.js";

afterEach(() => {
    cleanTemp();
});

/** A recipe at `recipes/widget` with the given copies. */
function widget(copies?: RecipeCopy[]): PublishedRecipe {
    const manifest = { formatVersion: 1, namespace: "acme", name: "widget", version: "1.0.0", ...(copies === undefined ? {} : { copies }) } as RecipeManifest & { namespace: string };

    return { key: "acme/widget", path: "recipes/widget", manifest };
}

/** The hash of exactly these files, each at its repository path: a folder holding them, hashed. */
async function hashOfFiles(root: string, files: readonly string[]) {
    const folder = tempDir("sous-expected-");

    for (const file of files) {
        const target = path.join(folder, ...file.split("/"));

        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(path.join(root, ...file.split("/")), target);
    }

    return hashDirectory(folder);
}

/** A repository with docs, a shared partial and the widget recipe, committed. */
function repository(): string {
    const root = makeGitRepo();

    writeFiles(root, {
        "docs/install.md": "install\n",
        "docs/guides/usage.md": "usage\n",
        "docs/adrs/0001.md": "decision\n",
        "shared/partial.md": "partial\n",
        "recipes/widget/sous.recipe.yaml": "formatVersion: 1\n",
        "recipes/widget/skills/widget/SKILL.md": "skill\n",
    });
    commitAll(root, "files");

    return root;
}

const DOCS: RecipeCopy = { relativeTo: "repo", include: ["docs/**/*"], exclude: ["docs/adrs/**"], destination: "skills/widget/references", verbatim: true };
const PARTIAL: RecipeCopy = { relativeTo: "recipe", include: ["../../shared/partial.md"], destination: "partials", verbatim: false };

describe("describeCopies()", () => {
    /**
     * describeCopies should give `undefined` for a manifest with no copies, reading nothing: the
     * root need not even exist.
     *
     * await describeCopies(tools, { root: "/nowhere", tracked: true }, widget());  // -> undefined
     */
    it("should give undefined, reading nothing, for a manifest with no copies", async () => {
        const nowhere = path.join(tempDir(), "missing");

        expect(await describeCopies(testTools(), { root: nowhere, tracked: true }, widget())).toBeUndefined();
        expect(await describeCopies(testTools(), { root: nowhere, tracked: true }, widget([]))).toBeUndefined();
    });

    /**
     * describeCopies should record one copy's repository patterns and the hash of the files they
     * match at their repository paths, an excluded file left out of the hash.
     *
     * describeCopies(tools, files, widget([docs/**\/*, exclude docs/adrs/**]))
     * // -> { sources: [{ include: ["docs/**\/*"], exclude: ["docs/adrs/**"] }], hash: hash of docs/install.md and docs/guides/usage.md }
     */
    it("should record one copy's patterns and the hash of the files it matches, without the excluded ones", async () => {
        const root = repository();
        const copies = await describeCopies(testTools(), { root, tracked: true }, widget([DOCS]));

        expect(copies).toEqual({ sources: [{ include: ["docs/**/*"], exclude: ["docs/adrs/**"] }], hash: await hashOfFiles(root, ["docs/guides/usage.md", "docs/install.md"]) });
    });

    /**
     * describeCopies should record several copies in manifest order, a `relativeTo: recipe`
     * pattern resolved against the recipe's folder, and one hash over every copy's files.
     *
     * describeCopies(tools, files, widget([PARTIAL, DOCS])).sources
     * // -> [{ include: ["shared/partial.md"] }, { include: ["docs/**\/*"], exclude: ["docs/adrs/**"] }]
     */
    it("should record several copies in manifest order, resolving relativeTo recipe, under one hash", async () => {
        const root = repository();
        const copies = await describeCopies(testTools(), { root, tracked: true }, widget([PARTIAL, DOCS]));

        expect(copies?.sources).toEqual([{ include: ["shared/partial.md"] }, { include: ["docs/**/*"], exclude: ["docs/adrs/**"] }]);
        expect(copies?.hash).toBe(await hashOfFiles(root, ["docs/guides/usage.md", "docs/install.md", "shared/partial.md"]));
    });

    /**
     * describeCopies should give the same patterns for `relativeTo: repo` and `relativeTo: recipe`
     * when both name the same files, and so the same hash.
     *
     * widget([{ relativeTo: "repo", include: ["shared/partial.md"] }]) and widget([PARTIAL]) -> equal
     */
    it("should give the same record for relativeTo repo and relativeTo recipe naming the same files", async () => {
        const root = repository();
        const fromRepo = await describeCopies(testTools(), { root, tracked: true }, widget([{ ...PARTIAL, relativeTo: "repo", include: ["shared/partial.md"] }]));

        expect(fromRepo).toEqual(await describeCopies(testTools(), { root, tracked: true }, widget([PARTIAL])));
    });

    /**
     * describeCopies should, with `tracked: true`, leave out a file git does not track, and with
     * `tracked: false` take every file on disk.
     *
     * an untracked docs/draft.md: tracked true -> not hashed; tracked false -> hashed
     */
    it("should take only tracked files when tracked, and every file on disk when not", async () => {
        const root = repository();

        writeFiles(root, { "docs/draft.md": "draft\n" });

        expect((await describeCopies(testTools(), { root, tracked: true }, widget([DOCS])))?.hash).toBe(await hashOfFiles(root, ["docs/guides/usage.md", "docs/install.md"]));
        expect((await describeCopies(testTools(), { root, tracked: false }, widget([DOCS])))?.hash).toBe(await hashOfFiles(root, ["docs/draft.md", "docs/guides/usage.md", "docs/install.md"]));
    });

    /**
     * describeCopies should give the same hash from the working tree and from a checkout of the tag
     * of the same commit: a whole linked worktree (as release checks a tag), and a checkout of only
     * the copies' folders into a plain folder (as the tags index hashes a tag by hand).
     *
     * working tree == git worktree at the tag == `git --work-tree <dir> checkout <tag> -- docs shared`
     */
    it("should give the same hash from the working tree and from checkouts of the tag of the same commit", async () => {
        const root = repository();

        runGit(root, "tag", "acme/widget@1.0.0");

        const recipe = widget([PARTIAL, DOCS]);
        const fromWorkingTree = await describeCopies(testTools(), { root, tracked: true }, recipe);
        const worktree = path.join(tempDir("sous-worktree-"), "tree");

        runGit(root, "worktree", "add", "--detach", "--quiet", worktree, "acme/widget@1.0.0");

        const partial = tempDir("sous-partial-checkout-");

        runGit(root, "--work-tree", partial, "checkout", "acme/widget@1.0.0", "--", "docs", "shared/partial.md");
        runGit(root, "reset", "--quiet");

        expect(await describeCopies(testTools(), { root: worktree, tracked: true }, recipe)).toEqual(fromWorkingTree);
        expect(await describeCopies(testTools(), { root: partial, tracked: false }, recipe)).toEqual(fromWorkingTree);
    });

    /**
     * describeCopies should refuse a symbolic link among the matched files, naming the recipe and
     * the path, so no link's content is hashed as a file.
     *
     * docs/link.md -> install.md  =>  ConfigError naming acme/widget and docs/link.md
     */
    it("should refuse a symbolic link among the matched files", async () => {
        const root = repository();

        fs.symlinkSync("install.md", path.join(root, "docs", "link.md"));
        commitAll(root, "a link");

        const refused = describeCopies(testTools(), { root, tracked: true }, widget([DOCS]));

        await expect(refused).rejects.toThrow(ConfigError);
        await expect(refused).rejects.toThrow(/acme\/widget[\s\S]*docs\/link\.md/);
    });

    /**
     * describeCopies should refuse a `relativeTo: recipe` pattern that climbs above the repository.
     *
     * include: ["../../../outside/**"] from recipes/widget  =>  ConfigError
     */
    it("should refuse a pattern that climbs above the repository", async () => {
        const root = repository();

        await expect(describeCopies(testTools(), { root, tracked: true }, widget([{ ...PARTIAL, include: ["../../../outside/**"] }]))).rejects.toThrow(ConfigError);
    });
});

describe("copySourcesOf()", () => {
    /**
     * copySourcesOf should give each copy's repository patterns in manifest order, and `[]` for a
     * manifest with no copies.
     *
     * copySourcesOf(widget([PARTIAL])) -> [{ include: ["shared/partial.md"] }]
     */
    it("should give each copy's repository patterns, and none without copies", () => {
        expect(copySourcesOf(widget([PARTIAL, DOCS]))).toEqual([{ include: ["shared/partial.md"] }, { include: ["docs/**/*"], exclude: ["docs/adrs/**"] }]);
        expect(copySourcesOf(widget())).toEqual([]);
    });
});

describe("PublishedData.copiesOf()", () => {
    /**
     * copiesOf should be the service's door to describeCopies, which the authoring plugin calls.
     *
     * new PublishedData(tools).copiesOf({ root, tracked: true }, recipe) -> describeCopies(...)
     */
    it("should describe a version's copies through recipes.published", async () => {
        const root = repository();
        const tools = testTools();

        expect(await new PublishedData(tools).copiesOf({ root, tracked: true }, widget([DOCS]))).toEqual(await describeCopies(tools, { root, tracked: true }, widget([DOCS])));
    });
});
