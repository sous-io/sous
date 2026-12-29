import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ConfigError } from "@sous-io/sous-plugin-api";
import type { RecipeCopy } from "@sous-io/sous-plugin-formats/types";
import { createGitCheckouts, createGitRunner } from "@sous-io/sous-plugin-git";
import { createProcesses, hostGlobs } from "@sous-io/sous-plugin-host";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CopiesListInput, RecipeCopiesEntry } from "../types.js";
import { cacheScope, RecipeCopiesService, trackedFilesThroughGit, workingCopyRepository, type CopiesDeps } from "./copies.js";

const made: string[] = [];

afterEach(() => {
    for (const dir of made.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

/** A new temporary directory, its links resolved, removed after each test. */
function tempRoot(): string {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sous-copies-")));

    made.push(dir);

    return dir;
}

/** Writes files under a root; keys are `/`-separated paths. */
function write(root: string, files: Record<string, string>): void {
    for (const [file, text] of Object.entries(files)) {
        const target = path.join(root, ...file.split("/"));

        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, text);
    }
}

const GIT_ENV = { GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" };

/** Runs git in a directory, throwing on failure. */
function git(cwd: string, ...args: string[]): void {
    const result = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...GIT_ENV } });

    if (result.status !== 0) {
        throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
    }
}

/** A git repository holding the files, every one of them committed. */
function gitRepo(files: Record<string, string>): string {
    const root = tempRoot();

    git(root, "init", "-q", "-b", "main");
    write(root, files);
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "files");

    return root;
}

/** The service with the real globs and the real git plugin. */
function service(): RecipeCopiesService {
    const env = { ...process.env };
    const services = {
        has: (name: string) => name === "git.runner" || name === "git.checkouts",
        get: (name: string) => (name === "git.runner" ? createGitRunner({ processes: createProcesses({ env }), env }) : createGitCheckouts()),
    };

    return new RecipeCopiesService({ globs: hostGlobs, trackedFiles: trackedFilesThroughGit(services as never) });
}

/** A copy with defaults filled in, as `parseRecipeCopy` gives it. */
function copy(parts: Partial<RecipeCopy> & Pick<RecipeCopy, "include" | "destination">): RecipeCopy {
    return { relativeTo: "repo", verbatim: false, ...parts };
}

/** A listing input for the recipe `acme/widget` at `recipes/widget`. */
function input(root: string, copies: RecipeCopy[], extra: Partial<CopiesListInput> = {}): CopiesListInput {
    return { root, recipePath: "recipes/widget", copies, recipe: "acme/widget", tracked: true, ...extra };
}

describe("RecipeCopiesService", () => {
    describe("list()", () => {
        /**
         * A file lands under `destination` at its path below the include pattern's static base.
         *
         * list({ copies: [{ include: ["docs/**\/*"], destination: "references" }] })
         * // -> files [{ repoPath: "docs/guides/install.md", path: "references/guides/install.md", ... }]
         */
        it("should land each file below the static base of its include pattern, under the destination", () => {
            const root = gitRepo({ "docs/guides/install.md": "i", "docs/index.md": "x", "src/a.ts": "" });
            const listing = service().list(input(root, [copy({ include: ["docs/**/*"], destination: "references" })]));

            expect(listing.files).toEqual([
                { repoPath: "docs/guides/install.md", source: path.join(root, "docs/guides/install.md"), path: "references/guides/install.md", verbatim: false, copy: 0 },
                { repoPath: "docs/index.md", source: path.join(root, "docs/index.md"), path: "references/index.md", verbatim: false, copy: 0 },
            ]);
            expect(listing.collisions).toEqual([]);
        });

        /**
         * `relativeTo: recipe` patterns start at the recipe's folder and may climb with leading `..`.
         *
         * list({ recipePath: "recipes/widget", copies: [{ relativeTo: "recipe", include: ["../../docs/*.md"], destination: "d" }] })
         * // -> docs/a.md lands at d/a.md
         */
        it("should read relativeTo recipe patterns from the recipe's folder", () => {
            const root = gitRepo({ "docs/a.md": "a", "recipes/widget/notes/n.md": "n" });
            const listing = service().list(input(root, [copy({ relativeTo: "recipe", include: ["../../docs/*.md"], destination: "d" }), copy({ relativeTo: "recipe", include: ["notes/*"], destination: "n" })]));

            expect(listing.files.map((file) => [file.repoPath, file.path])).toEqual([
                ["docs/a.md", "d/a.md"],
                ["recipes/widget/notes/n.md", "n/n.md"],
            ]);
        });

        /**
         * `exclude` leaves files out.
         *
         * list({ copies: [{ include: ["docs/**\/*"], exclude: ["docs/adrs/**"] }] })  // -> no docs/adrs file
         */
        it("should leave out the files an exclude pattern matches", () => {
            const root = gitRepo({ "docs/a.md": "a", "docs/adrs/0001.md": "x" });
            const listing = service().list(input(root, [copy({ include: ["docs/**/*"], exclude: ["docs/adrs/**"], destination: "d" })]));

            expect(listing.files.map((file) => file.repoPath)).toEqual(["docs/a.md"]);
        });

        /**
         * `modifyPath` replaces the default rule: it changes the whole path from where the patterns start.
         *
         * modifyPath: [{ find: "docs/", replace: "" }, { find: "/-draft/g", replace: "" }]
         * // docs/guides/install-draft.md -> d/guides/install.md
         */
        it("should apply modifyPath steps in order to the whole path", () => {
            const root = gitRepo({ "docs/guides/install-draft.md": "i" });
            const listing = service().list(
                input(root, [
                    copy({
                        include: ["docs/**/*"],
                        destination: "d",
                        modifyPath: [
                            { find: "docs/", replace: "" },
                            { find: "/-draft/g", replace: "" },
                        ],
                    }),
                ]),
            );

            expect(listing.files.map((file) => file.path)).toEqual(["d/guides/install.md"]);
        });

        /** A verbatim copy marks each of its files verbatim. */
        it("should carry verbatim from the copy to each of its files", () => {
            const root = gitRepo({ "a/x.tpl.md": "{{ raw }}", "b/y.md": "y" });
            const listing = service().list(input(root, [copy({ include: ["a/*"], destination: "a", verbatim: true }), copy({ include: ["b/*"], destination: "b" })]));

            expect(listing.files.map((file) => [file.path, file.verbatim])).toEqual([
                ["a/x.tpl.md", true],
                ["b/y.md", false],
            ]);
        });

        /**
         * Between two copies landing at one path, the later copy wins, and the collision names both.
         *
         * copies[0] docs/x.md -> d/x.md, copies[1] notes/x.md -> d/x.md
         * // -> d/x.md is notes/x.md; collision { kept: copies[1], replaced: copies[0] }
         */
        it("should keep the later copy's file at a shared landing path and report the collision", () => {
            const root = gitRepo({ "docs/x.md": "docs", "notes/x.md": "notes" });
            const listing = service().list(input(root, [copy({ include: ["docs/*"], destination: "d" }), copy({ include: ["notes/*"], destination: "d" })]));

            expect(listing.files).toEqual([{ repoPath: "notes/x.md", source: path.join(root, "notes/x.md"), path: "d/x.md", verbatim: false, copy: 1 }]);
            expect(listing.collisions).toEqual([
                {
                    path: "d/x.md",
                    kept: { kind: "copy", copy: 1, repoPath: "notes/x.md" },
                    replaced: { kind: "copy", copy: 0, repoPath: "docs/x.md" },
                    message: "In the recipe acme/widget, two copied files land at 'd/x.md': 'notes/x.md' (copies[1]) replaces 'docs/x.md' (copies[0]).",
                },
            ]);
        });

        /**
         * Two files of one copy that modifyPath sends to one path: the later in bytewise order wins.
         *
         * a/x.md and b/x.md, modifyPath "/^[ab]\//" -> both d/x.md; b/x.md wins
         */
        it("should settle two files of one copy at one path by bytewise order", () => {
            const root = gitRepo({ "a/x.md": "a", "b/x.md": "b" });
            const listing = service().list(input(root, [copy({ include: ["a/*", "b/*"], destination: "d", modifyPath: [{ find: "/^[ab]\\//", replace: "" }] })]));

            expect(listing.files.map((file) => file.repoPath)).toEqual(["b/x.md"]);
            expect(listing.collisions.map((one) => [one.kept, one.replaced])).toEqual([[{ kind: "copy", copy: 0, repoPath: "b/x.md" }, { kind: "copy", copy: 0, repoPath: "a/x.md" }]]);
        });

        /**
         * A copied file landing where the recipe has a file of its own wins, and the collision says so.
         *
         * recipes/widget/d/x.md exists; docs/x.md lands at d/x.md
         * // -> collision { kept: copies[0] docs/x.md, replaced: recipe file }
         */
        it("should report a copied file replacing the recipe's own file when the recipe folder is given", () => {
            const root = gitRepo({ "docs/x.md": "docs", "recipes/widget/d/x.md": "own" });
            const recipeDir = path.join(root, "recipes/widget");
            const listing = service().list(input(root, [copy({ include: ["docs/*"], destination: "d" })], { recipeDir }));

            expect(listing.files.map((file) => file.repoPath)).toEqual(["docs/x.md"]);
            expect(listing.collisions).toEqual([
                {
                    path: "d/x.md",
                    kept: { kind: "copy", copy: 0, repoPath: "docs/x.md" },
                    replaced: { kind: "recipe", file: path.join(recipeDir, "d/x.md") },
                    message: "In the recipe acme/widget, the copied file 'docs/x.md' (copies[0]) replaces the recipe's own file 'd/x.md'.",
                },
            ]);
        });

        /**
         * In a git checkout only tracked files are taken: an untracked file and an ignored one are left out.
         */
        it("should take only files git tracks in a git checkout", () => {
            const root = gitRepo({ "docs/a.md": "a", ".gitignore": "docs/ignored.md\n" });

            write(root, { "docs/untracked.md": "u", "docs/ignored.md": "i" });

            const listing = service().list(input(root, [copy({ include: ["docs/*"], destination: "d" })]));

            expect(listing.files.map((file) => file.repoPath)).toEqual(["docs/a.md"]);
        });

        /** A tracked file deleted from the working copy is left out, not an error. */
        it("should leave out a tracked file the working copy deleted", () => {
            const root = gitRepo({ "docs/a.md": "a", "docs/b.md": "b" });

            fs.rmSync(path.join(root, "docs/b.md"));

            expect(service().list(input(root, [copy({ include: ["docs/*"], destination: "d" })])).files.map((file) => file.repoPath)).toEqual(["docs/a.md"]);
        });

        /** A root in a subfolder of a checkout lists the tracked files below it, relative to it. */
        it("should list tracked files relative to a root inside a checkout", () => {
            const checkout = gitRepo({ "apps/web/docs/a.md": "a", "docs/other.md": "o" });
            const root = path.join(checkout, "apps/web");
            const listing = service().list(input(root, [copy({ include: ["docs/*"], destination: "d" })]));

            expect(listing.files.map((file) => [file.repoPath, file.source])).toEqual([["docs/a.md", path.join(root, "docs/a.md")]]);
        });

        /**
         * Outside a git checkout every file on disk is taken; `tracked: false` takes every file even in one.
         */
        it("should fall back to every file on disk outside a git checkout, and with tracked false", () => {
            const plain = tempRoot();

            write(plain, { "docs/a.md": "a", "docs/.hidden.md": "h" });
            expect(service().list(input(plain, [copy({ include: ["docs/*"], destination: "d" })])).files.map((file) => file.repoPath)).toEqual(["docs/.hidden.md", "docs/a.md"]);

            const repo = gitRepo({ "docs/a.md": "a" });

            write(repo, { "docs/untracked.md": "u" });
            expect(service().list(input(repo, [copy({ include: ["docs/*"], destination: "d" })], { tracked: false })).files.map((file) => file.repoPath)).toEqual([
                "docs/a.md",
                "docs/untracked.md",
            ]);
        });

        /**
         * `sous.index.json` at the root, anything in a `.git` folder and a store marker are never taken.
         */
        it("should never take the root's sous.index.json, a .git folder's files or a store marker", () => {
            const root = tempRoot();

            write(root, { "sous.index.json": "{}", "a.md": "a", ".git/config": "", "sub/.git/HEAD": "", "sub/b.md": "b", ".sous.entry.json": "{}", "docs/sous.index.json": "{}" });

            const listing = service().list(input(root, [copy({ include: ["**/*"], destination: "d" })], { tracked: false }));

            expect(listing.files.map((file) => file.repoPath)).toEqual(["a.md", "docs/sous.index.json", "sub/b.md"]);
        });

        /**
         * A file whose name holds a backslash (possible on Linux and macOS) is refused, naming the
         * recipe and the path, since Windows reads the backslash as a separator and the file could
         * land outside the recipe there. A fetch, which leaves out what it refuses, leaves it out.
         *
         * // docs/a\\..\\..\\b.md on disk
         * list(...)  // -> ConfigError "... copies 'docs/a\\..\\..\\b.md', which is not a plain path: ..."
         */
        it("should refuse a file whose name holds a backslash", () => {
            const root = tempRoot();
            const name = "docs/a\\..\\..\\b.md";

            write(root, { "docs/ok.md": "ok", [name]: "b" });

            const list = () => service().list(input(root, [copy({ include: ["docs/*"], destination: "d" })], { tracked: false }));

            expect(list).toThrow(`The recipe acme/widget copies '${name}', which is not a plain path: a repository path must use forward slashes, never backslashes.`);
            expect(service().listSources({ root, sources: [{ include: ["docs/*"] }], tracked: false, links: "leave-out" }).map((file) => file.repoPath)).toEqual(["docs/ok.md"]);
        });

        /** A symbolic link among the matched files is refused, naming the recipe and the path. */
        it("should refuse a symbolic link among the matched files", () => {
            const root = tempRoot();

            write(root, { "docs/a.md": "a" });
            fs.symlinkSync(path.join(root, "docs/a.md"), path.join(root, "docs/link.md"));

            const list = () => service().list(input(root, [copy({ include: ["docs/*"], destination: "d" })], { tracked: false }));

            expect(list).toThrow(ConfigError);
            expect(list).toThrow("The recipe acme/widget copies 'docs/link.md', which is a symbolic link.");
        });

        /** A tracked symbolic link is refused too. */
        it("should refuse a symbolic link git tracks", () => {
            const root = tempRoot();

            git(root, "init", "-q", "-b", "main");
            write(root, { "docs/a.md": "a" });
            fs.symlinkSync("a.md", path.join(root, "docs/link.md"));
            git(root, "add", "-A");

            expect(() => service().list(input(root, [copy({ include: ["docs/*"], destination: "d" })]))).toThrow("copies 'docs/link.md', which is a symbolic link");
        });

        /** A file whose real path is outside the root (through a linked folder) is refused, naming the recipe and the path. */
        it("should refuse a file whose real path leaves the root", () => {
            const outside = tempRoot();
            const root = tempRoot();

            write(outside, { "secret.md": "s" });
            write(root, { "docs/a.md": "a" });
            fs.symlinkSync(outside, path.join(root, "linked"));

            const list = () => service().list(input(root, [copy({ include: ["linked/*"], destination: "d" })], { tracked: false }));

            expect(list).toThrow(ConfigError);
            expect(list).toThrow(`The recipe acme/widget copies 'linked/secret.md', which leaves the repository: its real path is ${path.join(outside, "secret.md")}.`);
        });

        /** A file reached through a linked folder inside the root is refused as well. */
        it("should refuse a file reached through a linked folder inside the root", () => {
            const root = tempRoot();

            write(root, { "real/a.md": "a" });
            fs.symlinkSync(path.join(root, "real"), path.join(root, "alias"));

            expect(() => service().list(input(root, [copy({ include: ["alias/*"], destination: "d" })], { tracked: false }))).toThrow(
                "copies 'alias/a.md', which is reached through a symbolic link",
            );
        });

        /** A pattern climbing above the root is refused, naming the copy. */
        it("should refuse a relativeTo recipe pattern that climbs above the root", () => {
            const root = tempRoot();

            expect(() => service().list(input(root, [copy({ relativeTo: "recipe", include: ["../../../x/*"], destination: "d" })]))).toThrow("acme/widget copies[0]");
        });

        /** No copies: nothing is read, not git and not the disk. */
        it("should read nothing for no copies", () => {
            const deps: CopiesDeps = { globs: { ...hostGlobs, matchSync: vi.fn(() => []) }, trackedFiles: vi.fn(() => []) };

            expect(new RecipeCopiesService(deps).list(input("/nowhere", []))).toEqual({ files: [], matched: [], collisions: [] });
            expect(deps.trackedFiles).not.toHaveBeenCalled();
            expect(deps.globs.matchSync).not.toHaveBeenCalled();
        });

        /** git is asked only about the include patterns' static folders. */
        it("should ask git about the static folders of the include patterns only", () => {
            const trackedFiles = vi.fn(() => []);

            new RecipeCopiesService({ globs: hostGlobs, trackedFiles }).list(input("/r", [copy({ include: ["docs/**/*", "notes/a.md"], destination: "d" })]));
            new RecipeCopiesService({ globs: hostGlobs, trackedFiles }).list(input("/r", [copy({ include: ["*.md"], destination: "d" })]));

            expect(trackedFiles.mock.calls).toEqual([
                ["/r", ["docs", "notes/a.md"]],
                ["/r", []],
            ]);
        });
    });

    describe("listSources()", () => {
        /**
         * Every file one of the sources matches, once each, bytewise by repository path, each source
         * applying its own exclude; only tracked files in a git checkout.
         *
         * listSources({ sources: [{ include: ["docs/**"], exclude: ["docs/adrs/**"] }, { include: ["shared/*.md", "docs/a.md"] }] })
         * // -> docs/a.md, docs/b.md, shared/p.md
         */
        it("should list every file the sources match once, bytewise", () => {
            const root = gitRepo({ "docs/a.md": "a", "docs/b.md": "b", "docs/adrs/1.md": "1", "shared/p.md": "p", "shared/q.txt": "q" });

            write(root, { "docs/untracked.md": "u" });

            const files = service().listSources({
                root,
                sources: [{ include: ["docs/**"], exclude: ["docs/adrs/**"] }, { include: ["shared/*.md", "docs/a.md"] }],
                tracked: true,
            });

            expect(files).toEqual([
                { repoPath: "docs/a.md", source: path.join(root, "docs/a.md") },
                { repoPath: "docs/b.md", source: path.join(root, "docs/b.md") },
                { repoPath: "shared/p.md", source: path.join(root, "shared/p.md") },
            ]);
        });

        /**
         * A symbolic link is refused by default (a release, a build), naming the recipe when known,
         * and left out with `links: "leave-out"` (a fetch).
         *
         * docs/link.md -> a.md
         * // refuse: throws "A recipe copies 'docs/link.md', which is a symbolic link."
         * // leave-out: -> [docs/a.md]
         */
        it("should refuse a symbolic link, or leave it out when asked", () => {
            const root = tempRoot();

            write(root, { "docs/a.md": "a" });
            fs.symlinkSync("a.md", path.join(root, "docs/link.md"));

            const one = { root, sources: [{ include: ["docs/*"] }], tracked: false };

            expect(() => service().listSources(one)).toThrow("A recipe copies 'docs/link.md', which is a symbolic link.");
            expect(() => service().listSources({ ...one, recipe: "acme/widget" })).toThrow("The recipe acme/widget copies 'docs/link.md', which is a symbolic link.");
            expect(service().listSources({ ...one, links: "leave-out" }).map((file) => file.repoPath)).toEqual(["docs/a.md"]);
        });

        /** Files reached through a linked folder are left out too with `links: "leave-out"`. */
        it("should leave out a file reached through a linked folder when asked", () => {
            const root = tempRoot();

            write(root, { "real/a.md": "a", "docs/b.md": "b" });
            fs.symlinkSync(path.join(root, "real"), path.join(root, "docs/linked"));

            const files = service().listSources({ root, sources: [{ include: ["docs/**"] }], tracked: false, links: "leave-out" });

            expect(files.map((file) => file.repoPath)).toEqual(["docs/b.md"]);
        });
    });

    describe("hashInput()", () => {
        /**
         * The hash covers every matched file at its repository path, collision losers too, once each, bytewise.
         *
         * docs/x.md (lost to notes/x.md) and notes/x.md -> [{ path: "docs/x.md" }, { path: "notes/x.md" }]
         */
        it("should list every matched file once at its repository path, bytewise", () => {
            const root = gitRepo({ "docs/x.md": "d", "notes/x.md": "n" });
            const copies = service();
            const listing = copies.list(input(root, [copy({ include: ["notes/*", "docs/*"], destination: "d", modifyPath: [{ find: "/^[a-z]+\\//", replace: "" }] }), copy({ include: ["docs/*"], destination: "e" })]));

            expect(copies.hashInput(listing)).toEqual([
                { path: "docs/x.md", file: path.join(root, "docs/x.md") },
                { path: "notes/x.md", file: path.join(root, "notes/x.md") },
            ]);
        });
    });

    describe("owners()", () => {
        /**
         * A recipe owns its folder's files and the files its copies' sources match.
         *
         * owners("docs/a.md", [widget copies docs/**, gadget]) // -> ["acme/widget"]
         */
        it("should name the recipes whose folder or copy sources hold a repository path", () => {
            const copies = service();
            const recipes = [
                { recipe: "acme/widget", recipePath: "recipes/widget", copies: [copy({ include: ["docs/**/*"], exclude: ["docs/adrs/**"], destination: "d" })] },
                { recipe: "acme/gadget", recipePath: "recipes/gadget", copies: [copy({ relativeTo: "recipe", include: ["../../docs/*.md"], destination: "d" })] },
            ];

            expect(copies.owners("docs/a.md", recipes)).toEqual(["acme/gadget", "acme/widget"]);
            expect(copies.owners("docs/guides/b.md", recipes)).toEqual(["acme/widget"]);
            expect(copies.owners("docs/adrs/0001.md", recipes)).toEqual([]);
            expect(copies.owners("recipes/gadget/SKILL.md", recipes)).toEqual(["acme/gadget"]);
            expect(copies.owners("recipes/gadgetry/x", recipes)).toEqual([]);
        });

        /** A recipe at the repository's root owns everything. */
        it("should give a recipe at the root every path", () => {
            expect(service().owners("anything/at/all.md", [{ recipe: "acme/root", recipePath: "", copies: [] }])).toEqual(["acme/root"]);
        });
    });

    describe("unmatched()", () => {
        /**
         * Copied files no contents group publishes are reported per copy; `whole` when none of the copy's are.
         */
        it("should report the files of each copy no contents group publishes", () => {
            const root = gitRepo({ "docs/a.md": "a", "docs/b.md": "b", "notes/n.md": "n" });
            const copies = service();
            const listing = copies.list(input(root, [copy({ include: ["docs/*"], destination: "skills/w/refs" }), copy({ include: ["notes/*"], destination: "private" })]));
            const problems = copies.unmatched("acme/widget", listing, [{ include: ["skills/**"], exclude: ["skills/w/refs/b.md"] }]);

            expect(problems).toEqual([
                { kind: "unmatched", recipe: "acme/widget", copy: 0, files: ["skills/w/refs/b.md"], whole: false, message: expect.stringContaining("1 file of copies[0]: skills/w/refs/b.md") },
                { kind: "unmatched", recipe: "acme/widget", copy: 1, files: ["private/n.md"], whole: true, message: expect.stringContaining("publishes any file of copies[1]") },
            ]);
        });
    });

    describe("from the config", () => {
        /** A `recipes.copies` entry. */
        function entry(root: string, index: number, one: RecipeCopy, extra: Partial<RecipeCopiesEntry> = {}): RecipeCopiesEntry {
            return { recipe: "acme/widget", dir: path.join(root, "recipes/widget"), repository: { root, recipePath: "recipes/widget" }, tracked: true, index, copy: one, ...extra };
        }

        /** A built config holding values at paths. */
        function config(values: Record<string, unknown>) {
            return { get: (key: string) => values[key] };
        }

        /** The service with counting stand-ins for git. */
        function counted() {
            const trackedFiles = vi.fn((root: string) => hostGlobs.matchSync("**/*", { cwd: root, dot: true }));

            return { copies: new RecipeCopiesService({ globs: hostGlobs, trackedFiles }), trackedFiles };
        }

        /**
         * ofRecipe lists one recipe's copies from its entries, once per config.
         */
        it("should list a recipe's copies from its entries, cached for the life of one config", () => {
            const root = tempRoot();

            write(root, { "docs/a.md": "a" });

            const { copies, trackedFiles } = counted();
            const built = config({ "recipes.copies": [entry(root, 0, copy({ include: ["docs/*"], destination: "d" }))] });

            expect(copies.ofRecipe(built, "acme/widget").files.map((file) => file.path)).toEqual(["d/a.md"]);
            expect(copies.ofRecipe(built, "acme/widget")).toBe(copies.ofRecipe(built, "acme/widget"));
            expect(trackedFiles).toHaveBeenCalledTimes(1);

            // Another config (a rebuild) lists again, so edited files are seen.
            copies.ofRecipe(config({ "recipes.copies": built.get("recipes.copies") }), "acme/widget");
            expect(trackedFiles).toHaveBeenCalledTimes(2);
        });

        /** A recipe with no copies, or a config with none, touches nothing. */
        it("should give an empty listing without touching the disk for a recipe with no copies", () => {
            const { copies, trackedFiles } = counted();

            expect(copies.ofRecipe(config({}), "acme/widget").files).toEqual([]);
            expect(copies.ofRecipe(config({ "recipes.copies": [entry("/r", 0, copy({ include: ["x"], destination: "d" }))] }), "acme/other").files).toEqual([]);
            expect(copies.ofAll(config({ "recipes.copies": [] })).size).toBe(0);
            expect(copies.problems(config({}))).toEqual([]);
            expect(trackedFiles).not.toHaveBeenCalled();
        });

        /** Builders of one build share the cache through their harness object. */
        it("should share listings between the builders of one build", () => {
            const root = tempRoot();

            write(root, { "docs/a.md": "a" });

            const { copies, trackedFiles } = counted();
            const value = [entry(root, 0, copy({ include: ["docs/*"], destination: "d" }))];
            const harness = { id: "" };
            const builder = () => ({ harness, atPath: (key: string) => ({ get: () => (key === "recipes.copies" ? value : undefined) }) });

            copies.ofRecipe(builder(), "acme/widget");
            copies.ofRecipe(builder(), "acme/widget");
            expect(trackedFiles).toHaveBeenCalledTimes(1);
            expect(cacheScope(builder())).toBe(harness);
        });

        /** Entries are listed in their manifest order, whatever their config order. */
        it("should apply the entries in manifest order", () => {
            const root = tempRoot();

            write(root, { "docs/x.md": "d", "notes/x.md": "n" });

            const { copies } = counted();
            const built = config({ "recipes.copies": [entry(root, 1, copy({ include: ["notes/*"], destination: "d" })), entry(root, 0, copy({ include: ["docs/*"], destination: "d" }))] });

            expect(copies.ofRecipe(built, "acme/widget").files.map((file) => file.repoPath)).toEqual(["notes/x.md"]);
        });

        /**
         * problems() reports collisions, a recipe released without its copies, and unmatched files of recipes with contents entries.
         */
        it("should report every problem of the config's copies as data", () => {
            const root = tempRoot();

            write(root, { "docs/x.md": "d", "recipes/widget/d/x.md": "own" });

            const { copies } = counted();
            const built = config({
                "recipes.copies": [
                    entry(root, 0, copy({ include: ["docs/*"], destination: "d" })),
                    { recipe: "acme/old", dir: "/store/acme/old/1.0.0", tracked: false, index: 0, copy: copy({ include: ["docs/*"], destination: "d" }) },
                ],
                "recipes.contents": [{ recipe: "acme/widget", dir: path.join(root, "recipes/widget"), kind: "skills", include: ["skills/**"] }],
            });

            expect(copies.problems(built).map((problem) => [problem.kind, problem.recipe])).toEqual([
                ["released-without-copies", "acme/old"],
                ["collision", "acme/widget"],
                ["unmatched", "acme/widget"],
            ]);
            expect(copies.problems(built)[0]!.message).toContain("released by a version of Sous older than 1.8.0");
        });

        /**
         * A recipe whose copies are missing for a known reason gets a problem of its own, naming the
         * recipe and version, saying it is built without them and what to do; never "released by an
         * older Sous".
         *
         * { unavailable: { reason: "host-cannot-fetch", host: "gitlab" } }
         * // -> "... the repository host gitlab cannot download them ... Update the plugin that provides gitlab ..."
         */
        it("should report each known reason copied files are missing in its own words", () => {
            const { copies } = counted();
            const missing = (recipe: string, unavailable: RecipeCopiesEntry["unavailable"]): RecipeCopiesEntry => ({
                recipe,
                dir: `/store/${recipe}/1.2.0`,
                version: "1.2.0",
                tracked: false,
                ...(unavailable === undefined ? {} : { unavailable }),
                index: 0,
                copy: copy({ include: ["docs/*"], destination: "d" }),
            });
            const built = config({
                "recipes.copies": [
                    missing("acme/a", { reason: "host-cannot-fetch", host: "gitlab" }),
                    missing("acme/b", { reason: "host-cannot-fetch" }),
                    missing("acme/c", { reason: "index-unknown" }),
                    missing("acme/d", { reason: "not-downloaded" }),
                    missing("acme/e", undefined),
                ],
            });
            const problems = copies.problems(built);

            expect(problems.map((problem) => [problem.kind, problem.recipe])).toEqual([
                ["copies-unavailable", "acme/a"],
                ["copies-unavailable", "acme/b"],
                ["copies-unavailable", "acme/c"],
                ["copies-unavailable", "acme/d"],
                ["released-without-copies", "acme/e"],
            ]);
            expect(problems.map((problem) => problem.message)).toEqual([
                "The recipe acme/a 1.2.0 copies files from elsewhere in its repository, but the repository host gitlab cannot download them (its plugin is older than Sous 1.8.0), so the recipe is built without them. Update the plugin that provides gitlab to a version made for Sous 1.8.0 or later, then build again.",
                "The recipe acme/b 1.2.0 copies files from elsewhere in its repository, but no repository host plugin installed here reads its repository, so the recipe is built without them. Install the plugin for the repository's host, then build again.",
                "The recipe acme/c 1.2.0 copies files from elsewhere in its repository, but no copy of its repository's index on this machine lists the recipe, and Sous needs it to know which files to download, so the recipe is built without them. Run 'sous repo list --latest' while online to read the index again, then build again.",
                "The recipe acme/d 1.2.0 copies files from elsewhere in its repository, but they are not on this machine, and this command downloads nothing. Running 'sous build' downloads them.",
                "The recipe acme/e 1.2.0 declares copies, but it was released by a version of Sous older than 1.8.0, which recorded no copied files, so it is built without them. Releasing the recipe again with Sous 1.8.0 or later records them.",
            ]);
        });

        /**
         * A recipe with a copy written for a newer Sous, whose index records none, is built without
         * its copied files, and the problem says to update Sous.
         *
         * { unavailable: { reason: "needs-newer-sous" } }
         * // -> "... some of its copies are written for a newer version of Sous ... Update Sous, then build again."
         */
        it("should report copies written for a newer Sous in their own words", () => {
            const { copies } = counted();
            const built = config({
                "recipes.copies": [
                    { recipe: "acme/f", dir: "/store/acme/f/1.2.0", version: "1.2.0", tracked: false, unavailable: { reason: "needs-newer-sous" }, index: 0, copy: copy({ include: ["docs/*"], destination: "d" }) },
                ],
            });

            expect(copies.problems(built).map((problem) => problem.message)).toEqual([
                "The recipe acme/f 1.2.0 copies files from elsewhere in its repository, but some of its copies are written for a newer version of Sous, which this one cannot read, and its repository publishes no index that lists them, so the recipe is built without them. Update Sous, then build again.",
            ]);
        });

        /**
         * A version pinned for some holders alone has its own entries (its own folder): ofVersion and
         * ofVersions list it apart from the shared version, ofRecipe and ofAll only the shared one,
         * and its problems name the version and its holders.
         *
         * entries: shared at recipes/widget, pinned 1.0.0 at old/widget for acme/app
         * // ofVersion(config, "acme/widget", "<root>/old/widget").files -> the pinned version's copies
         */
        it("should list a pinned version's copies apart from the shared version's", () => {
            const root = tempRoot();
            const oldRoot = tempRoot();

            write(root, { "docs/new.md": "n" });
            write(oldRoot, { "docs/old.md": "o", "old/widget/d/old.md": "own" });

            const { copies } = counted();
            const pinnedDir = path.join(oldRoot, "old/widget");
            const built = config({
                "recipes.copies": [
                    entry(root, 0, copy({ include: ["docs/*"], destination: "d" }), { version: "2.0.0" }),
                    entry(oldRoot, 0, copy({ include: ["docs/*"], destination: "d" }), {
                        dir: pinnedDir,
                        version: "1.0.0",
                        holders: ["acme/app"],
                        repository: { root: oldRoot, recipePath: "old/widget" },
                    }),
                ],
            });

            expect(copies.ofRecipe(built, "acme/widget").files.map((file) => file.repoPath)).toEqual(["docs/new.md"]);
            expect(copies.ofVersion(built, "acme/widget", pinnedDir).files.map((file) => file.repoPath)).toEqual(["docs/old.md"]);
            expect([...copies.ofAll(built).keys()]).toEqual(["acme/widget"]);
            expect(copies.ofVersions(built).map((one) => [one.dir, one.version, one.holders, one.listing.files.map((file) => file.repoPath)])).toEqual([
                [path.join(root, "recipes/widget"), "2.0.0", undefined, ["docs/new.md"]],
                [pinnedDir, "1.0.0", ["acme/app"], ["docs/old.md"]],
            ]);
            expect(copies.problems(built).map((problem) => problem.message)).toEqual([
                "In the recipe acme/widget, the copied file 'docs/old.md' (copies[0]) replaces the recipe's own file 'd/old.md'.",
            ]);
            expect(copies.problems(built)[0]).toMatchObject({ kind: "collision", version: "1.0.0", holders: ["acme/app"] });
        });

        /** A pinned version built without its copied files is named with its holders. */
        it("should name a pinned version and its holders in a problem", () => {
            const { copies } = counted();
            const built = config({
                "recipes.copies": [
                    { recipe: "acme/widget", dir: "/store/acme/widget/1.0.0", version: "1.0.0", holders: ["acme/app", "acme/tool"], tracked: false, index: 0, copy: copy({ include: ["docs/*"], destination: "d" }) },
                ],
            });

            expect(copies.problems(built)[0]!.message).toContain("The recipe acme/widget 1.0.0 (the version pinned for acme/app and acme/tool) declares copies");
        });
    });
});

describe("trackedFilesThroughGit()", () => {
    /** Outside a git checkout it answers `undefined`, so the listing falls back to the disk. */
    it("should answer undefined outside a git checkout", () => {
        const root = tempRoot();
        const services = { has: () => true, get: (name: string) => (name === "git.checkouts" ? createGitCheckouts() : undefined) };

        expect(trackedFilesThroughGit(services as never)(root, [])).toBeUndefined();
    });

    /** Without the git plugin it answers `undefined`. */
    it("should answer undefined without the git plugin", () => {
        expect(trackedFilesThroughGit({ has: () => false, get: () => undefined } as never)("/r", [])).toBeUndefined();
    });
});

describe("workingCopyRepository()", () => {
    /** workingCopyRepository("/w", "/w/recipes/widget") -> { root: "/w", recipePath: "recipes/widget" } */
    it("should give the recipe folder's path inside the working copy", () => {
        expect(workingCopyRepository("/w", "/w/recipes/widget")).toEqual({ root: "/w", recipePath: "recipes/widget" });
        expect(workingCopyRepository("/w", "/w")).toEqual({ root: "/w", recipePath: "" });
    });
});
