/**
 * `repo release` for a recipe whose manifest has `copies`: files from elsewhere in its repository
 * (here, the repository's `docs/` folder) that it ships as its own. Against real git repositories
 * built in a temporary directory: when such a recipe counts as changed, what the index and the
 * tag record about its copies, what `--check` lists, the checks that refuse a copy, and that a
 * repository without copies is released exactly as before, with nothing more asked of git.
 */

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BufferedReporter, LOG_LEVELS, nonInteractivePrompter, ReportEntryStyle } from "@sous-io/sous-plugin-api";
import { parseDocument } from "@sous-io/sous-lib-documents";
import { createRecipeManifestFormat, hashFiles } from "@sous-io/sous-plugin-formats";
import type { IndexFile } from "@sous-io/sous-plugin-formats/types";
import type { GitRunner } from "@sous-io/sous-plugin-git/types";
import type { RepoReleaseInput, RepoReleaseResult } from "../src/types.js";
import { runRelease } from "../src/release/release.js";
import { checkSubmissions, recipesRefusingSubmissions } from "../src/release/submissions.js";
import { buildRecipeManifest, type ScaffoldContext } from "../src/scaffold/templates.js";
import { RepoGit } from "../src/shared/git.js";
import { validateRepo } from "../src/shared/repository.js";
import { buildChangelog, snapshotOf } from "../src/submit/changelog.js";
import { commitAll, git, initRepo, makeTmpDir, writeFile, type TmpDir } from "./support/git-repo.js";
import { realGit, testTools } from "./support/standins.js";

let tmp: TmpDir;
let repo: string;
let reporter: BufferedReporter;
let lastTools: ReturnType<typeof testTools>;

/** The copy every test recipe starts with: the docs, verbatim, as a skill's reference files. */
const DOCS_COPY = "copies:\n  - include:\n      - docs/**/*.md\n    exclude:\n      - docs/adrs/**\n    destination: skills/example/references\n    verbatim: true\n";

/** Contents that publish the skill folder, the copied files with it. */
const SKILL_CONTENTS = "contents:\n  - kind: skills\n    include:\n      - skills/**/*\n";

beforeEach(() => {
    tmp = makeTmpDir("sous-cp-release-");
    repo = path.join(tmp.path, "recipes");
    fs.mkdirSync(repo);
    initRepo(repo);
    reporter = new BufferedReporter();
});

afterEach(() => {
    tmp.cleanup();
});

/** A repository publishing one recipe, `core/example`, at `recipes/core/example`, with `docs/` beside it. */
function writeRepository(options: { index?: "file" | "tags"; manifest?: string; recipes?: string[] } = {}): void {
    const index = options.index === "tags" ? "index: tags\n" : "index: sous.index.json\n";
    const recipes = options.recipes ?? ["example"];

    writeFile(repo, "sous.repo.yaml", `formatVersion: 1\nname: test-repo\n${index}namespaces:\n  core: {}\nrecipes:\n${recipes.map((name) => `  - recipes/core/${name}\n`).join("")}`);
    writeRecipe("example", "0.1.0", options.manifest ?? `${DOCS_COPY}${SKILL_CONTENTS}`);
    writeFile(repo, "docs/install.md", "# Install\n");
    writeFile(repo, "docs/guides/usage.md", "# Usage\n");
    writeFile(repo, "docs/adrs/0001.md", "# A decision\n");
}

/** Writes a recipe's manifest, with `extra` after its version, and one skill file of its own. */
function writeRecipe(name: string, version: string, extra: string): void {
    writeFile(repo, `recipes/core/${name}/sous.recipe.yaml`, `formatVersion: 1\nnamespace: core\nname: ${name}\nversion: ${version}\n${extra}`);
    writeFile(repo, `recipes/core/${name}/skills/example/SKILL.md`, `${name}\n`);
}

/** Runs a release in the repository, through the given git runner. */
function release(input: RepoReleaseInput = {}, gitRunner?: GitRunner): Promise<RepoReleaseResult> {
    lastTools = testTools({ reporter, prompter: nonInteractivePrompter, sousVersion: "1.8.0", ...(gitRunner === undefined ? {} : { git: gitRunner }) });

    return runRelease(lastTools, input, { cwd: repo, now: new Date("2026-12-28T12:00:00.000Z") });
}

/** The text of what the latest release returned as its result (stdout). */
const resultText = () => lastTools.results.map((output) => output.toText()).join("\n");

/** The committed index. */
const readIndex = (): IndexFile => JSON.parse(fs.readFileSync(path.join(repo, "sous.index.json"), "utf8")) as IndexFile;

/** An annotated tag's message. */
const tagMessage = (tag: string) => git(repo, "for-each-ref", "--format=%(contents)", `refs/tags/${tag}`);

/** The copies hash of the docs files `DOCS_COPY` takes, at their repository paths, as the working tree holds them. */
async function docsHash(): Promise<string> {
    const files = ["docs/guides/usage.md", "docs/install.md"].map((file) => ({ path: file, file: path.join(repo, file) }));

    return hashFiles(files);
}

/** Errors the latest run reported, as text. */
const errors = () => reporter.at("error").join("\n");

describe("releasing a recipe with copies", () => {
    /**
     * A first release with an index file records the version's copies (the repository-relative
     * patterns and the hash of the files they take) and writes the copies hash into the tag.
     *
     * // sous.index.json: versions['0.1.0'].copies == { hash: <docs hash>, sources: [{ include: ["docs/**\/*.md"], exclude: ["docs/adrs/**"] }] }
     * // tag core/example@0.1.0: "...\nSous-Copies-Hash: <docs hash>\n"
     */
    it("should record the copies in the index and their hash in the tag", async () => {
        writeRepository();
        commitAll(repo, "a recipe copying the docs");

        await release({ yes: true });

        const version = readIndex().recipes["core/example"]!.versions["0.1.0"]!;

        expect(version.copies).toEqual({ hash: await docsHash(), sources: [{ include: ["docs/**/*.md"], exclude: ["docs/adrs/**"] }] });
        expect(tagMessage("core/example@0.1.0")).toBe(`Release core/example version 0.1.0\n\nSous-Hash: ${version.hash}\nSous-Copies-Hash: ${version.copies!.hash}`);
    });

    /** A repository that publishes through its tags alone carries the copies hash in the tag, and writes no index. */
    it("should write the copies hash into the tag of a tags-only repository", async () => {
        writeRepository({ index: "tags" });
        commitAll(repo, "a recipe copying the docs");

        const result = await release({ yes: true });

        expect(result.publishedIn).toBe("tags");
        expect(fs.existsSync(path.join(repo, "sous.index.json"))).toBe(false);
        expect(tagMessage("core/example@0.1.0")).toContain(`\nSous-Copies-Hash: ${await docsHash()}`);
    });

    /**
     * An edit to a copied file alone makes the recipe changed, exactly as an edit to its own folder
     * does: `--no-bump` refuses it with the same message, which names both, and a release raises
     * the version.
     *
     * // edit docs/install.md -> release --no-bump: "version 0.1.0 is already published ..."
     * //                      -> release --yes: 0.1.0 becomes 0.1.1
     */
    it("should treat an edit to a copied file as a change needing a version raise", async () => {
        writeRepository();
        commitAll(repo, "a recipe copying the docs");
        await release({ yes: true });

        writeFile(repo, "docs/install.md", "# Install, edited\n");
        commitAll(repo, "edit the docs");

        await expect(release({ yes: true, noBump: true })).rejects.toThrow(/cannot be released yet/);
        const docsRefusal = errors();

        expect(docsRefusal).toContain(
            "version 0.1.0 is already published as the tag 'core/example@0.1.0', and this recipe's files, or the files its copies bring in from elsewhere in this repository, have changed since it.",
        );

        // The same refusal for an edit to the recipe's own folder.
        git(repo, "checkout", "--quiet", "HEAD~1", "--", "docs/install.md");
        writeFile(repo, "recipes/core/example/skills/example/SKILL.md", "edited\n");
        commitAll(repo, "edit the skill instead");
        reporter = new BufferedReporter();
        await expect(release({ yes: true, noBump: true })).rejects.toThrow(/cannot be released yet/);
        expect(errors()).toBe(docsRefusal);

        git(repo, "checkout", "--quiet", "HEAD~1", "--", "recipes/core/example/skills/example/SKILL.md");
        writeFile(repo, "docs/install.md", "# Install, edited\n");
        commitAll(repo, "only the docs again");
        reporter = new BufferedReporter();

        const raised = await release({ yes: true });

        expect(raised.plan.map((entry) => [entry.key, entry.from, entry.to, entry.bump])).toEqual([["core/example", "0.1.0", "0.1.1", "patch"]]);
        expect(readIndex().recipes["core/example"]!.versions["0.1.1"]!.copies!.hash).toBe(await docsHash());
        expect(readIndex().recipes["core/example"]!.versions["0.1.0"]!.copies!.hash).not.toBe(await docsHash());
    });

    /** An edit to a file the copy leaves out (an excluded one, or one no pattern names) changes nothing. */
    it("should not count an edit to a file the copy leaves out", async () => {
        writeRepository();
        writeFile(repo, "README.md", "# The repository\n");
        commitAll(repo, "a recipe copying the docs");
        await release({ yes: true });

        writeFile(repo, "docs/adrs/0001.md", "# A decision, edited\n");
        writeFile(repo, "README.md", "# The repository, edited\n");
        commitAll(repo, "edit what the copy leaves out");

        const result = await release({ yes: true }).catch((error) => { throw new Error(errors()); });

        expect(result.plan).toEqual([]);
        expect(result.skipped).toEqual([{ key: "core/example", reason: "its files have not changed since core/example@0.1.0." }]);
    });

    /**
     * `--check` on a change whose copied file changed under a published version refuses it, naming
     * the recipe, the version and that a copied file changed.
     */
    it("should refuse a published version whose copied file changed", async () => {
        writeRepository();
        commitAll(repo, "a recipe copying the docs");
        await release({ yes: true });

        writeFile(repo, "docs/guides/usage.md", "# Usage, edited\n");
        commitAll(repo, "edit the docs");

        await expect(release({ check: true })).rejects.toThrow(/cannot be released yet/);
        expect(errors()).toContain(
            "version 0.1.0 was already published as the tag 'core/example@0.1.0', and a file its copies bring in from elsewhere in this repository has changed since.",
        );
    });

    /** Copies added to a published recipe change its manifest, so it is changed; neither side having copies breaks nothing. */
    it("should release a recipe whose copies were added or removed since its tag", async () => {
        writeRepository({ manifest: SKILL_CONTENTS });
        commitAll(repo, "a recipe with no copies");
        await release({ yes: true });

        writeRecipe("example", "0.1.0", `${DOCS_COPY}${SKILL_CONTENTS}`);
        commitAll(repo, "copy the docs");

        const added = await release({ yes: true });

        expect(added.plan.map((entry) => entry.to)).toEqual(["0.1.1"]);
        expect(readIndex().recipes["core/example"]!.versions["0.1.0"]!.copies).toBeUndefined();
        expect(readIndex().recipes["core/example"]!.versions["0.1.1"]!.copies!.hash).toBe(await docsHash());

        writeRecipe("example", "0.1.1", SKILL_CONTENTS);
        commitAll(repo, "stop copying the docs");

        const removed = await release({ yes: true });

        expect(removed.plan.map((entry) => entry.to)).toEqual(["0.1.2"]);
        expect(readIndex().recipes["core/example"]!.versions["0.1.2"]!.copies).toBeUndefined();
        expect(tagMessage("core/example@0.1.2")).not.toContain("Sous-Copies-Hash");
    });

    /**
     * An uncommitted change to a tracked file a copy takes stops a release, naming the file and the
     * recipe; an untracked file there does not, since a copy takes only files git tracks.
     */
    it("should refuse to release while a copied file has uncommitted changes, and ignore an untracked one", async () => {
        writeRepository();
        commitAll(repo, "a recipe copying the docs");

        writeFile(repo, "docs/new.md", "# Not added yet\n");
        await release({ yes: true });
        expect(readIndex().recipes["core/example"]!.versions["0.1.0"]!.copies!.hash).toBe(await docsHash());

        writeFile(repo, "docs/install.md", "# Install, not committed\n");

        await expect(release({ yes: true })).rejects.toThrow(/uncommitted changes\.\n\n {2}docs\/install\.md \(copied into core\/example\)\n\n.*every file a recipe's copies bring in/s);
    });
});

describe("the version an older Sous released", () => {
    /**
     * A version released before Sous recorded copies (its index entry has none, its tag no
     * `Sous-Copies-Hash` line), whose manifest already had copies: `--check` passes and says merging
     * records them; a release records them from the tag and commits; the next `--check` finds
     * nothing to rewrite, so nothing loops.
     */
    it("should pass, record the copies once, and then be current", async () => {
        writeRepository();
        commitAll(repo, "a recipe copying the docs");
        await release({ yes: true });

        // What Sous 1.7 left: an entry with no copies, and a tag with no copies line.
        const index = readIndex();
        const entry = index.recipes["core/example"]!.versions["0.1.0"]!;

        delete entry.copies;
        fs.writeFileSync(path.join(repo, "sous.index.json"), `${JSON.stringify(index, null, 2)}\n`);
        commitAll(repo, "the index as Sous 1.7 wrote it");
        git(repo, "tag", "--force", "--annotate", "core/example@0.1.0", "--message", `Release core/example version 0.1.0\n\nSous-Hash: ${entry.hash}`, "core/example@0.1.0^{commit}");

        const check = await release({ check: true }).catch((error) => { throw new Error(errors()); });

        expect(check.ok).toBe(true);
        expect(check.drift).toEqual(["version 0.1.0 of 'core/example' copies files from elsewhere in this repository, and the index does not record them yet"]);

        const rewrite = await release({ yes: true });

        expect(rewrite.indexChanged).toBe(true);
        expect(rewrite.tagged).toEqual([]);
        expect(readIndex().recipes["core/example"]!.versions["0.1.0"]!.copies!.hash).toBe(await docsHash());

        const again = await release({ check: true });

        expect(again.drift).toEqual([]);
        expect(again.indexChanged).toBe(false);
    });
});

describe("checking a recipe's copies", () => {
    /** Each problem a copy can have is an error naming the recipe and the path; the release stops. */
    async function refused(manifest: string, prepare: () => void = () => {}): Promise<string> {
        writeRepository({ manifest: `${manifest}${SKILL_CONTENTS}` });
        prepare();
        commitAll(repo, "a recipe with a copy");
        await expect(release({ check: true })).rejects.toThrow(/cannot be released yet/);

        return errors();
    }

    /** A `relativeTo: recipe` pattern that climbs above the repository. */
    it("should refuse a pattern that climbs above the repository", async () => {
        const text = await refused("copies:\n  - relativeTo: recipe\n    include:\n      - ../../../../outside/**\n    destination: references\n");

        expect(text).toContain("The pattern '../../../../outside/**' of core/example copies[0] climbs above the repository's root");
    });

    /** A symbolic link among the files a copy matches. */
    it("should refuse a symbolic link among the copied files", async () => {
        const text = await refused(DOCS_COPY, () => fs.symlinkSync("install.md", path.join(repo, "docs/link.md")));

        expect(text).toContain("The recipe core/example copies 'docs/link.md', which is a symbolic link.");
    });

    /**
     * A path that leaves the repository through a symbolic link: git tracks `shared/linked/own.md`,
     * and in the working tree `shared/linked` is now a link to a folder outside the repository.
     */
    it("should refuse a copied path that leaves the repository through a symbolic link", async () => {
        const outside = path.join(tmp.path, "outside");

        writeRepository({ manifest: `copies:\n  - include:\n      - shared/**/*.md\n    destination: references\n${SKILL_CONTENTS}` });
        writeFile(repo, "shared/linked/own.md", "# Shared\n");
        commitAll(repo, "a recipe copying a shared folder");
        writeFile(outside, "own.md", "# Outside\n");
        fs.rmSync(path.join(repo, "shared/linked"), { recursive: true });
        fs.symlinkSync(outside, path.join(repo, "shared/linked"));

        await expect(release({ check: true })).rejects.toThrow(/cannot be released yet/);
        expect(errors()).toContain("The recipe core/example copies 'shared/linked/own.md', which leaves the repository: its real path is");
    });

    /** A `modifyPath` that leaves a file with an empty path. */
    it("should refuse a path modifyPath makes that is refused", async () => {
        const text = await refused("copies:\n  - include:\n      - docs/install.md\n    destination: references\n    modifyPath: /.*/\n");

        expect(text).toContain("The file 'docs/install.md' of core/example copies[0] would land at '' under 'references'");
    });

    /** A destination that is not a folder inside the recipe: the manifest itself is refused, naming it. */
    it("should refuse a destination outside the recipe", async () => {
        const text = await refused("copies:\n  - include:\n      - docs/**/*.md\n    destination: ../elsewhere\n");

        expect(text).toContain("recipes/core/example");
        expect(text).toMatch(/destination/);
    });

    /** A link inside the recipe's own folder is still refused, as before copies. */
    it("should still refuse a symbolic link inside the recipe folder", async () => {
        const text = await refused(DOCS_COPY, () => fs.symlinkSync("SKILL.md", path.join(repo, "recipes/core/example/skills/example/LINK.md")));

        expect(text).toContain("this is a symbolic link, and a recipe may not publish one.");
    });
});

describe("what --check lists about copies", () => {
    /** The `--check` outputs that are about copies, as text. */
    const copiesText = () =>
        lastTools.results
            .map((output) => output.toText())
            .filter((text) => /copies|copied/.test(text))
            .join("\n\n");

    /**
     * Each copy's files with their count and total size, where each lands; the note for a recipe
     * whose `requires.sous` admits Sous versions that drop `copies`; all of it in the result
     * (stdout), and in the result's data for `--json`.
     */
    it("should list the files each copy ships, and the note about older Sous versions", async () => {
        writeRepository();
        commitAll(repo, "a recipe copying the docs");

        const result = await release({ check: true });
        const text = copiesText();


        expect(text).toContain("The copy copies[0] of core/example ships 2 files (18 bytes) into skills/example/references:");
        expect(text).toContain("docs/guides/usage.md, landing at skills/example/references/guides/usage.md");
        expect(text).toContain("docs/install.md, landing at skills/example/references/install.md");
        expect(text).toContain(
            "core/example uses 'copies', and its requires.sous does not limit it to Sous 1.8.0 or later. Sous versions before 1.8.0 drop 'copies' and build this recipe without the copied files. If the recipe needs them, require Sous 1.8.0 in its manifest with requires: { sous: \">=1.8.0\" }.",
        );
        expect(lastTools.results.find((output) => output.toText().includes("uses 'copies', and its requires.sous"))?.style).toBe(ReportEntryStyle.Note);
        expect(reporter.at("error")).toEqual([]);
        expect(result.copies).toEqual([
            {
                recipe: "core/example",
                copies: [
                    {
                        index: 0,
                        destination: "skills/example/references",
                        files: [
                            { repoPath: "docs/guides/usage.md", path: "skills/example/references/guides/usage.md", size: 8 },
                            { repoPath: "docs/install.md", path: "skills/example/references/install.md", size: 10 },
                        ],
                        size: 18,
                        unpublished: false,
                        unpublishedFiles: [],
                    },
                ],
                collisions: [],
                requiresCopiesSupport: false,
            },
        ]);
        // The note is the only message about older Sous versions: nothing about copies is said on stderr.
        expect(LOG_LEVELS.flatMap((level) => reporter.at(level)).join("\n")).not.toMatch(/copies|ships|landing at|requires\.sous does not limit/);
        expect(result.problems.filter((problem) => problem.message.includes("copies"))).toEqual([]);
    });

    /** A `requires.sous` that admits only Sous 1.8.0 or later leaves the note out. */
    it("should leave the note out when requires.sous covers 1.8.0", async () => {
        writeRepository({ manifest: `requires:\n  sous: ">=1.8.0 <2"\n${DOCS_COPY}${SKILL_CONTENTS}` });
        commitAll(repo, "a recipe copying the docs");

        const result = await release({ check: true });

        expect(result.copies![0]!.requiresCopiesSupport).toBe(true);
        expect(copiesText()).not.toContain("requires.sous does not limit it");
    });

    /**
     * Paths where two files land, with both sources and which wins: a copy over the recipe's own
     * file, a later copy over an earlier one. A copy every file of which is replaced says so.
     */
    it("should list every path where two files land", async () => {
        writeRepository({
            manifest:
                "copies:\n  - include:\n      - docs/install.md\n    destination: skills/example\n  - include:\n      - notes/install.md\n    destination: skills/example\n" + SKILL_CONTENTS,
        });
        writeFile(repo, "recipes/core/example/skills/example/install.md", "the recipe's own\n");
        writeFile(repo, "notes/install.md", "# Notes\n");
        commitAll(repo, "two copies landing on one path");

        const result = await release({ check: true });
        const text = copiesText();

        expect(text).toContain("In core/example, two files land at the same path. The file that replaces the other is the one shipped:");
        expect(text).toContain("In the recipe core/example, two copied files land at 'skills/example/install.md': 'notes/install.md' (copies[1]) replaces 'docs/install.md' (copies[0]).");
        expect(text).toContain("In the recipe core/example, the copied file 'notes/install.md' (copies[1]) replaces the recipe's own file 'skills/example/install.md'.");
        expect(result.copies![0]!.collisions).toHaveLength(2);
        // Every file copies[0] matches is replaced, so it ships none, and says why.
        expect(text).toContain("The copy copies[0] of core/example ships no files into skills/example: a later copy replaces every file it matches, as listed below.");
    });

    /** A copy no `contents` entry publishes is listed plainly, never as a warning. */
    it("should list a copy no contents entry publishes, as a listing and not a warning", async () => {
        writeRepository({ manifest: `copies:\n  - include:\n      - docs/install.md\n    destination: partials\n${SKILL_CONTENTS}` });
        commitAll(repo, "a partial the templates include");

        const result = await release({ check: true });

        expect(copiesText()).toContain(
            "No contents entry of core/example publishes these copied files. They are still fetched with the recipe, and its templates can include them:",
        );
        expect(copiesText()).toContain("copies[0]: partials/install.md (its only file)");
        expect(result.copies![0]!.copies[0]!.unpublished).toBe(true);
        expect(reporter.at("warning").join("\n")).not.toContain("No contents entry");
        expect(result.ok).toBe(true);
    });

    /** A repository with no copies gets no listing, no note and no `copies` in the result. */
    it("should say nothing about copies for a repository without them", async () => {
        writeRepository({ manifest: SKILL_CONTENTS });
        commitAll(repo, "a recipe with no copies");

        const result = await release({ check: true });

        expect(result.copies).toBeUndefined();
        expect(copiesText()).toBe("");
    });
});

describe("a repository without copies", () => {
    /** A git runner that records every command. */
    function recordingGit(calls: string[][]): GitRunner {
        const inner = realGit();

        return {
            ...inner,
            run: async (args, options) => {
                calls.push([...args]);

                return inner.run(args, options);
            },
            runSync: (args, options) => {
                calls.push([...args]);

                return inner.runSync(args, options);
            },
        };
    }

    /**
     * Releases as before copies: the index entry has no `copies` key and exactly the keys it had,
     * the tag message is the subject and one hash line, and git is never asked to list tracked
     * files, read a tag message or check out the whole tree.
     */
    it("should write the same index entry and tag message, and ask git nothing more", async () => {
        writeRepository({ manifest: SKILL_CONTENTS });
        commitAll(repo, "a recipe with no copies");

        const calls: string[][] = [];

        await release({ yes: true }, recordingGit(calls));

        const version = readIndex().recipes["core/example"]!.versions["0.1.0"]!;

        expect(version).toEqual({
            contents: [{ hash: "sha256-cceb79bf34f4dac563671ec4589a91d930f20a528b4ffbdb578a2626899299fe", kind: "skills", name: "example" }],
            dependencies: {},
            depends: [],
            hash: "sha256-e7c58a5cb2c7ec7dcff4764f847b0a0ccd73bc759f7f62fe3ff89e6cce815a10",
            prerelease: false,
            recommends: [],
            releasedAt: "2026-12-28T12:00:00.000Z",
            subscribes: [],
            tag: "core/example@0.1.0",
            variables: [],
        });
        expect(tagMessage("core/example@0.1.0")).toBe(`Release core/example version 0.1.0\n\nSous-Hash: ${version.hash}`);

        writeFile(repo, "recipes/core/example/skills/example/SKILL.md", "edited\n");
        commitAll(repo, "edit the recipe");
        await release({ yes: true }, recordingGit(calls));
        await release({ check: true }, recordingGit(calls));

        expect(calls.filter((args) => args.includes("ls-files") || args.includes("for-each-ref"))).toEqual([]);
    });
});

describe("which recipe a changed file belongs to", () => {
    /** Two recipes that take no proposals, both copying the docs, released once, then only a doc edited. */
    async function twoRecipesCopyingTheDocs(): Promise<void> {
        writeRepository({ manifest: `submissions:\n  allowed: false\n${DOCS_COPY}${SKILL_CONTENTS}`, recipes: ["example", "second"] });
        writeRecipe("second", "0.1.0", `submissions:\n  allowed: false\n${DOCS_COPY}${SKILL_CONTENTS}`);
        commitAll(repo, "two recipes copying the docs");
        await release({ yes: true });
        writeFile(repo, "docs/install.md", "# Install, edited\n");
        commitAll(repo, "edit only the docs");
    }

    /** A copied file belongs to every recipe that copies it; a file no recipe copies, to none. */
    it("should list both recipes that copy a changed file as refusing it", async () => {
        await twoRecipesCopyingTheDocs();

        const tools = testTools();
        const validation = await validateRepo(tools, repo);

        expect(recipesRefusingSubmissions(validation, ["docs/install.md"], tools).map((entry) => [entry.key, entry.changed])).toEqual([
            ["core/example", ["docs/install.md"]],
            ["core/second", ["docs/install.md"]],
        ]);
        expect(recipesRefusingSubmissions(validation, ["docs/adrs/0001.md", "README.md"], tools)).toEqual([]);
    });

    /** With no copy of the default branch, `--check` compares each recipe with its last tag, and refuses the doc edit for both. */
    it("should refuse the change in --check, comparing each recipe with its last tag", async () => {
        await twoRecipesCopyingTheDocs();

        const tools = testTools();
        const checked = await checkSubmissions(new RepoGit(realGit(), repo), await validateRepo(tools, repo), tools);

        expect(checked.comparedWith).toEqual({ kind: "tags" });
        expect(checked.refusing.map((entry) => entry.key)).toEqual(["core/example", "core/second"]);
    });

    /** The changelog lists both recipes as changed without a version raise. */
    it("should list both recipes in the changelog as changed without a version raise", async () => {
        await twoRecipesCopyingTheDocs();

        const tools = testTools();
        const head = snapshotOf(await validateRepo(tools, repo));
        const changelog = buildChangelog({
            baseBranch: "main",
            base: head,
            head,
            changedPaths: ["docs/install.md"],
            compareVariables: (before, after) => tools.published.compareVariables(before, after),
            owners: tools,
        });

        expect(changelog.unraised).toEqual([
            { key: "core/example", version: "0.1.0" },
            { key: "core/second", version: "0.1.0" },
        ]);
    });
});

describe("the example manifest sous repo init writes", () => {
    /** Uncommented, the example `copies` is a valid copy, read by the real recipe manifest format. */
    it("should hold a copies example that parses when uncommented", () => {
        const text = buildRecipeManifest({ name: "test-repo", namespace: "core", recipe: "example" } as ScaffoldContext);
        const start = text.indexOf("# copies:");
        const block = text
            .slice(start)
            .split("\n")
            .filter((line, index, lines) => lines.slice(0, index + 1).every((one) => one.startsWith("#")))
            .map((line) => line.replace(/^# ?/, ""))
            .join("\n");
        const uncommented = text.replace(/# copies:[\s\S]*?\n\n/, `${block}\n\n`);
        const manifest = createRecipeManifestFormat().parse(parseDocument(uncommented, "yaml").value(), "sous.recipe.yaml");

        expect(text.indexOf("# copies:")).toBeLessThan(text.indexOf("contents:"));
        expect(manifest.copies).toEqual([
            { relativeTo: "repo", include: ["docs/**/*.md"], exclude: ["docs/adrs/**"], destination: "skills/example-skill/references/docs", verbatim: true },
        ]);
    });
});
