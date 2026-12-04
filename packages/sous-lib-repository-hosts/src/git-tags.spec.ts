import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGitRunner } from "@sous-io/sous-plugin-git";
import { createProcesses } from "@sous-io/sous-plugin-host";
import type { CanonicalRepository } from "@sous-io/sous-plugin-refs/types";
import { FETCHED_HEAD_REF, gitTagSource, isLocalGitUrl, parseLsRemote } from "./git-tags.js";
import { hostContext } from "./testing.js";

let root: string;

beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "sous-git-tags-"));
});

afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

/** Runs git in a directory, failing the test when git does. */
function git(cwd: string, ...args: string[]): string {
    const result = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args], { cwd, encoding: "utf8" });

    if (result.status !== 0) {
        throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
    }

    return result.stdout.trim();
}

/** A repository with two annotated tags and one lightweight tag. */
async function sourceRepository(): Promise<string> {
    const source = path.join(root, "source");

    await mkdir(path.join(source, "recipes", "a"), { recursive: true });
    git(source, "init", "--quiet", "--initial-branch=main");
    await writeFile(path.join(source, "recipes", "a", "sous.recipe.yaml"), "name: a\nversion: 1.0.0\n");
    git(source, "add", "-A");
    git(source, "commit", "--quiet", "-m", "one");
    git(source, "tag", "-a", "ns/a@1.0.0", "-m", "Release ns/a@1.0.0\n\nSous-Hash: sha256-aaa");
    await writeFile(path.join(source, "recipes", "a", "sous.recipe.yaml"), "name: a\nversion: 1.1.0\n");
    git(source, "commit", "--quiet", "-am", "two");
    git(source, "tag", "-a", "ns/a@1.1.0", "-m", "Release ns/a@1.1.0");
    git(source, "tag", "by-hand");

    return source;
}

/** The canonical form of a local repository, as the local host gives it. */
function localRepository(directory: string): CanonicalRepository {
    return { host: "localhost", owner: path.dirname(directory), name: path.basename(directory), httpsUrl: directory, sshUrl: pathToFileURL(directory).href };
}

/** A host context with the real git runner. */
function realContext() {
    return hostContext({ services: { "git.runner": createGitRunner({ processes: createProcesses({ env: process.env }), env: process.env }) } });
}

describe("parseLsRemote()", () => {
    /**
     * parseLsRemote reads each tag with the object its ref points at and the commit it names, and the
     * commit of HEAD; a lightweight tag names its commit directly.
     *
     * parseLsRemote("h\tHEAD\nt\trefs/tags/x@1.0.0\nc\trefs/tags/x@1.0.0^{}\n");
     * // -> { head: "h", tags: [{ name: "x@1.0.0", object: "t", commit: "c" }] }
     */
    it("should pair each annotated tag with the commit it names", () => {
        const listing = parseLsRemote(["abc\tHEAD", "111\trefs/tags/ns/b@1.0.0", "222\trefs/tags/ns/b@1.0.0^{}", "333\trefs/tags/ns/a@1.0.0", "444\trefs/heads/main", ""].join("\n"));

        expect(listing).toEqual({
            head: "abc",
            tags: [
                { name: "ns/a@1.0.0", object: "333", commit: "333" },
                { name: "ns/b@1.0.0", object: "111", commit: "222" },
            ],
        });
    });
});

describe("isLocalGitUrl()", () => {
    /** A `file://` URL and an absolute path name a repository on this machine; a hosted URL does not. */
    it("should tell a repository on this machine from a hosted one", () => {
        expect(isLocalGitUrl("file:///work/recipes")).toBe(true);
        expect(isLocalGitUrl("/work/recipes")).toBe(true);
        expect(isLocalGitUrl("https://github.com/sous-io/sous.git")).toBe(false);
        expect(isLocalGitUrl("git@github.com:sous-io/sous.git")).toBe(false);
    });
});

describe("gitTagSource()", () => {
    /**
     * list runs one `git ls-remote` and returns every tag with its commit, HEAD, and the URL that
     * answered.
     *
     * await gitTagSource().list(repository, ctx);
     * // -> { url: "file:///.../source", head: "<main>", tags: [by-hand, ns/a@1.0.0, ns/a@1.1.0] }
     */
    it("should list every tag and HEAD with one ls-remote", async () => {
        const source = await sourceRepository();
        const repository = localRepository(source);
        const listing = await gitTagSource({ urls: (one) => [one.sshUrl] }).list(repository, realContext());

        expect(listing.url).toBe(repository.sshUrl);
        expect(listing.head).toBe(git(source, "rev-parse", "HEAD"));
        expect(listing.tags.map((tag) => tag.name)).toEqual(["by-hand", "ns/a@1.0.0", "ns/a@1.1.0"]);
        expect(listing.tags.find((tag) => tag.name === "ns/a@1.0.0")).toEqual({
            name: "ns/a@1.0.0",
            object: git(source, "rev-parse", "refs/tags/ns/a@1.0.0"),
            commit: git(source, "rev-parse", "ns/a@1.0.0^{commit}"),
        });
    });

    /**
     * A URL that cannot be listed is passed over for the next one; when none answers, the error
     * names each URL with git's reason.
     */
    it("should try the next URL, and name every URL when none answers", async () => {
        const source = await sourceRepository();
        const repository = localRepository(source);
        const missing = pathToFileURL(path.join(root, "nowhere")).href;
        const listing = await gitTagSource({ urls: () => [missing, repository.sshUrl] }).list(repository, realContext());

        expect(listing.url).toBe(repository.sshUrl);

        const failure = await gitTagSource({ urls: () => [missing] })
            .list(repository, realContext())
            .then(() => undefined, (error: unknown) => error as Error & { details?: string[] });

        expect(failure?.message).toContain("could not list the tags");
        expect(failure?.details?.[0]).toContain(missing);
    });

    /**
     * fetch brings the tags' commits and trees into a new bare repository with no file contents,
     * then the contents named by id.
     *
     * await tags.fetch(repository, gitDir, { refs: ["ns/a@1.0.0", "HEAD"] }, ctx);
     * // -> refs/tags/ns/a@1.0.0 and refs/sous/head exist; the manifest's blob does not, until fetched by id
     */
    it("should fetch commits and trees without contents, then the contents named", async () => {
        const source = await sourceRepository();
        const repository = localRepository(source);
        const gitDir = path.join(root, "cache", "localhost", "source.git");
        const tags = gitTagSource({ urls: (one) => [one.sshUrl] });

        const fetched = await tags.fetch(repository, gitDir, { refs: ["ns/a@1.0.0", "HEAD"] }, realContext());

        expect(fetched.url).toBe(repository.sshUrl);
        expect(existsSync(path.join(gitDir, "HEAD"))).toBe(true);
        expect(git(gitDir, "rev-parse", "refs/tags/ns/a@1.0.0")).toBe(git(source, "rev-parse", "refs/tags/ns/a@1.0.0"));
        expect(git(gitDir, "rev-parse", FETCHED_HEAD_REF)).toBe(git(source, "rev-parse", "HEAD"));

        const blob = git(gitDir, "rev-parse", "ns/a@1.0.0:recipes/a/sous.recipe.yaml");
        const present = () => git(gitDir, "cat-file", "--batch-all-objects", "--batch-check=%(objectname)").split("\n");

        expect(present()).not.toContain(blob);

        await tags.fetch(repository, gitDir, { objects: [blob] }, realContext());

        expect(present()).toContain(blob);
        expect(git(gitDir, "cat-file", "blob", blob)).toBe("name: a\nversion: 1.0.0");
    });
});
