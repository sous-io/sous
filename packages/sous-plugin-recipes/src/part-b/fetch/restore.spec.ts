import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { nullReporter } from "@sous-io/sous-plugin-api";
import { indexFileFormat, stableJsonStringify } from "@sous-io/sous-plugin-formats";
import type { IndexFile } from "@sous-io/sous-plugin-formats/types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RecipesStore, RepositoryHostContext, RepositoryHostEntity } from "../../types.js";
import { IndexCacheCore } from "../index-cache/index-cache.js";
import { IndexReadError } from "../index-cache/read-chain.js";
import { ensureInStore, type RestoreTarget } from "./restore.js";
import { readFormats } from "../../../test/part-b/helpers.js";

const URL = "https://github.com/sous-io/sous-recipes";
const IDENTITY = "github.com/sous-io/sous-recipes";
const HASH = `sha256-${"a".repeat(64)}` as const;

/** The index a fresh SOUS_HOME is seeded with: only the core recipe, and no sidecar. */
const seeded: IndexFile = {
    formatVersion: 1,
    name: "sous-recipes",
    generatedAt: "2026-10-01T00:00:00.000Z",
    generator: "1.0.16",
    namespaces: { core: {} },
    recipes: { "core/sous": { path: "recipes/core/sous", versions: { "1.0.16": { hash: HASH, tag: "core/sous@1.0.16", prerelease: false } } } },
};

/** A host whose every read fails to connect, as with no network. */
const offlineHost: RepositoryHostEntity = {
    id: "github",
    features: [],
    matches: (url: string) => url.startsWith("https://github.com/"),
    canonicalize: () => ({ host: "github.com", owner: "sous-io", name: "sous-recipes", httpsUrl: URL, sshUrl: "git@github.com:sous-io/sous-recipes.git" }),
    readLocation: () => [],
    formatLocator: () => "",
    fetchRecipeTree: async () => {},
    readStrategies: [
        { id: "http", label: "HTTP without token", read: async () => ({ ok: false, reason: "could not connect: Sous could not reach https://raw.githubusercontent.com/x: getaddrinfo ENOTFOUND raw.githubusercontent.com." }) },
        { id: "git", label: "git", read: async () => ({ ok: false, reason: "Could not resolve host: github.com" }) },
    ],
} as unknown as RepositoryHostEntity;

/** A store holding nothing. */
function emptyStore(root: string): RecipesStore {
    return { root, entryDir: () => path.join(root, "entry"), get: async () => undefined } as unknown as RecipesStore;
}

let dir: string;
let core: IndexCacheCore;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "restore-"));
    core = new IndexCacheCore({
        directory: path.join(dir, "_indexes"),
        strategiesFile: path.join(dir, "read-strategies.json"),
        parser: indexFileFormat,
        formats: readFormats(),
        hosts: () => [offlineHost],
        hostContext: () => ({ reporter: nullReporter }) as unknown as RepositoryHostContext,
    });
    // Seeded as a fresh SOUS_HOME is: the index file, no sidecar.
    core.writeIndex(IDENTITY, seeded, stableJsonStringify(seeded));
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("ensureInStore()", () => {
    /**
     * Offline with only the seeded index, a pinned version the seed does not list is reported as
     * the index read that failed, not as a version the repository does not offer (#204 bug 19).
     *
     * ensureInStore(core/sous-skills@0.2.33) // offline
     * // -> throws IndexReadError: "could not read github.com/sous-io/sous-recipes. ... could not connect ..."
     */
    it("should report the failed index read, not a missing version, when the index could not be read", async () => {
        const target: RestoreTarget = {
            key: "core/sous-skills",
            entry: { repo: "sous-recipes", version: "0.2.33", hash: HASH, requestedBy: ["project"], kind: "subscribes" },
            repo: "sous-recipes",
            url: URL,
            identity: IDENTITY,
        };
        const error = await ensureInStore(target, { store: emptyStore(path.join(dir, "store")), cache: core, hosts: [offlineHost], context: { reporter: nullReporter } as unknown as RepositoryHostContext }).then(
            () => expect.unreachable() as never,
            (caught: Error) => caught,
        );

        expect(error.message).not.toContain("does not offer it");
        expect(error).toBeInstanceOf(IndexReadError);
        expect(error.message).toContain("could not read github.com/sous-io/sous-recipes.");
        expect(error.message).toContain("getaddrinfo ENOTFOUND raw.githubusercontent.com");
    });
});

describe("ensureInStore() and retired recipes", () => {
    /** The index upstream serves: `acme/widget` retired, its 0.1.2 kept with its tag. */
    const upstream: IndexFile = {
        ...seeded,
        namespaces: { core: {}, acme: {} },
        retired: {
            "acme/widget": {
                path: "recipes/acme/widget",
                replacements: [{ key: "acme/gadget", declared: "acme/gadget" }],
                versions: { "0.1.2": { hash: HASH, tag: "acme/widget@0.1.2", prerelease: false } },
            },
        },
    };

    /**
     * A recipe its repository retired keeps every version it published, so a lockfile pin to one
     * downloads on a fresh machine from the folder and tag the index records (#80, #230 item 2).
     *
     * ensureInStore(acme/widget@0.1.2) // the index lists it under `retired` only
     * // -> fetchRecipeTree(..., "recipes/acme/widget", "acme/widget@0.1.2", ...), then the store holds it
     */
    it("should download a pinned version of a retired recipe from its tag", async () => {
        const fetched: Array<{ path: string; tag: string }> = [];
        const host = {
            ...offlineHost,
            // A repository released before manifests said where their index is: only a root `sous.index.json`.
            readStrategies: [
                {
                    id: "http",
                    label: "HTTP without token",
                    read: async (request: { path: string }) =>
                        request.path === "sous.index.json" ? { ok: true, text: JSON.stringify(upstream), ref: "HEAD" } : { ok: false, reason: `404: ${request.path}`, status: 404 },
                },
            ],
            fetchRecipeTree: async (_repository: unknown, recipePath: string, tag: string, into: string) => {
                fetched.push({ path: recipePath, tag });
                fs.mkdirSync(into, { recursive: true });
            },
        } as unknown as RepositoryHostEntity;
        const stored: string[] = [];
        const store = {
            ...emptyStore(path.join(dir, "store")),
            put: async (key: { name: string; version: string }) => {
                stored.push(`${key.name}@${key.version}`);

                return { hash: HASH };
            },
        } as unknown as RecipesStore;
        const target: RestoreTarget = {
            key: "acme/widget",
            entry: { repo: "sous-recipes", version: "0.1.2", hash: HASH, requestedBy: ["project"], kind: "subscribes" },
            repo: "sous-recipes",
            url: URL,
            identity: IDENTITY,
        };

        const ensured = await ensureInStore(target, { store, cache: core, hosts: [host], context: { reporter: nullReporter } as unknown as RepositoryHostContext });

        expect(ensured.downloaded).toBe(true);
        expect(fetched).toEqual([{ path: "recipes/acme/widget", tag: "acme/widget@0.1.2" }]);
        expect(stored).toEqual(["widget@0.1.2"]);
    });
});

describe("ensureInStore(): how a recipe is downloaded", () => {
    /** A host that reads the seeded index over HTTP and records each download's options. */
    function recordingHost(calls: Array<{ first?: string; token?: string }>, cloned: string): RepositoryHostEntity {
        return {
            ...offlineHost,
            readStrategies: [{ id: "http-token", label: "HTTP with token", usesToken: true, read: async () => ({ ok: true, text: JSON.stringify(seeded), ref: "HEAD" }) }],
            tokenSources: [{ id: "env", label: "GITHUB_TOKEN", token: async () => ({ value: "ghp-x", source: "GITHUB_TOKEN" }) }],
            fetchRecipeTree: async (_repository: unknown, _path: string, _tag: string, destination: string, _ctx: unknown, options: { first?: string; token?: { value: string } } = {}) => {
                calls.push({ ...(options.first === undefined ? {} : { first: options.first }), ...(options.token === undefined ? {} : { token: options.token.value }) });
                fs.mkdirSync(destination, { recursive: true });

                return { url: cloned };
            },
        } as unknown as RepositoryHostEntity;
    }

    /** A store that accepts every download. */
    function acceptingStore(root: string): RecipesStore {
        return { root, entryDir: () => path.join(root, "entry"), get: async () => undefined, put: async () => ({ version: "1.0.16", hash: HASH }) } as unknown as RecipesStore;
    }

    const target: RestoreTarget = {
        key: "core/sous",
        entry: { repo: "sous-recipes", version: "1.0.16", hash: HASH, requestedBy: ["project"], kind: "subscribes" },
        repo: "sous-recipes",
        url: URL,
        identity: IDENTITY,
    };

    /**
     * The token sous found is handed to the download (#213), and the clone URL that worked is
     * remembered and tried first by the next download (#230 item 10).
     *
     * // first download: token "ghp-x", no first URL; it cloned over SSH
     * // second download: first "git@github.com:sous-io/sous-recipes.git"
     */
    it("should hand the token to the download and try the clone URL that worked first next time", async () => {
        const calls: Array<{ first?: string; token?: string }> = [];
        const ssh = "git@github.com:sous-io/sous-recipes.git";
        const host = recordingHost(calls, ssh);
        const deps = { store: acceptingStore(path.join(dir, "store")), cache: core, hosts: [host], context: { reporter: nullReporter } as unknown as RepositoryHostContext };

        await ensureInStore(target, deps);
        await ensureInStore(target, deps);

        expect(calls).toEqual([{ token: "ghp-x" }, { first: ssh, token: "ghp-x" }]);
        expect(JSON.parse(fs.readFileSync(path.join(dir, "read-strategies.json"), "utf8"))[IDENTITY].download).toMatchObject({ url: ssh });
    });
});
