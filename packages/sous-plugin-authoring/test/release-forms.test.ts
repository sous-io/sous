/**
 * `sous repo release` for each place a repository keeps its published data (embedded in
 * `sous.repo.yaml`, an index file, or its tags alone), and for what a release now does before it
 * publishes: expand glob patterns, write a namespace file for a namespace worked out from outside
 * the recipe, give a recipe with no version its first version, offer to publish the project's own
 * recipes a published one depends on, and offer to create a missing `sous.repo.yaml`. Every
 * repository, and the bare remote a push goes to, is built in a temporary directory.
 */

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BufferedReporter, nonInteractivePrompter, scriptedPrompter, type Prompter } from "@sous-io/sous-plugin-api";
import type { IndexFile } from "@sous-io/sous-plugin-formats/types";
import type { ProjectActiveRecipe } from "@sous-io/sous-plugin-recipes/types";
import { runRelease } from "../src/release/release.js";
import type { RepoReleaseInput } from "../src/types.js";
import { commitAll, git, initRepo, makeTmpDir, writeFile, type TmpDir } from "./support/git-repo.js";
import { testTools, type TestToolsOptions } from "./support/standins.js";

let tmp: TmpDir;
let repo: string;
let reporter: BufferedReporter;

beforeEach(() => {
    tmp = makeTmpDir("sous-release-forms-");
    repo = path.join(tmp.path, "widget");
    fs.mkdirSync(repo);
    initRepo(repo);
    reporter = new BufferedReporter();
});

afterEach(() => {
    tmp.cleanup();
});

/** Runs a release in the repository. */
function release(input: RepoReleaseInput, options: TestToolsOptions & { prompter?: Prompter } = {}) {
    const tools = testTools({ reporter, prompter: nonInteractivePrompter, sousVersion: "1.2.3", ...options });

    return runRelease(tools, input, { cwd: repo, now: new Date("2026-12-03T12:00:00.000Z") });
}

/** The message of an annotated tag. */
const tagMessage = (tag: string) => git(repo, "for-each-ref", "--format=%(contents)", `refs/tags/${tag}`);

/** The commit HEAD names. */
const head = () => git(repo, "rev-parse", "HEAD");

/** A bare repository in the temporary directory, added as `origin`, with `main` pushed to it. */
function bareOrigin(): string {
    const remote = path.join(tmp.path, "origin.git");

    git(tmp.path, "init", "--quiet", "--bare", "--initial-branch", "main", remote);
    git(repo, "remote", "add", "origin", remote);
    git(repo, "push", "--quiet", "origin", "main");

    return remote;
}

/** The tags a remote holds. */
const remoteTags = (remote: string) =>
    git(tmp.path, "ls-remote", "--tags", remote)
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split("\t")[1]!.replace(/^refs\/tags\//, ""))
        .filter((tag) => !tag.endsWith("^{}"));

/** A project recipe entity, as the `recipes.project` contributor adds it. */
function projectRecipe(key: string, dir: string, namespaceFrom: ProjectActiveRecipe["namespaceFrom"]): ProjectActiveRecipe {
    const [namespace, name] = key.split("/") as [string, string];

    return {
        id: key,
        namespace,
        name,
        repo: "project",
        identity: "project",
        kind: "subscribes",
        requestedBy: ["project"],
        dir: path.join(repo, dir),
        source: "project",
        manifest: { formatVersion: 1, namespace, name, contents: [] },
        namespaceFrom,
    } as unknown as ProjectActiveRecipe;
}

describe("release by where the published data lives", () => {
    /**
     * Tags only, on a machine: the release writes no index, and commits the files it had to change
     * (the first version, and a namespace file for a namespace worked out from the config's name)
     * before it cuts the tag, which carries the version's content hash.
     *
     * .sous/sous.repo.yaml { index: tags, recipes: .sous/recipes/* }, .sous/recipes/review-helpers
     * with no namespace and no version, config name "Acme Tools"
     * // -> .sous/recipes/sous.namespace.yaml (name: acme-tools), version: 1.0.0, one commit,
     * //    the tag acme-tools/review-helpers@1.0.0 with "Sous-Hash: sha256-..."
     */
    it("should commit the recipe file changes, then tag, writing no index, for index: tags on a machine", async () => {
        writeFile(repo, ".sous/sous.repo.yaml", "index: tags\nrecipes: .sous/recipes/*\n");
        writeFile(repo, ".sous/recipes/review-helpers/sous.recipe.yaml", "formatVersion: 1\nname: review-helpers\n# keep me\ncontents: []\n");
        commitAll(repo, "a recipe");

        const result = await release({ yes: true }, { configName: "Acme Tools" });

        expect(result.publishedIn).toBe("tags");
        expect(result.index).toBeUndefined();
        expect(result.tagged).toEqual(["acme-tools/review-helpers@1.0.0"]);
        expect(result.committed).toBe(true);
        expect(fs.readFileSync(path.join(repo, ".sous/recipes/sous.namespace.yaml"), "utf8")).toBe("name: acme-tools\n");
        expect(fs.readFileSync(path.join(repo, ".sous/recipes/review-helpers/sous.recipe.yaml"), "utf8")).toContain("# keep me");
        expect(fs.readFileSync(path.join(repo, ".sous/recipes/review-helpers/sous.recipe.yaml"), "utf8")).toMatch(/^version: 1\.0\.0$/m);
        expect(fs.readFileSync(path.join(repo, ".sous/sous.repo.yaml"), "utf8")).toBe("index: tags\nrecipes: .sous/recipes/*\n");
        expect(fs.existsSync(path.join(repo, "sous.index.json"))).toBe(false);
        expect(fs.existsSync(path.join(repo, ".sous/sous.index.json"))).toBe(false);
        expect(git(repo, "status", "--porcelain")).toBe("");
        expect(git(repo, "rev-parse", "acme-tools/review-helpers@1.0.0^{commit}")).toBe(head());
        expect(tagMessage("acme-tools/review-helpers@1.0.0")).toMatch(/^Sous-Hash: sha256-[0-9a-f]{64}$/m);

        // The namespace file holds the key without the config's name now.
        const again = await release({ dryRun: true, includeUnchanged: true });

        expect(again.plan.map((entry) => entry.key)).toEqual(["acme-tools/review-helpers"]);
    });

    /**
     * Tags only, with `--ci --push --yes` from a checkout of a release commit (what the sous
     * repository's own pipeline runs): no file changes and no commit, only the tag, pushed to the
     * remote with the branch left alone. A file outside what it publishes may have changed (a
     * migration in the checkout) without stopping it.
     *
     * .sous/sous.repo.yaml { index: tags }, core/sous-skills at 1.2.3, detached HEAD
     * // -> the tag core/sous-skills@1.2.3 on origin; HEAD and the working tree as they were
     */
    it("should only create and push tags with --ci --push on index: tags", async () => {
        writeFile(repo, ".sous/sous.repo.yaml", "name: sous\nindex: tags\nnamespaces:\n  core:\n    description: Core.\nrecipes:\n  - .sous/recipes/core/sous-skills\n");
        writeFile(repo, ".sous/recipes/core/sous-skills/sous.recipe.yaml", "formatVersion: 1\nnamespace: core\nname: sous-skills\nversion: 1.2.3\ncontents: []\n");
        writeFile(repo, ".sous/recipes/core/sous-skills/skills/a.md", "a\n");
        writeFile(repo, ".sous/sous.config.json", "{}\n");
        commitAll(repo, "chore: release v1.2.3");

        const remote = bareOrigin();
        const remoteMain = git(tmp.path, "ls-remote", remote, "refs/heads/main");

        git(repo, "checkout", "--quiet", "--detach");
        writeFile(repo, ".sous/sous.config.json", '{ "migrated": true }\n');

        const before = head();
        const result = await release({ ci: true, push: true, yes: true });

        expect(result.tagged).toEqual(["core/sous-skills@1.2.3"]);
        expect(result.committed).toBe(false);
        expect(result.pushed).toBe(true);
        expect(head()).toBe(before);
        expect(git(repo, "status", "--porcelain")).toBe("M .sous/sous.config.json");
        expect(remoteTags(remote)).toEqual(["core/sous-skills@1.2.3"]);
        expect(git(tmp.path, "ls-remote", remote, "refs/heads/main")).toBe(remoteMain);
        expect(tagMessage("core/sous-skills@1.2.3")).toContain("Sous-Hash: sha256-");

        // The next run finds nothing new and changes nothing.
        const second = await release({ ci: true, push: true, yes: true });

        expect(second.plan).toEqual([]);
        expect(head()).toBe(before);
    });

    /**
     * Tags only with `--ci`: a recipe with no version, or whose namespace needs a namespace file,
     * would need a file changed, so the run stops naming what to commit; `--check` says the same on
     * the pull request.
     */
    it("should refuse --ci on index: tags when a file would have to change", async () => {
        writeFile(repo, "sous.repo.yaml", "index: tags\nrecipes: recipes/*\n");
        writeFile(repo, "recipes/solo/sous.recipe.yaml", "formatVersion: 1\nname: solo\ncontents: []\n");
        commitAll(repo, "a recipe");

        await expect(release({ ci: true, yes: true })).rejects.toThrow(/cannot be released yet/);

        const errors = reporter.at("error").join("\n");

        expect(errors).toContain("'--ci' changes no file in a repository that publishes through its tags");
        expect(errors).toContain("Set 'version: 1.0.0'");
        expect(errors).toContain("Create it holding 'name: widget'");
        expect(git(repo, "tag", "--list")).toBe("");

        await expect(release({ check: true })).rejects.toThrow(/cannot be released yet/);
    });

    /**
     * An index file at the path `index` names: the first version is written into a manifest that
     * names none, and the index is written there.
     *
     * index: data/recipes.json // -> data/recipes.json written, core/a at 1.0.0
     */
    it("should write the index file index names, and a first version", async () => {
        writeFile(repo, "sous.repo.yaml", "index: data/recipes.json\nrecipes:\n  - recipes/a\n");
        writeFile(repo, "recipes/a/sous.recipe.yaml", "formatVersion: 1\nnamespace: core\nname: a\ncontents: []\n");
        commitAll(repo, "a recipe");

        const result = await release({ yes: true });
        const index = JSON.parse(fs.readFileSync(path.join(repo, "data/recipes.json"), "utf8")) as IndexFile;

        expect(result.publishedIn).toBe("file");
        expect(result.plan.map((entry) => [entry.key, entry.to, entry.bump])).toEqual([["core/a", "1.0.0", "first"]]);
        expect(index.name).toBe("widget");
        expect(index.namespaces).toEqual({ core: {} });
        expect(Object.keys(index.recipes["core/a"]!.versions)).toEqual(["1.0.0"]);
        expect(fs.existsSync(path.join(repo, "sous.index.json"))).toBe(false);
        expect(git(repo, "status", "--porcelain")).toBe("");
        expect(tagMessage("core/a@1.0.0")).toContain(`Sous-Hash: ${index.recipes["core/a"]!.versions["1.0.0"]!.hash}`);
    });

    /**
     * An index file beside a manifest in `.sous/` is the one written: clients read the index
     * beside the manifest they find, never one at the root.
     *
     * .sous/sous.repo.yaml with .sous/sous.index.json beside it // -> .sous/sous.index.json written
     */
    it("should write the index file beside a manifest in .sous/", async () => {
        writeFile(repo, ".sous/sous.repo.yaml", "recipes:\n  - recipes/a\n");
        writeFile(repo, ".sous/sous.index.json", "{}\n");
        writeFile(repo, "recipes/a/sous.recipe.yaml", "formatVersion: 1\nnamespace: core\nname: a\nversion: 1.0.0\ncontents: []\n");
        commitAll(repo, "a recipe");

        const result = await release({ yes: true });
        const index = JSON.parse(fs.readFileSync(path.join(repo, ".sous/sous.index.json"), "utf8")) as IndexFile;

        expect(result.publishedIn).toBe("file");
        expect(result.indexPath).toBe(path.join(repo, ".sous", "sous.index.json"));
        expect(Object.keys(index.recipes)).toEqual(["core/a"]);
        expect(fs.existsSync(path.join(repo, "sous.index.json"))).toBe(false);
        expect(git(repo, "status", "--porcelain")).toBe("");
    });

    /**
     * Embedded, with glob patterns: every recipe a pattern covers is published, a namespace worked
     * out from the git remote gets a namespace file, and a recipe whose namespace came from its
     * folder gets one in that folder too, so the new file does not change its key. A namespace
     * file's description reaches the published data.
     *
     * recipes: recipes/* over recipes/solo (no namespace), recipes/tools/lint (from its folder)
     * // -> recipes/sous.namespace.yaml (name: gadget), recipes/tools/sous.namespace.yaml (name: tools)
     */
    it("should expand patterns and keep worked-out namespaces fixed, embedded", async () => {
        writeFile(repo, "sous.repo.yaml", "recipes:\n  - recipes/*\n");
        writeFile(repo, "recipes/solo/sous.recipe.yaml", "formatVersion: 1\nname: solo\nversion: 0.1.0\nrecommends:\n  - tools/lint\ncontents: []\n");
        writeFile(repo, "recipes/tools/lint/sous.recipe.yaml", "formatVersion: 1\nname: lint\nversion: 0.1.0\ncontents: []\n");
        writeFile(repo, "recipes/kit/sous.namespace.yaml", "name: review-kit\ndescription: Review tools.\n");
        writeFile(repo, "recipes/kit/check/sous.recipe.yaml", "formatVersion: 1\nname: check\nversion: 0.1.0\ncontents: []\n");
        commitAll(repo, "three recipes");
        git(repo, "remote", "add", "origin", "git@github.com:acme/gadget.git");

        const result = await release({ yes: true });
        const manifest = fs.readFileSync(path.join(repo, "sous.repo.yaml"), "utf8");
        const embedded = testTools().manifests.parseText(manifest, "sous.repo.yaml") as { published: Pick<IndexFile, "namespaces" | "recipes"> };

        expect(result.tagged.sort()).toEqual(["gadget/solo@0.1.0", "review-kit/check@0.1.0", "tools/lint@0.1.0"]);
        expect(fs.readFileSync(path.join(repo, "recipes/sous.namespace.yaml"), "utf8")).toBe("name: gadget\n");
        expect(fs.readFileSync(path.join(repo, "recipes/tools/sous.namespace.yaml"), "utf8")).toBe("name: tools\n");
        expect(embedded.published.namespaces).toEqual({ gadget: {}, "review-kit": { description: "Review tools." }, tools: {} });
        expect(embedded.published.recipes["gadget/solo"]!.versions["0.1.0"]!.recommends).toEqual([{ key: "tools/lint", declared: "tools/lint", range: "^0.1.0" }]);
        expect(git(repo, "status", "--porcelain")).toBe("");
    });
});

describe("release questions", () => {
    /** A published recipe depending on one of the project's own that the repository does not publish. */
    function privateDependency(): void {
        writeFile(repo, "sous.repo.yaml", "index: sous.index.json\nrecipes:\n  - .sous/recipes/core/main\n");
        writeFile(repo, ".sous/recipes/core/main/sous.recipe.yaml", "formatVersion: 1\nnamespace: core\nname: main\nversion: 1.0.0\ndepends:\n  - core/helper\ncontents: []\n");
        writeFile(repo, ".sous/recipes/core/helper/sous.recipe.yaml", "formatVersion: 1\nname: helper\nversion: 2.0.0\ncontents: []\n");
        commitAll(repo, "a recipe and its private dependency");
    }

    const project = () => ({ projectRoot: repo, projectRecipes: [projectRecipe("core/helper", ".sous/recipes/core/helper", "folder")] });

    /**
     * Without a terminal and without --publish-dependencies, the release stops naming the switch;
     * --check reports it as an error; nothing is written.
     */
    it("should refuse a private dependency without a terminal, and report it under --check", async () => {
        privateDependency();

        await expect(release({ yes: true }, project())).rejects.toThrow(/--publish-dependencies/);
        await expect(release({ check: true }, project())).rejects.toThrow(/cannot be released yet/);
        expect(reporter.at("error").join("\n")).toContain("'core/main' depends on 'core/helper', which this project has (in .sous/recipes/core/helper)");
        expect(git(repo, "status", "--porcelain")).toBe("");
    });

    /**
     * Answering yes (or passing --publish-dependencies) lists the dependency's folder in the
     * manifest, keeps its key with a namespace file, and publishes it first.
     */
    it("should publish a private dependency when told to", async () => {
        privateDependency();

        const asking = scriptedPrompter([true]);
        const result = await release({ yes: true }, { ...project(), prompter: asking });

        expect(asking.asked).toEqual(["Publish it too?"]);
        expect(result.tagged).toEqual(["core/helper@2.0.0", "core/main@1.0.0"]);
        expect(fs.readFileSync(path.join(repo, "sous.repo.yaml"), "utf8")).toBe(
            "index: sous.index.json\nrecipes:\n  - .sous/recipes/core/main\n  - .sous/recipes/core/helper\n",
        );
        expect(fs.readFileSync(path.join(repo, ".sous/recipes/core/sous.namespace.yaml"), "utf8")).toBe("name: core\n");
        expect(git(repo, "status", "--porcelain")).toBe("");
    });

    /** The switch answers the question without a terminal. */
    it("should publish a private dependency with --publish-dependencies", async () => {
        privateDependency();

        const result = await release({ yes: true, publishDependencies: true }, project());

        expect(result.tagged).toEqual(["core/helper@2.0.0", "core/main@1.0.0"]);
    });

    /**
     * With no sous.repo.yaml, a release offers to create one at the project root listing the
     * project's recipe paths; without a terminal it fails naming --create-manifest, and with it
     * the manifest is created, the recipes published embedded, and the manifest committed.
     */
    it("should create a missing sous.repo.yaml when told to", async () => {
        writeFile(repo, ".sous/recipes/core/x/sous.recipe.yaml", "formatVersion: 1\nnamespace: core\nname: x\nversion: 1.0.0\ncontents: []\n");
        commitAll(repo, "a project recipe");

        await expect(release({ yes: true }, { projectRoot: repo })).rejects.toThrow(/--create-manifest/);
        expect(fs.existsSync(path.join(repo, "sous.repo.yaml"))).toBe(false);

        const result = await release({ yes: true, createManifest: true }, { projectRoot: repo });
        const manifest = fs.readFileSync(path.join(repo, "sous.repo.yaml"), "utf8");

        expect(result.publishedIn).toBe("embedded");
        expect(result.tagged).toEqual(["core/x@1.0.0"]);
        expect(manifest).toMatch(/^# Note: Comments are systematically removed from this file\.\nrecipes:\n {2}- \.sous\/recipes\/\*\n/);
        expect(manifest).toContain("published:");
        expect(git(repo, "status", "--porcelain")).toBe("");
        expect(git(repo, "show", "--name-only", "--format=", "HEAD").split("\n")).toContain("sous.repo.yaml");
    });
});
