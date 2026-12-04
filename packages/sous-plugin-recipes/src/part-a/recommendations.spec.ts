import type { Context } from "@sous-io/sous-plugin-api";
import type { IndexFile, IndexRecommendation, Lockfile } from "@sous-io/sous-plugin-formats/types";
import { describe, expect, it } from "vitest";
import { markNew, outstandingRecommendations, stillOutstanding } from "./recommendations.js";

const ACME = "github.com/acme/recipes";

/** A locked recipe of the acme repository. */
function locked(version: string, requestedBy: string[], kind: "subscribes" | "depends" = "subscribes") {
    return { repo: "acme", version, hash: "sha256-x", requestedBy, kind } as Lockfile["recipes"][string];
}

/** The acme index, publishing each recipe at the given versions with the given recommendations. */
function indexOf(recipes: Record<string, Record<string, IndexRecommendation[] | undefined>>): IndexFile {
    return {
        formatVersion: 1,
        namespaces: {},
        recipes: Object.fromEntries(
            Object.entries(recipes).map(([key, versions]) => [
                key,
                {
                    path: key,
                    versions: Object.fromEntries(
                        Object.entries(versions).map(([version, recommends]) => [version, { hash: "sha256-x", tag: `${key}@${version}`, ...(recommends === undefined ? {} : { recommends }) }]),
                    ),
                },
            ]),
        ),
    } as unknown as IndexFile;
}

/** The lockfile: quality/review subscribed, quality/lib a library it depends on. */
const lock: Lockfile = {
    formatVersion: 1,
    repos: { acme: { url: "https://github.com/acme/recipes", identity: ACME } },
    recipes: {
        "quality/review": locked("1.1.0", ["project"]),
        "quality/lib": locked("1.0.0", ["quality/review"], "depends"),
    },
} as unknown as Lockfile;

const REVIEW_RECOMMENDS: IndexRecommendation[] = [
    { key: "quality/coverage", declared: "quality/coverage", range: "^1.0.0", reason: "\u001b[31mFinds\u001b[0m untested\nchanges." },
    { key: "workflow", declared: "workflow" },
    { key: "other/tool", repo: "github.com/other/recipes", declared: "github://other/recipes/other/tool@^2", range: "^2" },
    { key: "quality/lint-rules", declared: "quality/lint-rules", range: "^0.3.0" },
    { key: "quality/lib", declared: "quality/lib" },
];

/**
 * A context holding the config values and the services the owner reads.
 *
 * @param config - `subscriptions`, `declinedRecommendations` and `repos` as the config would hold them.
 * @param index - The cached acme index.
 * @param active - The active recipe entities by key, for the manifest fallback.
 */
function contextOf(config: Record<string, unknown>, index: IndexFile, active: Record<string, { version: string; manifest: object }> = {}): Context {
    const values: Record<string, unknown> = { repos: { acme: { url: "https://github.com/acme/recipes" } }, ...config };
    const services: Record<string, unknown> = {
        "recipes.index-cache": { cached: (repo: string) => (repo === "acme" ? { index } : undefined) },
        "refs.locations": { identity: (url: string) => (url.includes("acme") ? ACME : "github.com/other/recipes") },
        "recipes.active": { get: (key: string) => active[key] },
        "recipes.declarations": {
            of: (source: { subscribes: string[] }) =>
                source.subscribes.map((written) => {
                    const [namespace, name] = written.split("/");

                    return { declared: written, kind: "subscribes", named: name !== undefined, ref: name === undefined ? { kind: "namespace", name: namespace } : { kind: "recipe", name, namespace: { kind: "namespace", name: namespace } } };
                }),
        },
        "refs.format": { key: (ref: { name: string; namespace?: { name: string } }) => `${ref.namespace?.name}/${ref.name}` },
    };

    return {
        config: { get: (key: string) => values[key] },
        services: { get: (name: string) => services[name], has: (name: string) => name in services },
    } as unknown as Context;
}

describe("outstandingRecommendations()", () => {
    /**
     * Each recommendation of a subscribed recipe is offered once, with the ref the project
     * subscribes with; a declined one, the recipe itself and a recipe the project holds already (even as a library) are left out.
     *
     * // quality/review recommends quality/coverage, workflow, other/tool, quality/lint-rules (declined), quality/lib (held as a library)
     * outstandingRecommendations(ctx, { lock });
     * // -> quality/coverage (acme:quality/coverage), workflow (acme:workflow), other/tool (its locator)
     */
    it("should list the recommendations the project has not answered, with the ref to subscribe with", () => {
        const ctx = contextOf({ subscriptions: { "quality/review": {} }, declinedRecommendations: ["quality/lint-rules"] }, indexOf({ "quality/review": { "1.1.0": REVIEW_RECOMMENDS } }));

        expect(outstandingRecommendations(ctx, { lock })).toEqual([
            { target: "quality/coverage", ref: "acme:quality/coverage", repo: "acme", identity: ACME, recommendedBy: "quality/review", reason: "Finds untested changes." },
            { target: "workflow", ref: "acme:workflow", repo: "acme", identity: ACME, recommendedBy: "quality/review" },
            { target: "other/tool", ref: "github://other/recipes/other/tool@^2", identity: "github.com/other/recipes", recommendedBy: "quality/review" },
        ]);
    });

    /**
     * A recipe held only through `depends` is a library and recommends nothing to the project.
     *
     * // quality/lib (a depends) recommends lib/extra -> nothing offered
     */
    it("should not offer the recommendations of a recipe held only through depends", () => {
        const ctx = contextOf({ subscriptions: { "quality/review": {} } }, indexOf({ "quality/review": { "1.1.0": [] }, "quality/lib": { "1.0.0": [{ key: "lib/extra", declared: "lib/extra" }] } }));

        expect(outstandingRecommendations(ctx, { lock })).toEqual([]);
    });

    /**
     * A target the project subscribes to is not offered, and a namespace subscription covers every
     * recipe in it.
     *
     * // subscriptions: quality/review, quality -> quality/coverage covered, workflow and other/tool offered
     */
    it("should leave out a target the project subscribes to, directly or through its namespace", () => {
        const ctx = contextOf({ subscriptions: { "quality/review": {}, quality: {}, workflow: { enabled: false } } }, indexOf({ "quality/review": { "1.1.0": REVIEW_RECOMMENDS } }));

        expect(outstandingRecommendations(ctx, { lock }).map((entry) => entry.target)).toEqual(["other/tool"]);
    });

    /**
     * When the index records no recommendations for the pinned version, the active recipe's
     * manifest says what it recommends.
     *
     * // index: quality/review 1.1.0 has no `recommends`; its manifest lists quality/coverage
     * // -> quality/coverage, subscribed with acme:quality/coverage
     */
    it("should read the active manifest when the index records no recommendations", () => {
        const ctx = contextOf({ subscriptions: { "quality/review": {} } }, indexOf({ "quality/review": { "1.1.0": undefined } }), {
            "quality/review": { version: "1.1.0", manifest: { recommends: [{ ref: "quality/coverage", reason: "Pairs well." }] } },
        });

        expect(outstandingRecommendations(ctx, { lock })).toEqual([
            { target: "quality/coverage", ref: "acme:quality/coverage", repo: "acme", identity: ACME, recommendedBy: "quality/review", reason: "Pairs well." },
        ]);
    });

    /**
     * `from` narrows the recommenders to the recipes a new subscription brought, and `subscriptions`
     * counts one a dry run would add.
     */
    it("should narrow to the given recommenders and count extra subscriptions", () => {
        const ctx = contextOf({ subscriptions: {} }, indexOf({ "quality/review": { "1.1.0": REVIEW_RECOMMENDS } }));

        expect(outstandingRecommendations(ctx, { lock })).toEqual([]);
        expect(outstandingRecommendations(ctx, { lock, subscriptions: ["quality/review"], from: new Set(["other/recipe"]) })).toEqual([]);
        expect(outstandingRecommendations(ctx, { lock, subscriptions: ["quality/review"], from: new Set(["quality/review"]) })).toHaveLength(4);
    });
});

describe("markNew()", () => {
    /**
     * A recommendation the pinned version did not make is marked new.
     *
     * // before: quality/review 1.0.0 recommends workflow; after: 1.1.0 recommends workflow and quality/coverage
     * // -> quality/coverage new, workflow not
     */
    it("should mark what a recipe's new version recommends that its pinned version did not", () => {
        const index = indexOf({ "quality/review": { "1.0.0": [{ key: "workflow", declared: "workflow" }], "1.1.0": REVIEW_RECOMMENDS } });
        const ctx = contextOf({ subscriptions: { "quality/review": {} } }, index);
        const before = { ...lock, recipes: { ...lock.recipes, "quality/review": locked("1.0.0", ["project"]) } } as Lockfile;
        const marked = markNew(ctx, outstandingRecommendations(ctx, { lock }), before);

        expect(marked.map((entry) => [entry.target, entry.new === true])).toEqual([
            ["quality/coverage", true],
            ["workflow", false],
            ["other/tool", true],
            ["quality/lint-rules", true],
        ]);
    });
});

describe("stillOutstanding()", () => {
    /** A target subscribed to or declined since it was found is no longer outstanding. */
    it("should say whether a target is still unanswered", () => {
        const ctx = contextOf({ subscriptions: { workflow: {} }, declinedRecommendations: ["quality/lint-rules"] }, indexOf({}));

        expect(stillOutstanding(ctx, "workflow/task-files")).toBe(false);
        expect(stillOutstanding(ctx, "quality/lint-rules")).toBe(false);
        expect(stillOutstanding(ctx, "quality/coverage")).toBe(true);
    });
});
