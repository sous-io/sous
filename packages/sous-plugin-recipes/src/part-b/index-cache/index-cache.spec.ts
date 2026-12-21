import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { nullReporter } from "@sous-io/sous-plugin-api";
import { createIgnoredRecord, indexFileFormat, recording, stableJsonStringify } from "@sous-io/sous-plugin-formats";
import { leftOutVersionsOf } from "../resolver/usability.js";
import type { IndexFile } from "@sous-io/sous-plugin-formats/types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RepoEntry, RepositoryHostContext, RepositoryHostEntity, RepositoryReadOutcome } from "../../types.js";
import { IndexCacheCore, IndexCacheService, INDEX_SIDECAR_SUFFIX } from "./index-cache.js";
import { DryRuns } from "./dry-run.js";
import type { TagsIndexBuilder } from "./from-tags.js";
import { IndexReadError } from "./read-chain.js";
import { readFormats } from "../../../test/part-b/helpers.js";

const URL = "https://fake.test/acme/recipes";
const IDENTITY = "fake.test/acme/recipes";
const target = { name: "acme", url: URL, identity: IDENTITY };

/** An index publishing one recipe. */
function index(version = "1.0.0", name = "acme"): IndexFile {
    return {
        formatVersion: 1,
        name,
        generatedAt: "2026-10-01T00:00:00.000Z",
        generator: "0.2.34",
        namespaces: { workflow: {} },
        recipes: { "workflow/alpha": { path: "recipes/workflow/alpha", versions: { [version]: { hash: `sha256-${"a".repeat(64)}`, tag: `workflow/alpha@${version}`, prerelease: false } } } },
    };
}

let dir: string;
let now: Date;
let served: IndexFile | undefined;
let reply: ((etag: string | undefined) => RepositoryReadOutcome) | undefined;
let reads: Array<{ etag?: string; signal?: AbortSignal }>;
let core: IndexCacheCore;

/** The host serving {@link served} as a root `sous.index.json`, or failing. */
function host(): RepositoryHostEntity {
    return {
        id: "fake",
        features: [],
        matches: (url: string) => url.startsWith("https://fake.test/"),
        canonicalize: () => ({ host: "fake.test", owner: "acme", name: "recipes", httpsUrl: URL, sshUrl: "" }),
        readLocation: () => [],
        formatLocator: () => "",
        fetchRecipeTree: async () => {},
        readStrategies: [
            {
                id: "http",
                label: "HTTP",
                async read(request, ctx) {
                    // A repository released before manifests said where their index is: only a root `sous.index.json`.
                    if (request.path !== "sous.index.json") {
                        return { ok: false, reason: `404: ${request.path}`, status: 404 };
                    }

                    reads.push({ ...(request.etag ? { etag: request.etag } : {}), ...(ctx.signal ? { signal: ctx.signal } : {}) });

                    if (reply) {
                        return reply(request.etag);
                    }

                    return served === undefined ? { ok: false, reason: "404 not found" } : { ok: true, text: JSON.stringify(served), ref: "HEAD", etag: '"v1"' };
                },
            },
        ],
    };
}

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "index-cache-"));
    now = new Date("2026-10-29T12:00:00.000Z");
    served = index();
    reply = undefined;
    reads = [];
    core = new IndexCacheCore({
        directory: path.join(dir, "_indexes"),
        strategiesFile: path.join(dir, "read-strategies.json"),
        parser: indexFileFormat,
        formats: readFormats(),
        hosts: () => [host()],
        hostContext: () => ({ reporter: nullReporter }) as unknown as RepositoryHostContext,
        now: () => now,
    });
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Moves the clock on. */
function later(seconds: number): void {
    now = new Date(now.getTime() + seconds * 1000);
}

describe("IndexCacheCore", () => {
    /**
     * The cache keeps the text the repository served, byte for byte, with what this Sous does not
     * read (an unknown key, a version entry it cannot read); the sidecar's hash is the sha256 of that
     * text; and a later process reading the cached copy is told again that the version was left out,
     * labelled with the cache file, so the resolver matches it to the repository.
     *
     * served: { ..., futureKey, versions: { "1.0.0": ok, "1.5.0": { hash: 42 } } } (4-space indent)
     * // -> cache file === served; hash === sha256(served); a new process: left out 1.5.0
     */
    it("should cache the served text as it was, and let a later process find what it left out", async () => {
        const published = index() as unknown as { recipes: Record<string, { versions: Record<string, unknown> }> } & Record<string, unknown>;

        published.recipes["workflow/alpha"]!.versions["1.5.0"] = { hash: 42, tag: "workflow/alpha@1.5.0" };
        published.futureKey = { anything: true };

        const text = `${JSON.stringify(published, null, 4)}\n`;

        reply = () => ({ ok: true, text, ref: "HEAD", etag: '"v1"' });

        const lookup = await core.get(target);

        expect(Object.keys(lookup.index.recipes["workflow/alpha"]!.versions)).toEqual(["1.0.0"]);
        expect(fs.readFileSync(core.indexPath(IDENTITY), "utf8")).toBe(text);
        expect(core.readMeta(IDENTITY)?.hash).toBe(`sha256-${createHash("sha256").update(text).digest("hex")}`);

        const record = createIgnoredRecord();
        const later = new IndexCacheCore({
            directory: path.join(dir, "_indexes"),
            strategiesFile: path.join(dir, "read-strategies.json"),
            parser: recording(indexFileFormat, () => record),
            formats: readFormats(),
            hosts: () => [host()],
            hostContext: () => ({ reporter: nullReporter }) as unknown as RepositoryHostContext,
            now: () => now,
        });

        expect(later.readRaw(IDENTITY)?.recipes["workflow/alpha"]?.versions["1.5.0"]).toBeUndefined();
        expect(leftOutVersionsOf(record.all(), { name: "acme", url: URL, identity: IDENTITY, cacheFile: later.indexPath(IDENTITY) })).toEqual([
            { repo: "acme", key: "workflow/alpha", version: "1.5.0" },
        ]);
    });

    it("should fetch and cache an index that is not on disk yet, filed under its identity", async () => {
        const lookup = await core.get(target);

        expect(lookup.source).toBe("network");
        expect(lookup.index.recipes["workflow/alpha"]).toBeDefined();
        expect(core.indexPath(IDENTITY)).toBe(path.join(dir, "_indexes", "fake.test", "acme", "recipes.json"));
        expect(fs.existsSync(core.indexPath(IDENTITY))).toBe(true);
        expect(core.readMeta(IDENTITY)).toMatchObject({ url: URL, identity: IDENTITY, fetchedAt: now.toISOString(), lastCheckedAt: now.toISOString(), strategy: "http", etag: '"v1"' });
        expect(core.readMeta(IDENTITY)?.hash).toMatch(/^sha256-[0-9a-f]{64}$/);
    });

    it("should return the cached copy while it is fresh", async () => {
        await core.get(target);
        later(60);

        const lookup = await core.get(target, { freshnessSeconds: 300 });

        expect(lookup.source).toBe("cache");
        expect(reads).toHaveLength(1);
    });

    it("should look upstream once the freshness window has lapsed", async () => {
        await core.get(target);
        later(301);
        served = index("2.0.0");

        const lookup = await core.get(target, { freshnessSeconds: 300 });

        expect(lookup.source).toBe("network");
        expect(Object.keys(lookup.index.recipes["workflow/alpha"].versions)).toEqual(["2.0.0"]);
    });

    /**
     * Reads of one repository that overlap share one upstream read, whether it works or fails: a
     * build that downloads 16 recipes from one repository reads its index once (#204 bug 14).
     *
     * await Promise.all([core.get(target), core.get(target), core.get(target)]); // one read upstream
     */
    it("should share one upstream read among overlapping reads of the same repository", async () => {
        const all = await Promise.all([core.get(target), core.get(target), core.get(target)]);

        expect(all.map((lookup) => lookup.source)).toEqual(["network", "network", "network"]);
        expect(reads).toHaveLength(1);

        reads = [];
        served = undefined;
        core.forget(IDENTITY);

        const failures = await Promise.all([core.get(target), core.get(target), core.get(target)].map((pending) => pending.catch((error: unknown) => error)));

        expect(failures.every((error) => error instanceof IndexReadError)).toBe(true);
        expect(new Set(failures).size).toBe(1);
        expect(reads).toHaveLength(1);
    });

    it("should look upstream with --latest even when the cache is fresh", async () => {
        await core.get(target);

        expect((await core.get(target, { latest: true })).source).toBe("network");
        expect(reads).toHaveLength(2);
    });

    /**
     * A --latest read, and fetchUpstream, must see the current index, so they pass over a server
     * that may answer with a copy it cached (GitHub's raw host) for a strategy meant for such reads.
     *
     * core.get(target)                   // read through "raw"
     * core.get(target, { latest: true }) // read through "api"
     */
    it("should read --latest and fetchUpstream through a strategy that sees the current index", async () => {
        const used: string[] = [];
        const read = (id: string) => async (request: { path: string }) => {
            if (request.path !== "sous.index.json") {
                return { ok: false as const, reason: `404: ${request.path}`, status: 404 };
            }

            used.push(id);

            return { ok: true as const, text: JSON.stringify(served), ref: "HEAD" };
        };
        const githubLike = new IndexCacheCore({
            directory: path.join(dir, "github-like"),
            strategiesFile: path.join(dir, "github-like-strategies.json"),
            parser: indexFileFormat,
            formats: readFormats(),
            hosts: () => [{ ...host(), readStrategies: [{ id: "raw", label: "raw", servesCachedCopies: true, read: read("raw") }, { id: "api", label: "api", onlyForCurrentReads: true, read: read("api") }] }],
            hostContext: () => ({ reporter: nullReporter }) as unknown as RepositoryHostContext,
            now: () => now,
        });

        await githubLike.get(target);
        await githubLike.get(target, { latest: true });
        await githubLike.fetchUpstream(target);

        expect(used).toEqual(["raw", "api", "api"]);
    });

    it("should send the cached ETag, and keep the cached copy when upstream says it is not modified", async () => {
        await core.get(target);
        later(400);
        reply = (etag) => ({ ok: true, notModified: true, ...(etag ? { etag } : {}) });

        const lookup = await core.get(target);

        expect(reads[1].etag).toBe('"v1"');
        expect(lookup.source).toBe("cache");
        expect(core.readMeta(IDENTITY)?.lastCheckedAt).toBe(now.toISOString());
        expect(core.readMeta(IDENTITY)?.fetchedAt).toBe("2026-10-29T12:00:00.000Z");
    });

    /**
     * A failed upstream check falls back to the cached copy as `stale`, with the problem. It is not
     * recorded as a check, so the next command looks upstream again.
     *
     * cached, window over, upstream fails -> { source: "stale", problem }; lastCheckedAt unchanged
     */
    it("should fall back to the stale copy when upstream fails, recording the problem but not a check", async () => {
        await core.get(target);
        const checkedAt = now.toISOString();

        later(400);
        served = undefined;

        const lookup = await core.get(target);

        expect(lookup.source).toBe("stale");
        expect(lookup.problem?.split("\n")[0]).toBe("could not read fake.test/acme/recipes.");
        expect(lookup.failure?.attempts).toEqual([{ strategy: "HTTP", reason: "404 not found" }]);
        expect(core.readMeta(IDENTITY)?.lastCheckedAt).toBe(checkedAt);
        expect(core.isFresh(IDENTITY, 300)).toBe(false);
    });

    /**
     * Within one process, a failed check stands for a minute: later reads answer from the cached
     * copy without trying upstream again; after it, upstream is tried again.
     *
     * fail; get again at +10 s -> stale, no read; get at +70 s -> reads upstream
     */
    it("should not retry a failed check within a minute in the same process", async () => {
        await core.get(target);
        later(400);
        served = undefined;
        await core.get(target);

        const readsAfterFailure = reads.length;

        later(10);

        expect((await core.get(target)).source).toBe("stale");
        expect(reads.length).toBe(readsAfterFailure);

        later(60);
        served = index("1.1.0");

        expect((await core.get(target)).source).toBe("network");
        expect(reads.length).toBe(readsAfterFailure + 1);
    });

    /**
     * Each repository's stale fallback is reported once per process.
     *
     * firstStaleNotice(id) -> true; firstStaleNotice(id) -> false
     */
    it("should report a stale fallback once per repository", () => {
        expect(core.firstStaleNotice(IDENTITY)).toBe(true);
        expect(core.firstStaleNotice(IDENTITY)).toBe(false);
        expect(core.firstStaleNotice("fake.test/acme/other")).toBe(true);
    });

    it("should raise when upstream fails and nothing is cached", async () => {
        served = undefined;

        await expect(core.get(target)).rejects.toBeInstanceOf(IndexReadError);
    });

    it("should raise a readable error when the published index is not valid JSON", async () => {
        reply = () => ({ ok: true, text: "{ nope", ref: "HEAD" });

        await expect(core.get(target)).rejects.toThrow(/is not valid JSON/);
    });

    it("should raise when no host reads the URL", async () => {
        await expect(core.get({ ...target, url: "https://elsewhere.test/x/y" })).rejects.toThrow(/No repository host reads/);
    });

    it("should use the cache offline (--installed), and fail offline with nothing cached", async () => {
        await expect(core.get(target, { offline: true })).rejects.toThrow(/never been fetched/);

        await core.get(target);
        later(10_000);

        expect((await core.get(target, { offline: true })).source).toBe("cache");
        expect(reads).toHaveLength(1);
    });

    it("should hand a cancel signal to the read", async () => {
        const controller = new AbortController();

        await core.get(target, { signal: controller.signal });

        expect(reads[0].signal).toBe(controller.signal);
    });

    it("should forget a cached index and its sidecar", async () => {
        await core.get(target);
        core.forget(IDENTITY);

        expect(fs.existsSync(core.indexPath(IDENTITY))).toBe(false);
        expect(fs.existsSync(core.sidecarPath(IDENTITY))).toBe(false);
        expect(core.sidecarPath(IDENTITY).endsWith(`recipes${INDEX_SIDECAR_SUFFIX}`)).toBe(true);
    });

    it("should fold an overlay into fetched and cached indexes without writing it to disk", async () => {
        core.setOverlay((identity, value) => (identity === IDENTITY ? { ...value, namespaces: { ...value.namespaces, extra: {} } } : value));

        expect((await core.get(target)).index.namespaces.extra).toEqual({});
        expect(core.readCached(IDENTITY)?.namespaces.extra).toEqual({});
        expect(core.readRaw(IDENTITY)?.namespaces.extra).toBeUndefined();
        expect(fs.readFileSync(core.indexPath(IDENTITY), "utf8")).not.toContain("extra");
    });

    it("should use the published index when an overlay throws", async () => {
        core.setOverlay(() => {
            throw new Error("boom");
        });

        expect((await core.get(target)).index.recipes["workflow/alpha"]).toBeDefined();
    });

    it("should keep the first overlay with setOverlayIfNone", () => {
        const first = (_: string, value: IndexFile) => value;

        core.setOverlay(first);
        core.setOverlayIfNone(() => {
            throw new Error("not this one");
        });
        core.writeIndex(IDENTITY, index(), stableJsonStringify(index()));

        expect(core.readCached(IDENTITY)).toBeDefined();
    });

    it("should read upstream without writing anything with fetchUpstream", async () => {
        const fetched = await core.fetchUpstream(target);

        expect(fetched.recipes["workflow/alpha"]).toBeDefined();
        expect(fs.existsSync(core.indexPath(IDENTITY))).toBe(false);
        expect(core.readMeta(IDENTITY)).toBeUndefined();
    });

    it("should treat a damaged cached copy as absent", () => {
        fs.mkdirSync(path.dirname(core.indexPath(IDENTITY)), { recursive: true });
        fs.writeFileSync(core.indexPath(IDENTITY), "{}", "utf8");

        expect(core.readCached(IDENTITY)).toBeUndefined();
    });
});

describe("IndexCacheService", () => {
    let trusted: Record<string, RepoEntry>;
    let links: Record<string, string>;
    let service: IndexCacheService;

    beforeEach(() => {
        trusted = { acme: { url: URL } };
        links = {};
        service = new IndexCacheService(core, {
            trusted: () => trusted,
            identity: () => IDENTITY,
            freshnessSeconds: () => 300,
            linkedPath: (repo) => links[repo],
        });
    });

    it("should look a repository up by the project's short name", async () => {
        expect((await service.get("acme")).source).toBe("network");
        expect(service.cached("acme")?.source).toBe("cache");
        expect(service.isFresh("acme")).toBe(true);
        expect(service.meta("acme")?.identity).toBe(IDENTITY);
    });

    it("should say a repository the project does not trust is not found", async () => {
        await expect(service.get("nope")).rejects.toThrow(/does not trust a repository named 'nope'/);
    });

    it("should read a linked checkout's own index as source link", async () => {
        const checkout = path.join(dir, "checkout");

        fs.mkdirSync(checkout);
        fs.writeFileSync(path.join(checkout, "sous.index.json"), JSON.stringify(index("9.0.0")), "utf8");
        links.acme = checkout;

        const lookup = await service.get("acme");

        expect(lookup.source).toBe("link");
        expect(Object.keys(lookup.index.recipes["workflow/alpha"].versions)).toEqual(["9.0.0"]);
        expect(reads).toHaveLength(0);
    });

    it("should list the failures of getAll instead of throwing", async () => {
        trusted = { acme: { url: URL }, other: { url: URL } };
        served = undefined;

        const all = await service.getAll();

        expect(all.indexes).toEqual([]);
        expect(all.failed.map((failure) => failure.repo)).toEqual(["acme", "other"]);
    });

    it("should forget a repository by short name", async () => {
        await service.get("acme");
        await service.forget("acme");

        expect(service.cached("acme")).toBeUndefined();
    });

    /** fetchUpstream reads the index upstream for any repository, trusted or not, and writes nothing to the cache. */
    it("should read an index upstream without caching it", async () => {
        const index = await service.fetchUpstream({ name: "other", url: URL, identity: IDENTITY });

        expect(index).toBeDefined();
        expect(service.cached("acme")).toBeUndefined();
    });
});

describe("IndexCacheCore reading sous.repo.yaml first", () => {
    /** The `published:` block of an index. */
    function publishedOf(of: IndexFile): Record<string, unknown> {
        const { formatVersion: _version, name: _name, ...rest } = of;

        return rest;
    }

    /**
     * A core over a host serving `files` by path: "http" answers a missing file with a 404, and "git"
     * (tried after it) says git found no such file. Every read is recorded as `<strategy> <path>`.
     */
    function coreServing(files: Record<string, string>, etags: Record<string, string> = {}, tags?: TagsIndexBuilder) {
        const seen: string[] = [];
        const strategy = (id: string, missing: (path: string) => RepositoryReadOutcome) => ({
            id,
            label: id,
            async read(request: { path: string; etag?: string }): Promise<RepositoryReadOutcome> {
                seen.push(`${id} ${request.path}${request.etag ? ` ${request.etag}` : ""}`);

                if (!Object.hasOwn(files, request.path)) {
                    return missing(request.path);
                }

                if (request.etag !== undefined && request.etag === etags[request.path]) {
                    return { ok: true, notModified: true, etag: request.etag };
                }

                return { ok: true, text: files[request.path]!, ref: "HEAD", ...(etags[request.path] ? { etag: etags[request.path] } : {}) };
            },
        });
        const reading = new IndexCacheCore({
            directory: path.join(dir, "manifest-first"),
            strategiesFile: path.join(dir, "manifest-first-strategies.json"),
            parser: indexFileFormat,
            formats: readFormats(),
            ...(tags === undefined ? {} : { tags }),
            hosts: () => [
                {
                    ...host(),
                    readStrategies: [
                        strategy("http", (file) => ({ ok: false, reason: `404: ${file}`, status: 404 })),
                        strategy("git", (file) => ({ ok: false, reason: `path '${file}' does not exist in 'FETCH_HEAD'` })),
                    ],
                },
            ],
            hostContext: () => ({ reporter: nullReporter }) as unknown as RepositoryHostContext,
            now: () => now,
        });

        return { reading, seen };
    }

    /**
     * An index embedded in the root manifest is read in one request, cached with where it came from,
     * and checked again by sending the manifest's ETag.
     *
     * core.get(target); // sous.repo.yaml holds `published:` -> meta.readFrom "sous.repo.yaml"
     */
    it("should read an embedded index in one request, and check it again by its ETag", async () => {
        const manifest = JSON.stringify({ name: "acme", recipes: ["recipes/workflow/alpha"], published: publishedOf(index("2.0.0")) });
        const { reading, seen } = coreServing({ "sous.repo.yaml": manifest }, { "sous.repo.yaml": '"m1"' });
        const first = await reading.get(target);

        expect(Object.keys(first.index.recipes["workflow/alpha"]!.versions)).toEqual(["2.0.0"]);
        expect(seen).toEqual(["http sous.repo.yaml"]);
        expect(reading.readMeta(IDENTITY)).toMatchObject({ readFrom: "sous.repo.yaml", etag: '"m1"', strategy: "http" });

        later(400);

        const second = await reading.get(target);

        expect(second.source).toBe("cache");
        expect(seen.at(-1)).toBe('http sous.repo.yaml "m1"');
    });

    /**
     * A manifest in `.sous/` is found after the root's places come up empty; once a strategy has
     * found a file missing, only that strategy reads the rest, so git is tried once.
     */
    it("should find a manifest in .sous/ and read the rest through the strategy that found the root empty", async () => {
        const { reading, seen } = coreServing({ ".sous/sous.repo.yaml": "name: acme\nrecipes: [recipes/workflow/alpha]\n", ".sous/sous.index.json": JSON.stringify(index("3.0.0")) });
        const lookup = await reading.get(target);

        expect(Object.keys(lookup.index.recipes["workflow/alpha"]!.versions)).toEqual(["3.0.0"]);
        expect(seen.filter((one) => one.startsWith("git "))).toEqual(["git sous.repo.yaml"]);
        expect(seen.at(-1)).toBe("http .sous/sous.index.json");
        expect(reading.readMeta(IDENTITY)?.readFrom).toBe(".sous/sous.index.json");
    });

    /**
     * A repository that publishes through its tags cannot be read by a core given no way to build
     * from tags; the error says why.
     */
    it("should cache the text an index built from tags gives, and hash it", async () => {
        const built = index("4.0.0");
        const text = `${stableJsonStringify({ ...built, futureKey: true })}`;
        const tags = { build: async () => ({ index: built, text, complete: true, url: URL }) } as unknown as TagsIndexBuilder;
        const { reading } = coreServing({ "sous.repo.yaml": "recipes: [a]\nindex: tags\n" }, {}, tags);

        await reading.get(target);

        expect(fs.readFileSync(reading.indexPath(IDENTITY), "utf8")).toBe(text);
        expect(reading.readMeta(IDENTITY)?.hash).toBe(`sha256-${createHash("sha256").update(text).digest("hex")}`);
    });

    it("should refuse a tags-only repository without a tags builder", async () => {
        const { reading } = coreServing({ "sous.repo.yaml": "recipes: [a]\nindex: tags\n" });

        await expect(reading.get(target)).rejects.toThrow(/publishes through its tags alone/);
    });

    /** A repository with no manifest and no index is not a recipe repository. */
    it("should say so when a repository has neither a manifest nor an index", async () => {
        const { reading } = coreServing({});

        await expect(reading.get(target)).rejects.toThrow(/has no 'sous.repo.yaml'.*and no 'sous.index.json'/);
    });

    /**
     * readCheckout reads a working copy on disk the same way: its manifest first, then the embedded
     * data or the index file; a tags-only checkout gives `undefined`, to be read upstream.
     */
    it("should read a linked checkout's manifest first", () => {
        const checkout = path.join(dir, "checkout");

        fs.mkdirSync(path.join(checkout, ".sous"), { recursive: true });
        fs.writeFileSync(path.join(checkout, ".sous", "sous.repo.yaml"), JSON.stringify({ name: "acme", recipes: ["a"], published: publishedOf(index("4.0.0")) }));
        fs.writeFileSync(path.join(checkout, "sous.index.json"), JSON.stringify(index("0.0.1")));

        expect(Object.keys(core.readCheckout(checkout)!.recipes["workflow/alpha"]!.versions)).toEqual(["4.0.0"]);

        fs.writeFileSync(path.join(checkout, ".sous", "sous.repo.yaml"), "recipes: [a]\nindex: tags\n");

        expect(core.readCheckout(checkout)).toBeUndefined();

        fs.rmSync(path.join(checkout, ".sous"), { recursive: true });

        expect(Object.keys(core.readCheckout(checkout)!.recipes["workflow/alpha"]!.versions)).toEqual(["0.0.1"]);
    });
});

describe("IndexCacheCore during a dry run", () => {
    let running: Array<{ intent: string; input: unknown }>;
    let dryRuns: DryRuns;
    let dryCore: IndexCacheCore;

    beforeEach(() => {
        running = [];
        dryRuns = new DryRuns(() => running, () => path.join(dir, "tmp"));
        dryCore = new IndexCacheCore({
            directory: path.join(dir, "_indexes"),
            strategiesFile: path.join(dir, "read-strategies.json"),
            parser: indexFileFormat,
            formats: readFormats(),
            hosts: () => [host()],
            hostContext: () => ({ reporter: nullReporter }) as unknown as RepositoryHostContext,
            now: () => now,
            dryRuns,
        });
    });

    /**
     * A dry run reads upstream when the real run would (here: nothing cached), keeps what it read in
     * memory, and writes nothing to disk; a later read in the same dry run sees it without going
     * upstream again, and once the dry run ends the cache is as it was.
     *
     * (a dry-run intent starts) core.get(target) // -> "network", no file written
     * core.get(target)                  // -> "cache", no second read
     * (it ends) core.readCached  // -> undefined
     */
    it("should read upstream, keep the index in memory, and write nothing", async () => {
        running.push({ intent: "build", input: { dryRun: true } });

        const first = await dryCore.get(target);

        expect(first.source).toBe("network");
        expect(dryCore.inDryRun()).toBe(true);
        expect(fs.existsSync(dryCore.indexPath(IDENTITY))).toBe(false);
        expect(fs.existsSync(dryCore.sidecarPath(IDENTITY))).toBe(false);
        expect(fs.existsSync(path.join(dir, "read-strategies.json"))).toBe(false);

        const second = await dryCore.get(target, { freshnessSeconds: 300 });

        expect(second.source).toBe("cache");
        expect(reads).toHaveLength(1);

        dryRuns.endOwned();
        running.pop();

        expect(dryCore.inDryRun()).toBe(false);
        expect(dryCore.readCached(IDENTITY)).toBeUndefined();
    });

    /**
     * `latest` in a dry run reads upstream whatever the cached copy's age, and the copy on disk keeps
     * its old content and sidecar.
     *
     * cached 1.0.0 just now; (a dry-run intent starts); upstream 2.0.0; core.get(target, { latest: true })
     * // -> 2.0.0 handed out, 1.0.0 still on disk
     */
    it("should leave the copy on disk as it was when a dry run reads a newer one", async () => {
        await dryCore.get(target);

        const sidecar = fs.readFileSync(dryCore.sidecarPath(IDENTITY), "utf8");

        served = index("2.0.0");
        later(10);
        running.push({ intent: "build", input: { dryRun: true } });

        const lookup = await dryCore.get(target, { latest: true });

        expect(Object.keys(lookup.index.recipes["workflow/alpha"]!.versions)).toEqual(["2.0.0"]);
        expect(Object.keys(JSON.parse(fs.readFileSync(dryCore.indexPath(IDENTITY), "utf8")).recipes["workflow/alpha"].versions)).toEqual(["1.0.0"]);
        expect(fs.readFileSync(dryCore.sidecarPath(IDENTITY), "utf8")).toBe(sidecar);

        dryRuns.endOwned();
        running.pop();

        expect(Object.keys(dryCore.readCached(IDENTITY)!.recipes["workflow/alpha"]!.versions)).toEqual(["1.0.0"]);
    });

    /**
     * Forgetting an index during a dry run forgets it for the rest of the run only.
     *
     * cached; (a dry-run intent starts); core.forget(identity) // -> readCached undefined, file still there
     */
    it("should forget an index for the rest of the dry run only", async () => {
        await dryCore.get(target);
        running.push({ intent: "build", input: { dryRun: true } });
        dryCore.forget(IDENTITY);

        expect(dryCore.readCached(IDENTITY)).toBeUndefined();
        expect(fs.existsSync(dryCore.indexPath(IDENTITY))).toBe(true);

        dryRuns.endOwned();
        running.pop();

        expect(dryCore.readCached(IDENTITY)).toBeDefined();
    });

    /**
     * The download directory of a dry run is the one its state makes, and none outside a dry run.
     *
     * core.dryRunDirectory()                   // -> undefined
     * (a dry-run intent starts); core.dryRunDirectory()  // -> <tmp>/sous-dry-run-XXXXXX
     */
    it("should name the dry run's download directory only while one is under way", () => {
        expect(dryCore.dryRunDirectory()).toBeUndefined();

        running.push({ intent: "build", input: { dryRun: true } });

        const directory = dryCore.dryRunDirectory()!;

        expect(fs.existsSync(directory)).toBe(true);
        dryRuns.endOwned();
        running.pop();
        expect(fs.existsSync(directory)).toBe(false);
    });
});
