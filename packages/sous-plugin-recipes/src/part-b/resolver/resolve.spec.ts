import { describe, expect, it } from "vitest";
import type { ConfigError } from "@sous-io/sous-plugin-api";
import type { IndexFile, IndexVersion } from "@sous-io/sous-plugin-formats/types";
import type { RefLocation, SousRef } from "@sous-io/sous-plugin-refs/types";
import { indexDependencyLists, isConfirmedByRecord, NoVersionSatisfiesError, pickVersion, proposeRepoName, resolveWanted, settleBrowsed, settleVersions, UnknownRefError, wantedOf, type DependencyLists, type ResolveContext, type WantedRequest } from "./resolve.js";
import { heldBackMessage, PinnedFormatError, PinnedRequirementError, PinnedUnreadableError, type VersionUsability } from "./usability.js";

const HASH = `sha256-${"d".repeat(64)}` as const;

type Versions = Record<string, Partial<IndexVersion>>;

function index(name: string, recipes: Record<string, Versions>, paths: Record<string, string> = {}): IndexFile {
    const namespaces: IndexFile["namespaces"] = {};

    for (const key of Object.keys(recipes)) {
        namespaces[key.split("/")[0]] = {};
    }

    return {
        formatVersion: 1,
        name,
        generatedAt: "2026-01-01T00:00:00.000Z",
        generator: "0.2.34",
        namespaces,
        recipes: Object.fromEntries(
            Object.entries(recipes).map(([key, versions]) => [
                key,
                {
                    path: paths[key] ?? `recipes/${key}`,
                    versions: Object.fromEntries(Object.entries(versions).map(([version, entry]) => [version, { hash: HASH, tag: `${key}@${version}`, prerelease: false, ...entry }])),
                },
            ]),
        ),
    };
}

function location(owner: string, repo: string): RefLocation {
    return { provider: "fake", host: "fake.test", repoPath: `${owner}/${repo}`, identity: `fake.test/${owner}/${repo}`, url: `https://fake.test/${owner}/${repo}` };
}

/**
 * A stand-in for `refs.resolver` from `manifest`: `ns/name@range`, `ns`, `repo:ns/name`,
 * `https://fake.test/<owner>/<repo>/ns/name`, `https://fake.test/<owner>/<repo>/tree/<path>`, and
 * alternatives separated by `||` for a ref that reads several ways.
 */
function parse(written: string): SousRef[] {
    return written.split("||").map((one) => parseOne(one.trim()));
}

function parseOne(written: string): SousRef {
    const url = /^https:\/\/fake\.test\/([^/]+)\/([^/]+)\/(.*)$/.exec(written);

    if (url) {
        const where = location(url[1], url[2]);

        if (url[3].startsWith("tree/")) {
            const [path, range] = url[3].slice(5).split("@");

            return { kind: "repo", location: where, browsed: path, ...(range ? { range } : {}) };
        }

        const [namespace, name] = url[3].split("/");

        return name === undefined
            ? { kind: "namespace", name: namespace, repo: { kind: "repo", location: where } }
            : { kind: "recipe", name, namespace: { kind: "namespace", name: namespace, repo: { kind: "repo", location: where } } };
    }

    const colon = written.indexOf(":");
    const repo = colon === -1 ? undefined : written.slice(0, colon);
    const rest = colon === -1 ? written : written.slice(colon + 1);
    const [path, range] = rest.split("@");
    const [namespace, name] = path.split("/");
    const repoRef = repo === undefined ? {} : { repo: { kind: "repo" as const, name: repo } };

    return name === undefined
        ? { kind: "namespace", name: namespace, ...repoRef }
        : { kind: "recipe", name, namespace: { kind: "namespace", name: namespace, ...repoRef }, ...(range ? { range } : {}) };
}

/** A context over indexes and manifests (keyed `key@version`). */
function context(indexes: Record<string, IndexFile>, manifests: Record<string, DependencyLists> = {}, extra: Partial<ResolveContext> = {}): ResolveContext {
    return {
        indexes: new Map(Object.entries(indexes)),
        repos: Object.fromEntries(Object.keys(indexes).map((name) => [name, { url: `https://fake.test/owner/${name}`, identity: `fake.test/owner/${name}` }])),
        loadManifest: (recipe) => manifests[`${recipe.key}@${recipe.version}`],
        parseDependency: parse,
        usability: usability(),
        ...extra,
    };
}

/** Which versions a Sous at `sousVersion` can use, with the versions each index left out, by repository then key. */
function usability(sousVersion = "1.8.3", leftOut: Record<string, Record<string, string[]>> = {}, skipSousVersionChecks = false): VersionUsability {
    return {
        sousVersion,
        skipSousVersionChecks,
        leftOut: (repo, key) => leftOut[repo]?.[key] ?? [],
        allLeftOut: (repos) => [...repos].flatMap((repo) => Object.entries(leftOut[repo] ?? {}).flatMap(([key, versions]) => versions.map((version) => ({ repo, key, version })))),
    };
}

const project = (namespace: string, name?: string, extra: Partial<WantedRequest> = {}): WantedRequest => ({ namespace, ...(name ? { name } : {}), requestedBy: "project", ...extra });

describe("resolveWanted: versions", () => {
    it("should pick the highest published version satisfying the range", async () => {
        const result = await resolveWanted([project("w", "a", { range: "^1" })], context({ acme: index("acme", { "w/a": { "1.0.0": {}, "1.4.0": {}, "2.0.0": {} } }) }));

        expect(result.resolved).toHaveLength(1);
        expect(result.resolved[0]).toMatchObject({ key: "w/a", version: "1.4.0", repo: "acme", identity: "fake.test/owner/acme", tag: "w/a@1.4.0", kind: "subscribes", requestedBy: ["project"] });
    });

    it("should satisfy every range asked of a recipe at once", async () => {
        const acme = index("acme", { "w/a": { "1.0.0": {}, "1.4.0": {} }, "w/b": { "1.0.0": {} } });
        const result = await resolveWanted([project("w", "a", { range: "^1" }), project("w", "b")], context({ acme }, { "w/b@1.0.0": { depends: ["w/a@<1.2.0"], subscribes: [] } }));
        const a = result.resolved.find((recipe) => recipe.key === "w/a");

        expect(a?.version).toBe("1.0.0");
        expect(a?.requestedBy).toEqual(["project", "w/b"]);
        expect(a?.ranges).toEqual([
            { range: "^1", requestedBy: "project", kind: "subscribes" },
            { range: "<1.2.0", requestedBy: "w/b", kind: "depends" },
        ]);
    });

    it("should leave prereleases out unless the request opts in", async () => {
        const acme = index("acme", { "w/a": { "1.0.0": {}, "1.1.0-beta.1": { prerelease: true } } });

        expect((await resolveWanted([project("w", "a")], context({ acme }))).resolved[0].version).toBe("1.0.0");
        expect((await resolveWanted([project("w", "a", { prerelease: true })], context({ acme }))).resolved[0].version).toBe("1.1.0-beta.1");
    });

    it("should hold a kept version while every range allows it", async () => {
        const acme = index("acme", { "w/a": { "1.0.0": {}, "1.4.0": {} } });

        expect((await resolveWanted([project("w", "a")], context({ acme }, {}, { keep: { "w/a": "1.0.0" } }))).resolved[0].version).toBe("1.0.0");
        expect((await resolveWanted([project("w", "a", { range: ">1.0.0" })], context({ acme }, {}, { keep: { "w/a": "1.0.0" } }))).resolved[0].version).toBe("1.4.0");
    });

    it("should explain when no version satisfies the ranges", () => {
        const entry = index("acme", { "w/a": { "1.0.0": {} } }).recipes["w/a"];

        expect(() => pickVersion("w/a", entry, [{ range: "^2", requestedBy: "project" }], false)).toThrow(/No published version of 'w\/a' satisfies/);
    });
});

describe("resolveWanted: the project's version settings", () => {
    const settings = (ranges: Record<string, string>, prerelease: string[] = []): ResolveContext["projectSettings"] =>
        (key) => ({ range: ranges[key] ?? "*", rangeFrom: `the 'versions' entry for '${key}'`, prerelease: prerelease.includes(key) });

    /**
     * resolveWanted should let the project's range setting replace the range of the project's own
     * request, so the most specific setting wins over a namespace subscription's range.
     *
     * // the namespace 'w' is subscribed at ^2; the project's setting for w/a says ^1
     * resolveWanted([project("w", undefined, { range: "^2" })], ...).resolved; // w/a at 1.4.0
     */
    it("should give the project's own request the project's range", async () => {
        const acme = index("acme", { "w/a": { "1.0.0": {}, "1.4.0": {}, "2.0.0": {} } });
        const result = await resolveWanted([project("w", undefined, { range: "^2" })], context({ acme }, {}, { projectSettings: settings({ "w/a": "^1" }) }));

        expect(result.resolved[0]).toMatchObject({ key: "w/a", version: "1.4.0", ranges: [{ range: "^1", requestedBy: "project", kind: "subscribes" }] });
    });

    /**
     * resolveWanted should limit a recipe held only by another recipe to the project's range, with
     * that holder's own range applying on top.
     *
     * // w/b depends on w/a@>=1.0.0; the project's setting for w/a is <2.0.0
     * resolveWanted([project("w", "b")], ...).resolved; // w/a at 1.4.0, not 2.0.0
     */
    it("should limit a dependency to the project's range, under its holder's range", async () => {
        const acme = index("acme", { "w/a": { "1.0.0": {}, "1.4.0": {}, "2.0.0": {} }, "w/b": { "1.0.0": {} } });
        const manifests = { "w/b@1.0.0": { depends: ["w/a@>=1.0.0"], subscribes: [] } };
        const result = await resolveWanted([project("w", "b")], context({ acme }, manifests, { projectSettings: settings({ "w/a": "<2.0.0" }) }));

        expect(result.resolved.find((recipe) => recipe.key === "w/a")?.version).toBe("1.4.0");
    });

    /**
     * resolveWanted should name the project's range, and where it came from, when no published
     * version satisfies it, and should let a prerelease setting bring prereleases in.
     *
     * // the project's setting for w/a is ^3; acme publishes 1.0.0 only
     * // -> "No published version of 'w/a' satisfies the range ^3, which the 'versions' entry for 'w/a' sets."
     */
    it("should name the project's range when nothing satisfies it, and honor its prerelease setting", async () => {
        const acme = index("acme", { "w/a": { "1.0.0": {}, "1.1.0-beta.1": { prerelease: true } } });

        await expect(resolveWanted([project("w", "a")], context({ acme }, {}, { projectSettings: settings({ "w/a": "^3" }) }))).rejects.toThrow(
            "No published version of 'w/a' satisfies the range ^3, which the 'versions' entry for 'w/a' sets.",
        );
        expect((await resolveWanted([project("w", "a")], context({ acme }, {}, { projectSettings: settings({}, ["w/a"]) }))).resolved[0]?.version).toBe("1.1.0-beta.1");
    });
});

describe("resolveWanted: finding recipes", () => {
    it("should refuse a ref published by more than one repository, naming the qualified forms", async () => {
        const indexes = { acme: index("acme", { "w/a": { "1.0.0": {} } }), other: index("other", { "w/a": { "1.0.0": {} } }) };

        await expect(resolveWanted([project("w", "a")], context(indexes))).rejects.toMatchObject({
            message: expect.stringMatching(/published by more than one added repository: acme, other/),
            details: expect.arrayContaining(["  acme:w/a", "  other:w/a"]),
        });
    });

    it("should resolve a qualified ref in the repository it names", async () => {
        const indexes = { acme: index("acme", { "w/a": { "1.0.0": {} } }), other: index("other", { "w/a": { "2.0.0": {} } }) };
        const result = await resolveWanted([project("w", "a", { repo: "other" })], context(indexes));

        expect(result.resolved[0]).toMatchObject({ repo: "other", version: "2.0.0" });
    });

    /**
     * A ref nobody publishes throws an UnknownRefError naming the repositories searched, and says
     * whether their indexes were cached copies or checked just now. It never tells the user to add a
     * repository the ref already names.
     *
     * // indexes: acme (a cached copy)
     * resolveWanted([w/zz]) // -> "None of this project's repositories publishes the recipe 'w/zz'."
     * //    "Searched the copies of these indexes that sous already had: acme."
     */
    it("should name the repositories searched for a ref nobody publishes", async () => {
        const acme = { acme: index("acme", { "w/a": { "1.0.0": {} } }) };
        const missing = resolveWanted([project("w", "zz")], context(acme));

        await expect(missing).rejects.toBeInstanceOf(UnknownRefError);
        await expect(missing).rejects.toMatchObject({
            what: "recipe",
            message: "None of this project's repositories publishes the recipe 'w/zz'.",
            details: expect.arrayContaining([
                "Searched the copies of these indexes that sous already had: acme.",
                "Check the spelling, or run 'sous repo search zz' to look for it. If a repository this project has not added publishes it, add that one with 'sous repo add <url>'.",
            ]),
        });
        await expect(resolveWanted([project("nope")], context({}))).rejects.toThrow(/namespace 'nope'/);
    });

    /**
     * After the indexes were read upstream, the error says they were checked just now; a qualified
     * ref is not told to add the repository it already names.
     *
     * resolveWanted([acme:w/zz], { checkedNow: {acme} }) // -> "Checked just now: acme."
     */
    it("should say the indexes were checked just now, and not suggest adding a named repository", async () => {
        const acme = { acme: index("acme", { "w/a": { "1.0.0": {} } }), other: index("other", {}) };
        const error = await resolveWanted([project("w", "zz", { repo: "acme" })], { ...context(acme), checkedNow: new Set(["acme"]) }).catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(UnknownRefError);
        expect((error as UnknownRefError).details).toEqual([
            "Checked just now: acme.",
            "Could not be checked just now, so the copies of their indexes that sous already had were searched: other.",
            "The repository 'acme' publishes: w/a.",
            "Check the spelling, or run 'sous repo search zz' to look for it.",
        ]);
    });

    it("should expand a namespace into every recipe in it, applying its range to each", async () => {
        const acme = index("acme", { "core/a": { "0.2.33": {}, "0.2.34": {} }, "core/b": { "0.2.34": {}, "0.3.0": {} } });
        const result = await resolveWanted([project("core", undefined, { range: "0.2.34" })], context({ acme }));

        expect(result.resolved.map((recipe) => `${recipe.key}@${recipe.version}`)).toEqual(["core/a@0.2.34", "core/b@0.2.34"]);
    });
});

/** `acme` with `w/a` published and `w/old` retired at 1.2.0. */
function withRetired(): IndexFile {
    const acme = index("acme", { "w/a": { "1.0.0": {} } });

    return { ...acme, retired: { "w/old": { path: "recipes/w/old", versions: { "1.2.0": { hash: HASH, tag: "w/old@1.2.0", prerelease: false } } } } };
}

describe("resolveWanted: retired recipes", () => {
    /**
     * A subscription or a dependency that names a retired recipe still resolves to the versions it
     * published, so updating the lockfile does not fail on it (#80).
     */
    it("should resolve a retired recipe named directly", async () => {
        const result = await resolveWanted([project("w", "old")], context({ acme: withRetired() }));

        expect(result.resolved.map((recipe) => `${recipe.key}@${recipe.version}`)).toEqual(["w/old@1.2.0"]);
    });

    /** A namespace holds what its repository publishes now, so it never reaches a retired recipe. */
    it("should leave a retired recipe out of its namespace", async () => {
        const result = await resolveWanted([project("w")], context({ acme: withRetired() }));

        expect(result.resolved.map((recipe) => recipe.key)).toEqual(["w/a"]);
    });

    /** A recipe one repository publishes wins over the same name another repository retired. */
    it("should prefer a published recipe over a retired one of the same name elsewhere", async () => {
        const other = index("other", { "w/old": { "2.0.0": {} } });
        const result = await resolveWanted([project("w", "old")], context({ acme: withRetired(), other }));

        expect(result.resolved[0]).toMatchObject({ key: "w/old", repo: "other", version: "2.0.0" });
    });
});

describe("resolveWanted: dependencies", () => {
    it("should resolve a sibling dependency in the declaring recipe's repository, as a build dependency", async () => {
        const indexes = { acme: index("acme", { "w/a": { "1.0.0": {} }, "lib/x": { "1.0.0": {} } }), other: index("other", { "lib/x": { "9.0.0": {} } }) };
        const result = await resolveWanted([project("w", "a", { repo: "acme" })], context(indexes, { "w/a@1.0.0": { depends: ["lib/x"], subscribes: [] } }));
        const lib = result.resolved.find((recipe) => recipe.key === "lib/x");

        expect(lib).toMatchObject({ repo: "acme", version: "1.0.0", kind: "depends", requestedBy: ["w/a"] });
    });

    /**
     * A dependency the index records with a range asks for that range (ADR 0023): a sibling named with
     * no range was recorded as the same major it was released with.
     *
     * w/a@1.0.0 records { lib/x: { range: "^1.1.0" } }, lib/x publishes 1.0.0, 1.9.0, 2.0.0
     * // -> lib/x 1.9.0
     */
    it("should ask for the range the index recorded for a dependency", async () => {
        const acme = index("acme", {
            "w/a": { "1.0.0": { dependencies: { "lib/x": { range: "^1.1.0", declared: "lib/x", kind: "depends" } } } },
            "lib/x": { "1.0.0": {}, "1.9.0": {}, "2.0.0": {} },
        });
        const result = await resolveWanted([project("w", "a")], context({ acme }, { "w/a@1.0.0": { depends: ["lib/x"], subscribes: [] } }));

        expect(result.resolved.find((recipe) => recipe.key === "lib/x")).toMatchObject({ version: "1.9.0", ranges: [{ range: "^1.1.0", requestedBy: "w/a" }] });
    });

    /**
     * An entry written before ADR 0023 records the exact version that release resolved. It is read as
     * the same major from that version on, never as that version alone.
     *
     * w/a@1.0.0 records { lib/x: { version: "1.1.0" } }, written "lib/x" // -> lib/x 1.9.0, not 1.0.0 or 2.0.0
     */
    it("should read a recorded exact version as the same major from that version on", async () => {
        const acme = index("acme", {
            "w/a": { "1.0.0": { dependencies: { "lib/x": { version: "1.1.0" } } } },
            "lib/x": { "1.0.0": {}, "1.1.0": {}, "1.9.0": {}, "2.0.0": {} },
        });
        const result = await resolveWanted([project("w", "a")], context({ acme }, { "w/a@1.0.0": { depends: ["lib/x"], subscribes: [] } }));

        expect(result.resolved.find((recipe) => recipe.key === "lib/x")?.version).toBe("1.9.0");
    });

    /**
     * A recorded exact version is further limited by the range its manifest entry declared.
     *
     * records { lib/x: { version: "1.1.0" } }, written "lib/x@~1.1.0" // -> lib/x 1.1.5
     */
    it("should limit a recorded exact version by the declared range", async () => {
        const acme = index("acme", {
            "w/a": { "1.0.0": { dependencies: { "lib/x": { version: "1.1.0", declared: "lib/x@~1.1.0", kind: "depends" } } } },
            "lib/x": { "1.0.0": {}, "1.1.0": {}, "1.1.5": {}, "1.9.0": {} },
        });
        const result = await resolveWanted([project("w", "a")], context({ acme }, { "w/a@1.0.0": { depends: ["lib/x@~1.1.0"], subscribes: [] } }));

        expect(result.resolved.find((recipe) => recipe.key === "lib/x")?.version).toBe("1.1.5");
    });

    /**
     * gh-220: two subscriptions whose releases recorded different exact versions of a shared recipe.
     * Every declared range allows the newest, so resolving them together takes it for both, with no
     * refusal.
     *
     * house@1.0.1 records sub-agent-delegation 1.1.1; github-projects@1.1.3 records 1.1.2
     * // -> house 1.0.1, github-projects 1.1.3, sub-agent-delegation 1.1.2
     */
    it("should give two subscriptions one shared version every recorded dependency allows", async () => {
        const sad = "workflow/sub-agent-delegation";
        const recipes = index("sous-recipes", {
            "omakase/house": {
                "1.0.0": { dependencies: { [sad]: { version: "1.1.1" } } },
                "1.0.1": { dependencies: { [sad]: { version: "1.1.1", declared: sad, kind: "subscribes" } }, depends: [], subscribes: [sad] },
            },
            "workflow/github-projects": {
                "1.1.2": { dependencies: { [sad]: { version: "1.1.1" } } },
                "1.1.3": { dependencies: { [sad]: { version: "1.1.2", declared: `${sad}@^1.0.0`, kind: "depends" } }, depends: [`${sad}@^1.0.0`], subscribes: [] },
            },
            [sad]: { "1.1.0": {}, "1.1.1": {}, "1.1.2": { depends: [], subscribes: [] } },
        });
        const result = await resolveWanted([project("omakase", "house"), project("workflow", "github-projects")], context({ "sous-recipes": recipes }));

        expect(Object.fromEntries(result.resolved.map((recipe) => [recipe.key, recipe.version]))).toEqual({
            "omakase/house": "1.0.1",
            "workflow/github-projects": "1.1.3",
            [sad]: "1.1.2",
        });
        expect(result.resolved.find((recipe) => recipe.key === sad)?.ranges).toEqual([
            { range: "^1.1.1", requestedBy: "omakase/house", kind: "subscribes" },
            { range: "^1.1.2", requestedBy: "workflow/github-projects", kind: "depends" },
        ]);
    });

    /**
     * Two holders whose ranges no published version satisfies at once are a conflict, reported with
     * each holder and its range.
     *
     * w/a needs lib/x@~1.1.0, w/b needs lib/x@^1.2.0 // -> NoVersionSatisfiesError naming both
     */
    it("should report two holders no version satisfies, naming each and its range", async () => {
        const acme = index("acme", {
            "w/a": { "1.0.0": { depends: [], subscribes: ["lib/x@~1.1.0"] } },
            "w/b": { "1.0.0": { depends: [], subscribes: ["lib/x@^1.2.0"] } },
            "lib/x": { "1.1.0": {}, "1.2.0": {} },
        });
        const resolving = resolveWanted([project("w", "a"), project("w", "b")], context({ acme }));

        await expect(resolving).rejects.toBeInstanceOf(NoVersionSatisfiesError);
        await expect(resolving).rejects.toMatchObject({
            key: "lib/x",
            ranges: [
                { range: "~1.1.0", requestedBy: "w/a" },
                { range: "^1.2.0", requestedBy: "w/b" },
            ],
        });
    });

    it("should read what a recipe declares from its index entry when its files are not here", async () => {
        const acme = index("acme", { "w/a": { "1.0.0": { depends: [], subscribes: ["w/b"] } }, "w/b": { "1.0.0": {} } });
        const result = await resolveWanted([project("w", "a")], context({ acme }));

        expect(result.resolved.find((recipe) => recipe.key === "w/b")).toMatchObject({ kind: "subscribes", requestedBy: ["w/a"] });
        expect(result.unreadable).toEqual(["w/b"]);
    });

    it("should report a recipe whose dependencies cannot be read at all", async () => {
        const result = await resolveWanted([project("w", "a")], context({ acme: index("acme", { "w/a": { "1.0.0": {} } }) }));

        expect(result.unreadable).toEqual(["w/a"]);
    });

    it("should return a qualifier naming an untrusted repository as a missing repository", async () => {
        const result = await resolveWanted([project("w", "a", { repo: "ghost", written: "ghost:w/a" })], context({}));

        expect(result.missingRepos).toEqual([{ name: "ghost", requiredBy: [{ ref: "ghost:w/a", requestedBy: "project" }] }]);
    });

    it("should return a dependency on an untrusted repository by location, with a proposed name", async () => {
        const acme = index("acme", { "w/a": { "1.0.0": {} } });
        const result = await resolveWanted([project("w", "a")], context({ acme }, { "w/a@1.0.0": { depends: ["https://fake.test/someone/acme/lib/x"], subscribes: [] } }));

        expect(result.missingRepos).toEqual([
            {
                name: "acme-2",
                url: "https://fake.test/someone/acme",
                identity: "fake.test/someone/acme",
                provider: "fake",
                requiredBy: [{ ref: "https://fake.test/someone/acme/lib/x", requestedBy: "w/a" }],
            },
        ]);
    });

    it("should match a dependency by location to a trusted repository whatever its short name", async () => {
        const indexes = { acme: index("acme", { "w/a": { "1.0.0": {} } }), mirror: index("mirror", { "lib/x": { "1.0.0": {} } }) };
        const result = await resolveWanted([project("w", "a")], context(indexes, { "w/a@1.0.0": { depends: ["https://fake.test/owner/mirror/lib/x"], subscribes: [] } }));

        expect(result.resolved.find((recipe) => recipe.key === "lib/x")?.repo).toBe("mirror");
    });

    it("should report a cycle without failing", async () => {
        const acme = index("acme", { "w/a": { "1.0.0": {} }, "w/b": { "1.0.0": {} } });
        const result = await resolveWanted(
            [project("w", "a")],
            context({ acme }, { "w/a@1.0.0": { depends: ["w/b"], subscribes: [] }, "w/b@1.0.0": { depends: ["w/a"], subscribes: [] } }),
        );

        expect(result.cycles).toEqual([["w/a", "w/b", "w/a"]]);
        expect(result.resolved.map((recipe) => recipe.key)).toEqual(["w/a", "w/b"]);
    });

    it("should drop what a replaced version declared once a later holder narrows the version", async () => {
        const acme = index("acme", {
            "w/a": { "1.0.0": {}, "2.0.0": {} },
            "w/b": { "1.0.0": {} },
            "w/only-in-a2": { "1.0.0": {} },
        });
        const result = await resolveWanted(
            [project("w", "a"), project("w", "b")],
            context({ acme }, { "w/a@2.0.0": { depends: ["w/only-in-a2"], subscribes: [] }, "w/a@1.0.0": { depends: [], subscribes: [] }, "w/b@1.0.0": { depends: ["w/a@^1"], subscribes: [] } }),
        );

        expect(result.resolved.map((recipe) => `${recipe.key}@${recipe.version}`)).toEqual(["w/a@1.0.0", "w/b@1.0.0"]);
        expect(result.resolved[0].requestedBy).toEqual(["project", "w/b"]);
    });

    it("should settle a dependency that reads several ways by what the release recorded", async () => {
        const acme = index("acme", { "w/a": { "1.0.0": { dependencies: { "lib/x": {} } } }, "lib/x": { "1.0.0": {} }, "other/y": { "1.0.0": {} } });
        const result = await resolveWanted([project("w", "a")], context({ acme }, { "w/a@1.0.0": { depends: ["lib/x || other/y"], subscribes: [] } }));

        expect(result.resolved.map((recipe) => recipe.key)).toEqual(["lib/x", "w/a"]);
    });

    it("should refuse a dependency that reads several ways with nothing to settle it", async () => {
        const acme = index("acme", { "w/a": { "1.0.0": {} }, "lib/x": { "1.0.0": {} }, "other/y": { "1.0.0": {} } });

        await expect(resolveWanted([project("w", "a")], context({ acme }, { "w/a@1.0.0": { depends: ["lib/x || other/y"], subscribes: [] } }))).rejects.toThrow(/can be read 2 ways/);
    });

    it("should settle a browsed folder path to the recipe whose folder holds it", async () => {
        const indexes = { acme: index("acme", { "w/a": { "1.0.0": {} } }), lib: index("lib", { "tools/x": { "1.0.0": {}, "2.0.0": {} } }, { "tools/x": "recipes/tools/x" }) };
        const result = await resolveWanted([project("w", "a", { repo: "acme" })], context(indexes, { "w/a@1.0.0": { depends: ["https://fake.test/owner/lib/tree/main/recipes/tools/x/skills@^1"], subscribes: [] } }));

        expect(result.resolved.find((recipe) => recipe.key === "tools/x")).toMatchObject({ repo: "lib", version: "1.0.0" });
    });
});

describe("helpers", () => {
    it("should propose a short name from an identity, unique among those in use", () => {
        expect(proposeRepoName({}, "github.com/acme/recipes")).toBe("recipes");
        expect(proposeRepoName({ recipes: 1, "recipes-2": 1 }, "github.com/acme/recipes")).toBe("recipes-3");
    });

    it("should settle a browsed path to the deepest recipe, else to a namespace", () => {
        const acme = index("acme", { "w/a": { "1.0.0": {} }, "w/b": { "1.0.0": {} } });

        expect(settleBrowsed("main/recipes/w/a/skills/x.md", acme)).toEqual([{ namespace: "w", name: "a" }]);
        expect(settleBrowsed("main/recipes/w", acme)).toEqual([{ namespace: "w" }]);
        expect(settleBrowsed("main/elsewhere", acme)).toEqual([]);
    });

    it("should read declared lists from an index version only when it records them", () => {
        expect(indexDependencyLists(undefined)).toBeUndefined();
        expect(indexDependencyLists({ hash: HASH, tag: "t", prerelease: false })).toBeUndefined();
        expect(indexDependencyLists({ hash: HASH, tag: "t", prerelease: false, subscribes: ["x"] })).toEqual({ depends: [], subscribes: ["x"] });
    });

    it("should confirm a reading by what a release recorded", () => {
        expect(isConfirmedByRecord(parseOne("lib/x"), { "lib/x": {} })).toBe(true);
        expect(isConfirmedByRecord(parseOne("lib"), { "lib/x": {} })).toBe(true);
        expect(isConfirmedByRecord(parseOne("https://fake.test/o/r/lib/x"), { "lib/x": {} })).toBe(false);
        expect(isConfirmedByRecord(parseOne("https://fake.test/o/r/lib/x"), { "lib/x": { repo: "fake.test/o/r" } })).toBe(true);
    });

    it("should turn refs into wanted parts", () => {
        expect(wantedOf(parseOne("acme:w/a@^1"))).toEqual({ namespace: "w", name: "a", range: "^1", repo: "acme" });
        expect(wantedOf({ kind: "envVar", name: "X" })).toBeUndefined();
    });
});

describe("resolveWanted: versions pinned for one holder (ADR 0023, decisions 4 and 5)", () => {
    /**
     * Two libraries each need an exact, different version of a recipe they reach only through
     * `depends`. No version fits both, so each gets the version it needs: one shares the recipe's
     * version, the other is pinned on its own.
     *
     * w/one depends lib/base@1.0.0, w/two depends lib/base@2.0.0
     * // -> lib/base 2.0.0, pinned at 1.0.0 for w/one
     */
    it("should pin each of two libraries that need incompatible versions of a depends-only recipe", async () => {
        const acme = index("acme", {
            "w/one": { "1.0.0": { depends: ["lib/base@1.0.0"], subscribes: [] } },
            "w/two": { "1.0.0": { depends: ["lib/base@2.0.0"], subscribes: [] } },
            "lib/base": { "1.0.0": { hash: `sha256-${"1".repeat(64)}`, depends: [], subscribes: [] }, "2.0.0": { hash: `sha256-${"2".repeat(64)}`, depends: [], subscribes: [] } },
        });
        const result = await resolveWanted([project("w", "one"), project("w", "two")], context({ acme }));
        const base = result.resolved.find((recipe) => recipe.key === "lib/base");

        expect(base).toMatchObject({ version: "2.0.0", hash: `sha256-${"2".repeat(64)}`, kind: "depends", requestedBy: ["w/one", "w/two"] });
        expect(base?.pins).toEqual([{ holder: "w/one", version: "1.0.0", hash: `sha256-${"1".repeat(64)}`, tag: "lib/base@1.0.0", declares: { depends: [], subscribes: [] } }]);
    });

    /**
     * A recipe the project subscribes to has one version; a library whose range allows it shares it,
     * and a library whose range does not is pinned on its own, at the newest version its range allows.
     *
     * project subscribes lib/base@^1.2, w/fits depends ^1.0.0, w/old depends <1.1.0
     * // -> lib/base 1.2.0 shared by project and w/fits, pinned at 1.0.5 for w/old
     */
    it("should share a subscribed version with each depends holder it fits, and pin the rest", async () => {
        const acme = index("acme", {
            "w/fits": { "1.0.0": { depends: ["lib/base@^1.0.0"], subscribes: [] } },
            "w/old": { "1.0.0": { depends: ["lib/base@<1.1.0"], subscribes: [] } },
            "lib/base": { "1.0.0": {}, "1.0.5": {}, "1.2.0": {}, "2.0.0": {} },
        });
        const result = await resolveWanted([project("lib", "base", { range: "^1.2" }), project("w", "fits"), project("w", "old")], context({ acme }));
        const base = result.resolved.find((recipe) => recipe.key === "lib/base");

        expect(base).toMatchObject({ version: "1.2.0", kind: "subscribes" });
        expect(base?.pins?.map((pin) => [pin.holder, pin.version])).toEqual([["w/old", "1.0.5"]]);
    });

    /**
     * A version pinned for one holder declares dependencies of its own; they are resolved too, held
     * by the recipe whose pinned version needs them.
     *
     * lib/base@1.0.0 (pinned for w/one) depends lib/helper; lib/base@2.0.0 depends on nothing
     * // -> lib/helper resolved, held by lib/base
     */
    it("should resolve what a pinned version depends on", async () => {
        const acme = index("acme", {
            "w/one": { "1.0.0": { depends: ["lib/base@1.0.0"], subscribes: [] } },
            "w/two": { "1.0.0": { depends: ["lib/base@2.0.0"], subscribes: [] } },
            "lib/base": { "1.0.0": { depends: ["lib/helper"], subscribes: [] }, "2.0.0": { depends: [], subscribes: [] } },
            "lib/helper": { "1.0.0": {} },
        });
        const result = await resolveWanted([project("w", "one"), project("w", "two")], context({ acme }));

        expect(result.resolved.find((recipe) => recipe.key === "lib/helper")).toMatchObject({ version: "1.0.0", requestedBy: ["lib/base"], kind: "depends" });
    });

    /**
     * A holder's own pin is kept while its range allows it, the way the shared version is.
     *
     * keepPins { lib/base: { w/old: "1.0.0" } } // -> pinned at 1.0.0, not the newer 1.0.5
     */
    it("should keep a holder's locked pin while its range allows it", async () => {
        const acme = index("acme", {
            "w/old": { "1.0.0": { depends: ["lib/base@<1.1.0"], subscribes: [] } },
            "lib/base": { "1.0.0": {}, "1.0.5": {}, "1.2.0": {} },
        });
        const result = await resolveWanted([project("lib", "base", { range: "^1.2" }), project("w", "old")], context({ acme }, {}, { keepPins: { "lib/base": { "w/old": "1.0.0" } } }));

        expect(result.resolved.find((recipe) => recipe.key === "lib/base")?.pins?.map((pin) => pin.version)).toEqual(["1.0.0"]);
    });
});

describe("settleVersions()", () => {
    const entry = index("acme", { "lib/base": { "1.0.0": {}, "2.0.0": {}, "3.0.0": {} } }).recipes["lib/base"]!;

    /**
     * One version fitting every holder is the only one; nobody is pinned on their own.
     *
     * settleVersions(key, entry, [^1 || ^2 (depends), ^2 (depends)]) // -> { version: "2.0.0", pins: {} }
     */
    it("should give every holder one version when one fits them all", () => {
        expect(
            settleVersions("lib/base", entry, [
                { range: "^1 || ^2", requestedBy: "w/a", kind: "depends" },
                { range: "^2", requestedBy: "w/b", kind: "depends" },
            ], false),
        ).toEqual({ version: "2.0.0", pins: {} });
    });

    /**
     * With every holder reaching it through `depends`, the shared version is the one the most
     * holders' ranges allow, and a tie goes to the newest.
     *
     * a: 1.0.0, b: 1.0.0, c: 3.0.0 // -> 1.0.0 shared, c pinned at 3.0.0
     * a: 1.0.0, c: 3.0.0           // -> 3.0.0 shared (the tie goes to the newest), a pinned at 1.0.0
     */
    it("should share the version most depends holders allow, the newest on a tie", () => {
        expect(
            settleVersions("lib/base", entry, [
                { range: "1.0.0", requestedBy: "w/a", kind: "depends" },
                { range: "1.0.0", requestedBy: "w/b", kind: "depends" },
                { range: "3.0.0", requestedBy: "w/c", kind: "depends" },
            ], false),
        ).toEqual({ version: "1.0.0", pins: { "w/c": "3.0.0" } });
        expect(
            settleVersions("lib/base", entry, [
                { range: "1.0.0", requestedBy: "w/a", kind: "depends" },
                { range: "3.0.0", requestedBy: "w/c", kind: "depends" },
            ], false),
        ).toEqual({ version: "3.0.0", pins: { "w/a": "1.0.0" } });
    });

    /**
     * Among the versions the most holders allow, the kept one stays.
     *
     * a: 1.0.0, c: 3.0.0, kept 1.0.0 // -> 1.0.0 shared, c pinned at 3.0.0
     */
    it("should keep the locked shared version when it is among those the most holders allow", () => {
        expect(
            settleVersions("lib/base", entry, [
                { range: "1.0.0", requestedBy: "w/a", kind: "depends" },
                { range: "3.0.0", requestedBy: "w/c", kind: "depends" },
            ], false, "1.0.0"),
        ).toEqual({ version: "1.0.0", pins: { "w/c": "3.0.0" } });
    });

    /**
     * Two holders reaching the recipe through `subscribes` that no version satisfies are a conflict,
     * and the error names only them: a depends holder is never part of it.
     *
     * project 1.0.0, w/s subscribes 2.0.0, w/d depends 3.0.0 // -> NoVersionSatisfiesError
     */
    it("should report subscribes holders that no version satisfies", () => {
        const settling = (): unknown =>
            settleVersions("lib/base", entry, [
                { range: "1.0.0", requestedBy: "project", kind: "subscribes" },
                { range: "2.0.0", requestedBy: "w/s", kind: "subscribes" },
                { range: "3.0.0", requestedBy: "w/d", kind: "depends" },
            ], false);

        expect(settling).toThrow(NoVersionSatisfiesError);

        try {
            settling();
        } catch (error) {
            expect((error as NoVersionSatisfiesError).ranges.map((range) => range.requestedBy)).toEqual(["project", "w/s"]);
        }
    });
});

describe("resolveWanted: the project's own recipes as holders", () => {
    /**
     * resolveWanted should keep what one of the project's own recipes requests (`outsideHolders`),
     * with that recipe as the holder, and what it depends on in turn; without it, the request is
     * dropped as unreachable.
     *
     * request w/a for tooling/x (a project recipe); w/a depends on w/b
     * // -> w/a requestedBy ["tooling/x"], w/b requestedBy ["w/a"]
     */
    it("should keep a project recipe's requests, held by it", async () => {
        const acme = index("acme", { "w/a": { "1.0.0": {} }, "w/b": { "1.0.0": {} } });
        const request: WantedRequest = { namespace: "w", name: "a", requestedBy: "tooling/x", kind: "depends" };
        const manifests = { "w/a@1.0.0": { depends: ["w/b"], subscribes: [] } };

        const kept = await resolveWanted([request], context({ acme }, manifests, { outsideHolders: new Set(["tooling/x"]) }));

        expect(kept.resolved.map((recipe) => [recipe.key, recipe.requestedBy, recipe.kind])).toEqual([
            ["w/a", ["tooling/x"], "depends"],
            ["w/b", ["w/a"], "depends"],
        ]);
        expect((await resolveWanted([request], context({ acme }, manifests))).resolved).toEqual([]);
    });
});

describe("resolveWanted: versions this Sous cannot use", () => {
    const lint = (versions: Versions) => ({ pantry: index("pantry", { "tooling/lint": versions }) });
    const wanted = (range?: string) => project("tooling", "lint", range === undefined ? {} : { range });

    /**
     * resolveWanted should leave out a version whose `requires.sous` excludes the running Sous, take
     * the newest it can use, and return the version it held back with the reason.
     *
     * 1.3.2 and 1.4.0 (requires >=1.9.0), on Sous 1.8.3
     * // -> 1.3.2, held back: "tooling/lint 1.4.0 requires Sous >=1.9.0; using tooling/lint 1.3.2, instead. ..."
     */
    it("should hold back a version whose requires.sous excludes this Sous", async () => {
        const result = await resolveWanted([wanted()], context(lint({ "1.3.2": {}, "1.4.0": { requires: { sous: ">=1.9.0" } } })));

        expect(result.resolved[0]!.version).toBe("1.3.2");
        expect(result.heldBack?.map(heldBackMessage)).toEqual([
            'tooling/lint 1.4.0 requires Sous >=1.9.0; using tooling/lint 1.3.2, instead. Run "sous upgrade" to use tooling/lint 1.4.0.',
        ]);
    });

    /**
     * resolveWanted should leave out a version whose manifest is in a newer Recipe Manifest Format
     * than this Sous reads, saying which format the version taken instead uses.
     *
     * 1.3.2 and 1.4.0 (manifestFormatVersion 3), on Sous 1.8.3 reading Recipe Manifest Format 1
     * // -> 1.3.2, held back with the format sentence
     */
    it("should hold back a version whose manifest format is newer than this Sous reads", async () => {
        const result = await resolveWanted([wanted()], context(lint({ "1.3.2": {}, "1.4.0": { manifestFormatVersion: 3 } })));

        expect(result.resolved[0]!.version).toBe("1.3.2");
        expect(result.heldBack?.map(heldBackMessage)).toEqual([
            "tooling/lint 1.4.0 uses Recipe Manifest Format Version 3. The version of Sous you're running (1.8.3) only supports Recipe Manifest Format up to Version 1. " +
                'Using tooling/lint 1.3.2, instead; it is the most recent version of that recipe that this Sous can read (Recipe Manifest Format Version 1). Run "sous upgrade" to use tooling/lint 1.4.0.',
        ]);
    });

    /**
     * resolveWanted should treat a version its index left out as unreadable as one it cannot use,
     * and return it among the versions left out of the indexes it read.
     *
     * 1.4.0 published, 1.5.0 left out of the index
     * // -> 1.4.0, held back: "tooling/lint 1.5.0 is published in a form ... cannot read; using tooling/lint 1.4.0, instead. ..."
     */
    it("should hold back a version its index left out as unreadable", async () => {
        const result = await resolveWanted([wanted()], context(lint({ "1.4.0": {} }), {}, { usability: usability("1.8.3", { pantry: { "tooling/lint": ["1.5.0"] } }) }));

        expect(result.resolved[0]!.version).toBe("1.4.0");
        expect(result.heldBack?.map(heldBackMessage)).toEqual([
            'tooling/lint 1.5.0 is published in a form this version of Sous (1.8.3) cannot read; using tooling/lint 1.4.0, instead. Run "sous upgrade" to use tooling/lint 1.5.0.',
        ]);
        expect(result.leftOut).toEqual([{ repo: "pantry", key: "tooling/lint", version: "1.5.0" }]);
    });

    /**
     * resolveWanted should say nothing about a version it cannot use that no range allows, or that is
     * older than the version taken.
     *
     * range ^1, 2.0.0 requires >=1.9.0 // -> 1.3.2, nothing held back
     */
    it("should hold back nothing when the unusable version is out of range", async () => {
        const result = await resolveWanted([wanted("^1")], context(lint({ "1.3.2": {}, "2.0.0": { requires: { sous: ">=1.9.0" } } })));

        expect(result.resolved[0]!.version).toBe("1.3.2");
        expect(result.heldBack).toBeUndefined();
    });

    /**
     * resolveWanted should stop for a recipe when no version this Sous can use is in range, naming
     * the newest version in range and what it needs.
     *
     * only 1.4.0 (requires >=1.9.0) // -> NoUsableVersionError
     */
    it("should stop when no version in range is usable, naming the newest and what it needs", async () => {
        await expect(resolveWanted([wanted()], context(lint({ "1.4.0": { requires: { sous: ">=1.9.0" } } })))).rejects.toThrow(
            'tooling/lint 1.4.0 requires Sous >=1.9.0, and no version of tooling/lint that this version of Sous (1.8.3) can use satisfies what was asked for. Run "sous upgrade" to use tooling/lint 1.4.0.',
        );
    });

    /**
     * resolveWanted should not let `requires.sous` hold a version back while Sous version checks are
     * skipped; an unreadable manifest format still does.
     *
     * skip on: 1.4.0 (requires >=1.9.0) is taken; 1.5.0 (format 3) is still held back
     */
    it("should take a version whose requires.sous excludes this Sous while the checks are skipped", async () => {
        const versions = lint({ "1.3.2": {}, "1.4.0": { requires: { sous: ">=1.9.0" } }, "1.5.0": { manifestFormatVersion: 3 } });
        const result = await resolveWanted([wanted()], context(versions, {}, { usability: usability("1.8.3", {}, true) }));

        expect(result.resolved[0]!.version).toBe("1.4.0");
        expect(result.heldBack?.map((held) => [held.version, held.reason.kind])).toEqual([["1.5.0", "manifest-format"]]);
    });

    /**
     * resolveWanted should stop when the version kept for the lockfile is one this Sous cannot use,
     * with the pinned-version message, of the class that fits the reason.
     *
     * keep 1.4.0 (requires >=1.9.0) // -> PinnedRequirementError
     * keep 1.4.0 (format 3)         // -> PinnedFormatError
     * keep 1.5.0 (left out)         // -> PinnedUnreadableError
     */
    it("should stop when a kept version is one this Sous cannot use", async () => {
        const requires = lint({ "1.3.2": {}, "1.4.0": { requires: { sous: ">=1.9.0" } }, "1.4.1": {} });

        await expect(resolveWanted([wanted()], context(requires, {}, { keep: { "tooling/lint": "1.4.0" } }))).rejects.toBeInstanceOf(PinnedRequirementError);
        await expect(resolveWanted([wanted()], context(lint({ "1.4.0": { manifestFormatVersion: 3 } }), {}, { keep: { "tooling/lint": "1.4.0" } }))).rejects.toBeInstanceOf(PinnedFormatError);
        await expect(
            resolveWanted([wanted()], context(lint({ "1.4.0": {} }), {}, { keep: { "tooling/lint": "1.5.0" }, usability: usability("1.8.3", { pantry: { "tooling/lint": ["1.5.0"] } }) })),
        ).rejects.toBeInstanceOf(PinnedUnreadableError);
    });

    /**
     * resolveWanted should move a pinned version this Sous cannot use up to a newer one it can use,
     * and never down: with only older usable versions, it stops.
     *
     * pinned 1.4.0 (requires >=1.9.0), 1.4.1 usable // -> 1.4.1
     * pinned 1.4.0 (requires >=1.9.0), only 1.3.2 usable // -> PinnedRequirementError
     */
    it("should move a pinned unusable version up, and never down", async () => {
        const pinned = { pinned: { "tooling/lint": "1.4.0" } };
        const up = await resolveWanted([wanted()], context(lint({ "1.3.2": {}, "1.4.0": { requires: { sous: ">=1.9.0" } }, "1.4.1": {} }), {}, pinned));

        expect(up.resolved[0]!.version).toBe("1.4.1");
        await expect(resolveWanted([wanted()], context(lint({ "1.3.2": {}, "1.4.0": { requires: { sous: ">=1.9.0" } } }), {}, pinned))).rejects.toBeInstanceOf(PinnedRequirementError);
    });

    /**
     * The pinned-version error should carry the maintainer's message, and leave out the choice to skip
     * the checks when the pinned version cannot be read.
     */
    it("should word the pinned-version error with its choices", async () => {
        const error = await resolveWanted([wanted()], context(lint({ "1.4.0": { requires: { sous: ">=1.9.0" } } }), {}, { keep: { "tooling/lint": "1.4.0" } })).then(() => undefined, (caught: unknown) => caught as ConfigError);

        expect([error!.message, ...error!.details].join("\n")).toBe(
            [
                "tooling/lint is pinned at 1.4.0 for this project, via the project lockfile. That recipe requires Sous >=1.9.0; your current version of Sous (1.8.3) does not meet the requirement.",
                "Before Sous can build configs for this project, you must do one of the following:",
                "",
                "  1. Update Sous to >=1.9.0 using the `sous upgrade` command (recommended)",
                "  2. Disable Sous version dependency checks by adding `--skip-sous-version-checks`",
                "  3. Remove the recipe from the project or via an override config.",
            ].join("\n"),
        );

        const unreadable = await resolveWanted([wanted()], context(lint({ "1.4.0": { manifestFormatVersion: 3 } }), {}, { keep: { "tooling/lint": "1.4.0" } })).then(() => undefined, (caught: unknown) => caught as ConfigError);

        expect([unreadable!.message, ...unreadable!.details].join("\n")).toBe(
            [
                "tooling/lint is pinned at 1.4.0 for this project, via the project lockfile. That version uses Recipe Manifest Format Version 3, and your current version of Sous (1.8.3) only supports Recipe Manifest Format up to Version 1.",
                "Before Sous can build configs for this project, you must do one of the following:",
                "",
                "  1. Update Sous to a newer version using the `sous upgrade` command (recommended)",
                "  2. Remove the recipe from the project or via an override config.",
            ].join("\n"),
        );
    });

    /**
     * resolveWanted should resolve every other recipe of an index that left one version out: the gap
     * fails nothing.
     *
     * pantry publishes tooling/lint 1.4.0 and tooling/fmt 2.0.0; tooling/lint 1.5.0 was left out
     * // -> both resolve
     */
    it("should resolve the other recipes of an index with one unreadable version", async () => {
        const pantry = index("pantry", { "tooling/lint": { "1.4.0": {} }, "tooling/fmt": { "2.0.0": {} } });
        const result = await resolveWanted(
            [wanted(), project("tooling", "fmt")],
            context({ pantry }, {}, { usability: usability("1.8.3", { pantry: { "tooling/lint": ["1.5.0"] } }) }),
        );

        expect(result.resolved.map((recipe) => `${recipe.key}@${recipe.version}`)).toEqual(["tooling/fmt@2.0.0", "tooling/lint@1.4.0"]);
    });
});
