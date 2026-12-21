/**
 * Part B's intents on a real engine: `lock.rebuild`, `lock.show`, `repo.gc`, `repo.link` and
 * `repo.unlink`, ported from the old `sous lock` and `sous repo link/unlink/gc` commands.
 */

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { messageText, NeedsNewerSousError, type JsonObject } from "@sous-io/sous-plugin-api";
import { cleanTemp, fakeHost, fakeUrl, hashOf, indexFile, startEngine, tempDir, writeLockfile, writeRecipe, type FakeHostCalls, type FakeRepo } from "./helpers.js";

const URL = fakeUrl("acme", "recipes");
const IDENTITY = "fake.test/acme/recipes";

let home: string;
let root: string;
let repo: FakeRepo;
let calls: FakeHostCalls;
let hashes: Record<string, string>;

/** Publishes a recipe version in the fake repository. */
function publish(key: string, version: string): void {
    const [namespace, name] = key.split("/");
    const dir = writeRecipe(path.join(tempDir(), name), { namespace, name, version }, { [`skills/${name}.md`]: `# ${name} ${version}\n` });
    const recipes = repo.index?.recipes ?? {};
    const hash = hashOf(dir);

    hashes[`${key}@${version}`] = hash;
    recipes[key] ??= { path: `recipes/${key}`, versions: {} };
    recipes[key].versions[version] = { hash, tag: `${key}@${version}`, prerelease: false };
    repo.index = { ...indexFile("acme", {}, [...new Set([...Object.keys(recipes).map((entry) => entry.split("/")[0])])]), recipes };
    repo.trees[`recipes/${key}@${key}@${version}`] = dir;
}

/** The user's config. */
function config(subscriptions: JsonObject): () => JsonObject {
    return () => ({ repos: { acme: { url: URL }, "the-pantry": { enabled: false } }, subscriptions: { core: { enabled: false }, ...subscriptions } });
}

/** The lockfile on disk. */
function lockfile(): { recipes: Record<string, { version: string; requestedBy: string[] }>; repos: Record<string, { identity?: string }> } {
    return JSON.parse(fs.readFileSync(path.join(root, ".sous", "sous.lock.json"), "utf8"));
}

beforeEach(() => {
    home = tempDir();
    root = tempDir();
    repo = { url: URL, index: indexFile("acme", {}), trees: {} };
    calls = { reads: [], fetches: [] };
    hashes = {};
    publish("workflow/alpha", "1.0.0");
    publish("workflow/alpha", "1.2.0");
    publish("workflow/beta", "2.0.0");
});

afterEach(() => cleanTemp());

describe("lock.rebuild", () => {
    it("should resolve every subscription to the newest version in range, write the lockfile and download what is missing", async () => {
        const { engine } = await startEngine({ root, home, data: config({ "workflow/alpha": { range: "^1" } }), hosts: [fakeHost([repo], calls)] });
        const outputs = await engine.handle.submit({ intent: "lock.rebuild", input: {} });
        const result = outputs.toPlain();

        // The diff list and the closing sentence are the result, not progress.
        expect((outputs.toArray()[0]?.result as unknown as { items: string[] }).items).toContain("Adding workflow/alpha version 1.2.0");
        // The count includes the switched-off core subscription the config carries.
        expect(outputs.last()?.summary).toMatch(/^The lockfile was rebuilt from 1 subscription and now pins 1 recipe/);
        expect(result.diff.added).toEqual([{ key: "workflow/alpha", to: "1.2.0" }]);
        expect(result.restored.restored).toEqual(["workflow/alpha"]);
        expect(lockfile().recipes["workflow/alpha"]).toMatchObject({ version: "1.2.0", requestedBy: ["project"] });
        expect(lockfile().repos.acme.identity).toBe(IDENTITY);
    });

    it("should write nothing on a dry run", async () => {
        const { engine } = await startEngine({ root, home, data: config({ "workflow/alpha": {} }), hosts: [fakeHost([repo], calls)] });
        const result = (await engine.handle.submit({ intent: "lock.rebuild", input: { dryRun: true } })).toPlain();

        expect(result.dryRun).toBe(true);
        expect(result.lockfile.recipes["workflow/alpha"].version).toBe("1.2.0");
        expect(fs.existsSync(path.join(root, ".sous", "sous.lock.json"))).toBe(false);
    });

    it("should keep the pin of a subscription switched off on this machine", async () => {
        writeLockfile(
            { root, sousDir: path.join(root, ".sous"), configPath: undefined, confDir: "" },
            {
                formatVersion: 1,
                repos: { acme: { url: URL, identity: IDENTITY } },
                recipes: { "workflow/beta": { repo: "acme", version: "2.0.0", hash: hashes["workflow/beta@2.0.0"], requestedBy: ["project"], kind: "subscribes" } },
            },
        );

        const { engine } = await startEngine({ root, home, data: config({ "workflow/alpha": {}, "workflow/beta": { enabled: false } }), hosts: [fakeHost([repo], calls)] });

        await engine.handle.submit({ intent: "lock.rebuild", input: {} });

        expect(Object.keys(lockfile().recipes).sort()).toEqual(["workflow/alpha", "workflow/beta"]);
        expect(calls.fetches.map((fetch) => fetch.tag)).toEqual(["workflow/alpha@1.2.0"]);
    });

    it("should refuse when a subscription needs a repository the project does not trust", async () => {
        publish("workflow/gamma", "1.0.0");
        repo.index!.recipes["workflow/gamma"].versions["1.0.0"].depends = ["https://fake.test/other/lib/tools/helper"];

        const { engine } = await startEngine({ root, home, data: config({ "workflow/gamma": {} }), hosts: [fakeHost([repo], calls)] });

        await expect(engine.handle.submit({ intent: "lock.rebuild", input: {} })).rejects.toThrow(/does not trust/);
    });
});

/** Every file under a directory, by relative path, with its content. */
function snapshot(directory: string): Record<string, string> {
    const files: Record<string, string> = {};

    for (const entry of fs.readdirSync(directory, { recursive: true, withFileTypes: true })) {
        if (entry.isFile()) {
            const full = path.join(entry.parentPath, entry.name);

            files[path.relative(directory, full)] = fs.readFileSync(full, "utf8");
        }
    }

    return files;
}

describe("dry runs", () => {
    /**
     * A dry run reads upstream exactly as the real run does, downloads what it needs to read into a
     * temporary directory removed when it ends, and writes nothing: the sous home (index cache,
     * read strategies, store) and the project are as they were.
     *
     * lock.rebuild { dryRun: true } // -> the index read upstream, the plan returned, nothing written
     */
    it("should read upstream and write nothing to the sous home or the project", async () => {
        const { engine } = await startEngine({ root, home, data: config({ "workflow/alpha": { range: "^1" } }), hosts: [fakeHost([repo], calls)] });
        const before = { home: snapshot(home), project: snapshot(root) };
        const result = (await engine.handle.submit({ intent: "lock.rebuild", input: { dryRun: true } })).toPlain();

        expect(result.lockfile.recipes["workflow/alpha"].version).toBe("1.2.0");
        expect(calls.reads).toContain(URL);
        expect(snapshot(home)).toEqual(before.home);
        expect(snapshot(root)).toEqual(before.project);
        // The index records no dependencies, so the recipe was downloaded to read them.
        expect(calls.fetches.map((fetch) => fetch.tag)).toEqual(["workflow/alpha@1.2.0"]);

        for (const fetch of calls.fetches) {
            expect(fetch.destination.startsWith(home)).toBe(false);
            expect(fs.existsSync(fetch.destination)).toBe(false);
        }

        expect(engine.config.services.get("recipes.index-cache").inDryRun()).toBe(false);
    });

    /**
     * A dry run covers only the run that asked for it: a real run going on beside it in the same
     * process (two chains in an MCP server) writes the cache, the store and the lockfile as usual,
     * and the dry run still writes nothing of its own.
     *
     * lock.rebuild { dryRun: true } and lock.rebuild {} at once // -> only the real one writes
     */
    it("should leave a real run beside a dry run writing as usual", async () => {
        const { engine } = await startEngine({ root, home, data: config({ "workflow/alpha": {} }), hosts: [fakeHost([repo], calls)] });
        const [dry, real] = await Promise.all([
            engine.handle.submit({ intent: "lock.rebuild", input: { dryRun: true } }, { parallel: true }),
            engine.handle.submit({ intent: "lock.rebuild", input: {} }, { parallel: true }),
        ]);

        expect(dry.toPlain().dryRun).toBe(true);
        expect(real.toPlain().restored.restored).toEqual(["workflow/alpha"]);
        expect(lockfile().recipes["workflow/alpha"].version).toBe("1.2.0");

        const files = Object.keys(snapshot(home));

        expect(files.some((file) => file.includes("_indexes"))).toBe(true);
        expect(files.some((file) => file.split(path.sep).join("/").includes("workflow/alpha/1.2.0"))).toBe(true);
    });

    /**
     * A dry run run beside a real one writes nothing, even when the real one starts first and ends
     * last.
     *
     * lock.rebuild {} (slow host) and lock.rebuild { dryRun: true } // -> the dry run's downloads are gone
     */
    it("should keep a dry run's downloads out of the store while a real run goes on", async () => {
        const { engine } = await startEngine({ root, home, data: config({ "workflow/alpha": {} }), hosts: [fakeHost([repo], calls)] });
        const real = engine.handle.submit({ intent: "lock.rebuild", input: {} }, { parallel: true });
        const dry = await engine.handle.submit({ intent: "lock.rebuild", input: { dryRun: true } }, { parallel: true });

        await real;

        expect(dry.toPlain().dryRun).toBe(true);

        const dryFetches = calls.fetches.filter((fetch) => !fetch.destination.startsWith(home));

        for (const fetch of dryFetches) {
            expect(fs.existsSync(fetch.destination)).toBe(false);
        }

        expect(engine.config.services.get("recipes.index-cache").inDryRun()).toBe(false);
    });

    /**
     * After a dry run ends, the same command for real writes the cache and the store as usual.
     *
     * lock.rebuild { dryRun: true }; lock.rebuild {} // -> the second writes the lockfile and the store
     */
    it("should leave the dry run behind once it ends", async () => {
        const { engine } = await startEngine({ root, home, data: config({ "workflow/alpha": {} }), hosts: [fakeHost([repo], calls)] });

        await engine.handle.submit({ intent: "lock.rebuild", input: { dryRun: true } });

        const result = (await engine.handle.submit({ intent: "lock.rebuild", input: {} })).toPlain();

        expect(result.restored.restored).toEqual(["workflow/alpha"]);
        expect(lockfile().recipes["workflow/alpha"].version).toBe("1.2.0");
        expect(Object.keys(snapshot(home)).some((file) => file.includes("_indexes"))).toBe(true);
    });
});

describe("browsing", () => {
    /**
     * A browsing command reads an index never fetched upstream, caches it, and answers from it; a
     * cached copy inside the freshness window is used as it is, and `latest` reads upstream again
     * and caches what it read.
     *
     * recipe.list {}                 // -> read upstream and cached
     * (1.3.0 published) recipe.list  // -> still the cached copy, no read
     * recipe.list { latest: true }   // -> read upstream, 1.3.0 cached
     */
    it("should refresh a stale or missing index before answering, and cache what --latest reads", async () => {
        const { engine } = await startEngine({ root, home, data: config({}), hosts: [fakeHost([repo], calls)] });
        const versions = async (input: Record<string, unknown>) =>
            (await engine.handle.submit({ intent: "recipe.list", input })).toPlain().recipes.find((recipe) => recipe.key === "workflow/alpha")?.latest;

        expect(await versions({})).toBe("1.2.0");
        expect(calls.reads).toEqual([URL]);

        publish("workflow/alpha", "1.3.0");

        expect(await versions({})).toBe("1.2.0");
        expect(calls.reads).toEqual([URL]);

        expect(await versions({ latest: true })).toBe("1.3.0");
        expect(calls.reads).toEqual([URL, URL]);
        expect(await versions({})).toBe("1.3.0");
    });

    /**
     * `installed` never goes upstream, whatever the window says.
     *
     * recipe.list { installed: true } // -> no read
     */
    it("should never go upstream with installed", async () => {
        const { engine } = await startEngine({ root, home, data: config({}), hosts: [fakeHost([repo], calls)] });

        await engine.handle.submit({ intent: "recipe.list", input: { installed: true } });

        expect(calls.reads).toEqual([]);
    });
});

describe("lock.show", () => {
    it("should list every pin, saying which are active here and why the others are skipped", async () => {
        writeLockfile(
            { root, sousDir: path.join(root, ".sous"), configPath: undefined, confDir: "" },
            {
                formatVersion: 1,
                repos: { acme: { url: URL, identity: IDENTITY } },
                recipes: {
                    "workflow/alpha": { repo: "acme", version: "1.0.0", hash: hashes["workflow/alpha@1.0.0"], requestedBy: ["project"], kind: "subscribes" },
                    "workflow/beta": { repo: "acme", version: "2.0.0", hash: hashes["workflow/beta@2.0.0"], requestedBy: ["project"], kind: "subscribes" },
                },
            },
        );

        const { engine } = await startEngine({ root, home, data: config({ "workflow/alpha": {}, "workflow/beta": { enabled: false } }), hosts: [fakeHost([repo], calls)] });
        const result = (await engine.handle.submit({ intent: "lock.show", input: {} })).toPlain();

        expect(result.path).toBe(path.join(root, ".sous", "sous.lock.json"));
        expect(result.recipes.map((recipe) => [recipe.key, recipe.active, recipe.skipped?.reason])).toEqual([
            ["workflow/alpha", true, undefined],
            ["workflow/beta", false, "subscription-disabled"],
        ]);
    });
});

describe("repo.gc", () => {
    it("should keep what this project pins and report what it would evict", async () => {
        const { engine } = await startEngine({ root, home, data: config({ "workflow/alpha": {} }), hosts: [fakeHost([repo], calls)] });

        await engine.handle.submit({ intent: "lock.rebuild", input: {} });

        const report = (await engine.handle.submit({ intent: "repo.gc", input: { maxBytes: 0, dryRun: true } })).toPlain();

        expect(report.dryRun).toBe(true);
        expect(report.kept.map((entry) => `${entry.namespace}/${entry.name}`)).toContain("workflow/alpha");
        expect(report.evicted.map((entry) => `${entry.namespace}/${entry.name}`)).not.toContain("workflow/alpha");
    });
});

describe("repo.link and repo.unlink", () => {
    /** A checkout of the acme repository on disk. */
    function checkout(): string {
        const dir = tempDir();

        fs.writeFileSync(path.join(dir, "sous.repo.yaml"), "formatVersion: 1\nname: acme\nnamespaces:\n  workflow: {}\nrecipes:\n  - recipes/workflow/alpha\n", "utf8");
        writeRecipe(path.join(dir, "recipes/workflow/alpha"), { namespace: "workflow", name: "alpha", version: "9.9.9" }, { "skills/local.md": "# local\n" });

        return dir;
    }

    it("should link a trusted repository to an existing checkout, record it in the project's links map and keep it out of git", async () => {
        const dir = checkout();
        const { engine } = await startEngine({ root, home, data: config({ "workflow/alpha": {} }), hosts: [fakeHost([repo], calls)] });
        const result = (await engine.handle.submit({ intent: "repo.link", input: { repo: "acme", path: dir } })).toPlain();

        expect(result).toMatchObject({ repo: "acme", path: dir, origin: "path", scope: "project", cloned: false, trusted: [], dryRun: false });
        expect(JSON.parse(fs.readFileSync(path.join(root, ".sous", "sous.links.json"), "utf8")).links.acme.path).toBe(dir);
        expect(fs.readFileSync(path.join(root, ".sous", ".gitignore"), "utf8")).toContain("sous.links.json");
        expect(fs.readFileSync(path.join(root, ".sous", "repos", ".gitignore"), "utf8")).toBe("*\n");
    });

    /**
     * The "now LINKED" statement should come after the "Linking a repository" heading and the
     * Checkout line it refers to, not before the heading as a warning printed while the command
     * ran (gh-229).
     *
     * ▶ Linking a repository:
     *   Repository : acme
     *   Checkout   : /tmp/acme
     *   The repository 'acme' is now LINKED. Its recipes are read from the checkout above, ...
     */
    it("should say the repository is now LINKED after the heading and the checkout", async () => {
        const dir = checkout();
        const { engine, reporter } = await startEngine({ root, home, data: config({ "workflow/alpha": {} }), hosts: [fakeHost([repo], calls)] });
        const outputs = (await engine.handle.submit({ intent: "repo.link", input: { repo: "acme", path: dir } })).toArray();
        const texts = outputs.map((output) => output.toText());
        const heading = texts.findIndex((text) => text.startsWith("Linking a repository"));
        const checkoutLine = texts.findIndex((text) => text.includes("Checkout") && text.includes(dir));
        const linked = texts.findIndex((text) => text.includes("The repository 'acme' is now LINKED."));

        expect(reporter.messages.map((message) => messageText(message.message))).not.toEqual(expect.arrayContaining([expect.stringContaining("now LINKED")]));
        expect(heading).toBe(0);
        expect(checkoutLine).toBeGreaterThanOrEqual(heading);
        expect(linked).toBeGreaterThan(checkoutLine);
        expect(texts[linked]).toContain("Its recipes are read from the checkout above");
    });

    it("should write nothing on a dry run", async () => {
        const dir = checkout();
        const { engine } = await startEngine({ root, home, data: config({ "workflow/alpha": {} }), hosts: [fakeHost([repo], calls)] });
        const result = (await engine.handle.submit({ intent: "repo.link", input: { repo: "acme", path: dir, dryRun: true } })).toPlain();

        expect(result.dryRun).toBe(true);
        expect(fs.existsSync(path.join(root, ".sous", "sous.links.json"))).toBe(false);
    });

    /**
     * A links map in a newer format version than this Sous reads stops `repo link` and
     * `repo unlink` with `NeedsNewerSousError`, and the map is never written.
     *
     * $SOUS_HOME/sous.links.json: { "formatVersion": 99, ... }
     * sous repo link acme <dir> --global  // stops; the map is unchanged
     */
    it("should refuse to link or unlink while the links map is in a newer format version", async () => {
        const dir = checkout();
        const { engine } = await startEngine({ root, home, data: config({ "workflow/alpha": {} }), hosts: [fakeHost([repo], calls)] });
        const file = engine.config.services.get("recipes.links").path("global");
        const newer = `${JSON.stringify({ formatVersion: 99, links: {} })}\n`;

        // Written after the config is built, so this tests the two commands alone.
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, newer, "utf8");

        await expect(engine.handle.submit({ intent: "repo.link", input: { repo: "acme", path: dir, global: true } })).rejects.toThrow(NeedsNewerSousError);
        await expect(engine.handle.submit({ intent: "repo.unlink", input: { repo: "acme", global: true, noBuild: true } })).rejects.toThrow(NeedsNewerSousError);
        expect(fs.readFileSync(file, "utf8")).toBe(newer);
    });

    it("should refuse a path that is not a sous repository", async () => {
        const { engine } = await startEngine({ root, home, data: config({}), hosts: [fakeHost([repo], calls)] });

        await expect(engine.handle.submit({ intent: "repo.link", input: { repo: "acme", path: tempDir() } })).rejects.toThrow(/is not a sous repository/);
    });

    it("should refuse a name the project does not know that is neither a URL nor a path", async () => {
        const { engine } = await startEngine({ root, home, data: config({}), hosts: [fakeHost([repo], calls)] });

        await expect(engine.handle.submit({ intent: "repo.link", input: { repo: "nowhere" } })).rejects.toThrow(/not a repository this project knows about/);
    });

    it("should unlink a linked repository without building, leaving a checkout it did not clone alone", async () => {
        const dir = checkout();
        const { engine } = await startEngine({ root, home, data: config({ "workflow/alpha": {} }), hosts: [fakeHost([repo], calls)] });

        await engine.handle.submit({ intent: "repo.link", input: { repo: "acme", path: dir } });

        const result = (await engine.handle.submit({ intent: "repo.unlink", input: { repo: "acme", noBuild: true } })).toPlain();

        expect(result).toMatchObject({ repo: "acme", path: dir, scope: "project", removedCheckout: false, dryRun: false });
        expect(result.followUps).toEqual([{ intent: "build", skipped: "--no-build" }]);
        expect(JSON.parse(fs.readFileSync(path.join(root, ".sous", "sous.links.json"), "utf8")).links).toEqual({});
        expect(fs.existsSync(dir)).toBe(true);
    });

    /**
     * Without --update, unlink reports the newer versions within range: the shared version against
     * the ranges of the holders that use it, and a version pinned for one holder alone against that
     * holder's own range.
     *
     * workflow/lib 2.0.0 shared (beta wants ^2), 1.0.0 for workflow/alpha alone (alpha wants ^1);
     * 1.3.0 and 2.1.0 published
     * // -> newer [{ from "2.0.0", to "2.1.0" }, { from "1.0.0", to "1.3.0", holder "workflow/alpha" }]
     */
    it("should report a newer version of a version pinned for one holder alone, within that holder's range", async () => {
        for (const version of ["1.0.0", "1.3.0", "2.0.0", "2.1.0"]) {
            publish("workflow/lib", version);
        }

        repo.index!.recipes["workflow/alpha"].versions["1.2.0"].dependencies = { "workflow/lib": { range: "^1.0.0" } };
        repo.index!.recipes["workflow/beta"].versions["2.0.0"].dependencies = { "workflow/lib": { range: "^2.0.0" } };

        const pinned = (key: string, version: string) => ({ repo: "acme", version, hash: hashes[`${key}@${version}`], requestedBy: ["project"], kind: "subscribes" });

        writeLockfile(
            { root, sousDir: path.join(root, ".sous"), configPath: undefined, confDir: "" },
            {
                formatVersion: 1,
                repos: { acme: { url: URL, identity: IDENTITY } },
                recipes: {
                    "workflow/alpha": pinned("workflow/alpha", "1.2.0"),
                    "workflow/beta": pinned("workflow/beta", "2.0.0"),
                    "workflow/lib": {
                        repo: "acme",
                        version: "2.0.0",
                        hash: hashes["workflow/lib@2.0.0"],
                        requestedBy: ["workflow/alpha", "workflow/beta"],
                        kind: "depends",
                        pins: { "workflow/alpha": { version: "1.0.0", hash: hashes["workflow/lib@1.0.0"] } },
                    },
                },
            },
        );

        const dir = checkout();
        const { engine } = await startEngine({ root, home, data: config({ "workflow/alpha": {}, "workflow/beta": {} }), hosts: [fakeHost([repo], calls)] });

        await engine.handle.submit({ intent: "repo.link", input: { repo: "acme", path: dir } });

        const outputs = await engine.handle.submit({ intent: "repo.unlink", input: { repo: "acme", noBuild: true } });

        expect(outputs.toPlain().published).toEqual({
            checked: true,
            newer: [
                { key: "workflow/lib", from: "2.0.0", to: "2.1.0" },
                { key: "workflow/lib", from: "1.0.0", to: "1.3.0", holder: "workflow/alpha" },
            ],
        });
        expect(JSON.stringify(outputs.toArray())).toContain("1.0.0 pinned for workflow/alpha alone, 1.3.0 published");
    });

    /**
     * The newer versions unlink reports are only those this Sous can use: one whose index entry
     * requires a newer Sous is never offered.
     *
     * workflow/lib 2.0.0 pinned; 2.1.0 published, requiring Sous >=1.9.0 (running 0.0.0)
     * // -> newer []
     */
    it("should not report a newer version this Sous cannot use", async () => {
        for (const version of ["2.0.0", "2.1.0"]) {
            publish("workflow/lib", version);
        }

        repo.index!.recipes["workflow/lib"].versions["2.1.0"].requires = { sous: ">=1.9.0" };

        writeLockfile(
            { root, sousDir: path.join(root, ".sous"), configPath: undefined, confDir: "" },
            {
                formatVersion: 1,
                repos: { acme: { url: URL, identity: IDENTITY } },
                recipes: { "workflow/lib": { repo: "acme", version: "2.0.0", hash: hashes["workflow/lib@2.0.0"], requestedBy: ["project"], kind: "subscribes" } },
            },
        );

        const dir = checkout();
        const { engine } = await startEngine({ root, home, data: config({ "workflow/lib": {} }), hosts: [fakeHost([repo], calls)] });

        await engine.handle.submit({ intent: "repo.link", input: { repo: "acme", path: dir } });

        const outputs = await engine.handle.submit({ intent: "repo.unlink", input: { repo: "acme", noBuild: true } });

        expect(outputs.toPlain().published).toEqual({ checked: true, newer: [] });
    });

    it("should refuse --remove for a checkout sous did not clone", async () => {
        const dir = checkout();
        const { engine } = await startEngine({ root, home, data: config({ "workflow/alpha": {} }), hosts: [fakeHost([repo], calls)] });

        await engine.handle.submit({ intent: "repo.link", input: { repo: "acme", path: dir } });

        await expect(engine.handle.submit({ intent: "repo.unlink", input: { repo: "acme", remove: true, noBuild: true } })).rejects.toThrow(/did not create the checkout/);
    });

    it("should say where a repository is linked when it is not linked in the scope asked about", async () => {
        const dir = checkout();
        const { engine } = await startEngine({ root, home, data: config({ "workflow/alpha": {} }), hosts: [fakeHost([repo], calls)] });

        await engine.handle.submit({ intent: "repo.link", input: { repo: "acme", path: dir } });

        await expect(engine.handle.submit({ intent: "repo.unlink", input: { repo: "acme", global: true, noBuild: true } })).rejects.toThrow(/It is linked in the project map/);
    });
});
