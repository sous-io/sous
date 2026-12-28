/**
 * `repo.release` end to end, against real git repositories: what one run plans, writes, commits,
 * tags and pushes, and what `--check`, `--ci` and the other flags change. Ported from the old CLI
 * integration test (src/test/integration/repo-release.test.ts), run through the handler instead of
 * a child process.
 */

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BufferedReporter, nonInteractivePrompter, ReportEntryStyle, scriptedPrompter, type Prompter } from "@sous-io/sous-plugin-api";
import { createRecipeManifestFormat, repoManifestFormat } from "@sous-io/sous-plugin-formats";
import type { IndexFile } from "@sous-io/sous-plugin-formats/types";
import { commitAll, git, initRepo, makeTmpDir, writeFile, type TmpDir } from "../../test/support/git-repo.js";
import { testTools } from "../../test/support/standins.js";
import type { RepoReleaseInput } from "../types.js";
import { runRelease } from "./release.js";

let tmp: TmpDir;
let repo: string;
let reporter: BufferedReporter;
/** The tools of the latest `release()` call; what the command shows as its result is in `results`. */
let lastTools: ReturnType<typeof testTools>;

/** The text of what the latest release returned as its result. */
const resultText = () => lastTools.results.map((output) => output.toText()).join("\n");

beforeEach(() => {
    tmp = makeTmpDir("sous-release-run-");
    repo = path.join(tmp.path, "recipes");
    fs.mkdirSync(repo);
    initRepo(repo);
    writeFile(repo, "sous.repo.yaml", "formatVersion: 1\nname: test-repo\nindex: sous.index.json\nnamespaces:\n  core:\n    description: Core.\nrecipes:\n  - recipes/core/example\n");
    writeRecipe("example", "0.1.0");
    commitAll(repo, "scaffold the repository");
    reporter = new BufferedReporter();
});

afterEach(() => {
    tmp.cleanup();
});

/** Writes a recipe's manifest and one file of its own. */
function writeRecipe(name: string, version: string, extra = ""): void {
    writeFile(repo, `recipes/core/${name}/sous.recipe.yaml`, `formatVersion: 1\nnamespace: core\nname: ${name}\nversion: ${version}\ndescription: The ${name} recipe.\n${extra}`);
    writeFile(repo, `recipes/core/${name}/skills/${name}.md`, `${name}\n`);
}

/** Adds a recipe folder to the repository manifest. */
function listRecipe(name: string): void {
    const manifest = path.join(repo, "sous.repo.yaml");

    fs.writeFileSync(manifest, `${fs.readFileSync(manifest, "utf8").trimEnd()}\n  - recipes/core/${name}\n`);
}

/** Runs a release in the repository. */
function release(input: RepoReleaseInput = {}, prompter: Prompter = nonInteractivePrompter) {
    lastTools = testTools({ reporter, prompter, sousVersion: "1.2.3" });

    return runRelease(lastTools, input, { cwd: repo, now: new Date("2026-10-29T12:00:00.000Z") });
}

/** The committed index. */
function readIndex(): IndexFile {
    return JSON.parse(fs.readFileSync(path.join(repo, "sous.index.json"), "utf8")) as IndexFile;
}

/** The release tags. */
const tags = () => git(repo, "tag", "--list").split("\n").filter(Boolean);

/** Publishes the example recipe at its declared version. */
async function publishFirst(): Promise<void> {
    await release({ yes: true });
}

describe("runRelease()", () => {
    /** A dry run prints the plan and stops: no bump, no index, no commit and no tag. */
    it("should print the plan and change nothing on a dry run", async () => {
        const result = await release({ dryRun: true });

        expect(result.dryRun).toBe(true);
        expect(result.plan.map((entry) => [entry.key, entry.to, entry.bump])).toEqual([["core/example", "0.1.0", "first"]]);
        expect(result.plan[0]!.hash).toMatch(/^sha256-/);
        expect(fs.existsSync(path.join(repo, "sous.index.json"))).toBe(false);
        expect(tags()).toEqual([]);
        expect(resultText()).toContain("this was a dry run");
        expect(lastTools.results.map((output) => output.title)).toEqual(["Command Variables", "The release this would make", undefined, undefined]);
        expect(lastTools.results[1]!.result!.toPlain()).toEqual({ items: ["core/example: 0.1.0  (already raised; the tag would be core/example@0.1.0)"] });
    });

    /**
     * When every version in the plan is already raised, the steps do not say to raise them (#204
     * bug 49).
     *
     * // core/example: 0.1.0  (already raised; ...)
     * // This run would: Regenerate sous.index.json ... (no "Raise the versions listed above")
     */
    it("should not say to raise versions that are already raised", async () => {
        await release({ dryRun: true });

        const steps = lastTools.results.map((output) => JSON.stringify(output.result?.toPlain() ?? {})).join("\n");

        expect(steps).toContain("Write the published data into sous.index.json");
        expect(steps).not.toContain("Raise the versions");
    });

    /** Outside a git repository the release says so plainly instead of showing git's own fatal line. */
    it("should say plainly that the directory is not in a git repository", async () => {
        fs.rmSync(path.join(repo, ".git"), { recursive: true, force: true });
        lastTools = testTools({ reporter, prompter: nonInteractivePrompter, sousVersion: "1.2.3" });

        await expect(runRelease(lastTools, { check: true }, { cwd: repo, now: new Date("2026-10-29T12:00:00.000Z") })).rejects.toThrow(/is not inside a git repository.*Nothing was changed/s);
    });

    /** With nothing to ask and no --yes, nothing is published, and the error names --yes. */
    it("should refuse to publish with nothing to ask and no --yes", async () => {
        await expect(release()).rejects.toThrow(/--yes/);
        expect(tags()).toEqual([]);
    });

    /** Declining the plan writes nothing. */
    it("should write nothing when the plan is declined", async () => {
        const result = await release({}, scriptedPrompter([false]));

        expect(result.cancelled).toBe(true);
        expect(tags()).toEqual([]);
    });

    /** One run regenerates the index, commits it, and tags each version. */
    it("should regenerate, commit and tag in one run", async () => {
        const result = await release({ yes: true });

        expect(result.tagged).toEqual(["core/example@0.1.0"]);
        expect(result.indexChanged).toBe(true);
        expect(result.committed).toBe(true);
        expect(tags()).toEqual(["core/example@0.1.0"]);
        expect(git(repo, "log", "-1", "--format=%s")).toBe("Release core/example@0.1.0");
        expect(readIndex().recipes["core/example"]!.versions["0.1.0"]!.tag).toBe("core/example@0.1.0");
        expect(readIndex().generator).toBe("1.2.3");
        expect(git(repo, "status", "--porcelain")).toBe("");
    });

    /** --check passes while the committed index is current, and writes nothing. */
    it("should pass --check while the committed index is current", async () => {
        await publishFirst();

        const result = await release({ check: true });

        expect(result.indexChanged).toBe(false);
        expect(result.drift).toEqual([]);
        expect(git(repo, "status", "--porcelain")).toBe("");
    });

    /**
     * --check reports drift, and does not fail on it. A release rewrites the published data whenever
     * it differs, even with nothing new to publish, so the check says the merge rewrites it, and the
     * release then does.
     */
    it("should pass --check and report drift that the next release rewrites", async () => {
        await publishFirst();
        const index = readIndex();
        index.generator = "0.0.1";
        index.recipes["core/example"]!.description = "An outdated description.";
        fs.writeFileSync(path.join(repo, "sous.index.json"), `${JSON.stringify(index, null, 2)}\n`);
        commitAll(repo, "let the index fall behind");

        const result = await release({ check: true });
        const notes = resultText();

        expect(result.indexChanged).toBe(true);
        expect(notes).toContain("Merging rewrites sous.index.json");
        expect(notes).toContain("generated by sous 0.0.1");
        expect(notes).toContain("the description of 'core/example' has changed");

        const released = await release({ yes: true });

        expect(released.plan).toEqual([]);
        expect(released.indexChanged).toBe(true);
        expect(released.committed).toBe(true);
        expect(readIndex().generator).toBe("1.2.3");
        expect(git(repo, "log", "-1", "--format=%s")).toBe("Update the published data of test-repo");
        expect(git(repo, "status", "--porcelain")).toBe("");
    });

    /**
     * When a merge publishes a version, it rewrites the index, so --check says so and lists the drift.
     *
     * (index falls behind, then example raised to 0.2.0) release({ check: true })
     * // -> "Merging rewrites the committed sous.index.json, because: ..."
     */
    it("should say a merge rewrites the index when it publishes a version", async () => {
        await publishFirst();
        const index = readIndex();
        index.generator = "0.0.1";
        fs.writeFileSync(path.join(repo, "sous.index.json"), `${JSON.stringify(index, null, 2)}\n`);
        writeRecipe("example", "0.2.0");
        commitAll(repo, "raise the example recipe");

        await release({ check: true });

        expect(resultText()).toContain("Merging rewrites sous.index.json");
    });

    /**
     * After a recipe is removed and nothing else changes, --check says the index does not record it
     * as retired yet and that the merge rewrites it; the release then records it as retired, with no
     * new version to publish.
     */
    it("should record a removed recipe as retired even when nothing new is published", async () => {
        writeRecipe("other", "0.1.0");
        listRecipe("other");
        commitAll(repo, "add another recipe");
        await publishFirst();
        fs.rmSync(path.join(repo, "recipes/core/other"), { recursive: true });
        writeFile(repo, "sous.repo.yaml", "formatVersion: 1\nname: test-repo\nindex: sous.index.json\nnamespaces:\n  core:\n    description: Core.\nrecipes:\n  - recipes/core/example\n");
        commitAll(repo, "remove the other recipe");

        await release({ check: true });
        const notes = resultText();

        expect(notes).toContain("Merging rewrites sous.index.json");
        expect(notes).toContain("the recipe 'core/other' is retired, and the index does not record it as retired yet");

        const released = await release({ yes: true });

        expect(released.indexChanged).toBe(true);
        expect(readIndex().retired?.["core/other"]?.versions["0.1.0"]?.tag).toBe("core/other@0.1.0");
    });

    /** --check lists the versions a merge publishes. */
    it("should list under --check the versions a merge publishes", async () => {
        await publishFirst();
        writeRecipe("example", "0.2.0");
        commitAll(repo, "raise the example recipe");

        const result = await release({ check: true });

        expect(result.plan.map((entry) => entry.tag)).toEqual(["core/example@0.2.0"]);
    });

    /** --check fails a change to a recipe that takes no proposals. */
    it("should fail --check on a change to a recipe that takes no proposals", async () => {
        writeRecipe("example", "0.1.0", "submissions:\n  allowed: false\n  instead: Change it upstream.\n");
        commitAll(repo, "decline proposals");
        await publishFirst();
        writeRecipe("example", "0.2.0", "submissions:\n  allowed: false\n  instead: Change it upstream.\n");
        writeFile(repo, "recipes/core/example/skills/example.md", "edited\n");
        commitAll(repo, "edit it");

        await expect(release({ check: true })).rejects.toThrow(/cannot be merged[\s\S]*1 recipe/);
        expect(reporter.at("error").join("\n")).toContain("Instead: Change it upstream.");
    });

    /** Nothing changed since the last tag: nothing is released. */
    it("should release nothing when nothing has changed", async () => {
        await publishFirst();

        const result = await release({ yes: true });

        expect(result.plan).toEqual([]);
        expect(result.skipped?.map((entry) => entry.key)).toEqual(["core/example"]);
    });

    /** A changed recipe is patch-bumped, its manifest rewritten, and the new version published. */
    it("should patch-bump a changed recipe and publish it", async () => {
        await publishFirst();
        writeFile(repo, "recipes/core/example/skills/example.md", "edited\n");
        commitAll(repo, "edit");

        const result = await release({ yes: true });

        expect(result.plan[0]).toMatchObject({ key: "core/example", from: "0.1.0", to: "0.1.1", bump: "patch", reason: "changed" });
        expect(fs.readFileSync(path.join(repo, "recipes/core/example/sous.recipe.yaml"), "utf8")).toContain("version: 0.1.1");
        expect(tags()).toContain("core/example@0.1.1");
        expect(Object.keys(readIndex().recipes["core/example"]!.versions).sort()).toEqual(["0.1.0", "0.1.1"]);
    });

    /** --bump names how far. */
    it("should raise a changed recipe by the level --bump names", async () => {
        await publishFirst();
        writeFile(repo, "recipes/core/example/skills/example.md", "edited\n");
        commitAll(repo, "edit");

        const result = await release({ yes: true, bump: "minor" });

        expect(result.tagged).toEqual(["core/example@0.2.0"]);
    });

    /** Under --ci a changed recipe whose version was never raised is an error. */
    it("should fail under --ci when a changed recipe was never bumped", async () => {
        await publishFirst();
        writeFile(repo, "recipes/core/example/skills/example.md", "edited\n");
        commitAll(repo, "edit");

        await expect(release({ ci: true })).rejects.toThrow(/cannot be released yet/);
        expect(reporter.at("error").join("\n")).toContain("Raise the version in this manifest");
    });

    /** Under --ci a version raised in the merged change is published without asking. */
    it("should publish a pending version under --ci without asking", async () => {
        await publishFirst();
        writeRecipe("example", "0.2.0");
        commitAll(repo, "raise it");

        const result = await release({ ci: true });

        expect(result.tagged).toEqual(["core/example@0.2.0"]);
        expect(result.plan[0]!.bump).toBe("none");
    });

    /** --include-unchanged releases a recipe whose files did not change. */
    it("should release an unchanged recipe with --include-unchanged", async () => {
        await publishFirst();

        const result = await release({ yes: true, includeUnchanged: true });

        expect(result.plan[0]).toMatchObject({ to: "0.1.1", reason: "included" });
    });

    /** On a branch other than the default one, the release commits but cuts no tags; --tag cuts them. */
    it("should cut no tags on a branch unless --tag says so", async () => {
        const upstream = path.join(tmp.path, "upstream.git");

        git(tmp.path, "init", "--quiet", "--bare", "--initial-branch", "main", upstream);
        git(repo, "remote", "add", "origin", upstream);
        git(repo, "push", "--quiet", "origin", "main");
        git(repo, "remote", "set-head", "origin", "main");
        git(repo, "switch", "--quiet", "-c", "work");

        const untagged = await release({ yes: true });

        expect(untagged.tagged).toEqual([]);
        expect(untagged.committed).toBe(true);
        expect(resultText()).toContain("No tags were cut");

        writeFile(repo, "recipes/core/example/skills/example.md", "edited\n");
        commitAll(repo, "edit");

        const tagged = await release({ yes: true, tag: true });

        expect(tagged.tagged.length).toBe(1);
    });

    /** --push pushes the branch and exactly the tags the run made. */
    it("should push the commit and the tags with --push", async () => {
        const upstream = path.join(tmp.path, "upstream.git");

        git(tmp.path, "init", "--quiet", "--bare", "--initial-branch", "main", upstream);
        git(repo, "remote", "add", "origin", upstream);

        const result = await release({ yes: true, push: true });

        expect(result.pushed).toBe(true);
        expect(git(upstream, "tag", "--list")).toBe("core/example@0.1.0");
        expect(git(upstream, "log", "-1", "--format=%s", "main")).toBe("Release core/example@0.1.0");
    });

    /**
     * --push should also push release tags an earlier run cut without --push, since the pushed index
     * publishes them: a subscriber would otherwise be pinned to a tag it cannot fetch.
     *
     * release (no --push)        // tags core/example@0.1.0 here only
     * release --push (other)     // pushes core/example@0.1.0 and core/other@0.1.0
     */
    it("should push the tags an earlier run left here, with --push", async () => {
        const upstream = path.join(tmp.path, "upstream.git");

        git(tmp.path, "init", "--quiet", "--bare", "--initial-branch", "main", upstream);
        git(repo, "remote", "add", "origin", upstream);
        await release({ yes: true });

        writeRecipe("other", "0.1.0");
        listRecipe("other");
        commitAll(repo, "add other");

        await release({ yes: true, push: true, recipe: ["core/other"] });

        expect(git(upstream, "tag", "--list").split("\n")).toEqual(["core/example@0.1.0", "core/other@0.1.0"]);
        expect(git(upstream, "log", "-1", "--format=%s", "main")).toBe("Release core/other@0.1.0");
    });

    /**
     * With nothing new to release, --push should still push the commit and the tags an earlier run
     * left here, instead of returning before the push.
     *
     * release (no --push); release --push   // the second run releases nothing and pushes both
     */
    it("should push pending commits and tags with --push when nothing new is released", async () => {
        const upstream = path.join(tmp.path, "upstream.git");

        git(tmp.path, "init", "--quiet", "--bare", "--initial-branch", "main", upstream);
        git(repo, "remote", "add", "origin", upstream);
        await release({ yes: true });

        const result = await release({ yes: true, push: true });

        expect(result.plan).toEqual([]);
        expect(result.pushed).toBe(true);
        expect(git(upstream, "tag", "--list")).toBe("core/example@0.1.0");
        expect(git(upstream, "log", "-1", "--format=%s", "main")).toBe("Release core/example@0.1.0");
    });

    /**
     * A tag the remote already has should not be pushed again, and a run that finds everything
     * pushed says the branch was already there.
     */
    it("should push nothing again when the remote already has everything", async () => {
        const upstream = path.join(tmp.path, "upstream.git");

        git(tmp.path, "init", "--quiet", "--bare", "--initial-branch", "main", upstream);
        git(repo, "remote", "add", "origin", upstream);
        await release({ yes: true, push: true });
        reporter = new BufferedReporter();

        await release({ yes: true, push: true });

        const details = JSON.stringify(reporter.messages);

        expect(details).not.toContain("Pushed");
        expect(details).toContain("The branch 'main' was already on origin.");
    });

    /** --push with no origin is a readable error, after the release was made. */
    it("should say how to push when there is no origin", async () => {
        await expect(release({ yes: true, push: true })).rejects.toThrow(/no 'origin' remote/);
        expect(tags()).toEqual(["core/example@0.1.0"]);
    });

    /** The scope narrows the run; a scope that names nothing is refused before anything runs. */
    it("should release only what the scope names, and refuse a scope that names nothing", async () => {
        writeRecipe("other", "1.0.0");
        listRecipe("other");
        commitAll(repo, "add other");

        const result = await release({ yes: true, recipe: ["core/other"] });

        expect(result.tagged).toEqual(["core/other@1.0.0"]);
        await expect(release({ recipe: ["core/nope"] })).rejects.toThrow(/cannot be released yet/);
        expect(reporter.at("error").join("\n")).toContain("publishes no recipe called 'core/nope'");
    });

    /**
     * Tags are cut dependency-first, and the published data records the range each dependency may
     * take. A repository that has published nothing and names no index embeds it in sous.repo.yaml,
     * rewritten whole: the header line, the hand-edited fields, the marker line, then `published:`.
     */
    it("should tag dependency-first and record the dependency's range, embedded on a first release", async () => {
        writeFile(repo, "sous.repo.yaml", "# a comment the rewrite drops\nformatVersion: 1\nname: test-repo\nnamespaces:\n  core: {}\nrecipes:\n  - recipes/core/user\n  - recipes/core/base\n");
        writeRecipe("user", "1.0.0", "depends:\n  - core/base\n");
        writeRecipe("base", "2.0.0");
        fs.rmSync(path.join(repo, "recipes/core/example"), { recursive: true });
        commitAll(repo, "two related recipes");

        const result = await release({ yes: true });

        expect(result.tagged).toEqual(["core/base@2.0.0", "core/user@1.0.0"]);
        expect(result.publishedIn).toBe("embedded");
        expect(fs.existsSync(path.join(repo, "sous.index.json"))).toBe(false);

        const manifest = fs.readFileSync(path.join(repo, "sous.repo.yaml"), "utf8");
        const embedded = testTools().manifests.parseText(manifest, "sous.repo.yaml") as { published: { recipes: IndexFile["recipes"] } };

        expect(manifest.split("\n").slice(0, 2)).toEqual(["# Note: Comments are systematically removed from this file.", "formatVersion: 1"]);
        expect(manifest).not.toContain("a comment the rewrite drops");
        expect(manifest).toContain("# Everything below is written by Sous when it publishes recipes. Do not edit it by hand.\npublished:");
        expect(embedded.published.recipes["core/user"]!.versions["1.0.0"]!.dependencies).toEqual({
            "core/base": { range: "^2.0.0", declared: "core/base", kind: "depends" },
        });
        expect(git(repo, "status", "--porcelain")).toBe("");
        expect(git(repo, "for-each-ref", "--format=%(contents)", "refs/tags/core/user@1.0.0")).toContain(
            `Sous-Hash: ${embedded.published.recipes["core/user"]!.versions["1.0.0"]!.hash}`,
        );
    });

    /**
     * A recipe using `recommends` releases with its list settled into the index, and the run warns,
     * once, that every subscriber needs sous 1.2.0 or later; a reason that is too long or holds a
     * terminal escape sequence is warned about and published as written.
     *
     * recommends [core/base, { ref: core/base-two, reason: <300 characters> }, { ref: ..., reason: "\u001b[31mred" }]
     * // -> warnings: needs sous 1.2.0; reason is 300 characters long; holds control characters
     */
    it("should publish recommendations and warn about what they ask of subscribers", async () => {
        const long = "a".repeat(300);
        writeFile(repo, "sous.repo.yaml", "formatVersion: 1\nname: test-repo\nindex: sous.index.json\nnamespaces:\n  core: {}\nrecipes:\n  - recipes/core/user\n  - recipes/core/base\n");
        writeRecipe(
            "user",
            "1.0.0",
            `recommends:\n  - core/base\n  - ref: github://o/r/tools/lint@^2\n    reason: ${long}\n  - ref: github://o/r/tools\n    reason: "\\u001b[31mred"\n`,
        );
        writeRecipe("base", "2.0.0");
        fs.rmSync(path.join(repo, "recipes/core/example"), { recursive: true });
        commitAll(repo, "a recipe that recommends others");

        const result = await release({ yes: true });

        expect(result.tagged).toEqual(["core/base@2.0.0", "core/user@1.0.0"]);
        expect(readIndex().recipes["core/user"]!.versions["1.0.0"]!.recommends).toEqual([
            { key: "core/base", declared: "core/base", range: "^2.0.0" },
            { key: "tools/lint", repo: "github.com/o/r", declared: "github://o/r/tools/lint@^2", range: "^2", reason: long },
            { key: "tools", repo: "github.com/o/r", declared: "github://o/r/tools", reason: "\u001b[31mred" },
        ]);

        const warnings = reporter.at("warning");
        const needs = warnings.filter((line) => line.includes("only sous 1.2.0 or later can read"));
        expect(needs).toHaveLength(1);
        expect(needs[0]).toContain("'core/user' uses 'recommends'");
        expect(warnings.join("\n")).toContain("the reason is 300 characters long, and sous shows only the first 280");
        expect(warnings.join("\n")).toContain("the reason holds control characters or terminal escape sequences");
    });

    /**
     * A recipe that gives a variable a `priority` releases, and the run warns once that a sous older
     * than 1.2.0 cannot read the manifest, and one before 1.4.0 ignores the priority (gh-191).
     *
     * variables: [taskDir (no priority), teamName (priority high)]
     * // -> one warning, naming the sous versions
     */
    it("should warn which sous reads a variable's priority", async () => {
        writeRecipe(
            "user",
            "1.0.0",
            "variables:\n  - name: taskDir\n    type: path\n    prompt: Where?\n    description: Where task files go.\n    example: docs/tasks\n    default: docs/tasks\n" +
                "  - name: teamName\n    type: string\n    prompt: Team?\n    description: The team.\n    example: platform\n    default: my-team\n    priority: high\n",
        );
        listRecipe("user");
        commitAll(repo, "a recipe with a high priority variable");

        await release({ yes: true });

        const needs = reporter.at("warning").filter((line) => line.includes("'priority'"));
        expect(needs).toEqual([
            "'core/user' gives a variable a 'priority', which only sous 1.4.0 or later reads. " +
                "A subscriber on a sous older than 1.2.0 cannot read this recipe's manifest at all, and one on sous 1.2.0 or later but older than 1.4.0 " +
                "ignores 'priority' and asks this recipe's variables as that sous always has.",
        ]);
    });

    /**
     * A recipe that gives a variable `allowEmpty` releases, and the run warns once that a sous older
     * than 1.2.0 cannot read the manifest, and one before 1.5.0 ignores it (gh-320).
     *
     * variables: [taskDir (no allowEmpty), teamName (allowEmpty: true)]
     * // -> one warning, naming the sous versions
     */
    it("should warn which sous reads a variable's allowEmpty", async () => {
        writeRecipe(
            "user",
            "1.0.0",
            "variables:\n  - name: taskDir\n    type: path\n    prompt: Where?\n    description: Where task files go.\n    example: docs/tasks\n    default: docs/tasks\n" +
                "  - name: teamName\n    type: string\n    prompt: Team?\n    description: The team.\n    example: platform\n    required: false\n    allowEmpty: true\n",
        );
        listRecipe("user");
        commitAll(repo, "a recipe with a variable that allows an empty answer");

        await release({ yes: true });

        const needs = reporter.at("warning").filter((line) => line.includes("'allowEmpty'"));
        expect(needs).toEqual([
            "'core/user' gives a variable 'allowEmpty', which only sous 1.5.0 or later reads. " +
                "A subscriber on a sous older than 1.2.0 cannot read this recipe's manifest at all, and one on sous 1.2.0 or later but older than 1.5.0 " +
                "ignores 'allowEmpty' and accepts an empty answer for an optional variable, and never for a required one, as that sous always has.",
        ]);
    });

    /**
     * A recipe manifest key this sous does not know is dropped by the manifest format, and the
     * release lists it as a warning, naming the recipe, the key and the running version, and still
     * publishes. The real format is used here, since the stand-in parser drops nothing.
     *
     * // warning: core/example: the key "laterKey" is not known to this version of Sous (1.2.3). ...
     */
    it("should warn about a recipe manifest key it does not know", async () => {
        writeRecipe("example", "0.1.0", "laterKey: true\n");
        commitAll(repo, "a key from a later sous");
        lastTools = testTools({ reporter, prompter: nonInteractivePrompter, sousVersion: "1.2.3", recipeManifest: createRecipeManifestFormat() });

        await runRelease(lastTools, { yes: true }, { cwd: repo, now: new Date("2026-10-29T12:00:00.000Z") });

        const warnings = reporter.at("warning").filter((line) => line.includes("laterKey"));
        expect(warnings).toEqual(['the key "laterKey" is not known to this version of Sous (1.2.3). It is a typo, or a key a newer Sous reads.']);
        expect(reporter.styled(ReportEntryStyle.Problem).find((entry) => String(entry.message).includes("laterKey"))?.details).toMatchObject({ subject: "core/example" });
        expect(tags()).toEqual(["core/example@0.1.0"]);
    });

    /**
     * The warning comes before the question, and a yes still publishes.
     */
    it("should ask after listing an unknown key and publish on yes", async () => {
        writeRecipe("example", "0.1.0", "laterKey: true\n");
        commitAll(repo, "a key from a later sous");
        const prompter = scriptedPrompter([true]);
        lastTools = testTools({ reporter, prompter, sousVersion: "1.2.3", recipeManifest: createRecipeManifestFormat() });

        await runRelease(lastTools, {}, { cwd: repo, now: new Date("2026-10-29T12:00:00.000Z") });

        expect(reporter.at("warning").some((line) => line.includes('"laterKey"'))).toBe(true);
        expect(prompter.asked).toEqual(["Publish these versions?"]);
        expect(tags()).toEqual(["core/example@0.1.0"]);
    });

    /**
     * Under --check an unknown key is an error, and the check fails (the command exits 1).
     *
     * // Error: This repository cannot be released yet: 1 problem is listed above.
     * //   core/example: the key "laterKey" is not known to this version of Sous (1.2.3). ...
     */
    it("should fail --check on a recipe manifest key it does not know", async () => {
        writeRecipe("example", "0.1.0", "laterKey: true\n");
        commitAll(repo, "a key from a later sous");
        lastTools = testTools({ reporter, prompter: nonInteractivePrompter, sousVersion: "1.2.3", recipeManifest: createRecipeManifestFormat() });

        await expect(runRelease(lastTools, { check: true }, { cwd: repo })).rejects.toMatchObject({
            message: expect.stringContaining("cannot be released yet"),
            details: ['core/example: the key "laterKey" is not known to this version of Sous (1.2.3). It is a typo, or a key a newer Sous reads.'],
        });
        expect(reporter.at("error")).toContain('the key "laterKey" is not known to this version of Sous (1.2.3). It is a typo, or a key a newer Sous reads.');
    });

    /** A key starting `x-` is the author's own, and is never listed, so --check passes. */
    it("should say nothing about an x- key", async () => {
        writeRecipe("example", "0.1.0", "x-later: true\n");
        commitAll(repo, "an extension key");
        lastTools = testTools({ reporter, prompter: nonInteractivePrompter, sousVersion: "1.2.3", recipeManifest: createRecipeManifestFormat() });

        const result = await runRelease(lastTools, { check: true }, { cwd: repo });

        expect(result.ok).toBe(true);
        expect(reporter.messages.map((entry) => String(entry.message)).join("\n")).not.toContain("x-later");
    });

    /** An unknown key in the repository manifest is listed against that file. */
    it("should warn about a repository manifest key it does not know", async () => {
        fs.appendFileSync(path.join(repo, "sous.repo.yaml"), "laterRepoKey: true\n");
        commitAll(repo, "a repository key from a later sous");
        lastTools = testTools({ reporter, prompter: nonInteractivePrompter, sousVersion: "1.2.3", repoManifest: repoManifestFormat });

        await runRelease(lastTools, { yes: true }, { cwd: repo, now: new Date("2026-10-29T12:00:00.000Z") });

        const problem = reporter.styled(ReportEntryStyle.Problem).find((entry) => String(entry.message).includes("laterRepoKey"));
        expect(problem?.level).toBe("warning");
        expect(problem?.details).toMatchObject({ subject: "sous.repo.yaml" });
        expect(tags()).toEqual(["core/example@0.1.0"]);
    });

    /**
     * An exact `requires.sous` locks out every later Sous: a warning in both modes, never an error.
     *
     * // warning: core/example sets requires.sous to "1.9.0", which means exactly Sous 1.9.0, ...
     */
    it("should warn about an exact requires.sous version in a release and in --check", async () => {
        writeRecipe("example", "0.1.0", 'requires:\n  sous: "1.9.0"\n');
        commitAll(repo, "an exact requirement");

        const checked = await release({ check: true });
        const expected =
            'core/example sets requires.sous to "1.9.0", which means exactly Sous 1.9.0, so every later version of Sous refuses it. ' +
            'Write ">=1.9.0" instead to accept Sous 1.9.0 and every version after it.';

        expect(checked.ok).toBe(true);
        expect(reporter.at("warning")).toContain(expected);
    });

    /** A sibling never published, outside the scope, stops the release. */
    it("should refuse to release a recipe whose sibling has never been published", async () => {
        writeRecipe("example", "0.1.0", "depends:\n  - core/fresh\n");
        writeRecipe("fresh", "1.0.0");
        listRecipe("fresh");
        commitAll(repo, "depend on a fresh recipe");

        await expect(release({ yes: true, recipe: ["core/example"] })).rejects.toThrow(/cannot be released yet/);
        expect(reporter.at("error").join("\n")).toContain("which has never been published");
    });

    /**
     * An uncommitted change inside a recipe folder stops a release before anything is written, and
     * the error lists only the files that block it.
     *
     * // recipes/core/example/skills/example.md edited, scratch.md untracked
     * // -> Cannot release while files it publishes have uncommitted changes.
     * //      recipes/core/example/skills/example.md
     */
    it("should refuse to release while a recipe file is uncommitted, listing only that file", async () => {
        writeFile(repo, "recipes/core/example/skills/example.md", "edited\n");
        writeFile(repo, "scratch.md", "scratch\n");

        const failure = await release({ yes: true }).then(
            () => undefined,
            (error: unknown) => error as Error,
        );

        expect(failure).toBeInstanceOf(Error);
        expect(failure!.message).toMatch(/files it publishes have uncommitted changes[\s\S]*recipes\/core\/example\/skills\/example\.md/);
        expect(failure!.message).not.toContain("scratch.md");
        expect(tags()).toEqual([]);
    });

    /** An uncommitted repository manifest stops a release too: it says which folders are published. */
    it("should refuse to release while the repository manifest is uncommitted", async () => {
        fs.appendFileSync(path.join(repo, "sous.repo.yaml"), "# edited\n");

        await expect(release({ yes: true })).rejects.toThrow(/uncommitted changes[\s\S]*sous\.repo\.yaml/);
        expect(tags()).toEqual([]);
    });

    /**
     * Uncommitted changes outside the recipe folders, the repository manifest and the index (the
     * project files a sous migration rewrites in a continuous integration checkout, for example) do
     * not stop a release, and the release commit leaves them out.
     *
     * // .sous/sous.lock.json and .sous/MEMORIES.tpl.md edited
     * // -> released and tagged; both files are still uncommitted afterwards
     */
    it("should release past uncommitted changes outside what it publishes, and leave them out of its commit", async () => {
        writeFile(repo, ".sous/sous.lock.json", "{}\n");
        writeFile(repo, ".sous/MEMORIES.tpl.md", "memories\n");
        commitAll(repo, "add project files");
        writeFile(repo, ".sous/sous.lock.json", '{"migrated":"1.2.3"}\n');
        writeFile(repo, ".sous/MEMORIES.tpl.md", "migrated\n");
        writeFile(repo, "scratch.md", "scratch\n");

        const result = await release({ ci: true });

        expect(result.tagged).toEqual(["core/example@0.1.0"]);
        expect(git(repo, "show", "--name-only", "--format=", "HEAD").split("\n").filter(Boolean)).toEqual(["sous.index.json"]);
        expect(git(repo, "diff", "--name-only").split("\n")).toEqual([".sous/MEMORIES.tpl.md", ".sous/sous.lock.json"]);
        expect(git(repo, "ls-files", "--others", "--exclude-standard")).toBe("scratch.md");
    });

    /** Flags that would mean two things at once are refused. */
    it("should refuse flags that disagree", async () => {
        await expect(release({ check: true, ci: true })).rejects.toThrow(/'--check' and '--ci'/);
        await expect(release({ check: true, push: true })).rejects.toThrow(/'--check' changes nothing/);
        await expect(release({ ci: true, bump: "minor" })).rejects.toThrow(/'--bump' and '--no-bump'/);
    });

    /**
     * Outside a recipe repository, --check says how to make one, and a release offers to create one,
     * failing without a terminal by naming the switch that answers it.
     */
    it("should refuse to run outside a recipe repository without being told to create one", async () => {
        await expect(runRelease(testTools(), { check: true }, { cwd: tmp.path })).rejects.toThrow(/sous repo init --for-project/);
        await expect(runRelease(testTools(), {}, { cwd: tmp.path })).rejects.toThrow(/--create-manifest/);
        expect(fs.existsSync(path.join(tmp.path, "sous.repo.yaml"))).toBe(false);
    });
});
