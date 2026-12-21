import { indexFileFormat, stableJsonStringify } from "@sous-io/sous-plugin-formats";
import type { IndexFile } from "@sous-io/sous-plugin-formats/types";
import { describe, expect, it } from "vitest";
import { readFormats } from "../../../test/part-b/helpers.js";
import { followManifest, NoPublishedDataError, readPublishedData, type FileRead, type RepoFileReader } from "./published-read.js";

const formats = { ...readFormats(), indexFile: indexFileFormat };
const options = { label: "https://fake.test/acme/recipes", fallbackName: "recipes", generator: "1.2.3", now: () => new Date("2026-12-01T00:00:00.000Z") };

/** An index publishing one recipe. */
function index(key = "workflow/alpha"): IndexFile {
    return {
        formatVersion: 1,
        name: "acme",
        generatedAt: "2026-10-01T00:00:00.000Z",
        generator: "0.2.34",
        namespaces: { [key.split("/")[0]!]: {} },
        recipes: { [key]: { path: `recipes/${key}`, versions: { "1.0.0": { hash: `sha256-${"a".repeat(64)}`, tag: `${key}@1.0.0`, prerelease: false } } } },
    };
}

/** The `published:` block of an index. */
function published(of: IndexFile): Record<string, unknown> {
    const { formatVersion: _version, name: _name, ...rest } = of;

    return rest;
}

/** A repository of files in memory: every read is recorded; a missing file is `{ found: false }`. */
function repository(files: Record<string, string>, etags: Record<string, string> = {}) {
    const reads: Array<{ path: string; etag?: string }> = [];
    const read: RepoFileReader = async (path, etag) => {
        reads.push({ path, ...(etag === undefined ? {} : { etag }) });

        if (!Object.hasOwn(files, path)) {
            return { found: false };
        }

        if (etag !== undefined && etags[path] === etag) {
            return { found: true, notModified: true, etag } satisfies FileRead;
        }

        return { found: true, text: files[path]!, ...(etags[path] === undefined ? {} : { etag: etags[path] }) };
    };

    return { read, reads, paths: () => reads.map((one) => one.path) };
}

describe("readPublishedData()", () => {
    /**
     * A `published:` block in the root manifest is the index, and nothing else is read.
     *
     * // sous.repo.yaml: { recipes: [...], published: { ... } }
     * await readPublishedData(read, formats, options);
     * // -> { kind: "index", readFrom: "sous.repo.yaml" }; the only read was sous.repo.yaml
     */
    it("should read an index embedded in the root manifest, and nothing else", async () => {
        const repo = repository({ "sous.repo.yaml": JSON.stringify({ name: "acme", recipes: ["recipes/workflow/alpha"], published: published(index()) }) }, { "sous.repo.yaml": '"m1"' });
        const result = await readPublishedData(repo.read, formats, options);

        expect(result).toMatchObject({ kind: "index", readFrom: "sous.repo.yaml", etag: '"m1"' });
        expect(result.kind === "index" && Object.keys(result.index.recipes)).toEqual(["workflow/alpha"]);
        expect(repo.paths()).toEqual(["sous.repo.yaml"]);
    });

    /**
     * Without a root manifest, the one in `.sous/` is used; the remaining places are read together
     * after the first, and the first one found in order wins.
     */
    it("should find the manifest in .sous/ when the root holds none", async () => {
        const repo = repository({ ".sous/sous.repo.json": JSON.stringify({ name: "acme", recipes: ["recipes/workflow/beta"], published: published(index("workflow/beta")) }) });
        const result = await readPublishedData(repo.read, formats, options);

        expect(result).toMatchObject({ kind: "index", readFrom: ".sous/sous.repo.json" });
        expect(repo.paths()[0]).toBe("sous.repo.yaml");
        expect(repo.paths()).not.toContain("sous.index.json");
    });

    /** A manifest at the root wins over one in `.sous/`. */
    it("should prefer the root manifest over the one in .sous/", async () => {
        const repo = repository({
            "sous.repo.json": JSON.stringify({ name: "acme", recipes: ["a"], published: published(index("workflow/root")) }),
            ".sous/sous.repo.yaml": JSON.stringify({ name: "acme", recipes: ["b"], published: published(index("workflow/nested")) }),
        });
        const result = await readPublishedData(repo.read, formats, options);

        expect(result.kind === "index" && Object.keys(result.index.recipes)).toEqual(["workflow/root"]);
    });

    /**
     * Without `published:` or `index:`, the `sous.index.json` beside the manifest is the index; with
     * none there, nothing is published yet.
     */
    it("should read the index beside the manifest, or report nothing published", async () => {
        const beside = repository({ ".sous/sous.repo.yaml": "name: acme\nrecipes: [a]\n", ".sous/sous.index.json": JSON.stringify(index()) });

        expect(await readPublishedData(beside.read, formats, options)).toMatchObject({ kind: "index", readFrom: ".sous/sous.index.json" });

        const nothing = repository({ "sous.repo.yaml": "name: acme\nrecipes: [a]\n" });
        const empty = await readPublishedData(nothing.read, formats, options);

        expect(empty).toMatchObject({ kind: "index", readFrom: "sous.repo.yaml", index: { name: "acme", generator: "1.2.3", recipes: {}, namespaces: {} } });
    });

    /** `index: <path>.json` is followed to that file; a missing one is an error naming the setting. */
    it("should follow index: to the file it names, and refuse when it is not there", async () => {
        const named = repository({ "sous.repo.yaml": "recipes: [a]\nindex: data/published.json\n", "data/published.json": JSON.stringify(index("workflow/data")) });
        const result = await readPublishedData(named.read, formats, options);

        expect(result).toMatchObject({ kind: "index", readFrom: "data/published.json" });

        const missing = repository({ "sous.repo.yaml": "recipes: [a]\nindex: data/published.json\n" });

        await expect(readPublishedData(missing.read, formats, options)).rejects.toThrow(/says its index is at 'data\/published.json'/);
    });

    /** `index: tags` hands the manifest back: the caller builds the index from the tags. */
    it("should say a repository publishes through its tags", async () => {
        const repo = repository({ "sous.repo.yaml": "recipes: [a]\nindex: tags\n" });

        expect(await readPublishedData(repo.read, formats, options)).toMatchObject({ kind: "tags", manifestPath: "sous.repo.yaml", manifest: { index: "tags" } });
    });

    /** A root `sous.index.json` is read only when no manifest exists; with neither, the repository is not one. */
    it("should read a root sous.index.json only when there is no manifest", async () => {
        const old = repository({ "sous.index.json": JSON.stringify(index()) });

        expect(await readPublishedData(old.read, formats, options)).toMatchObject({ kind: "index", readFrom: "sous.index.json" });
        expect(old.paths().at(-1)).toBe("sous.index.json");

        const ignored = repository({ "sous.repo.yaml": "recipes: [a]\nindex: tags\n", "sous.index.json": JSON.stringify(index()) });

        expect((await readPublishedData(ignored.read, formats, options)).kind).toBe("tags");
        expect(ignored.paths()).not.toContain("sous.index.json");

        await expect(readPublishedData(repository({}).read, formats, options)).rejects.toBeInstanceOf(NoPublishedDataError);
    });

    /**
     * The ETag of the cached copy goes only to the file it came from; a not-modified answer says the
     * cached copy stands.
     */
    it("should send the cached copy's ETag to its own file and pass a not-modified answer on", async () => {
        const repo = repository({ "sous.repo.yaml": "recipes: [a]\n", "sous.index.json": JSON.stringify(index()) }, { "sous.index.json": '"i1"' });
        const result = await readPublishedData(repo.read, formats, { ...options, etagOf: (path) => (path === "sous.index.json" ? '"i1"' : undefined) });

        expect(result).toEqual({ kind: "not-modified", readFrom: "sous.index.json", etag: '"i1"' });
        expect(repo.reads[0]).toEqual({ path: "sous.repo.yaml" });
    });

    /** A read that fails (rather than finding no file) fails the whole read. */
    it("should fail when a read fails", async () => {
        const read: RepoFileReader = async () => {
            throw new Error("could not connect");
        };

        await expect(readPublishedData(read, formats, options)).rejects.toThrow("could not connect");
    });
});

describe("the text an index read gives the cache", () => {
    /** A published block with an unknown key and a version entry this Sous cannot read. */
    function withUnknowns(): Record<string, unknown> {
        const block = published(index()) as { recipes: Record<string, { versions: Record<string, unknown> }> };

        block.recipes["workflow/alpha"]!.versions["1.5.0"] = { hash: 42, tag: "workflow/alpha@1.5.0" };

        return { ...block, futureKey: { anything: true } };
    }

    /**
     * An index file's text is handed on exactly as served, whatever it holds that this Sous does not
     * read, while the index itself has it left out.
     *
     * sous.index.json served as `{\n    "formatVersion": 1, ... "futureKey": ... }` // -> text is that string
     */
    it("should give an index file's text exactly as served", async () => {
        const text = `${JSON.stringify({ formatVersion: 1, name: "acme", ...withUnknowns() }, null, 4)}\n`;
        const read = await readPublishedData(repository({ "sous.index.json": text }).read, formats, options);

        expect(read).toMatchObject({ kind: "index", text });
        expect(read.kind === "index" ? Object.keys(read.index.recipes["workflow/alpha"]!.versions) : []).toEqual(["1.0.0"]);
    });

    /**
     * An embedded `published:` block, which no file holds on its own, gives the stable JSON of the
     * block as published, before either format left anything out.
     *
     * sous.repo.yaml: { published: { ..., futureKey } } // -> text holds futureKey and version 1.5.0
     */
    it("should give the stable JSON of an embedded index as published", async () => {
        const block = withUnknowns();
        const repo = repository({ "sous.repo.yaml": JSON.stringify({ name: "acme", recipes: ["recipes/workflow/alpha"], published: block }) });
        const read = await readPublishedData(repo.read, formats, options);

        expect(read.kind === "index" && read.text).toBe(stableJsonStringify({ formatVersion: 1, name: "acme", ...block }));
        expect(read.kind === "index" ? Object.keys(read.index.recipes["workflow/alpha"]!.versions) : []).toEqual(["1.0.0"]);
    });
});

describe("followManifest()", () => {
    /**
     * followManifest reads a manifest's text and says where its data is, without reading anything
     * else: here, the default index file beside a manifest in `.sous/`.
     *
     * followManifest(".sous/sous.repo.yaml", "recipes: [a]\n", formats, options);
     * // -> { kind: "file", path: ".sous/sous.index.json" }
     */
    it("should name the index file beside the manifest", () => {
        expect(followManifest(".sous/sous.repo.yaml", "recipes: [a]\n", formats, options)).toMatchObject({ kind: "file", path: ".sous/sous.index.json" });
    });
});
