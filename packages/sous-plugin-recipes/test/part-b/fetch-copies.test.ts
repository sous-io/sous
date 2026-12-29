/**
 * The `recipes.fetch` contributor and the files a version copies from its repository, on a real
 * engine: an installed recipe whose index entry records `copies` gets its `+copies` store entry,
 * named on its `active-recipe` entity as `repository`, and so does each version pinned for one
 * holder alone.
 */

import fs from "node:fs";
import path from "node:path";
import { hashFiles } from "@sous-io/sous-plugin-formats";
import type { CopySource, IndexCopies, RecipeCopy } from "@sous-io/sous-plugin-formats/types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { IntentDefinition, RunPlan } from "@sous-io/sous-plugin-api";
import type { LockedActiveRecipe, RepositoryHostEntity } from "../../src/types.js";
import { cleanTemp, fakeHost, fakeUrl, hashOf, indexFile, startEngine, tempDir, writeLockfile, writeRecipe, type FakeHostCalls, type FakeRepo } from "./helpers.js";

const URL = fakeUrl("acme", "recipes");
const IDENTITY = "fake.test/acme/recipes";
const SOURCES: CopySource[] = [{ include: ["docs/**"] }];

let home: string;
let root: string;
let repo: FakeRepo;
let calls: FakeHostCalls;
let hashes: Record<string, string>;

/** The repository at one tag, holding `docs/install.md` with the text given; returns its copies record. */
async function checkoutAt(tag: string, text: string): Promise<IndexCopies> {
    const dir = tempDir();
    const file = path.join(dir, "docs", "install.md");

    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    fs.writeFileSync(path.join(dir, "README.md"), "not copied");
    repo.checkouts = { ...repo.checkouts, [tag]: dir };

    return { hash: await hashFiles([{ path: "docs/install.md", file }]), sources: SOURCES };
}

/** The manifest's copy of a version released with copies: the repository's docs, as the recipe's references. */
const DOCS_COPY: RecipeCopy = { relativeTo: "repo", include: ["docs/**"], destination: "references", verbatim: false };

/** Publishes a recipe version, with copies (in its manifest and its index entry) when given. */
function publish(key: string, version: string, copies?: IndexCopies): void {
    const [namespace, name] = key.split("/") as [string, string];
    const manifest = { namespace, name, version, ...(copies === undefined ? {} : { copies: [DOCS_COPY] }) };
    const dir = writeRecipe(path.join(tempDir(), name), manifest, { [`skills/${name}.md`]: `# ${name} ${version}\n` });
    const recipes = repo.index!.recipes;

    hashes[`${key}@${version}`] = hashOf(dir);
    recipes[key] ??= { path: `recipes/${key}`, versions: {} };
    recipes[key].versions[version] = { hash: hashOf(dir) as never, tag: `${key}@${version}`, prerelease: false, ...(copies === undefined ? {} : { copies }) };
    repo.trees[`recipes/${key}@${key}@${version}`] = dir;
}

/** The user's config. */
function config(subscriptions: Record<string, object>) {
    return () => ({ repos: { acme: { url: URL }, "the-pantry": { enabled: false } }, subscriptions: { core: { enabled: false }, ...subscriptions } });
}

/** The lockfile: alpha and beta for the project, lib at 2.0.0 for beta and 1.0.0 for alpha alone. */
function pinAll(): void {
    const pinned = (key: string, version: string) => ({ repo: "acme", version, hash: hashes[`${key}@${version}`]!, requestedBy: ["project"], kind: "subscribes" as const });

    writeLockfile(
        { root, sousDir: path.join(root, ".sous"), configPath: undefined, confDir: "" },
        {
            formatVersion: 1,
            repos: { acme: { url: URL, identity: IDENTITY } },
            recipes: {
                "workflow/alpha": pinned("workflow/alpha", "1.0.0"),
                "workflow/beta": pinned("workflow/beta", "2.0.0"),
                "workflow/lib": {
                    repo: "acme",
                    version: "2.0.0",
                    hash: hashes["workflow/lib@2.0.0"]!,
                    requestedBy: ["workflow/alpha", "workflow/beta"],
                    kind: "depends",
                    pins: { "workflow/alpha": { version: "1.0.0", hash: hashes["workflow/lib@1.0.0"]! } },
                },
            },
        },
    );
}

/** An engine for the project, subscribed to alpha and beta. */
function engineWith(hosts: RepositoryHostEntity[], plan?: RunPlan) {
    return startEngine({ root, home, data: config({ "workflow/alpha": {}, "workflow/beta": {} }), hosts, ...(plan === undefined ? {} : { plan }) });
}

/** The active-recipe entity of a key. */
async function activeOf(key: string, hosts: RepositoryHostEntity[]): Promise<LockedActiveRecipe> {
    const { engine } = await engineWith(hosts);

    return engine.config.entities.list("active-recipe").find((recipe) => recipe.id === key) as LockedActiveRecipe;
}

/** A host that cannot fetch copied files (a host plugin older than Sous 1.8.0). */
function hostWithoutCopies(): RepositoryHostEntity {
    const host = fakeHost([repo], calls);

    delete (host as { fetchCopiedFiles?: unknown }).fetchCopiedFiles;

    return host;
}

beforeEach(async () => {
    home = tempDir();
    root = tempDir();
    repo = { url: URL, index: indexFile("acme", {}, ["workflow"]), trees: {} };
    calls = { reads: [], fetches: [], copyFetches: [] };
    hashes = {};
    fs.mkdirSync(path.join(root, ".sous"), { recursive: true });
    publish("workflow/alpha", "1.0.0");
    publish("workflow/beta", "2.0.0");
    publish("workflow/lib", "1.0.0", await checkoutAt("workflow/lib@1.0.0", "lib one"));
    publish("workflow/lib", "2.0.0", await checkoutAt("workflow/lib@2.0.0", "lib two"));
    pinAll();
});

afterEach(() => cleanTemp());

describe("recipes.fetch and copied files", () => {
    /**
     * A pinned version whose index entry records copies gets them in its `+copies` store entry,
     * named as the entity's `repository` with the recipe's path in its repository; a version
     * pinned for one holder alone gets its own.
     *
     * // workflow/lib: repository { root: <store>/.../lib/2.0.0+copies, recipePath: "recipes/workflow/lib" }
     * //   pins[0] (for workflow/alpha): repository { root: <store>/.../lib/1.0.0+copies, ... }
     */
    it("should name each pinned version's copies entry as its repository", async () => {
        const lib = await activeOf("workflow/lib", [fakeHost([repo], calls)]);
        const pin = lib.pins?.[0];

        expect(lib.repository).toEqual({ root: path.join(path.dirname(lib.dir), "2.0.0+copies"), recipePath: "recipes/workflow/lib" });
        expect(fs.readFileSync(path.join(lib.repository!.root, "docs", "install.md"), "utf8")).toBe("lib two");
        expect(fs.existsSync(path.join(lib.repository!.root, "README.md"))).toBe(false);
        expect(pin?.holder).toBe("workflow/alpha");
        expect(pin?.repository).toEqual({ root: path.join(path.dirname(pin!.dir), "1.0.0+copies"), recipePath: "recipes/workflow/lib" });
        expect(fs.readFileSync(path.join(pin!.repository!.root, "docs", "install.md"), "utf8")).toBe("lib one");
        expect(calls.copyFetches!.map((fetch) => fetch.tag).sort()).toEqual(["workflow/lib@1.0.0", "workflow/lib@2.0.0"]);
    });

    /**
     * A version whose index entry records no copies has no `repository`, no reason, and no copies
     * fetched: exactly what the entity held before.
     *
     * // workflow/alpha: no repository, no copiesUnavailable
     */
    it("should leave repository out for a version without copies", async () => {
        const alpha = await activeOf("workflow/alpha", [fakeHost([repo], calls)]);

        expect(alpha.repository).toBeUndefined();
        expect(alpha.copiesUnavailable).toBeUndefined();
        expect(calls.copyFetches!.map((fetch) => fetch.tag)).not.toContain("workflow/alpha@1.0.0");
    });

    /**
     * The next build finds both entries in the store and fetches nothing.
     *
     * // second build: calls.fetches and calls.copyFetches stay empty
     */
    it("should fetch nothing on the next build", async () => {
        await activeOf("workflow/lib", [fakeHost([repo], calls)]);
        calls.fetches.length = 0;
        calls.copyFetches!.length = 0;

        const lib = await activeOf("workflow/lib", [fakeHost([repo], calls)]);

        expect(lib.repository?.root).toBe(path.join(path.dirname(lib.dir), "2.0.0+copies"));
        expect(calls.fetches).toEqual([]);
        expect(calls.copyFetches).toEqual([]);
    });

    /**
     * A host with no `fetchCopiedFiles` builds the recipe without its copied files, and the entity
     * says why, for the build's warning.
     *
     * // workflow/lib: no repository; copiesUnavailable { reason: "host-cannot-fetch", host: "fake" }
     */
    it("should say why on the entity when the host cannot fetch copied files", async () => {
        const lib = await activeOf("workflow/lib", [hostWithoutCopies()]);

        expect(lib.repository).toBeUndefined();
        expect(lib.copiesUnavailable).toEqual({ reason: "host-cannot-fetch", host: "fake" });
        expect(lib.pins?.[0]?.copiesUnavailable).toEqual({ reason: "host-cannot-fetch", host: "fake" });
    });

    /**
     * A version pinned for one holder alone has recipes.copies entries of its own, from its own
     * folder and its own copies entry, and compiler.file-lookup finds its copied files in that
     * version's folder, so the holder's includes read the files of the version it pins.
     *
     * // workflow/lib 2.0.0: <dir>/references/install.md -> <2.0.0+copies>/docs/install.md ("lib two")
     * // workflow/lib 1.0.0 for workflow/alpha: <pin dir>/references/install.md -> <1.0.0+copies>/docs/install.md ("lib one")
     */
    it("should list a pinned version's copied files and find them in that version's folder", async () => {
        const { engine } = await engineWith([fakeHost([repo], calls)]);
        const lib = engine.config.entities.list("active-recipe").find((recipe) => recipe.id === "workflow/lib") as LockedActiveRecipe;
        const pin = lib.pins![0]!;
        const entries = engine.config.get<Array<{ dir: string; holders?: string[]; repository?: { root: string } }>>("recipes.copies")!;
        const lookup = engine.config.services.get("compiler.file-lookup");

        expect(entries.map((entry) => [entry.dir, entry.holders, entry.repository?.root])).toEqual([
            [lib.dir, undefined, lib.repository!.root],
            [pin.dir, ["workflow/alpha"], pin.repository!.root],
        ]);
        expect(fs.readFileSync(lookup.virtualFile(path.join(lib.dir, "references", "install.md"))!.realPath, "utf8")).toBe("lib two");
        expect(fs.readFileSync(lookup.virtualFile(path.join(pin.dir, "references", "install.md"))!.realPath, "utf8")).toBe("lib one");
    });

    /**
     * A build whose host cannot fetch copied files warns once for each version, naming the recipe,
     * the version (and a pinned version's holder), the host, that it is built without them, and
     * what to do.
     */
    it("should warn, for each version, that the host cannot download its copied files", async () => {
        const { reporter } = await engineWith([hostWithoutCopies()]);
        const warnings = reporter.at("warning").filter((line) => line.includes("copies files from elsewhere"));

        expect(warnings).toEqual([
            "recipes.copy-warnings: The recipe workflow/lib 2.0.0 copies files from elsewhere in its repository, but the repository host fake cannot download them (its plugin is older than Sous 1.8.0), so the recipe is built without them. Update the plugin that provides fake to a version made for Sous 1.8.0 or later, then build again.",
            "recipes.copy-warnings: The recipe workflow/lib 1.0.0 (the version pinned for workflow/alpha) copies files from elsewhere in its repository, but the repository host fake cannot download them (its plugin is older than Sous 1.8.0), so the recipe is built without them. Update the plugin that provides fake to a version made for Sous 1.8.0 or later, then build again.",
        ]);
    });

    /**
     * A command that reads no recipe files downloads nothing: copied files missing from the store
     * give `not-downloaded`, the recipe stays active, and nothing is printed about them, since such
     * a command builds nothing.
     *
     * // first run: recipe files stored, copied files not (the host cannot fetch them)
     * // `sous repo list`: workflow/lib active, copiesUnavailable { reason: "not-downloaded" }, no warning
     */
    it("should say nothing about copied files a command that downloads nothing did not download", async () => {
        await engineWith([hostWithoutCopies()]);

        const { engine, reporter } = await engineWith([fakeHost([repo], calls)], { intent: { intent: "repo.list" } as IntentDefinition });
        const lib = engine.config.entities.list("active-recipe").find((recipe) => recipe.id === "workflow/lib") as LockedActiveRecipe;

        expect(lib.copiesUnavailable).toEqual({ reason: "not-downloaded" });
        expect(reporter.at("warning").filter((line) => line.includes("workflow/lib"))).toEqual([]);
        expect(calls.copyFetches).toEqual([]);
    });
});
