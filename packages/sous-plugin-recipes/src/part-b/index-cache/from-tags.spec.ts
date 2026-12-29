import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { BufferedReporter } from "@sous-io/sous-plugin-api";
import { hashDirectory, indexFileFormat } from "@sous-io/sous-plugin-formats";
import type { ContentHash, IndexFile } from "@sous-io/sous-plugin-formats/types";
import type { GitRunner } from "@sous-io/sous-plugin-git/types";
import type { CanonicalRepository } from "@sous-io/sous-plugin-refs/types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { commitAll, makeGitRepo, runGit, testTools, writeFiles } from "../../../test/published/standins.js";
import { cleanTemp, tempDir } from "../../../test/part-b/helpers.js";
import type { RemoteTag, RepositoryHostEntity, RepositoryTagSource, TagFetchRequest } from "../../types.js";
import { describeCopies } from "../published/copies-of.js";
import type { PublishedTools } from "../published/tools.js";
import { TagsIndexBuilder, type TagCacheFile } from "./from-tags.js";

const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };

/** Runs git with optional standard input, throwing on failure. */
function git(cwd: string, args: readonly string[], input?: string): string {
    const result = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...GIT_ENV }, ...(input === undefined ? {} : { input }) });

    if (result.status !== 0) {
        throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
    }

    return result.stdout;
}

/**
 * A tag source over a repository on this machine, fetching as the repository hosts do (tags one
 * commit deep with no file contents, then blobs by id), recording every request.
 */
function localTagSource(source: string, requests: TagFetchRequest[]): RepositoryTagSource {
    const url = pathToFileURL(source).href;

    return {
        list: async () => {
            const peeled = new Map<string, string>();
            const objects = new Map<string, string>();
            let head: string | undefined;

            for (const line of git(source, ["ls-remote", url, "HEAD", "refs/tags/*"]).split("\n").filter(Boolean)) {
                const [id, ref] = line.split("\t") as [string, string];

                if (ref === "HEAD") {
                    head = id;
                } else if (ref.endsWith("^{}")) {
                    peeled.set(ref.slice("refs/tags/".length, -3), id);
                } else {
                    objects.set(ref.slice("refs/tags/".length), id);
                }
            }

            const tags: RemoteTag[] = [...objects].map(([name, object]) => ({ name, object, commit: peeled.get(name) ?? object }));

            return { url, ...(head === undefined ? {} : { head }), tags };
        },
        fetch: async (_repository, gitDir, request) => {
            requests.push(request);

            if (!fs.existsSync(path.join(gitDir, "HEAD"))) {
                fs.mkdirSync(gitDir, { recursive: true });
                git(gitDir, ["init", "--quiet", "--bare", gitDir]);
                git(gitDir, ["config", "remote.origin.url", url]);
                git(gitDir, ["config", "remote.origin.promisor", "true"]);
                git(gitDir, ["config", "remote.origin.partialclonefilter", "blob:none"]);
                git(gitDir, ["config", "remote.origin.uploadpack", "git -c uploadpack.allowFilter=true -c uploadpack.allowAnySHA1InWant=true upload-pack"]);
            }

            const refspecs = (request.refs ?? []).map((ref) => (ref === "HEAD" ? "+HEAD:refs/sous/head" : `+refs/tags/${ref}:refs/tags/${ref}`));

            if (refspecs.length > 0) {
                git(gitDir, ["fetch", "--quiet", "--depth=1", "--filter=blob:none", "--no-tags", "--no-write-fetch-head", "--stdin", "origin"], `${refspecs.join("\n")}\n`);
            }

            if ((request.objects ?? []).length > 0) {
                git(
                    gitDir,
                    ["-c", "fetch.negotiationAlgorithm=noop", "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no", "--filter=blob:none", "--stdin", "origin"],
                    `${request.objects!.join("\n")}\n`,
                );
            }

            return { url };
        },
    };
}

/** A git runner that records each command and may fail every checkout. */
function recordingGit(base: GitRunner, calls: string[][], options: { failCheckout?: boolean } = {}): GitRunner {
    const runner = Object.create(base) as GitRunner;

    runner.run = async (args, runOptions) => {
        calls.push([...args]);

        if (options.failCheckout === true && args.includes("checkout")) {
            throw new Error("the checkout failed");
        }

        return base.run(args, runOptions);
    };

    return runner;
}

let repo: string;
let cacheDir: string;
let requests: TagFetchRequest[];
let calls: string[][];

beforeEach(() => {
    repo = makeGitRepo();
    cacheDir = tempDir("sous-tags-cache-");
    requests = [];
    calls = [];
});

afterEach(() => {
    cleanTemp();
});

/** Builds the repository's index from its tags with the real published-data code. */
async function build(options: { failCheckout?: boolean; withoutRefs?: boolean } = {}): Promise<IndexFile> {
    const base = testTools();
    const tools: PublishedTools = { ...base, git: recordingGit(base.git, calls, options) };

    if (options.withoutRefs === true) {
        // As during the config build, before the refs services exist.
        Object.defineProperty(tools, "refs", {
            get() {
                throw new Error("refs.resolver is not registered yet");
            },
        });
    }

    const host = { id: "test-local", tags: localTagSource(repo, requests) } as unknown as RepositoryHostEntity;
    const builder = new TagsIndexBuilder({ directory: cacheDir, tools: () => tools, generator: () => "1.8.0" });
    const built = await builder.build({
        identity: "localhost/acme/recipes",
        fallbackName: "recipes",
        host,
        repository: { host: "localhost", owner: "acme", name: "recipes" } as CanonicalRepository,
        context: { reporter: new BufferedReporter() } as never,
    });

    return built.index;
}

/** The kept tags file. */
function cache(): TagCacheFile {
    return JSON.parse(fs.readFileSync(path.join(cacheDir, "localhost", "acme", "recipes.json"), "utf8")) as TagCacheFile;
}

/** Rewrites the kept tags file. */
function writeCache(file: TagCacheFile): void {
    fs.writeFileSync(path.join(cacheDir, "localhost", "acme", "recipes.json"), `${JSON.stringify(file, null, 4)}\n`);
}

const WIDGET_COPIES = "copies:\n  - include:\n      - docs/**/*\n    exclude:\n      - docs/adrs/**\n    destination: skills/widget/references\n    verbatim: true\n";

/** A repository publishing `acme/widget` (with copies, or not) and `acme/plain` (never any). */
function writeRepository(options: { copies?: boolean; extraFiles?: Record<string, string> } = {}): void {
    writeFiles(repo, {
        "sous.repo.yaml": "formatVersion: 1\nname: recipes\nindex: tags\nnamespaces:\n  acme: {}\nrecipes:\n  - recipes/widget\n  - recipes/plain\n",
        "recipes/widget/sous.recipe.yaml": `formatVersion: 1\nnamespace: acme\nname: widget\nversion: 1.0.0\n${options.copies === false ? "" : WIDGET_COPIES}contents:\n  - kind: skills\n    include:\n      - skills/**/*\n`,
        "recipes/widget/skills/widget/SKILL.md": "widget\n",
        "recipes/plain/sous.recipe.yaml": "formatVersion: 1\nnamespace: acme\nname: plain\nversion: 1.0.0\n",
        "recipes/plain/skills/plain/SKILL.md": "plain\n",
        "docs/install.md": "install\n",
        "docs/guides/usage.md": "usage\n",
        "docs/adrs/0001.md": "decision\n",
        ...options.extraFiles,
    });
    commitAll(repo, "two recipes");
}

/** Tags a recipe at HEAD with an annotated tag carrying these lines, or a lightweight one. */
function tag(name: string, lines?: { hash?: ContentHash; copiesHash?: ContentHash }): void {
    if (lines === undefined) {
        runGit(repo, "tag", name);

        return;
    }

    const body = [lines.hash === undefined ? [] : [`Sous-Hash: ${lines.hash}`], lines.copiesHash === undefined ? [] : [`Sous-Copies-Hash: ${lines.copiesHash}`]].flat().join("\n");

    runGit(repo, "tag", "--annotate", name, "--message", `Release ${name}\n\n${body}`);
}

/** The copies the working tree gives for the widget, as release would record them. */
async function workingCopies() {
    const tools = testTools();
    const snapshot = { key: "acme/widget", path: "recipes/widget" };
    const manifest = tools.recipeManifest.parse(tools.manifests.parseText(fs.readFileSync(path.join(repo, "recipes/widget/sous.recipe.yaml"), "utf8"), "sous.recipe.yaml"), "sous.recipe.yaml");

    return describeCopies(tools, { root: repo, tracked: true }, { ...snapshot, manifest: manifest as never });
}

const folderHash = (recipe: string) => hashDirectory(path.join(repo, "recipes", recipe));

/** A well-formed hash no file set gives, to tell a hash read from a message from one computed. */
const MESSAGE_COPIES_HASH = `sha256-${"ab".repeat(32)}` as ContentHash;

/** The ids of the blobs every objects request asked for. */
function fetchedObjects(): string[] {
    return requests.flatMap((request) => request.objects ?? []);
}

const checkouts = () => calls.filter((args) => args.includes("checkout"));
const listings = () => calls.filter((args) => args[0] === "ls-tree");

describe("TagsIndexBuilder copies", () => {
    /**
     * A tag whose message carries `Sous-Copies-Hash` records the copies with that hash and the
     * manifest's patterns, checking nothing out and fetching none of the copied files.
     *
     * tag message "Sous-Hash: ...\nSous-Copies-Hash: sha256-abab..."
     * // -> versions["1.0.0"].copies = { hash: "sha256-abab...", sources: [{ include: ["docs/**\/*"], exclude: ["docs/adrs/**"] }] }
     */
    it("should take the copies hash from a tag's Sous-Copies-Hash line, checking nothing out", async () => {
        writeRepository();
        tag("acme/widget@1.0.0", { hash: await folderHash("widget"), copiesHash: MESSAGE_COPIES_HASH });

        const index = await build();

        expect(index.recipes["acme/widget"]!.versions["1.0.0"]!.copies).toEqual({ hash: MESSAGE_COPIES_HASH, sources: [{ include: ["docs/**/*"], exclude: ["docs/adrs/**"] }] });
        expect(checkouts()).toEqual([]);
        expect(fetchedObjects()).not.toContain(runGit(repo, "rev-parse", "HEAD:docs/install.md"));
    });

    /**
     * A build that cannot describe versions yet (no refs services, as during the config build) still
     * records the copies a tag's message carries, in its index only: the kept tag stays undescribed,
     * so a later complete build describes it, and a second such build records them again.
     *
     * build({ withoutRefs: true })
     * // -> versions["1.0.0"].copies = { hash: "sha256-abab...", ... }; cache described -> undefined
     */
    it("should record the copies a tag message carries in an index built before versions can be described", async () => {
        writeRepository();
        tag("acme/widget@1.0.0", { hash: await folderHash("widget"), copiesHash: MESSAGE_COPIES_HASH });

        const index = await build({ withoutRefs: true });

        expect(index.recipes["acme/widget"]!.versions["1.0.0"]!.copies).toEqual({ hash: MESSAGE_COPIES_HASH, sources: [{ include: ["docs/**/*"], exclude: ["docs/adrs/**"] }] });
        expect(index.recipes["acme/widget"]!.versions["1.0.0"]!.dependencies).toBeUndefined();
        expect(cache().tags["acme/widget@1.0.0"]!.described).toBeUndefined();

        // The next such build finds the tag kept, still undescribed, and records its copies again.
        const again = await build({ withoutRefs: true });

        expect(again.recipes["acme/widget"]!.versions["1.0.0"]!.copies).toEqual({ hash: MESSAGE_COPIES_HASH, sources: [{ include: ["docs/**/*"], exclude: ["docs/adrs/**"] }] });
    });

    /**
     * A build that cannot describe versions yet hashes by hand the copies of a tag made by hand (no
     * message, so neither hash line), from the same one checkout as its folder, and records them in
     * its index only: the kept tag stays undescribed, with the folder hash kept, so a later complete
     * build describes it and records the same copies.
     *
     * git tag acme/widget@1.0.0; build({ withoutRefs: true })
     * // -> versions["1.0.0"].copies == describeCopies(working tree); cache described -> undefined
     * build()   // -> the same copies, now in the cache
     */
    it("should hash by hand the copies of a tag made by hand in an index built before versions can be described", async () => {
        writeRepository();
        tag("acme/widget@1.0.0");

        const index = await build({ withoutRefs: true });
        const version = index.recipes["acme/widget"]!.versions["1.0.0"]!;

        expect(version.hash).toBe(await folderHash("widget"));
        expect(version.copies).toEqual(await workingCopies());
        expect(version.dependencies).toBeUndefined();
        expect(checkouts()).toHaveLength(1);
        expect(checkouts()[0]!.slice(checkouts()[0]!.indexOf("--") + 1)).toEqual(["recipes/widget", "docs"]);
        expect(cache().tags["acme/widget@1.0.0"]!.described).toBeUndefined();
        expect(cache().tags["acme/widget@1.0.0"]!.hash).toBe(await folderHash("widget"));

        const complete = await build();

        expect(complete.recipes["acme/widget"]!.versions["1.0.0"]!.copies).toEqual(await workingCopies());
        expect(cache().tags["acme/widget@1.0.0"]!.described?.copies).toEqual(await workingCopies());
    });

    /**
     * A second build that cannot describe versions, finding the tag kept undescribed, hashes its
     * copies by hand again, checking out only the copies' folders, since the folder hash is kept.
     *
     * build({ withoutRefs: true }) twice   ->   the second: one checkout of docs; the same copies
     */
    it("should hash by hand again the copies of a kept undescribed tag in the next build that cannot describe it", async () => {
        writeRepository();
        tag("acme/widget@1.0.0", { hash: await folderHash("widget") });
        await build({ withoutRefs: true });
        calls.length = 0;

        const again = await build({ withoutRefs: true });

        expect(again.recipes["acme/widget"]!.versions["1.0.0"]!.copies).toEqual(await workingCopies());
        expect(checkouts()).toHaveLength(1);
        expect(checkouts()[0]!.slice(checkouts()[0]!.indexOf("--") + 1)).toEqual(["docs"]);
        expect(cache().tags["acme/widget@1.0.0"]!.described).toBeUndefined();
    });

    /**
     * A tag with `Sous-Hash` but no `Sous-Copies-Hash` whose manifest has copies is hashed by hand:
     * the folders the copies start in are fetched and checked out (not the recipe folder, whose
     * hash the message carries), and the copies hash equals the one the working tree gives.
     *
     * checkout <commit> -- docs   ->   copies.hash == describeCopies(working tree).hash
     */
    it("should hash the copies by hand for a tag without Sous-Copies-Hash, checking out the copies' folders", async () => {
        writeRepository();
        tag("acme/widget@1.0.0", { hash: await folderHash("widget") });

        const index = await build();
        const version = index.recipes["acme/widget"]!.versions["1.0.0"]!;

        expect(version.hash).toBe(await folderHash("widget"));
        expect(version.copies).toEqual(await workingCopies());
        expect(checkouts()).toHaveLength(1);
        expect(checkouts()[0]!.slice(checkouts()[0]!.indexOf("--") + 1)).toEqual(["docs"]);
        expect(fetchedObjects()).toEqual(expect.arrayContaining(["docs/install.md", "docs/guides/usage.md"].map((file) => runGit(repo, "rev-parse", `HEAD:${file}`))));
    });

    /**
     * A tag made by hand (no message at all) whose manifest has copies gets both hashes from one
     * checkout holding the recipe folder and the copies' folders.
     *
     * git tag acme/widget@1.0.0   ->   one checkout of recipes/widget and docs; hash and copies.hash computed
     */
    it("should hash the folder and the copies of a lightweight tag from one checkout", async () => {
        writeRepository();
        tag("acme/widget@1.0.0");

        const version = (await build()).recipes["acme/widget"]!.versions["1.0.0"]!;

        expect(version.hash).toBe(await folderHash("widget"));
        expect(version.copies).toEqual(await workingCopies());
        expect(checkouts()).toHaveLength(1);
        expect(checkouts()[0]!.slice(checkouts()[0]!.indexOf("--") + 1)).toEqual(["recipes/widget", "docs"]);
    });

    /**
     * A tag whose manifest has no copies gives a version with no `copies` field, keeps the marker
     * `copies: null` in the cache, and costs exactly what it cost before copies: no checkout, and
     * only the manifests fetched.
     *
     * versions["1.0.0"].copies  -> undefined;  cache described.copies -> null
     */
    it("should record nothing and fetch nothing more for a tag whose manifest has no copies", async () => {
        writeRepository({ copies: false });
        tag("acme/plain@1.0.0", { hash: await folderHash("plain") });

        const version = (await build()).recipes["acme/plain"]!.versions["1.0.0"]!;

        expect(Object.hasOwn(version, "copies")).toBe(false);
        expect(cache().tags["acme/plain@1.0.0"]!.described!.copies).toBeNull();
        expect(checkouts()).toEqual([]);
        expect(requests.map((request) => (request.refs === undefined ? `objects:${request.objects!.length}` : `refs:${request.refs.length}`))).toEqual(["refs:2", "objects:1", "objects:2"]);
    });

    /**
     * A tag whose matched files include a symbolic link, hashed by hand, is left out of the index:
     * `recipes.copies` refuses the link, so its target is never hashed as a file.
     *
     * docs/link.md -> install.md   ->   versions has no "1.0.0"; leftOut names the link
     */
    it("should leave out a version whose copies match a symbolic link at the tag", async () => {
        writeRepository();
        fs.symlinkSync("install.md", path.join(repo, "docs", "link.md"));
        commitAll(repo, "a link");
        tag("acme/widget@1.0.0", { hash: await folderHash("widget") });

        const index = await build();

        expect(index.recipes["acme/widget"]).toBeUndefined();
        expect(cache().tags["acme/widget@1.0.0"]!.leftOut).toMatch(/copied files could not be read at the tag[\s\S]*docs\/link\.md[\s\S]*symbolic link/);
        expect(cache().tags["acme/widget@1.0.0"]!.hash).toBeUndefined();
    });

    /**
     * A version whose manifest has copies, whose tag carries no copies hash, and whose checkout
     * fails is left out of the index, as a tag whose recipe folder cannot be hashed is.
     *
     * checkout fails   ->   versions has no "1.0.0"; leftOut says the copied files could not be read
     */
    it("should leave out a version whose copies cannot be hashed by hand", async () => {
        writeRepository();
        tag("acme/widget@1.0.0", { hash: await folderHash("widget") });

        const index = await build({ failCheckout: true });

        expect(index.recipes["acme/widget"]).toBeUndefined();
        expect(cache().tags["acme/widget@1.0.0"]!.leftOut).toBe("its copied files could not be read at the tag: the checkout failed");
    });

    /**
     * A version whose copies name a pattern climbing above the repository is left out, with the
     * reason, before anything is checked out.
     *
     * include: ["../../../outside/**"] (relativeTo recipe)  ->  left out, no checkout
     */
    it("should leave out a version whose copies climb above the repository", async () => {
        writeRepository();
        writeFiles(repo, {
            "recipes/widget/sous.recipe.yaml": "formatVersion: 1\nnamespace: acme\nname: widget\nversion: 1.0.0\ncopies:\n  - relativeTo: recipe\n    include:\n      - ../../../outside/**\n    destination: references\n",
        });
        commitAll(repo, "climb");
        tag("acme/widget@1.0.0", { hash: await folderHash("widget") });

        const index = await build();

        expect(index.recipes["acme/widget"]).toBeUndefined();
        expect(cache().tags["acme/widget@1.0.0"]!.leftOut).toMatch(/^its copies cannot be read at the tag: /);
        expect(checkouts()).toEqual([]);
    });
});

describe("TagsIndexBuilder copies from a folder whose name starts with a colon", () => {
    /**
     * A copy folder named `:notes` is checked out as a path, not read as git's pathspec magic, so a
     * tag made by hand records its copies, as a release from the working tree does.
     *
     * copies: [{ include: [":notes/**\/*"] }]; git tag acme/widget@1.0.0
     * // -> versions["1.0.0"].copies == describeCopies(working tree)
     */
    it("should hash by hand the copies of a folder whose name starts with a colon", async () => {
        writeRepository({ extraFiles: { ":notes/a.md": "a\n" } });
        const manifest = path.join(repo, "recipes/widget/sous.recipe.yaml");

        fs.writeFileSync(manifest, fs.readFileSync(manifest, "utf8").replace("docs/**/*", ":notes/**/*"));
        commitAll(repo, "copy a folder named with a colon");
        tag("acme/widget@1.0.0");

        const index = await build();
        const copies = index.recipes["acme/widget"]!.versions["1.0.0"]!.copies;

        expect(copies?.sources).toEqual([{ include: [":notes/**/*"], exclude: ["docs/adrs/**"] }]);
        expect(copies).toEqual(await workingCopies());
    });
});

describe("TagsIndexBuilder copies written for a newer Sous", () => {
    /** A second copy with a key this Sous does not know, as a later Sous might write one. */
    const NEWER_COPY = "  - include:\n      - notes/**/*\n    destination: skills/widget/notes\n    later: true\n";

    /** The widget's manifest with its copies and the newer one after them. */
    function writeNewerCopy(): void {
        writeRepository();
        const manifest = path.join(repo, "recipes/widget/sous.recipe.yaml");

        fs.writeFileSync(manifest, fs.readFileSync(manifest, "utf8").replace("contents:", `${NEWER_COPY}contents:`));
        writeFiles(repo, { "notes/one.md": "one\n" });
        commitAll(repo, "a copy for a newer Sous");
    }

    /**
     * A tag whose manifest has a copy this Sous cannot read records no copies for the version,
     * even with a Sous-Copies-Hash line: that hash covers the files of every copy, and this Sous
     * would download only those of the copies it reads, which would never match. Nothing is checked
     * out, and the kept tag has no copies in its description, so a later build reads it again.
     *
     * tag message "Sous-Copies-Hash: sha256-abab...", copies[1] has the key "later"
     * // -> versions["1.0.0"].copies === undefined; cache described has no "copies"
     */
    it("should record no copies for a tag with a copy this Sous cannot read", async () => {
        writeNewerCopy();
        tag("acme/widget@1.0.0", { hash: await folderHash("widget"), copiesHash: MESSAGE_COPIES_HASH });

        const index = await build();

        expect(index.recipes["acme/widget"]!.versions["1.0.0"]!.copies).toBeUndefined();
        expect(checkouts()).toEqual([]);
        expect(Object.hasOwn(cache().tags["acme/widget@1.0.0"]!.described!, "copies")).toBe(false);
    });

    /**
     * The same without a Sous-Copies-Hash line: the copies are not hashed by hand either, and an
     * index built before versions can be described records none.
     *
     * git tag acme/widget@1.0.0; build({ withoutRefs: true })  // -> copies undefined, only the folder checked out
     */
    it("should hash by hand no copies of a tag with a copy this Sous cannot read", async () => {
        writeNewerCopy();
        tag("acme/widget@1.0.0");

        const undescribed = await build({ withoutRefs: true });
        const complete = await build();

        expect(undescribed.recipes["acme/widget"]!.versions["1.0.0"]!.copies).toBeUndefined();
        expect(complete.recipes["acme/widget"]!.versions["1.0.0"]!.copies).toBeUndefined();
        expect(checkouts().map((args) => args.slice(args.indexOf("--") + 1))).toEqual([["recipes/widget"]]);
    });
});

describe("TagsIndexBuilder cache of copies", () => {
    /** Tags both recipes, then adds a commit so the tags' commit is not `HEAD`. */
    async function tagBoth(): Promise<void> {
        writeRepository();
        tag("acme/widget@1.0.0", { hash: await folderHash("widget"), copiesHash: MESSAGE_COPIES_HASH });
        tag("acme/plain@1.0.0", { hash: await folderHash("plain") });
        writeFiles(repo, { "README.md": "later\n" });
        commitAll(repo, "later");
    }

    /** The cache as a Sous that predates copies left it: no `copies` in any description. */
    function forgetCopies(): void {
        const kept = cache();

        writeCache({
            ...kept,
            tags: Object.fromEntries(
                Object.entries(kept.tags).map(([name, entry]) => {
                    const { copies: _copies, ...described } = entry.described!;

                    return [name, { ...entry, described }];
                }),
            ),
        });
    }

    /**
     * A cache written by a Sous that predates copies gains `copies` on the next build: the tags'
     * commits are read again (no network), the copies added beside the description it kept, and
     * nothing else in the index changes. The build after that reads no tag again.
     *
     * old cache -> build: copies added, one more ls-tree;  next build: only HEAD's ls-tree
     */
    it("should add copies to tags an older Sous kept, once", async () => {
        await tagBoth();

        const first = await build();

        forgetCopies();
        calls.length = 0;
        requests.length = 0;

        const migrated = await build();

        expect(requests).toEqual([]);
        expect(listings()).toHaveLength(2);
        expect(migrated.recipes["acme/widget"]!.versions["1.0.0"]!.copies).toEqual({ hash: MESSAGE_COPIES_HASH, sources: [{ include: ["docs/**/*"], exclude: ["docs/adrs/**"] }] });
        expect({ ...migrated, generatedAt: "" }).toEqual({ ...first, generatedAt: "" });
        expect(cache().tags["acme/widget@1.0.0"]!.described!.copies).toEqual({ hash: MESSAGE_COPIES_HASH, sources: [{ include: ["docs/**/*"], exclude: ["docs/adrs/**"] }] });
        expect(cache().tags["acme/plain@1.0.0"]!.described!.copies).toBeNull();

        calls.length = 0;
        await build();

        expect(listings()).toHaveLength(1);
        expect(checkouts()).toEqual([]);
    });

    /**
     * A tag kept with the marker of no copies (`copies: null`) is never described again: a second
     * build reads only `HEAD`'s listing and keeps the cache as it was.
     *
     * described.copies === null   ->   no ls-tree of the tag's commit
     */
    it("should not describe again a tag kept with the marker of no copies", async () => {
        await tagBoth();
        await build();

        const before = cache();

        calls.length = 0;
        await build();

        expect(listings()).toHaveLength(1);
        expect(cache().tags).toEqual(before.tags);
    });

    /**
     * An older Sous building its index from a cache this one wrote spreads each description into
     * its index entry, `copies: null` included; its index format drops a key it does not know
     * whatever the value, so the index still reads. The same rule, shown on this Sous's format with
     * a key it does not know.
     *
     * versions["1.0.0"] = { ..., later: null }  ->  parses, `later` dropped
     */
    it("should leave an index with an unknown key holding null readable, as an older Sous reads the marker", async () => {
        await tagBoth();

        const index = await build();
        const version = index.recipes["acme/plain"]!.versions["1.0.0"]!;
        const withUnknown = { ...index, recipes: { ...index.recipes, "acme/plain": { ...index.recipes["acme/plain"]!, versions: { "1.0.0": { ...version, later: null } } } } };
        const read = indexFileFormat.parse(withUnknown, "an index");

        expect(read.recipes["acme/plain"]!.versions["1.0.0"]).toEqual(version);
    });
});
