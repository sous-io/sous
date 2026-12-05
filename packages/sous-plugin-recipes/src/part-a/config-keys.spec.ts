import { describe, expect, it } from "vitest";
import { configKeys, isRepoUrl } from "./config-keys.js";

/** The problems one key's schema finds in a value, each as `path: message`. */
function problems(key: "repos" | "subscriptions" | "versions" | "declinedRecommendations" | "store", value: unknown): string[] {
    const entity = configKeys().find((entry) => entry.id === key)!;
    const result = entity.schema["~standard"].validate(value) as { issues?: ReadonlyArray<{ path?: ReadonlyArray<PropertyKey | { key: PropertyKey }>; message: string }> };

    return (result.issues ?? []).map((issue) => `${(issue.path ?? []).map((part) => String(typeof part === "object" ? part.key : part)).join(".")}: ${issue.message}`);
}

/**
 * The `repos`, `subscriptions` and `store` keys, ported from the old `src/lib/config-schema.spec.ts`
 * ("Repositories keys"): what each accepts, and the plain-language problem each mistake names.
 */
describe("the repos, subscriptions and store config keys", () => {
    /**
     * Entries written by hand or by `sous repo add` and `sous subscribe` validate.
     *
     * repos: { "sous-recipes": { url, provider, alwaysPull, addedAt, addedBy } } // -> no problems
     */
    it("should accept repos, subscriptions and store together", () => {
        expect(
            problems("repos", {
                "sous-recipes": { url: "https://github.com/sous-io/sous-recipes", provider: "github", alwaysPull: false, addedAt: "2026-09-09T14:03:11.482Z", addedBy: "user" },
                local: { url: "/home/me/recipes" },
                ssh: { url: "git@github.com:acme/recipes.git" },
            }),
        ).toEqual([]);
        expect(
            problems("subscriptions", {
                core: { range: "*", prerelease: false },
                "workflow/task-files": { range: "^1.2.0", prerelease: true, alwaysPull: true, addedAt: "2026-09-09T14:03:11.482Z", addedBy: "user", enabled: false },
            }),
        ).toEqual([]);
        expect(problems("store", { maxBytes: 1073741824, freshnessSeconds: 0, watchPollSeconds: 300 })).toEqual([]);
    });

    /**
     * A repo entry needs somewhere to fetch from.
     *
     * repos: { "sous-recipes": {} } // -> "sous-recipes.url: is required; a repository is added by its URL ..."
     */
    it("should require a url on a repo entry", () => {
        expect(problems("repos", { "sous-recipes": {} }).join("\n")).toContain("sous-recipes.url: is required");
        expect(problems("repos", { "sous-recipes": { url: "sous-io/sous-recipes" } }).join("\n")).toContain("sous-recipes.url: must be a repository URL");
        expect(isRepoUrl("https://gitlab.com/a/b/c")).toBe(true);
        expect(isRepoUrl("C:\\recipes")).toBe(true);
    });

    /**
     * An entry that only switches a repository off needs no URL, so a config that switched off a
     * repository sous no longer provides stays valid.
     *
     * repos: { "sous-recipes": { enabled: false } } // -> no problems
     */
    it("should accept a url-less entry that only switches a repository off", () => {
        expect(problems("repos", { "sous-recipes": { enabled: false }, "the-pantry": { enabled: false } })).toEqual([]);
    });

    /**
     * An entry that does not switch the repository off still needs a URL: `enabled: true`, or no
     * `enabled` at all.
     *
     * repos: { acme: { enabled: true } } // -> "acme.url: is required; ... (an entry with 'enabled: false' alone needs none)"
     */
    it("should refuse a url-less entry that leaves the repository switched on", () => {
        expect(problems("repos", { acme: { enabled: true } })).toEqual(["acme.url: is required; a repository is added by its URL (an entry with 'enabled: false' alone needs none)"]);
        expect(problems("repos", { acme: { alwaysPull: true } }).join("\n")).toContain("acme.url: is required");
    });

    /**
     * The sous repository publishes the core recipe and cannot be switched off; the error names
     * the one way to drop core.
     *
     * repos: { sous: { enabled: false } } // -> "sous.enabled: the repository 'sous' publishes the core recipe and cannot be switched off; ..."
     */
    it("should refuse switching the sous repository off, pointing at subscriptions.core.enabled", () => {
        expect(problems("repos", { sous: { enabled: false } })).toEqual([
            'sous.enabled: the repository \'sous\' publishes the core recipe and cannot be switched off; to stop using the core recipe, write { "subscriptions": { "core": { "enabled": false } } } instead',
        ]);
        expect(problems("repos", { sous: { url: "https://github.com/acme/sous-mirror" } })).toEqual([]);
    });

    /**
     * Repo keys are the short names refs use as their `repo:` qualifier.
     *
     * repos: { "Sous Recipes": { url } } // -> "invalid key; a repo name must be lowercase kebab-case"
     */
    it("should refuse a repo key that is not a usable short name", () => {
        expect(problems("repos", { "Sous Recipes": { url: "https://example.com/x" } }).join("\n")).toContain("invalid key; a repo name must be lowercase kebab-case");
    });

    /**
     * A subscription key is a namespace or a namespace and recipe; the range belongs in the entry.
     *
     * subscriptions: { "sous-recipes:workflow": {} } // -> "a subscription key must be a namespace"
     */
    it("should refuse a subscription key carrying a qualifier or a range", () => {
        expect(problems("subscriptions", { "sous-recipes:workflow": {} }).join("\n")).toContain("a subscription key must be a namespace");
        expect(problems("subscriptions", { "workflow/task-files@^1.0.0": {} }).join("\n")).toContain("a subscription key must be a namespace");
    });

    /**
     * The range is checked with npm's own rules.
     *
     * subscriptions: { "workflow/task-files": { range: "latest" } } // -> "workflow/task-files.range: ..."
     */
    it("should refuse a subscription range that is not a range", () => {
        expect(problems("subscriptions", { "workflow/task-files": { range: "latest" } }).join("\n")).toContain("workflow/task-files.range");
    });

    /**
     * Store numbers are whole, and a zero-byte cap is not a cap.
     *
     * store: { maxBytes: 0 } // -> "maxBytes: must be a whole number of bytes, above zero"
     */
    it("should refuse nonsense store settings", () => {
        expect(problems("store", { maxBytes: 0 }).join("\n")).toContain("maxBytes");
        expect(problems("store", { freshnessSeconds: -1 }).join("\n")).toContain("freshnessSeconds");
        expect(problems("store", { watchPollSeconds: 1.5 }).join("\n")).toContain("watchPollSeconds");
        expect(problems("store", { strategyMemorySeconds: -1 }).join("\n")).toContain("strategyMemorySeconds");
        expect(problems("store", { strategyMemorySeconds: 0 })).toEqual([]);
    });

    /**
     * Unknown keys inside an entry are typos, as everywhere else.
     *
     * repos: { "sous-recipes": { url, trusted: true } } // -> "sous-recipes.trusted: Not a known key."
     */
    it("should refuse unknown keys inside a repo, subscription or store entry", () => {
        expect(problems("repos", { "sous-recipes": { url: "https://example.com/x", trusted: true } }).join("\n")).toContain("sous-recipes.trusted: Not a known key.");
        expect(problems("subscriptions", { workflow: { pinned: "1.0.0" } }).join("\n")).toContain("workflow.pinned: Not a known key.");
        expect(problems("store", { maxSize: 10 }).join("\n")).toContain("maxSize: Not a known key.");
    });

    /**
     * `declinedRecommendations` lists recipes and namespaces in canonical form, as a subscription
     * key is written; anything else is named with what to write instead.
     *
     * declinedRecommendations: ["quality/lint-rules", "workflow"] // -> no problems
     * declinedRecommendations: ["acme:quality/x@^1"]              // -> "0: must be a recipe ... or a namespace ..."
     */
    it("should accept declined recipes and namespaces, and refuse anything else", () => {
        expect(problems("declinedRecommendations", ["quality/lint-rules", "workflow"])).toEqual([]);
        expect(problems("declinedRecommendations", ["acme:quality/x@^1"]).join("\n")).toContain("0: must be a recipe ('workflow/task-files') or a namespace ('workflow')");
    });

    /**
     * The `versions` key holds version settings by namespace or recipe key, and a repository entry
     * may hold a range; a bad key, a bad range or an unknown field is named.
     *
     * versions: { workflow: { alwaysPull: true, range: "^1.2.0", prerelease: false } } // -> no problems
     * versions: { "acme:workflow": {} }                                                // -> "acme:workflow: invalid key; ..."
     */
    it("should accept version settings, and name what is wrong with them", () => {
        expect(problems("versions", { workflow: { alwaysPull: true, range: "^1.2.0", prerelease: false }, "workflow/task-files": { range: "*" } })).toEqual([]);
        expect(problems("versions", { "acme:workflow": {} }).join("\n")).toContain("acme:workflow: invalid key; a 'versions' key must be a namespace");
        expect(problems("versions", { workflow: { range: "not a range" } }).join("\n")).toContain("workflow.range: must be a semantic version range");
        expect(problems("versions", { workflow: { enabled: false } })).not.toEqual([]);
        expect(problems("repos", { r: { url: "https://x.example/r", range: "<2.0.0" } })).toEqual([]);
        expect(problems("repos", { r: { url: "https://x.example/r", range: "two" } }).join("\n")).toContain("r.range: must be a semantic version range");
    });
});
