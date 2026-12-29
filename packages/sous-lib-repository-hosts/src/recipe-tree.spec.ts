import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { GitCloneOptions } from "@sous-io/sous-plugin-git/types";
import { pathToFileURL } from "node:url";
import { copyGitPaths, copySourceMatches } from "@sous-io/sous-plugin-formats";
import {
    cloneAttempt,
    copyListedFiles,
    copyRecipeTree,
    copyWorkingTreeFiles,
    fetchCopiedFiles,
    fetchRecipeTree,
    RecipeDownloadError,
    tokenEnvironment,
} from "./recipe-tree.js";
import { fakeGit, gitRepository, hostContext, realGitRunner, realRecipeCopies } from "./testing.js";

let root: string;

beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "sous-recipe-tree-"));
});

afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

/** A clone that writes the sparse path, as git would. */
function cloningGit(failFor: string[] = [], withFolder = true) {
    return fakeGit({
        clone: async (url: string, directory: string, options?: GitCloneOptions) => {
            if (failFor.includes(url)) {
                throw new Error(`fatal: could not read from ${url}`);
            }

            const folder = path.join(directory, options?.sparsePaths?.[0] ?? "");

            await mkdir(withFolder ? folder : directory, { recursive: true });

            if (withFolder) {
                await writeFile(path.join(folder, "SKILL.md"), `from ${url} at ${options?.branch}`);
            }
        },
    });
}

describe("fetchRecipeTree()", () => {
    /**
     * Only the recipe folder is fetched: a shallow, sparse clone at the tag, moved into place, the
     * work directory removed.
     *
     * fetchRecipeTree({ urls: [https, ssh], tag: "w/a@1.0.0", recipePath: "recipes/w/a", destination }, ctx);
     * // destination/SKILL.md exists; git.clone got { branch: tag, depth: 1, sparsePaths: ["recipes/w/a"] }
     */
    it("should clone shallow and sparse at the tag and move the folder into place", async () => {
        const git = cloningGit();
        const destination = path.join(root, "store", "alpha");

        await fetchRecipeTree({ urls: ["https://h/o/r.git"], tag: "w/a@1.0.0", recipePath: "recipes/w/a", destination }, hostContext({ services: { "git.runner": git } }));

        expect(await readFile(path.join(destination, "SKILL.md"), "utf8")).toBe("from https://h/o/r.git at w/a@1.0.0");
        expect(git.calls[0]?.args[2]).toEqual({ branch: "w/a@1.0.0", depth: 1, sparsePaths: ["recipes/w/a"] });
        expect(await readdir(path.join(root, "store"))).toEqual(["alpha"]);
    });

    /**
     * When the first URL cannot be cloned, the next is tried.
     *
     * // HTTPS fails, SSH works -> files from the SSH URL
     */
    it("should try the next URL when one fails", async () => {
        const destination = path.join(root, "alpha");

        await fetchRecipeTree(
            { urls: ["https://h/o/r.git", "git@h:o/r.git"], tag: "t", recipePath: "x", destination },
            hostContext({ services: { "git.runner": cloningGit(["https://h/o/r.git"]) } }),
        );

        expect(await readFile(path.join(destination, "SKILL.md"), "utf8")).toBe("from git@h:o/r.git at t");
    });

    /**
     * A tag without the folder, or no URL that clones, is a ConfigError.
     *
     * // -> "The repository https://h/o/r.git has no folder 'x' at the tag 't'."
     */
    it("should explain a missing folder and a failed clone", async () => {
        const destination = path.join(root, "alpha");

        await expect(
            fetchRecipeTree({ urls: ["https://h/o/r.git"], tag: "t", recipePath: "x", destination }, hostContext({ services: { "git.runner": cloningGit([], false) } })),
        ).rejects.toThrow("The repository https://h/o/r.git has no folder 'x' at the tag 't'.");
        await expect(
            fetchRecipeTree({ urls: ["https://h/o/r.git"], tag: "t", recipePath: "x", destination }, hostContext({ services: { "git.runner": cloningGit(["https://h/o/r.git"]) } })),
        ).rejects.toThrow("Could not fetch 'x' at the tag 't'.");
        expect(existsSync(destination)).toBe(false);
    });

    /**
     * The URL that worked last time is tried first, and the URL that cloned is returned, so the
     * caller can remember it (#230 item 10).
     *
     * fetchRecipeTree({ urls: [https, ssh], first: ssh, ... }); // -> { url: ssh }, HTTPS never tried
     */
    it("should try the remembered URL first and return the URL that cloned", async () => {
        const git = cloningGit();
        const fetched = await fetchRecipeTree(
            { urls: ["https://h/o/r.git", "git@h:o/r.git"], first: "git@h:o/r.git", tag: "t", recipePath: "x", destination: path.join(root, "alpha") },
            hostContext({ services: { "git.runner": git } }),
        );

        expect(fetched).toEqual({ url: "git@h:o/r.git" });
        expect(git.calls.map((call) => call.args[0])).toEqual(["git@h:o/r.git"]);
    });

    /**
     * A token is handed to the HTTPS clone through the environment of that one command, as an
     * `http.<origin>/.extraHeader`, never in the URL; when that clone fails, the URL is tried again
     * without the token, and the SSH clone gets none (#213).
     *
     * // https clone env: GIT_CONFIG_COUNT=1, GIT_CONFIG_KEY_0=http.https://h:8443/.extraHeader,
     * //                  GIT_CONFIG_VALUE_0="Authorization: Basic base64(oauth2:glpat-x)"
     */
    it("should hand a token to an HTTPS clone through the environment only", async () => {
        const git = cloningGit(["https://h:8443/o/r.git"]);

        await fetchRecipeTree(
            {
                urls: ["https://h:8443/o/r.git", "git@h:o/r.git"],
                token: { value: "glpat-x", source: "GITLAB_TOKEN" },
                tokenUser: "oauth2",
                tag: "t",
                recipePath: "x",
                destination: path.join(root, "alpha"),
            },
            hostContext({ services: { "git.runner": git } }),
        );

        const [https, retry, ssh] = git.calls;

        // A refused token never stops git's own credentials: the same URL is tried again without it.
        expect(git.calls.map((call) => call.args[0])).toEqual(["https://h:8443/o/r.git", "https://h:8443/o/r.git", "git@h:o/r.git"]);
        expect((retry?.args[2] as GitCloneOptions).env).toBeUndefined();
        expect((https?.args[2] as GitCloneOptions).env).toEqual({
            GIT_CONFIG_COUNT: "1",
            GIT_CONFIG_KEY_0: "http.https://h:8443/.extraHeader",
            GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from("oauth2:glpat-x").toString("base64")}`,
        });
        expect((ssh?.args[2] as GitCloneOptions).env).toBeUndefined();
    });
});

describe("tokenEnvironment()", () => {
    /**
     * The header is added after the ones the environment already sets, and a token git found itself
     * (`git credential fill`) is not handed back to it.
     *
     * tokenEnvironment(url, token, "oauth2", { GIT_CONFIG_COUNT: "2" }); // -> GIT_CONFIG_KEY_2 ...
     */
    it("should add after the environment's own entries and skip git's own credential", () => {
        const token = { value: "t", source: "GITHUB_TOKEN" };

        expect(tokenEnvironment("https://github.com/o/r.git", token, "x-access-token", { GIT_CONFIG_COUNT: "2" })).toMatchObject({
            GIT_CONFIG_COUNT: "3",
            GIT_CONFIG_KEY_2: "http.https://github.com/.extraHeader",
        });
        expect(tokenEnvironment("https://github.com/o/r.git", { value: "t", source: "git credential fill" }, "u", {})).toBeUndefined();
        expect(tokenEnvironment("git@github.com:o/r.git", token, "u", {})).toBeUndefined();
        expect(tokenEnvironment("https://github.com/o/r.git", undefined, "u", {})).toBeUndefined();
    });
});

/** An error shaped like the one `git.runner` throws: what git gave back, under `result`. */
function gitError(stderr: string, exitCode = 128, timedOut = false): Error {
    return Object.assign(new Error(`The command 'git clone' failed with exit code ${exitCode}.`), { result: { exitCode, stderr }, timedOut });
}

describe("cloneAttempt()", () => {
    /**
     * cloneAttempt keeps git's own reason in one line, without the lines that say nothing
     * ("Cloning into …", "Please make sure you have the correct access rights …").
     *
     * cloneAttempt("git@gitlab.com:acme/recipes.git", sshDenied)
     * // -> { host: "gitlab.com", problem: "credentials",
     * //      reason: "git@gitlab.com: Permission denied (publickey); Could not read from remote repository" }
     */
    it("should keep git's reason without its boilerplate, and name the host", async () => {
        const said = "Cloning into '/tmp/x'...\ngit@gitlab.com: Permission denied (publickey).\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.";

        expect(cloneAttempt("git@gitlab.com:acme/recipes.git", gitError(said))).toEqual({
            url: "git@gitlab.com:acme/recipes.git",
            host: "gitlab.com",
            problem: "credentials",
            reason: "git@gitlab.com: Permission denied (publickey); Could not read from remote repository",
        });
    });

    /**
     * Each kind of failure git reports is told apart, so the fix can fit it.
     *
     * "could not read Username …"         -> credentials
     * "Could not resolve host: gitlab.com" -> network
     * "Remote branch … not found"          -> missing-tag
     * exit code 127                        -> git-missing
     * stopped for taking too long          -> timeout
     */
    it("should tell missing credentials, an unreachable host, a missing tag, a missing git and a timeout apart", async () => {
        const url = "https://gitlab.com/acme/recipes.git";

        expect(cloneAttempt(url, gitError("fatal: could not read Username for 'https://gitlab.com': terminal prompts disabled"))).toMatchObject({
            problem: "credentials",
            reason: "could not read Username for 'https://gitlab.com': terminal prompts disabled",
        });
        expect(cloneAttempt(url, gitError("fatal: unable to access 'https://gitlab.com/acme/recipes.git/': Could not resolve host: gitlab.com")).problem).toBe("network");
        expect(cloneAttempt(url, gitError("warning: Could not find remote branch a@1.0.0 to clone.\nfatal: Remote branch a@1.0.0 not found in upstream origin"))).toMatchObject({
            problem: "missing-tag",
            reason: "Remote branch a@1.0.0 not found in upstream origin",
        });
        expect(cloneAttempt(url, gitError("git is not installed, or is not on your PATH", 127))).toMatchObject({ problem: "git-missing", reason: "git is not installed, or is not on your PATH" });
        expect(cloneAttempt(url, gitError("", 124, true)).problem).toBe("timeout");
    });

    /**
     * A failed clone of every URL throws a RecipeDownloadError: one detail line per URL with git's
     * reason, and the attempts for the caller to suggest fixes from.
     *
     * // -> details: ["https://h/o/r.git: could not read from https://h/o/r.git"]
     */
    it("should throw an error listing each URL with git's reason", async () => {
        const failing = fakeGit({
            clone: async (url: string) => {
                throw gitError(`fatal: could not read from ${url}`);
            },
        });
        const error = await fetchRecipeTree(
            { urls: ["https://h/o/r.git", "git@h:o/r.git"], tag: "t", recipePath: "x", destination: path.join(root, "alpha") },
            hostContext({ services: { "git.runner": failing } }),
        ).catch((thrown: unknown) => thrown);

        expect(error).toBeInstanceOf(RecipeDownloadError);
        expect((error as InstanceType<typeof RecipeDownloadError>).details).toEqual(["https://h/o/r.git: could not read from https://h/o/r.git", "git@h:o/r.git: could not read from git@h:o/r.git"]);
        expect((error as InstanceType<typeof RecipeDownloadError>).attempts.map((attempt) => attempt.host)).toEqual(["h", "h"]);
    });
});

describe("copyRecipeTree()", () => {
    /**
     * copyRecipeTree replaces the destination with a copy of the source.
     *
     * copyRecipeTree("/repo/recipes/a", "/store/a"); // /store/a/SKILL.md
     */
    it("should replace the destination with a copy", async () => {
        const source = path.join(root, "src");
        const destination = path.join(root, "deep", "dest");

        await mkdir(source);
        await writeFile(path.join(source, "SKILL.md"), "hi");
        await mkdir(destination, { recursive: true });
        await writeFile(path.join(destination, "old.md"), "old");
        await copyRecipeTree(source, destination);

        expect(await readdir(destination)).toEqual(["SKILL.md"]);
    });
});

/** Every file under a folder, posix and relative, sorted. */
async function filesUnder(dir: string): Promise<string[]> {
    const entries = await readdir(dir, { recursive: true, withFileTypes: true });

    return entries
        .filter((entry) => entry.isFile())
        .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
        .sort();
}

/** A repository tagged `widget/api@1.0.0`, with docs, a recipe, sources and root files. */
function docsRepository() {
    const repo = gitRepository(path.join(root, "origin"));

    repo.commit(
        {
            "README.md": "# readme",
            "notes.md": "notes",
            "sous.index.json": "{}",
            "docs/install.md": "install",
            "docs/guides/deep/setup.md": "setup",
            "docs/adrs/0001.md": "adr",
            "docs/.hidden/x.md": "hidden",
            "shared/partials/intro.md": "intro",
            "recipes/widget/sous.recipe.yaml": "name: widget",
            "src/index.ts": "code",
            "src/nested/README.md": "nested readme",
        },
        ["widget/api@1.0.0"],
    );

    return repo;
}

describe("copyGitPaths() with a real git", () => {
    /** Every file of the repository the shapes are tried on. */
    const FILES = [
        ":notes/a.md",
        "CHANGELOG.md",
        "README.md",
        "notes.txt",
        "deep/nested/README.md",
        "docs/adrs/0001.md",
        "docs/guides/setup.md",
        "docs/install.md",
        "guides/README.md",
        "guides/intro.md",
        "shared/layer.yaml",
        "shared/other.yaml",
        "src/index.ts",
    ];

    /** One pattern of each shape a copy can be written in. */
    const SHAPES = [
        ["a file at the root", ["README.md"]],
        ["a wildcard at the root", ["*.md"]],
        ["a wildcard below every folder", ["**/*.md"]],
        ["a folder, whole", ["docs/**/*"]],
        ["a file in a folder", ["shared/layer.yaml"]],
        ["a brace pattern at the root", ["{docs,guides}/*.md"]],
        ["a brace pattern in a folder", ["docs/{guides,adrs}/*.md"]],
        ["a wildcard folder at the root", ["*/README.md"]],
        ["a folder whose name starts with a colon", [":notes/**/*"]],
    ] as const;

    /** Runs the machine's git in `cwd` without the user's settings, with `env` added. */
    function git(cwd: string, args: string[], env: Record<string, string> = {}): string {
        return execFileSync("git", args, {
            cwd,
            encoding: "utf8",
            env: { PATH: process.env.PATH, HOME: tmpdir(), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull, ...env },
        });
    }

    /** The repository, tagged `shapes@1.0.0`. */
    function shapesRepository() {
        const repo = gitRepository(path.join(root, "origin"));

        repo.commit(Object.fromEntries(FILES.map((file) => [file, file])), ["shapes@1.0.0"]);

        return repo;
    }

    /**
     * For every shape, a cone-mode sparse clone of `sparseFolders` holds every file the pattern
     * matches, as git's clone wrapper makes it.
     *
     * copyGitPaths([{ include: ["shared/layer.yaml"] }]).sparseFolders;  // -> ["shared"]
     * // git clone --sparse; git sparse-checkout set -- shared  -> shared/layer.yaml checked out
     */
    it.each(SHAPES)("should check out every file of %s in a sparse clone", async (_shape, include) => {
        shapesRepository();
        const matched = FILES.filter((file) => copySourceMatches({ include: [...include] }, file));
        const checkout = path.join(root, "clone");
        const sparsePaths = copyGitPaths([{ include: [...include] }]).sparseFolders;

        await realGitRunner().clone(pathToFileURL(path.join(root, "origin")).href, checkout, {
            branch: "shapes@1.0.0",
            depth: 1,
            ...(sparsePaths === undefined ? {} : { sparsePaths }),
        });

        expect(matched.length).toBeGreaterThan(0);
        expect(await filesUnder(checkout)).toEqual(expect.arrayContaining(matched));
    });

    /**
     * For every shape, `git ls-files` of `pathspecs`, read literally, lists every file the pattern
     * matches.
     *
     * copyGitPaths([{ include: ["README.md"] }]).pathspecs;  // -> ["README.md"]
     */
    it.each(SHAPES)("should list every file of %s with git ls-files", (_shape, include) => {
        const repo = shapesRepository();
        const matched = FILES.filter((file) => copySourceMatches({ include: [...include] }, file));
        const listed = git(repo.dir, ["--literal-pathspecs", "ls-files", "-z", "--", ...copyGitPaths([{ include: [...include] }]).pathspecs]).split("\0");

        expect(listed).toEqual(expect.arrayContaining(matched));
    });

    /**
     * For every shape, `git checkout <commit> -- <pathspecs>` into an empty work tree, read
     * literally, writes every file the pattern matches.
     *
     * git --literal-pathspecs --work-tree <tree> checkout shapes@1.0.0 -- docs
     */
    it.each(SHAPES)("should write every file of %s with git checkout of the pathspecs", async (_shape, include) => {
        const repo = shapesRepository();
        const matched = FILES.filter((file) => copySourceMatches({ include: [...include] }, file));
        const specs = copyGitPaths([{ include: [...include] }]).pathspecs;
        const tree = path.join(root, "tree");

        await mkdir(tree);
        git(repo.dir, ["--literal-pathspecs", "--work-tree", tree, "checkout", "shapes@1.0.0", "--", ...(specs.length === 0 ? ["."] : specs)], {
            GIT_INDEX_FILE: path.join(root, "index"),
        });

        expect(await filesUnder(tree)).toEqual(expect.arrayContaining(matched));
    });

    /**
     * The shapes give these paths: no folder for root files (cone mode always has them), the
     * whole tree only for a root wildcard that can cross a `/`, and literal pathspecs except for a
     * root wildcard.
     *
     * copyGitPaths([{ include: ["*.md"] }]);  // -> { sparseFolders: [], pathspecs: [] }
     */
    it("should give each shape its folders and pathspecs", () => {
        expect(SHAPES.map(([, include]) => copyGitPaths([{ include: [...include] }]))).toEqual([
            { sparseFolders: [], pathspecs: ["README.md"] },
            { sparseFolders: [], pathspecs: [] },
            { sparseFolders: undefined, pathspecs: [] },
            { sparseFolders: ["docs"], pathspecs: ["docs"] },
            { sparseFolders: ["shared"], pathspecs: ["shared/layer.yaml"] },
            { sparseFolders: undefined, pathspecs: [] },
            { sparseFolders: ["docs"], pathspecs: ["docs"] },
            { sparseFolders: undefined, pathspecs: [] },
            { sparseFolders: [":notes"], pathspecs: [":notes"] },
        ]);
    });
});

describe("fetchCopiedFiles()", () => {
    /** Fetches with a real git from the repository `docsRepository` built. */
    async function fetchFrom(sources: Parameters<typeof fetchCopiedFiles>[0]["sources"], tag = "widget/api@1.0.0"): Promise<{ destination: string; files: string[] }> {
        const destination = path.join(root, "store", "copies");

        await fetchCopiedFiles({ urls: [pathToFileURL(path.join(root, "origin")).href], tag, sources, destination }, hostContext({ services: { "git.runner": realGitRunner(), "recipes.copies": realRecipeCopies() } }));

        return { destination, files: await filesUnder(destination) };
    }

    /**
     * One source brings every file it matches, nested folders included, at its repository path,
     * and nothing else; the work folder is gone afterwards.
     *
     * fetchCopiedFiles({ sources: [{ include: ["docs/**\/*"] }], ... });
     * // destination/docs/install.md, destination/docs/guides/deep/setup.md, ...
     */
    it("should fetch every file one source matches at its repository path", async () => {
        docsRepository();

        const { destination, files } = await fetchFrom([{ include: ["docs/**/*"] }]);

        expect(files).toEqual(["docs/.hidden/x.md", "docs/adrs/0001.md", "docs/guides/deep/setup.md", "docs/install.md"]);
        expect(await readFile(path.join(destination, "docs", "guides", "deep", "setup.md"), "utf8")).toBe("setup");
        expect(await readdir(path.join(root, "store"))).toEqual(["copies"]);
    });

    /**
     * Several sources come from one clone, each applying its own exclude.
     *
     * fetchCopiedFiles({ sources: [{ include: ["docs/**\/*"], exclude: ["docs/adrs/**"] }, { include: ["shared/partials/*.md"] }] });
     */
    it("should fetch several sources in one clone and apply each exclude", async () => {
        docsRepository();

        const git = realGitRunner();
        const clones: unknown[] = [];
        const counting = { ...git, clone: (...args: Parameters<typeof git.clone>) => (clones.push(args[2]), git.clone(...args)) };
        const destination = path.join(root, "store", "copies");

        await fetchCopiedFiles(
            {
                urls: [pathToFileURL(path.join(root, "origin")).href],
                tag: "widget/api@1.0.0",
                sources: [{ include: ["docs/**/*"], exclude: ["docs/adrs/**", "**/.*/**"] }, { include: ["shared/partials/*.md"] }],
                destination,
            },
            hostContext({ services: { "git.runner": counting, "recipes.copies": realRecipeCopies() } }),
        );

        expect(await filesUnder(destination)).toEqual(["docs/guides/deep/setup.md", "docs/install.md", "shared/partials/intro.md"]);
        expect(clones).toEqual([{ branch: "widget/api@1.0.0", depth: 1, sparsePaths: ["docs", "shared/partials"] }]);
    });

    /**
     * A root-based pattern reaches into every folder; the root's `sous.index.json` is never taken.
     *
     * fetchCopiedFiles({ sources: [{ include: ["**\/*.md", "*.json"] }] });  // README.md, src/nested/README.md, ...
     */
    it("should fetch a root-based pattern across the whole tree, without the index file", async () => {
        docsRepository();

        const { files } = await fetchFrom([{ include: ["**/*.md", "*.json"], exclude: ["docs/**"] }]);

        expect(files).toEqual(["README.md", "notes.md", "shared/partials/intro.md", "src/nested/README.md"]);
    });

    /**
     * A pattern with no wildcard takes exactly that file, from the root or from a folder.
     *
     * fetchCopiedFiles({ sources: [{ include: ["README.md", "src/index.ts"] }] });  // -> those two files
     */
    it("should fetch exactly the file a pattern with no wildcard names", async () => {
        docsRepository();

        const { files } = await fetchFrom([{ include: ["README.md", "src/index.ts"] }]);

        expect(files).toEqual(["README.md", "src/index.ts"]);
    });

    /**
     * A symbolic link among the matched files is left out.
     *
     * // docs/link.md -> install.md is committed as a link -> not fetched
     */
    it("should leave a symbolic link out", async () => {
        const repo = docsRepository();

        await symlink("install.md", path.join(root, "origin", "docs", "link.md"));
        repo.commit({}, ["widget/api@1.1.0"]);

        const { files } = await fetchFrom([{ include: ["docs/*.md"] }], "widget/api@1.1.0");

        expect(files).toEqual(["docs/install.md"]);
    });

    /**
     * A tag that is not there is a download error naming the tag.
     *
     * // -> "Could not fetch the files the recipe copies from its repository at the tag 'widget/api@9.9.9'."
     */
    it("should fail with a download error for a missing tag", async () => {
        docsRepository();

        const error = await fetchFrom([{ include: ["docs/**"] }], "widget/api@9.9.9").catch((thrown: unknown) => thrown);

        expect(error).toBeInstanceOf(RecipeDownloadError);
        expect((error as Error).message).toBe("Could not fetch the files the recipe copies from its repository at the tag 'widget/api@9.9.9'.");
        expect((error as InstanceType<typeof RecipeDownloadError>).attempts[0]?.problem).toBe("missing-tag");
    });
});

describe("copyListedFiles()", () => {
    /**
     * Copies each listed file to its repository path under the destination, and returns the paths
     * in the order given.
     *
     * copyListedFiles([{ repoPath: "docs/a.md", source: "/tree/docs/a.md" }], out);  // -> ["docs/a.md"]
     */
    it("should copy each listed file to its repository path", async () => {
        const source = path.join(root, "tree");

        await mkdir(path.join(source, "deep"), { recursive: true });
        await writeFile(path.join(source, "deep", "a.md"), "a");
        await writeFile(path.join(source, "b.md"), "b");

        const listed = [
            { repoPath: "docs/a.md", source: path.join(source, "deep", "a.md") },
            { repoPath: "b.md", source: path.join(source, "b.md") },
        ];

        expect(await copyListedFiles(listed, path.join(root, "out"))).toEqual(["docs/a.md", "b.md"]);
        expect(await filesUnder(path.join(root, "out"))).toEqual(["b.md", "docs/a.md"]);
        expect(await readFile(path.join(root, "out", "docs", "a.md"), "utf8")).toBe("a");
    });
});

describe("copyWorkingTreeFiles()", () => {
    /**
     * In a git checkout, only the files git tracks are copied; an untracked file is left out.
     *
     * // docs/draft.md untracked -> not copied
     */
    it("should copy only tracked files from a git checkout", async () => {
        docsRepository();
        await writeFile(path.join(root, "origin", "docs", "draft.md"), "draft");

        const destination = path.join(root, "out");

        await copyWorkingTreeFiles(path.join(root, "origin"), [{ include: ["docs/*.md"] }], destination, hostContext({ services: { "git.runner": realGitRunner(), "recipes.copies": realRecipeCopies() } }));

        expect(await filesUnder(destination)).toEqual(["docs/install.md"]);
    });

    /**
     * A folder that is not a git checkout has every file on disk copied.
     *
     * // plain folder: docs/a.md, docs/b.md -> both copied
     */
    it("should copy every file from a folder that is not a git checkout", async () => {
        const plain = path.join(root, "plain");

        await mkdir(path.join(plain, "docs"), { recursive: true });
        await writeFile(path.join(plain, "docs", "a.md"), "a");
        await writeFile(path.join(plain, "docs", "b.md"), "b");

        const destination = path.join(root, "out");

        await copyWorkingTreeFiles(plain, [{ include: ["docs/**"] }], destination, hostContext({ services: { "git.runner": realGitRunner(), "recipes.copies": realRecipeCopies() } }));

        expect(await filesUnder(destination)).toEqual(["docs/a.md", "docs/b.md"]);
    });

    /**
     * The listing is recipes.copies' own (the one rule for which files a copy takes): the root's
     * index file, a `.git` folder and a symbolic link are left out, a nested `sous.index.json` is
     * not, and a link is left out rather than refused, as at a fetch.
     *
     * // plain folder: sous.index.json, .git/config, docs/link.md -> docs/a.md left out; docs/sous.index.json kept
     */
    it("should leave out what recipes.copies never lists, and links, without refusing them", async () => {
        const plain = path.join(root, "plain");

        await mkdir(path.join(plain, ".git"), { recursive: true });
        await mkdir(path.join(plain, "docs"), { recursive: true });
        await writeFile(path.join(plain, ".git", "config"), "x");
        await writeFile(path.join(plain, "sous.index.json"), "{}");
        await writeFile(path.join(plain, "docs", "sous.index.json"), "{}");
        await writeFile(path.join(plain, "docs", "a.md"), "a");
        await symlink("a.md", path.join(plain, "docs", "link.md"));

        const destination = path.join(root, "out");

        await copyWorkingTreeFiles(plain, [{ include: ["**"] }], destination, hostContext({ services: { "git.runner": realGitRunner(), "recipes.copies": realRecipeCopies() } }));

        expect(await filesUnder(destination)).toEqual(["docs/a.md", "docs/sous.index.json"]);
    });

    /** Without the recipes.copies service (sous-plugin-recipes), nothing can be listed, and the error says so. */
    it("should refuse to copy without the recipes.copies service", async () => {
        await expect(copyWorkingTreeFiles(root, [{ include: ["**"] }], path.join(root, "out"), hostContext({ services: { "git.runner": realGitRunner() } }))).rejects.toThrow(
            "without the recipes.copies service of @sous-io/sous-plugin-recipes",
        );
    });
});
