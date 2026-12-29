/**
 * A recipe's `copies`, end to end on a real engine: the `recipes.manifests` contributor adds the
 * `recipes.copies` entries, the active recipe carries its `repository`, `recipes.contents` lists the
 * copied files, the recipe config layers read a copied layer, `compiler.file-lookup` answers for
 * every copied file, and the build warns about a collision. A project's own recipe and a linked
 * recipe both copy from their working copy, taking only files git tracks.
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JsonObject } from "@sous-io/sous-plugin-api";
import type { RecipeCopy } from "@sous-io/sous-plugin-formats/types";
import { cleanTemp, fakeHost, fakeUrl, hashOf, indexFile, startEngine, tempDir, writeLockfile, writeRecipe } from "./helpers.js";

const URL = fakeUrl("acme", "recipes");
const IDENTITY = "fake.test/acme/recipes";
const GIT_ENV = { GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" };

let home: string;
let root: string;

/** Runs git in a directory, throwing on failure. */
function git(cwd: string, ...args: string[]): void {
    const result = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...GIT_ENV } });

    if (result.status !== 0) {
        throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
    }
}

/** Writes files under a folder; keys are `/`-separated paths. */
function write(base: string, files: Record<string, string>): void {
    for (const [file, text] of Object.entries(files)) {
        const target = path.join(base, ...file.split("/"));

        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, text, "utf8");
    }
}

/** Commits everything in a folder as a new git repository. */
function commitAll(base: string): void {
    git(base, "init", "-q", "-b", "main");
    git(base, "add", "-A");
    git(base, "commit", "-q", "-m", "files");
}

/** The config the user's files would give: nothing subscribed but what the test adds. */
function userConfig(extra: JsonObject = {}): () => JsonObject {
    return () => ({ repos: { "the-pantry": { enabled: false } }, subscriptions: { core: { enabled: false } }, ...extra });
}

const DOCS_COPY: RecipeCopy = { relativeTo: "repo", include: ["docs/**/*"], exclude: ["docs/adrs/**"], destination: "skills/widget/references", verbatim: true };
const LAYER_COPY: RecipeCopy = { relativeTo: "recipe", include: ["../../../shared/layer.yaml"], destination: "config", verbatim: false };

beforeEach(() => {
    home = tempDir();
    root = fs.realpathSync(tempDir());
});

afterEach(() => cleanTemp());

describe("a project's own recipe with copies", () => {
    /** A project whose own recipe acme/widget copies the project's docs and a shared config layer. */
    function project(): string {
        const dir = writeRecipe(
            path.join(root, ".sous/recipes/widget"),
            {
                namespace: "acme",
                name: "widget",
                version: "1.0.0",
                copies: [DOCS_COPY, LAYER_COPY],
                contents: [
                    { kind: "skills", include: ["skills/**"] },
                    { kind: "config", include: ["config/*"] },
                ],
            },
            { "skills/widget/SKILL.md": "# Widget\n", "skills/widget/references/install.md": "the recipe's own\n" },
        );

        write(root, { "docs/install.md": "copied install\n", "docs/adrs/0001.md": "left out\n", "shared/layer.yaml": "_vars:\n  fromCopy: true\n" });
        commitAll(root);
        write(root, { "docs/untracked.md": "not tracked\n" });

        return dir;
    }

    /**
     * The entity carries the project root and the recipe's path in it; every copy becomes a
     * recipes.copies entry that takes only tracked files.
     */
    it("should add the repository to the entity and one recipes.copies entry per copy", async () => {
        const dir = project();
        const { engine } = await startEngine({ root, home, data: userConfig() });
        const [recipe] = engine.config.entities.list("active-recipe");

        expect(recipe).toMatchObject({ id: "acme/widget", source: "project", repository: { root, recipePath: ".sous/recipes/widget" } });
        expect(engine.config.get("recipes.copies")).toEqual([
            { recipe: "acme/widget", dir, version: "1.0.0", repository: { root, recipePath: ".sous/recipes/widget" }, tracked: true, index: 0, copy: DOCS_COPY },
            { recipe: "acme/widget", dir, version: "1.0.0", repository: { root, recipePath: ".sous/recipes/widget" }, tracked: true, index: 1, copy: LAYER_COPY },
        ]);
    });

    /**
     * recipes.contents lists the tracked copied files at their landing paths, the copied file
     * replacing the recipe's own; an untracked or excluded file is not among them.
     */
    it("should list the tracked copied files among the recipe's contents", async () => {
        const dir = project();
        const { engine } = await startEngine({ root, home, data: userConfig() });
        const [skills] = engine.config.services.get("recipes.contents").of(engine.config, "skills");

        expect(skills?.files.map((file) => [file.path, file.source ?? "own", file.verbatim ?? false])).toEqual([
            ["skills/widget/SKILL.md", "own", false],
            ["skills/widget/references/install.md", path.join(root, "docs/install.md"), true],
        ]);
        expect(skills?.files[1]?.file).toBe(path.join(dir, "skills/widget/references/install.md"));
    });

    /** A config layer a copy brings in is merged like the recipe's own. */
    it("should merge a config layer a copy brings in", async () => {
        project();

        const { engine } = await startEngine({ root, home, data: userConfig() });

        expect(engine.config.get<Record<string, unknown>>("_vars")?.fromCopy).toBe(true);
    });

    /** compiler.file-lookup answers for each copied file at its landing path. */
    it("should answer compiler.file-lookup for every copied file", async () => {
        const dir = project();
        const { engine } = await startEngine({ root, home, data: userConfig() });
        const lookup = engine.config.services.get("compiler.file-lookup");

        expect(lookup.virtualFile(path.join(dir, "skills/widget/references/install.md"))).toEqual({ realPath: path.join(root, "docs/install.md"), verbatim: true });
        expect(lookup.virtualFile(path.join(dir, "config/layer.yaml"))).toEqual({ realPath: path.join(root, "shared/layer.yaml"), verbatim: false });
        expect(lookup.virtualFile(path.join(dir, "skills/widget/SKILL.md"))).toBeUndefined();
        expect(lookup.virtualFilesUnder(path.join(dir, "skills")).sort()).toEqual([path.join(dir, "skills/widget/references/install.md")]);
    });

    /** The build warns about the copied file replacing the recipe's own, naming both. */
    it("should warn about a collision while the config is built", async () => {
        project();

        const { reporter } = await startEngine({ root, home, data: userConfig() });

        expect(reporter.at("warning").filter((line) => line.includes("replaces the recipe's own file"))).toHaveLength(1);
        expect(reporter.at("warning").join("\n")).toContain(
            "In the recipe acme/widget, the copied file 'docs/install.md' (copies[0]) replaces the recipe's own file 'skills/widget/references/install.md'.",
        );
    });

    /**
     * Two builds in one process (a long-lived process such as the MCP server, or watch mode after
     * a change that rebuilds the config) never share a listing: each build has its own harness
     * objects and its own built config, so a copied file added between them is seen by the second.
     *
     * build; add and commit docs/new.md; build again
     * // the second config's lookup answers <recipe>/skills/widget/references/new.md
     */
    it("should see a copied file added between two builds in one process", async () => {
        const dir = project();
        const { engine } = await startEngine({ root, home, data: userConfig() });
        const landing = path.join(dir, "skills/widget/references/new.md");

        expect(engine.config.services.get("compiler.file-lookup").virtualFile(landing)).toBeUndefined();

        write(root, { "docs/new.md": "new\n" });
        git(root, "add", "docs/new.md");
        await engine.buildConfig();

        expect(engine.config.services.get("compiler.file-lookup").virtualFile(landing)).toEqual({ realPath: path.join(root, "docs/new.md"), verbatim: true });
        expect(engine.config.services.get("recipes.contents").of(engine.config, "skills")[0]?.files.map((file) => file.path)).toContain("skills/widget/references/new.md");
    });

    /** A copied file that is a symbolic link stops the build, naming the recipe and the path. */
    it("should refuse a symbolic link a copy matches", async () => {
        project();
        fs.symlinkSync(path.join(root, "docs/install.md"), path.join(root, "docs/link.md"));
        git(root, "add", "-A");

        await expect(startEngine({ root, home, data: userConfig() })).rejects.toThrow("The recipe acme/widget copies 'docs/link.md', which is a symbolic link.");
    });
});

describe("recipes without copies", () => {
    /** A recipe with no copies adds no entry, and the lookup knows no file. */
    it("should add no recipes.copies entry and answer no virtual file", async () => {
        const dir = writeRecipe(path.join(root, ".sous/recipes/plain"), { namespace: "acme", name: "plain", version: "1.0.0", contents: [{ kind: "skills", include: ["skills/**"] }] }, { "skills/p/SKILL.md": "# P\n" });
        const { engine, reporter } = await startEngine({ root, home, data: userConfig() });

        expect(engine.config.get("recipes.copies")).toEqual([]);
        expect(engine.config.services.get("compiler.file-lookup").virtualFilesUnder(dir)).toEqual([]);
        expect(engine.config.services.get("recipes.contents").of(engine.config, "skills")[0]?.files).toEqual([
            { path: "skills/p/SKILL.md", file: path.join(dir, "skills/p/SKILL.md"), base: path.join(dir, "skills") },
        ]);
        expect(reporter.at("warning").join("\n")).not.toContain("copies");
    });
});

describe("a linked recipe with copies", () => {
    /**
     * A linked recipe's repository is the checkout (the folder holding sous.repo.yaml), and its
     * copies come from the checkout's tracked files.
     */
    it("should copy from the linked checkout", async () => {
        const checkout = fs.realpathSync(tempDir());
        const source = writeRecipe(path.join(tempDir(), "alpha"), { namespace: "workflow", name: "alpha", version: "1.0.0", copies: [DOCS_COPY], contents: [{ kind: "skills", include: ["skills/**"] }] });

        write(checkout, { "sous.repo.yaml": "formatVersion: 1\nname: acme\nnamespaces:\n  workflow: {}\nrecipes:\n  - recipes/workflow/alpha\n", "docs/install.md": "linked docs\n" });
        fs.cpSync(source, path.join(checkout, "recipes/workflow/alpha"), { recursive: true });
        commitAll(checkout);
        fs.mkdirSync(path.join(root, ".sous"), { recursive: true });
        fs.writeFileSync(path.join(root, ".sous", "sous.links.json"), JSON.stringify({ formatVersion: 1, links: { acme: { path: checkout, linkedAt: "2026-10-01T00:00:00.000Z", origin: "path" } } }), "utf8");
        writeLockfile(
            { root, sousDir: path.join(root, ".sous"), configPath: undefined, confDir: "" },
            {
                formatVersion: 1,
                repos: { acme: { url: URL, identity: IDENTITY } },
                recipes: { "workflow/alpha": { repo: "acme", version: "1.0.0", hash: hashOf(source), requestedBy: ["project"], kind: "subscribes" } },
            },
        );

        const repo = { url: URL, index: indexFile("acme", { "workflow/alpha": { versions: { "1.0.0": { hash: hashOf(source) } } } }), trees: {} };
        const { engine } = await startEngine({ root, home, data: userConfig({ repos: { acme: { url: URL }, "the-pantry": { enabled: false } }, subscriptions: { core: { enabled: false }, "workflow/alpha": {} } }), hosts: [fakeHost([repo])] });
        const dir = path.join(checkout, "recipes/workflow/alpha");

        expect(engine.config.entities.list("active-recipe")[0]).toMatchObject({ source: "link", repository: { root: checkout, recipePath: "recipes/workflow/alpha" } });
        expect(engine.config.services.get("compiler.file-lookup").virtualFile(path.join(dir, "skills/widget/references/install.md"))).toEqual({
            realPath: path.join(checkout, "docs/install.md"),
            verbatim: true,
        });
    });
});
