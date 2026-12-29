import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isSousErrorOfKind, NeedsNewerSousError } from "@sous-io/sous-plugin-api";
import { storeEntryFormat } from "@sous-io/sous-plugin-formats";
import type { ContentHash, StoreEntry } from "@sous-io/sous-plugin-formats/types";
import { afterEach, describe, expect, it } from "vitest";
import type { StoreKey } from "../types.js";
import { copiesStoreKey, DryRunAwareStore, formatStoreKey, isNewerStoreHit, RecipeStore, STORE_ENTRY_FILENAME, storeKeyOf } from "./store.js";

const dirs: string[] = [];

function tmp(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sous-store-"));

    dirs.push(dir);

    return dir;
}

function write(root: string, relative: string, contents: string): void {
    const target = path.join(root, relative);

    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
}

/** A stand-in for `formats.recipe-hash`: names and contents, bytewise, the marker left out. */
async function hashDirectory(directory: string): Promise<ContentHash> {
    const hash = createHash("sha256");
    const walk = (dir: string, prefix: string): void => {
        for (const name of fs.readdirSync(dir).sort()) {
            const full = path.join(dir, name);
            const relative = prefix === "" ? name : `${prefix}/${name}`;
            const stat = fs.lstatSync(full);

            if (name === STORE_ENTRY_FILENAME || stat.isSymbolicLink()) {
                continue;
            }

            if (stat.isDirectory()) {
                walk(full, relative);
            } else {
                hash.update(relative).update("\0").update(fs.readFileSync(full)).update("\0");
            }
        }
    };

    walk(directory, "");

    return `sha256-${hash.digest("hex")}`;
}

function makeStore(writable?: () => boolean): { store: RecipeStore; warnings: string[]; root: string } {
    const root = path.join(tmp(), "cache");
    const warnings: string[] = [];
    const store = new RecipeStore({
        ...(writable === undefined ? {} : { writable }),
        root,
        hashDirectory,
        hashesEqual: (left, right) => left.toLowerCase() === right.toLowerCase(),
        parseEntry: (value, source) => storeEntryFormat.parse(value, source),
        stringifyEntry: (entry, previous, source) => storeEntryFormat.stringify(entry, previous, source),
        warn: (message) => warnings.push(message),
    });

    return { store, warnings, root };
}

function makeSource(contents = "alpha"): string {
    const dir = tmp();

    write(dir, "SKILL.md", contents);
    write(dir, "references/detail.md", "detail");

    return dir;
}

const key: StoreKey = { identity: "github.com/sous-io/sous-recipes", namespace: "workflow", name: "task-files", version: "1.2.0" };

afterEach(() => {
    while (dirs.length > 0) {
        fs.rmSync(dirs.pop()!, { recursive: true, force: true });
    }
});

describe("RecipeStore", () => {
    /** An entry lives at `<root>/<identity segments>/<namespace>/<name>/<version>`. */
    it("should lay an entry out under its repository identity", () => {
        const { store, root } = makeStore();

        expect(store.entryDir(key)).toBe(path.join(root, "github.com", "sous-io", "sous-recipes", "workflow", "task-files", "1.2.0"));
    });

    /** A key part that could escape the root is refused. */
    it("should refuse an unsafe key", () => {
        const { store } = makeStore();

        expect(() => store.entryDir({ ...key, namespace: ".." })).toThrow(/not a usable directory name/);
        expect(() => store.entryDir({ ...key, identity: "nohost" })).toThrow(/not a repository identity/);
    });

    /** `put` copies the files, writes a marker, and `get` verifies and returns them. */
    it("should put and get an entry", async () => {
        const { store } = makeStore();
        const source = makeSource();
        const entry = await store.put(key, source);

        expect(entry).toMatchObject({ repo: key.identity, namespace: "workflow", name: "task-files", version: "1.2.0", sizeBytes: 11 });
        expect(entry.hash).toBe(await hashDirectory(source));

        const hit = await store.get(key);

        expect(hit?.dir).toBe(store.entryDir(key));
        expect(fs.readFileSync(path.join(hit!.dir, "SKILL.md"), "utf8")).toBe("alpha");
        expect(await store.has(key)).toBe(true);
    });

    /** `.git` and symbolic links never reach the store. */
    it("should skip .git and links", async () => {
        const { store } = makeStore();
        const source = makeSource();

        write(source, ".git/HEAD", "ref");
        write(source, "docs/a.md", "beta");
        // A junction on Windows, where a file symlink needs elevated rights; the type is ignored elsewhere.
        fs.symlinkSync(path.join(source, "docs"), path.join(source, "link"), "junction");
        await store.put(key, source);

        expect(fs.existsSync(path.join(store.entryDir(key), ".git"))).toBe(false);
        expect(fs.existsSync(path.join(store.entryDir(key), "link"))).toBe(false);
        expect(fs.existsSync(path.join(store.entryDir(key), "docs", "a.md"))).toBe(true);
    });

    /** A hash that does not match the pin writes nothing. */
    it("should refuse content that does not match the pinned hash", async () => {
        const { store } = makeStore();

        await expect(store.put(key, makeSource(), "sha256-0000")).rejects.toSatisfy((error: unknown) => isSousErrorOfKind(error, "config"));
        expect(await store.has(key)).toBe(false);
    });

    /** A published version never changes, so different content for a stored version is refused. */
    it("should refuse to overwrite a version with different content", async () => {
        const { store } = makeStore();

        await store.put(key, makeSource("one"));
        await expect(store.put(key, makeSource("two"))).rejects.toThrow(/different content/);
        await expect(store.put(key, makeSource("one"))).resolves.toMatchObject({ version: "1.2.0" });
    });

    /** An entry whose files changed on disk is removed and reported, so it is fetched again. */
    it("should heal a damaged entry", async () => {
        const { store, warnings } = makeStore();

        await store.put(key, makeSource());
        fs.writeFileSync(path.join(store.entryDir(key), "SKILL.md"), "tampered");

        expect(await store.get(key)).toBeUndefined();
        expect(warnings[0]).toMatch(/did not match its recorded content hash/);
        expect(fs.existsSync(store.entryDir(key))).toBe(false);
    });

    /** A read after a verified one does not hash again, yet an edit of the same size is still caught. */
    it("should re-hash only when the files' stats changed", async () => {
        const { store, warnings } = makeStore();
        const file = path.join(store.entryDir(key), "SKILL.md");

        await store.put(key, makeSource());
        expect((await store.get(key))?.entry.statFingerprint).toBeDefined();

        const marker = fs.readFileSync(path.join(store.entryDir(key), ".sous.entry.json"), "utf8");

        expect(await store.get(key)).toBeDefined();
        expect(fs.readFileSync(path.join(store.entryDir(key), ".sous.entry.json"), "utf8")).toBe(marker);

        fs.writeFileSync(file, "ALPHA");
        fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));

        expect(await store.get(key)).toBeUndefined();
        expect(warnings[0]).toMatch(/did not match its recorded content hash/);
    });

    /** An unreadable marker counts as absent, with a warning. */
    it("should treat an unreadable marker as absent", async () => {
        const { store, warnings } = makeStore();

        await store.put(key, makeSource());
        fs.writeFileSync(path.join(store.entryDir(key), STORE_ENTRY_FILENAME), "{nope");

        expect(await store.has(key)).toBe(false);
        expect(warnings[0]).toMatch(/could not be read/);
    });

    /** `remove` deletes the entry and the empty directories above it, keeping the root. */
    it("should remove an entry and prune empty parents", async () => {
        const { store, root } = makeStore();

        await store.put(key, makeSource());
        await store.remove(key);

        expect(fs.existsSync(path.join(root, "github.com"))).toBe(false);
        expect(fs.existsSync(root)).toBe(true);
    });

    /** `list` finds entries at any depth and skips the index cache. */
    it("should list every entry", async () => {
        const { store, root } = makeStore();
        const other: StoreKey = { identity: "gitlab.com/acme/platform/recipes", namespace: "a", name: "b", version: "0.1.0" };

        await store.put(key, makeSource());
        await store.put(other, makeSource());
        write(root, "_indexes/x/.sous.entry.json", JSON.stringify({ formatVersion: 1 }));

        const listed = (await store.list()).map((entry) => formatStoreKey(storeKeyOf(entry))).sort();

        expect(listed).toEqual([formatStoreKey(key), formatStoreKey(other)].sort());
    });

    /** `gc` evicts the least recently used first, never a kept key, and reports a dry run without removing. */
    it("should collect least recently used entries past the cap", async () => {
        const { store } = makeStore();
        const older: StoreKey = { ...key, version: "1.0.0" };
        const kept: StoreKey = { ...key, version: "0.9.0" };

        for (const [index, item] of [kept, older, key].entries()) {
            await store.put(item, makeSource());

            const marker = path.join(store.entryDir(item), STORE_ENTRY_FILENAME);
            const entry = JSON.parse(fs.readFileSync(marker, "utf8")) as StoreEntry;

            fs.writeFileSync(marker, JSON.stringify({ ...entry, lastAccessAt: `2026-01-0${index + 1}T00:00:00.000Z` }));
        }

        const dry = await store.gc({ maxBytes: 22, keep: [kept], dryRun: true });

        expect(dry.dryRun).toBe(true);
        expect(dry.evicted.map((entry) => entry.version)).toEqual(["1.0.0"]);
        expect(await store.has(older)).toBe(true);

        const report = await store.gc({ maxBytes: 22, keep: [kept] });

        expect(report.bytesBefore).toBe(33);
        expect(report.bytesAfter).toBe(22);
        expect(await store.has(older)).toBe(false);
        expect(await store.has(kept)).toBe(true);
    });

    /**
     * `gc` also removes the work directories an interrupted download (Ctrl-C) left in the store root
     * (`.sous-restore-*`, `.sous-fetch-*`) more than an hour ago, and lists them; a younger one may
     * belong to a build running now, so it stays. A dry run lists them and removes nothing.
     *
     * // <store>/.sous-restore-old (2 hours old), <store>/.sous-fetch-new (1 minute old)
     * await store.gc();
     * // -> { abandoned: ["<store>/.sous-restore-old"], ... }
     */
    it("should remove work directories an interrupted download left more than an hour ago", async () => {
        const { store, root } = makeStore();
        const age = (dir: string, ms: number): string => {
            fs.mkdirSync(path.join(dir, "inner"), { recursive: true });

            const when = new Date(Date.now() - ms);

            fs.utimesSync(path.join(dir, "inner"), when, when);
            fs.utimesSync(dir, when, when);

            return dir;
        };
        const oldRestore = age(path.join(root, ".sous-restore-old"), 2 * 60 * 60 * 1000);
        const oldFetch = age(path.join(root, ".sous-fetch-old"), 2 * 60 * 60 * 1000);
        const fresh = age(path.join(root, ".sous-fetch-new"), 60 * 1000);

        const dry = await store.gc({ dryRun: true });

        expect([...(dry.abandoned ?? [])].sort()).toEqual([oldFetch, oldRestore]);
        expect(fs.existsSync(oldRestore)).toBe(true);

        const report = await store.gc();

        expect([...(report.abandoned ?? [])].sort()).toEqual([oldFetch, oldRestore]);
        expect(fs.existsSync(oldRestore)).toBe(false);
        expect(fs.existsSync(oldFetch)).toBe(false);
        expect(fs.existsSync(fresh)).toBe(true);
    });
});

describe("copiesStoreKey()", () => {
    /**
     * The copies entry of a version is the version's key with `+copies` after the version, or
     * `.copies` when the version already has build metadata, so it stays one semantic version.
     *
     * copiesStoreKey({ ...key, version: "1.2.0" });        // -> { ...key, version: "1.2.0+copies" }
     * copiesStoreKey({ ...key, version: "1.2.0+build" });  // -> { ...key, version: "1.2.0+build.copies" }
     */
    it("should add copies to the version as build metadata", () => {
        expect(copiesStoreKey(key)).toEqual({ ...key, version: "1.2.0+copies" });
        expect(copiesStoreKey({ ...key, version: "2.0.0-beta.1" }).version).toBe("2.0.0-beta.1+copies");
        expect(copiesStoreKey({ ...key, version: "1.2.0+build" }).version).toBe("1.2.0+build.copies");
    });
});

describe("RecipeStore and a copies entry", () => {
    const copies = copiesStoreKey(key);

    /** Files at their repository paths, as a fetch of a version's copied files leaves them. */
    function copiedFiles(): string {
        const dir = tmp();

        write(dir, "docs/install.md", "install");
        write(dir, "docs/guides/setup.md", "setup");

        return dir;
    }

    /**
     * A copies entry is put under its own key, beside the version's own entry and outside it,
     * with an ordinary marker whose version is `<version>+copies`, and read back with `get`.
     *
     * await store.put(copiesStoreKey(key), dir, hash);
     * // <root>/github.com/sous-io/sous-recipes/workflow/task-files/1.2.0+copies/docs/install.md
     */
    it("should put and get a copies entry beside the version's own entry", async () => {
        const { store, root } = makeStore();
        const source = copiedFiles();

        await store.put(key, makeSource());
        const entry = await store.put(copies, source, await hashDirectory(source));

        expect(store.entryDir(copies)).toBe(path.join(root, "github.com", "sous-io", "sous-recipes", "workflow", "task-files", "1.2.0+copies"));
        expect(entry).toMatchObject({ version: "1.2.0+copies", sizeBytes: 12 });
        expect(fs.readdirSync(store.entryDir(key)).sort()).toEqual([STORE_ENTRY_FILENAME, "SKILL.md", "references"].sort());

        const hit = await store.get(copies);

        expect(hit?.dir).toBe(store.entryDir(copies));
        expect(fs.readFileSync(path.join(hit!.dir, "docs", "guides", "setup.md"), "utf8")).toBe("setup");
        expect(storeEntryFormat.parse(JSON.parse(fs.readFileSync(path.join(hit!.dir, STORE_ENTRY_FILENAME), "utf8")), "marker").version).toBe("1.2.0+copies");
    });

    /**
     * Files whose hash is not the one the index records for the copies are refused, and nothing is written.
     *
     * await store.put(copiesStoreKey(key), dir, "sha256-0000");  // -> ConfigError "does not match the hash it is pinned to"
     */
    it("should refuse copied files that do not match the expected hash", async () => {
        const { store } = makeStore();

        await expect(store.put(copies, copiedFiles(), `sha256-${"0".repeat(64)}`)).rejects.toThrow("does not match the hash it is pinned to");
        expect(await store.has(copies)).toBe(false);
    });

    /**
     * A copies entry is listed and sized like any other entry.
     *
     * (await store.list()).map((entry) => entry.version);  // -> ["1.2.0", "1.2.0+copies"]
     */
    it("should list and size a copies entry like any other", async () => {
        const { store } = makeStore();

        await store.put(key, makeSource());
        await store.put(copies, copiedFiles());

        const listed = await store.list();

        expect(listed.map((entry) => entry.version).sort()).toEqual(["1.2.0", "1.2.0+copies"]);
        expect(listed.find((entry) => entry.version === "1.2.0+copies")?.sizeBytes).toBe(12);
        expect((await store.gc({ maxBytes: Number.POSITIVE_INFINITY })).bytesBefore).toBe(11 + 12);
    });

    /**
     * `gc` keeps the copies entry of a version it is told to keep, and evicts an unkept one.
     *
     * await store.gc({ maxBytes: 0, keep: [key] });  // evicts only 1.0.0 and 1.0.0+copies
     */
    it("should keep a kept copies entry and evict an unkept one", async () => {
        const { store } = makeStore();
        const older: StoreKey = { ...key, version: "1.0.0" };

        for (const item of [key, copies, older, copiesStoreKey(older)]) {
            await store.put(item, copiedFiles());
        }

        const report = await store.gc({ maxBytes: 0, keep: [key] });

        expect(report.evicted.map((entry) => entry.version).sort()).toEqual(["1.0.0", "1.0.0+copies"]);
        expect(await store.has(copies)).toBe(true);
        expect(await store.has(copiesStoreKey(older))).toBe(false);
    });
});

describe("RecipeStore and a marker it cannot fully read", () => {
    /** Puts the key, then rewrites its marker in a newer format version; returns the marker's path and text. */
    async function putNewer(store: RecipeStore, contents = "alpha"): Promise<{ marker: string; text: string }> {
        await store.put(key, makeSource(contents));

        const marker = path.join(store.entryDir(key), STORE_ENTRY_FILENAME);
        const text = `${JSON.stringify({ ...JSON.parse(fs.readFileSync(marker, "utf8")), formatVersion: 99, later: true })}\n`;

        fs.writeFileSync(marker, text);

        return { marker, text };
    }

    /**
     * An entry whose marker is in a newer format version is handed out read-only: `get` gives a
     * hit with `newerMarker` whose hash is the files' hash now, and never rewrites the marker.
     *
     * .sous.entry.json: { "formatVersion": 99, ... }
     * await store.get(key);
     * // -> { dir, entry: { hash: <the files' hash>, ... }, newerMarker: NeedsNewerSousError }
     */
    it("should hand out an entry with a newer marker read-only, leaving the marker as it was", async () => {
        const { store, warnings } = makeStore();
        const source = makeSource();
        const { marker, text } = await putNewer(store);
        const hit = await store.get(key);

        expect(isNewerStoreHit(hit)).toBe(true);
        expect(hit?.dir).toBe(store.entryDir(key));
        expect(hit?.entry).toMatchObject({ repo: key.identity, namespace: key.namespace, name: key.name, version: key.version, hash: await hashDirectory(source) });
        expect(isNewerStoreHit(hit) ? hit.newerMarker.file : undefined).toBe(marker);
        expect(await store.has(key)).toBe(true);
        expect(fs.readFileSync(marker, "utf8")).toBe(text);
        expect(warnings).toEqual([]);
    });

    /**
     * When the files no longer match, the entry is still neither removed nor rewritten: the hit
     * carries the files' hash, and the caller sees it differs from the pin.
     */
    it("should never remove an entry with a newer marker whose files changed", async () => {
        const { store } = makeStore();
        const { marker, text } = await putNewer(store);

        write(store.entryDir(key), "SKILL.md", "changed by a newer Sous");

        const hit = await store.get(key);

        expect(isNewerStoreHit(hit)).toBe(true);
        expect(hit?.entry.hash).not.toBe(await hashDirectory(makeSource()));
        expect(fs.readFileSync(marker, "utf8")).toBe(text);
        expect(fs.readFileSync(path.join(store.entryDir(key), "SKILL.md"), "utf8")).toBe("changed by a newer Sous");
    });

    /**
     * `put` over an entry with a newer marker writes nothing: the same content gives the entry as
     * it is, and other content is refused with `NeedsNewerSousError` naming the entry's folder.
     */
    it("should never replace an entry with a newer marker", async () => {
        const { store } = makeStore();
        const { marker, text } = await putNewer(store);

        await expect(store.put(key, makeSource())).resolves.toMatchObject({ version: key.version, hash: await hashDirectory(makeSource()) });
        await expect(store.put(key, makeSource("other"))).rejects.toThrow(NeedsNewerSousError);
        await expect(store.put(key, makeSource("other"))).rejects.toMatchObject({ details: [expect.stringContaining(store.entryDir(key))] });
        expect(fs.readFileSync(marker, "utf8")).toBe(text);
        expect(fs.readFileSync(path.join(store.entryDir(key), "SKILL.md"), "utf8")).toBe("alpha");
    });

    /**
     * Neither `remove` nor `gc` deletes an entry with a newer marker; `gc` lists it as kept, even
     * past the size cap and when nothing keeps its key.
     */
    it("should never remove or collect an entry with a newer marker, and list it as kept", async () => {
        const { store } = makeStore();
        const other: StoreKey = { ...key, version: "1.0.0" };

        await store.put(other, makeSource());
        await putNewer(store);

        await expect(store.remove(key)).rejects.toThrow(NeedsNewerSousError);

        const report = await store.gc({ maxBytes: 0, keep: [] });

        expect(report.kept.map((entry) => entry.version)).toEqual([key.version]);
        expect(report.evicted.map((entry) => entry.version)).toEqual(["1.0.0"]);
        expect(await store.has(key)).toBe(true);
        expect(await store.has(other)).toBe(false);
        expect((await store.list()).map((entry) => entry.version)).toEqual([]);
    });

    /**
     * A marker key this Sous does not know survives the rewrite `get` makes to record its last
     * access, and the rewrite `put` makes when the same version is put again.
     *
     * { ...marker, "later": 1 }  ->  get(key) / put(key, same files)  ->  still holds "later": 1
     */
    it("should keep what it did not recognize in a marker when it rewrites it", async () => {
        const { store } = makeStore();

        await store.put(key, makeSource());

        const marker = path.join(store.entryDir(key), STORE_ENTRY_FILENAME);
        const entry = JSON.parse(fs.readFileSync(marker, "utf8")) as StoreEntry;

        // A day-old access stamp makes `get` rewrite the marker.
        fs.writeFileSync(marker, JSON.stringify({ ...entry, lastAccessAt: "2026-01-01T00:00:00.000Z", later: 1, "x-note": "kept" }));

        await store.get(key);

        expect(JSON.parse(fs.readFileSync(marker, "utf8"))).toMatchObject({ later: 1, "x-note": "kept" });
        expect(JSON.parse(fs.readFileSync(marker, "utf8")).lastAccessAt).not.toBe("2026-01-01T00:00:00.000Z");

        await store.put(key, makeSource());

        expect(JSON.parse(fs.readFileSync(marker, "utf8"))).toMatchObject({ later: 1, "x-note": "kept" });
    });
});

describe("RecipeStore while it may not write", () => {
    /**
     * A read while the store may not write (a dry run) hands the entry out without rewriting its
     * marker, and leaves a damaged entry in place.
     *
     * writable: false; store.get(key) // -> the entry; the marker file unchanged
     */
    it("should read without touching the marker or removing a damaged entry", async () => {
        const allowed = { now: true };
        const { store, warnings } = makeStore(() => allowed.now);

        await store.put(key, makeSource());

        const marker = path.join(store.entryDir(key), STORE_ENTRY_FILENAME);
        const before = fs.readFileSync(marker, "utf8");

        allowed.now = false;

        expect((await store.get(key))?.entry.version).toBe("1.2.0");
        expect(fs.readFileSync(marker, "utf8")).toBe(before);

        write(store.entryDir(key), "SKILL.md", "edited by hand");

        expect(await store.get(key)).toBeUndefined();
        expect(fs.existsSync(marker)).toBe(true);
        expect(warnings).toEqual([]);
    });
});

describe("DryRunAwareStore", () => {
    /** The machine-wide store and a dry-run switch the test flips. */
    function makeAware(): { aware: DryRunAwareStore; real: RecipeStore; realRoot: string; temporary: string; dry: { on: boolean } } {
        const { store: real, root: realRoot } = makeStore();
        const temporary = path.join(tmp(), "dry-run");
        const dry = { on: false };
        const aware = new DryRunAwareStore(
            real,
            () => (dry.on ? temporary : undefined),
            (root) =>
                new RecipeStore({
                    root,
                    hashDirectory,
                    hashesEqual: (left, right) => left.toLowerCase() === right.toLowerCase(),
                    parseEntry: (value) => value as StoreEntry,
                    stringifyEntry: (entry) => `${JSON.stringify(entry, null, 2)}\n`,
                }),
        );

        return { aware, real, realRoot, temporary, dry };
    }

    /**
     * Outside a dry run, every call goes to the machine-wide store.
     *
     * aware.put(key, source) // -> written under the real root
     */
    it("should be the machine-wide store outside a dry run", async () => {
        const { aware, realRoot } = makeAware();

        await aware.put(key, makeSource());

        expect(aware.root).toBe(path.normalize(realRoot));
        expect(await aware.has(key)).toBe(true);
        expect(aware.entryDir(key).startsWith(path.normalize(realRoot))).toBe(true);
    });

    /**
     * During a dry run a download goes to the temporary store, the machine-wide store stays as it
     * was, and a read finds the temporary copy first and the machine-wide one second.
     *
     * dry run: aware.put(other, source) // -> under the temporary root only
     *          aware.get(key)           // -> the machine-wide copy
     */
    it("should write to the temporary store during a dry run and read both", async () => {
        const { aware, real, temporary, dry } = makeAware();
        const other: StoreKey = { ...key, version: "1.3.0" };

        await real.put(key, makeSource());
        dry.on = true;
        await aware.put(other, makeSource("beta"));

        expect(aware.root).toBe(path.normalize(temporary));
        expect(await real.has(other)).toBe(false);
        expect(aware.entryDir(other).startsWith(path.normalize(temporary))).toBe(true);
        expect((await aware.get(other))?.entry.version).toBe("1.3.0");
        expect((await aware.get(key))?.entry.version).toBe("1.2.0");
        expect(aware.entryDir(key).startsWith(path.normalize(temporary))).toBe(false);
        expect(await aware.has(key)).toBe(true);

        dry.on = false;

        expect(await aware.has(other)).toBe(false);
    });
});
