import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { definePlugin, NeedsNewerSousError, type JsonObject, type PluginDefinition } from "@sous-io/sous-plugin-api";
import type { Lockfile } from "@sous-io/sous-plugin-formats/types";
import { cleanTemp, fakeHost, fakeUrl, hashOf, indexFile, startEngine, tempDir, writeRecipe, type FakeHostCalls, type FakeRepo } from "../../../test/part-b/helpers.js";
import type { RecipesLockedPayload, ResolvedRecipe } from "../../types.js";

const URL = fakeUrl("acme", "recipes");
const IDENTITY = "fake.test/acme/recipes";

let home: string;
let root: string;
let repo: FakeRepo;
let calls: FakeHostCalls;
let hash: `sha256-${string}`;
let locked: RecipesLockedPayload[];

const listener = definePlugin({
    name: "test-locked-listener",
    register(sous) {
        sous.on("recipes.locked", (event) => {
            locked.push(event.payload);
        });
    },
});

function config(subscriptions: JsonObject = { "workflow/alpha": {} }, repos: JsonObject = { acme: { url: URL } }): () => JsonObject {
    return () => ({ repos: { ...repos, "the-pantry": { enabled: false } }, subscriptions: { core: { enabled: false }, ...subscriptions } });
}

function writeLock(lockfile: unknown): void {
    fs.mkdirSync(path.join(root, ".sous"), { recursive: true });
    fs.writeFileSync(path.join(root, ".sous", "sous.lock.json"), JSON.stringify(lockfile), "utf8");
}

function pinned(extra: Partial<Lockfile> = {}): Lockfile {
    return {
        formatVersion: 1,
        repos: { acme: { url: URL, identity: IDENTITY } },
        recipes: { "workflow/alpha": { repo: "acme", version: "1.0.0", hash, requestedBy: ["project"], kind: "subscribes" } },
        ...extra,
    };
}

async function lockService(data = config()) {
    const { engine } = await startEngine({ root, home, data, hosts: [fakeHost([repo], calls)], plugins: [listener] });

    return { engine, lock: engine.config.services.get("recipes.lock") };
}

beforeEach(() => {
    home = tempDir();
    root = tempDir();
    const source = writeRecipe(path.join(tempDir(), "alpha"), { namespace: "workflow", name: "alpha", version: "1.0.0" }, { "a.md": "alpha" });

    hash = hashOf(source);
    repo = { url: URL, index: indexFile("acme", { "workflow/alpha": { versions: { "1.0.0": { hash } } } }), trees: { "recipes/workflow/alpha@workflow/alpha@1.0.0": source } };
    calls = { reads: [], fetches: [] };
    locked = [];
});

afterEach(() => cleanTemp());

describe("LockService.read", () => {
    it("should give an empty lockfile when the project has none", async () => {
        const { lock } = await lockService();

        expect(lock.read()).toEqual({ formatVersion: 1, repos: {}, recipes: {} });
        expect(lock.path()).toBe(path.join(root, ".sous", "sous.lock.json"));
    });

    it("should work out a repository identity an older lockfile lacks", async () => {
        writeLock({ ...pinned(), repos: { acme: { url: URL } } });

        const { lock } = await lockService(config({ "workflow/alpha": { enabled: false } }));

        expect(lock.read().repos.acme.identity).toBe(IDENTITY);
        expect(lock.get("workflow/alpha")?.version).toBe("1.0.0");
    });

    it("should explain a lockfile that is not JSON", async () => {
        const { lock } = await lockService();

        fs.writeFileSync(lock.path(), "{ not json", "utf8");

        expect(() => lock.read()).toThrow(/could not read the lockfile .* as JSON/);
    });
});

describe("LockService.write", () => {
    it("should write nothing on a dry run, and still say what would change", async () => {
        const { lock } = await lockService();
        const diff = await lock.write(pinned(), { dryRun: true });

        expect(diff.added).toEqual([{ key: "workflow/alpha", to: "1.0.0" }]);
        expect(fs.existsSync(lock.path())).toBe(false);
        expect(locked).toEqual([]);
    });

    it("should write the lockfile in its stable form and fire recipes.locked", async () => {
        const { lock } = await lockService();
        const diff = await lock.write(pinned());

        expect(JSON.parse(fs.readFileSync(lock.path(), "utf8")).recipes["workflow/alpha"].version).toBe("1.0.0");
        expect(fs.readFileSync(lock.path(), "utf8").endsWith("\n")).toBe(true);
        expect(locked).toEqual([{ path: lock.path(), diff, created: true }]);
        expect((await lock.write(pinned())).unchanged).toBe(true);
        expect(locked[1]).toEqual({ path: lock.path(), diff: expect.anything() });
    });
});

describe("LockService.migratedVersion", () => {
    /**
     * The version of sous whose migrations the project last ran is stored in the lockfile and
     * survives a write of a lockfile made from resolved recipes, which does not carry it.
     *
     * setMigratedVersion("1.1.0"); write(pinned()) -> migratedVersion still "1.1.0"
     */
    it("should store the migrated version and keep it through later writes", async () => {
        writeLock(pinned());

        const { lock } = await lockService();

        expect(lock.exists()).toBe(true);
        expect(lock.migratedVersion()).toBeUndefined();

        await lock.setMigratedVersion("1.1.0");
        await lock.write(pinned());

        expect(lock.migratedVersion()).toBe("1.1.0");
        expect(JSON.parse(fs.readFileSync(lock.path(), "utf8")).migratedVersion).toBe("1.1.0");
        expect(lock.read().recipes["workflow/alpha"]?.version).toBe("1.0.0");
    });

    /** Before anything writes it, the project has no lockfile. */
    it("should say when the project has no lockfile yet", async () => {
        const { lock } = await lockService();

        expect(lock.exists()).toBe(false);
    });

    /**
     * migratedVersion, written once by `sous init`, should survive a later write of a lockfile
     * built without it (a resolution's), and a lockfile that sets it should replace it.
     */
    it("should keep the migratedVersion on disk when the new lockfile has none", async () => {
        const { lock } = await lockService();

        await lock.write({ formatVersion: 1, repos: {}, recipes: {}, migratedVersion: "1.2.3" });
        await lock.write(pinned());

        expect(lock.read().migratedVersion).toBe("1.2.3");
        expect(JSON.parse(fs.readFileSync(lock.path(), "utf8")).migratedVersion).toBe("1.2.3");

        await lock.write(pinned({ migratedVersion: "1.3.0" }));

        expect(lock.read().migratedVersion).toBe("1.3.0");
    });
});

describe("LockService.fromResolved", () => {
    const resolvedBeta: ResolvedRecipe = {
        key: "workflow/beta",
        namespace: "workflow",
        name: "beta",
        repo: "acme",
        identity: IDENTITY,
        version: "2.0.0",
        hash: `sha256-${"e".repeat(64)}`,
        tag: "workflow/beta@2.0.0",
        path: "recipes/workflow/beta",
        kind: "subscribes",
        requestedBy: ["project"],
        ranges: [{ range: "*", requestedBy: "project" }],
        prerelease: false,
    };

    it("should build the lockfile from what was resolved, dropping what nothing resolved", async () => {
        const { lock } = await lockService(config({ "workflow/beta": {} }));
        const next = lock.fromResolved([resolvedBeta], pinned());

        expect(Object.keys(next.recipes)).toEqual(["workflow/beta"]);
        expect(next.repos.acme).toMatchObject({ url: URL, identity: IDENTITY });
    });

    it("should keep the pins of a subscription switched off on this machine", async () => {
        const { lock } = await lockService(config({ "workflow/alpha": { enabled: false }, "workflow/beta": {} }));
        const next = lock.fromResolved([resolvedBeta], pinned());

        expect(Object.keys(next.recipes)).toEqual(["workflow/alpha", "workflow/beta"]);
        expect(next.recipes["workflow/alpha"].version).toBe("1.0.0");
    });

    /**
     * A switched-off subscription keeps its pins AND the holds they record (gh-204, bug 8; #181):
     * a recipe it shares with an active one still lists it in `requestedBy`, with its own pin
     * when it had one, and a recipe only it holds stays pinned.
     *
     * previous: support/base requestedBy [workflow/alpha, workflow/beta], pins { workflow/alpha: 0.9.0 }
     * alpha switched off; beta resolved with support/base 1.0.0
     * // -> support/base requestedBy [workflow/alpha, workflow/beta], pins { workflow/alpha: 0.9.0 }
     */
    it("should keep the holds a switched-off subscription records on recipes still resolved", async () => {
        const baseHash = `sha256-${"b".repeat(64)}` as const;
        const oldBaseHash = `sha256-${"c".repeat(64)}` as const;
        const onlyHash = `sha256-${"d".repeat(64)}` as const;
        const previous = pinned({
            recipes: {
                "workflow/alpha": { repo: "acme", version: "1.0.0", hash, requestedBy: ["project"], kind: "subscribes" },
                "workflow/beta": { repo: "acme", version: "2.0.0", hash: resolvedBeta.hash, requestedBy: ["project"], kind: "subscribes" },
                "support/base": {
                    repo: "acme",
                    version: "1.0.0",
                    hash: baseHash,
                    requestedBy: ["workflow/alpha", "workflow/beta"],
                    kind: "depends",
                    pins: { "workflow/alpha": { version: "0.9.0", hash: oldBaseHash } },
                },
                "support/only": { repo: "acme", version: "1.0.0", hash: onlyHash, requestedBy: ["workflow/alpha"], kind: "depends" },
            },
        });
        const resolvedBase: ResolvedRecipe = {
            ...resolvedBeta,
            key: "support/base",
            namespace: "support",
            name: "base",
            version: "1.0.0",
            hash: baseHash,
            tag: "support/base@1.0.0",
            path: "recipes/support/base",
            kind: "depends",
            requestedBy: ["workflow/beta"],
            ranges: [{ range: "^1.0.0", requestedBy: "workflow/beta" }],
        };

        const { lock } = await lockService(config({ "workflow/alpha": { enabled: false }, "workflow/beta": {} }));
        const next = lock.fromResolved([resolvedBeta, resolvedBase], previous);

        expect(Object.keys(next.recipes)).toEqual(["support/base", "support/only", "workflow/alpha", "workflow/beta"]);
        expect(next.recipes["support/base"]).toEqual(previous.recipes["support/base"]);
        expect(next.recipes["support/only"]).toEqual(previous.recipes["support/only"]);
        expect(next).toEqual(previous);
    });

    it("should keep the pins of a repository switched off on this machine", async () => {
        const { lock } = await lockService(config({ "workflow/alpha": {} }, { acme: { url: URL, enabled: false } }));

        expect(Object.keys(lock.fromResolved([], pinned()).recipes)).toEqual(["workflow/alpha"]);
    });
});

describe("LockService.withIndexHashes", () => {
    /**
     * A repository entry the lockfile wrote while the cache had no hash regains the cached index's
     * hash; one that already records a hash keeps it (gh-204, bug 36).
     *
     * repos.acme without indexHash, cached index meta hash H
     * // -> repos.acme.indexHash = H
     */
    it("should fill in a missing index hash from the cache, and leave a recorded one alone", async () => {
        const { engine, lock } = await lockService();
        const cache = engine.config.services.get("recipes.index-cache");

        expect(lock.withIndexHashes(pinned()).repos.acme.indexHash).toBeUndefined();

        await cache.get("acme");
        const cachedHash = cache.meta("acme")?.hash;

        expect(cachedHash).toBeDefined();
        expect(lock.withIndexHashes(pinned()).repos.acme.indexHash).toBe(cachedHash);

        const recorded = pinned({ repos: { acme: { url: URL, identity: IDENTITY, indexHash: `sha256-${"0".repeat(64)}` } } });

        expect(lock.withIndexHashes(recorded)).toBe(recorded);
    });
});

describe("LockService.restore", () => {
    it("should download a pinned recipe the store lacks, then find it present", async () => {
        writeLock(pinned());

        const { lock } = await lockService(config({ "workflow/alpha": { enabled: false } }));

        expect(await lock.restore()).toEqual({ restored: [], alreadyPresent: [], failed: [] });
        expect(await lock.restore({ keys: ["workflow/alpha"] })).toEqual({ restored: ["workflow/alpha"], alreadyPresent: [], failed: [] });
        expect(await lock.restore({ keys: ["workflow/alpha"] })).toEqual({ restored: [], alreadyPresent: ["workflow/alpha"], failed: [] });
        expect(calls.fetches).toHaveLength(1);
    });

    it("should list a recipe it cannot download instead of throwing", async () => {
        writeLock(
            pinned({
                repos: { acme: { url: URL, identity: IDENTITY }, ghost: { url: fakeUrl("ghost", "repo"), identity: "fake.test/ghost/repo" } },
                recipes: {
                    "workflow/alpha": { repo: "acme", version: "1.0.0", hash, requestedBy: ["project"], kind: "subscribes" },
                    "spooky/x": { repo: "ghost", version: "1.0.0", hash, requestedBy: ["project"], kind: "subscribes" },
                },
            }),
        );

        const { lock } = await lockService(config({ "workflow/alpha": { enabled: false } }));

        repo.offline = "network unreachable";

        const report = await lock.restore({ keys: ["workflow/alpha", "spooky/x"] });

        expect(report.restored).toEqual([]);
        expect(report.failed.map((failure) => failure.key)).toEqual(["spooky/x", "workflow/alpha"]);
        expect(report.failed[0].reason).toMatch(/not trusted/);
    });
});

/**
 * Moves `workflow/alpha` from the served index's `recipes` to its `retired`, as a release does once
 * the repository stops listing it, with the replacements given.
 */
function retireAlpha(replacements: Array<{ key: string; repo?: string; declared: string }> = []): void {
    const index = repo.index!;
    const { "workflow/alpha": alpha, ...published } = index.recipes;

    repo.index = {
        ...index,
        recipes: { ...published, "workflow/beta": { path: "recipes/workflow/beta", versions: { "1.0.0": { hash, tag: "workflow/beta@1.0.0", prerelease: false } } } },
        retired: { "workflow/alpha": { ...alpha!, ...(replacements.length === 0 ? {} : { replacements }) } },
    };
}

describe("LockService and retired recipes", () => {
    /**
     * A fresh machine restores a pin to a recipe its repository retired, because the index keeps
     * every version it published (#230 item 2, #80).
     *
     * lockfile pins workflow/alpha@1.0.0; the index lists it only under `retired`
     * // -> restore() downloads it
     */
    it("should restore a pinned version of a retired recipe on a fresh machine", async () => {
        retireAlpha();
        writeLock(pinned());

        const { lock } = await lockService();

        expect(await lock.restore()).toEqual({ restored: ["workflow/alpha"], alreadyPresent: [], failed: [] });
    });

    /**
     * `retired()` names each pinned recipe the cached index retired, the subscription naming it, and
     * each replacement with the ref to subscribe with: qualified by the short name of a repository
     * the project added, else the locator the repository wrote.
     */
    it("should list a retired pin with its subscription and replacements", async () => {
        retireAlpha([
            { key: "workflow/beta", declared: "workflow/beta" },
            { key: "tools/gamma", repo: "fake.test/other/tools", declared: "https://fake.test/other/tools/tools/gamma" },
        ]);
        writeLock(pinned());

        const { engine, lock } = await lockService();

        await engine.config.services.get("recipes.index-cache").get("acme");

        expect(lock.retired()).toEqual([
            {
                key: "workflow/alpha",
                repo: "acme",
                version: "1.0.0",
                requestedBy: ["project"],
                subscription: "workflow/alpha",
                replacements: [
                    { key: "workflow/beta", ref: "acme:workflow/beta", repo: "acme", identity: IDENTITY },
                    { key: "tools/gamma", ref: "https://fake.test/other/tools/tools/gamma", identity: "fake.test/other/tools" },
                ],
            },
        ]);
    });

    /** A recipe reached only through a namespace subscription has no subscription naming it. */
    it("should name no subscription for a retired recipe a namespace subscription reached", async () => {
        retireAlpha();
        writeLock(pinned());

        const { engine, lock } = await lockService(config({ workflow: {} }));

        await engine.config.services.get("recipes.index-cache").get("acme");

        expect(lock.retired()).toEqual([{ key: "workflow/alpha", repo: "acme", version: "1.0.0", requestedBy: ["project"], replacements: [] }]);
    });
});

describe("LockService.removeHolder", () => {
    it("should drop the project's hold and what only it held", async () => {
        const { lock } = await lockService();
        const service = lock as typeof lock & { removeHolder(lockfile: Lockfile, holder: string): Lockfile };

        expect(service.removeHolder(pinned(), "project").recipes).toEqual({});
    });
});

describe("the override lockfile", () => {
    /** A plugin standing in for the overrides plugin: one override file subscribing to workflow/beta. */
    const overrides = definePlugin({
        name: "test-overrides",
        register(sous) {
            sous.config.contribute({
                id: "overrides/test.jsonc",
                after: ["*"],
                contribute(builder) {
                    builder.root().merge({ subscriptions: { "workflow/beta": {} } });
                },
            });
        },
    });

    let betaHash: `sha256-${string}`;

    beforeEach(() => {
        const beta = writeRecipe(path.join(tempDir(), "beta"), { namespace: "workflow", name: "beta", version: "2.0.0" }, { "b.md": "beta" });

        betaHash = hashOf(beta);
        repo.index = indexFile("acme", { "workflow/alpha": { versions: { "1.0.0": { hash } } }, "workflow/beta": { versions: { "2.0.0": { hash: betaHash } } } });
        repo.trees["recipes/workflow/beta@workflow/beta@2.0.0"] = beta;
    });

    /** Resolves every subscription and writes the lockfile they make, as `sous build` does. */
    async function lockSubscriptions(plugins: PluginDefinition[] = []) {
        const { engine } = await startEngine({ root, home, data: config(), hosts: [fakeHost([repo], calls)], plugins: [listener, ...plugins] });
        const lock = engine.config.services.get("recipes.lock");
        const before = lock.read();
        const result = await engine.config.services.get("recipes.resolver").resolveSubscriptions({ ...lock.held(before), quiet: true });

        await lock.write(lock.fromResolved(result.resolved, before));

        return lock;
    }

    function onDisk(file: string): Lockfile | undefined {
        return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Lockfile) : undefined;
    }

    /**
     * A subscription only an override file sets is pinned in the override lockfile, under
     * `$SOUS_HOME/overrides/locks/`, never in `.sous/sous.lock.json`; a project subscription stays
     * in the project lockfile, and every reader sees both.
     *
     * project: workflow/alpha; override: workflow/beta
     * // .sous/sous.lock.json pins workflow/alpha; the override lockfile pins workflow/beta
     */
    it("should pin an override's subscription outside the project, and read both as one", async () => {
        const lock = await lockSubscriptions([overrides]);

        expect(path.dirname(lock.overridePath())).toBe(path.join(home, "overrides", "locks"));
        expect(Object.keys(onDisk(lock.path())?.recipes ?? {})).toEqual(["workflow/alpha"]);
        expect(onDisk(lock.overridePath())).toMatchObject({ project: root, recipes: { "workflow/beta": { version: "2.0.0", requestedBy: ["project"] } } });
        expect(Object.keys(lock.read().recipes)).toEqual(["workflow/alpha", "workflow/beta"]);

        // The next config build makes both active, reading both files.
        const { engine } = await startEngine({ root, home, data: config(), hosts: [fakeHost([repo], calls)], plugins: [overrides] });

        expect(engine.config.entities.list("active-recipe").map((recipe) => recipe.id)).toEqual(["workflow/alpha", "workflow/beta"]);
    });

    /**
     * Once the override file is gone, the next write drops its pin and removes the override
     * lockfile; the project lockfile is unchanged.
     */
    it("should drop an override's pin once the override is gone", async () => {
        const first = await lockSubscriptions([overrides]);
        const committed = fs.readFileSync(first.path(), "utf8");
        const lock = await lockSubscriptions();

        expect(fs.existsSync(lock.overridePath())).toBe(false);
        expect(fs.readFileSync(lock.path(), "utf8")).toBe(committed);
        expect(Object.keys(lock.read().recipes)).toEqual(["workflow/alpha"]);
    });

    /**
     * An override file added since the last write leaves its pin in the wrong file: `inPlace()`
     * says so, and the next write moves it, changing no pin.
     */
    it("should notice a pin in the wrong file, and move it on the next write", async () => {
        const written = await lockSubscriptions();
        const merged = written.read();

        await written.write({ ...merged, recipes: { ...merged.recipes, "workflow/beta": { repo: "acme", version: "2.0.0", hash: betaHash, requestedBy: ["project"], kind: "subscribes" } } });

        const { engine } = await startEngine({ root, home, data: config(), hosts: [fakeHost([repo], calls)], plugins: [overrides] });
        const lock = engine.config.services.get("recipes.lock");

        expect(Object.keys(onDisk(lock.path())?.recipes ?? {})).toEqual(["workflow/alpha", "workflow/beta"]);
        expect(lock.inPlace()).toBe(false);
        expect((await lock.write(lock.read())).unchanged).toBe(true);
        expect(lock.inPlace()).toBe(true);
        expect(Object.keys(onDisk(lock.path())?.recipes ?? {})).toEqual(["workflow/alpha"]);
        expect(Object.keys(onDisk(lock.overridePath())?.recipes ?? {})).toEqual(["workflow/beta"]);
    });

    /**
     * A caller that has just written a subscription to an override file, before the config shows
     * it, names it, and its pin goes to the override lockfile.
     *
     * write(lockfile, { heldByOverrides: { subscriptions: ["workflow/beta"] } })
     */
    it("should pin a subscription the caller names as just written to an override", async () => {
        const lock = await lockSubscriptions();
        const merged = lock.read();

        await lock.write(
            { ...merged, recipes: { ...merged.recipes, "workflow/beta": { repo: "acme", version: "2.0.0", hash: betaHash, requestedBy: ["project"], kind: "subscribes" } } },
            { heldByOverrides: { subscriptions: ["workflow/beta"] } },
        );

        expect(Object.keys(onDisk(lock.path())?.recipes ?? {})).toEqual(["workflow/alpha"]);
        expect(Object.keys(onDisk(lock.overridePath())?.recipes ?? {})).toEqual(["workflow/beta"]);
    });

    /** Without any override, nothing is written outside the project. */
    it("should write no override lockfile when no override subscribes to anything", async () => {
        const lock = await lockSubscriptions();

        expect(Object.keys(onDisk(lock.path())?.recipes ?? {})).toEqual(["workflow/alpha"]);
        expect(fs.existsSync(path.join(home, "overrides"))).toBe(false);
    });
});

describe("LockService and a lockfile it cannot fully read", () => {
    /** The project lockfile, in a lockfile format version newer than this Sous reads. */
    const NEWER = `${JSON.stringify({ formatVersion: 99, repos: {}, recipes: {}, later: true }, null, 2)}\n`;

    /**
     * A lockfile in a newer format version stops every read and every write with
     * `NeedsNewerSousError`, and the file stays byte for byte as it was.
     *
     * .sous/sous.lock.json: { "formatVersion": 99, ... }
     * lock.read()  // throws NeedsNewerSousError naming the file
     * lock.write(pinned())  // throws the same; the file is unchanged
     */
    it("should stop every read and write of a lockfile in a newer format version, leaving it unchanged", async () => {
        const { lock } = await lockService();

        // Written after the engine starts, so this tests the lock service alone.
        writeLock({});
        fs.writeFileSync(lock.path(), NEWER, "utf8");

        expect(() => lock.read()).toThrow(NeedsNewerSousError);
        expect(() => lock.read()).toThrow(/Lockfile Format Version 99/);
        expect(() => lock.migratedVersion()).toThrow(NeedsNewerSousError);
        expect(() => lock.inPlace()).toThrow(NeedsNewerSousError);
        await expect(lock.write(pinned())).rejects.toThrow(NeedsNewerSousError);
        await expect(lock.write(pinned(), { dryRun: true })).rejects.toThrow(NeedsNewerSousError);
        await expect(lock.setMigratedVersion("9.0.0")).rejects.toThrow(NeedsNewerSousError);
        await expect(lock.restore()).rejects.toThrow(NeedsNewerSousError);
        expect(fs.readFileSync(lock.path(), "utf8")).toBe(NEWER);
        expect(fs.existsSync(lock.overridePath())).toBe(false);
        expect(locked).toEqual([]);
    });

    /**
     * An override lockfile in a newer format version stops a write as well, and neither file
     * changes.
     */
    it("should write neither lockfile while the override lockfile is in a newer format version", async () => {
        const { lock } = await lockService();

        writeLock(pinned());
        const committed = fs.readFileSync(lock.path(), "utf8");

        fs.mkdirSync(path.dirname(lock.overridePath()), { recursive: true });
        fs.writeFileSync(lock.overridePath(), NEWER, "utf8");

        await expect(lock.write(pinned({ migratedVersion: "9.0.0" }))).rejects.toThrow(NeedsNewerSousError);
        expect(fs.readFileSync(lock.path(), "utf8")).toBe(committed);
        expect(fs.readFileSync(lock.overridePath(), "utf8")).toBe(NEWER);
    });

    /**
     * What this Sous left out when it read the lockfile (a key it does not know, at the top or in
     * an entry, and an `x-` key) is written back when it rewrites the file.
     *
     * { ..., "later": 1, recipes: { "workflow/alpha": { ..., "later": "kept" } } }
     * lock.setMigratedVersion("1.2.0")
     * // the file still holds both `later` keys and the x- key, with the new migratedVersion
     */
    it("should keep what it did not recognize in the lockfile when it rewrites it", async () => {
        const { lock } = await lockService();
        const lockfile = pinned();

        writeLock({
            ...lockfile,
            later: 1,
            "x-note": "kept",
            recipes: { "workflow/alpha": { ...lockfile.recipes["workflow/alpha"], later: "kept" } },
        });

        expect(lock.read()).not.toHaveProperty("later");

        await lock.setMigratedVersion("1.2.0");

        const written = JSON.parse(fs.readFileSync(lock.path(), "utf8")) as Record<string, unknown> & Lockfile;

        expect(written.migratedVersion).toBe("1.2.0");
        expect(written.later).toBe(1);
        expect(written["x-note"]).toBe("kept");
        expect((written.recipes["workflow/alpha"] as unknown as Record<string, unknown>).later).toBe("kept");
    });

    /** The override lockfile keeps what this Sous did not recognize across a rewrite too. */
    it("should keep what it did not recognize in the override lockfile when it rewrites it", async () => {
        const { lock } = await lockService();
        const lockfile = pinned({ project: root });

        writeLock(emptyLock());
        fs.mkdirSync(path.dirname(lock.overridePath()), { recursive: true });
        fs.writeFileSync(lock.overridePath(), JSON.stringify({ ...lockfile, later: 1 }), "utf8");

        // workflow/alpha is pinned only in the override lockfile, so it is not a project subscription's.
        await lock.write(lock.read(), { heldByOverrides: { subscriptions: ["workflow/alpha"] } });

        expect(JSON.parse(fs.readFileSync(lock.overridePath(), "utf8"))).toMatchObject({ later: 1, recipes: { "workflow/alpha": { version: "1.0.0" } } });
    });
});

/** A lockfile pinning nothing. */
function emptyLock(): Lockfile {
    return { formatVersion: 1, repos: {}, recipes: {} };
}
