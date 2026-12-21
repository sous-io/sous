import { IntentOutputs, isSousErrorOfKind, scriptedPrompter, type BuiltConfig, type JsonObject, type Prompter } from "@sous-io/sous-plugin-api";
import type { IndexFile, Lockfile } from "@sous-io/sous-plugin-formats/types";
import { describe, expect, it, vi } from "vitest";
import { builtConfig, context, memoryLock, memoryManaged, serviceReader, shortRefs } from "../../../test/part-a/helpers.js";
import type { CachedIndex, RecipeRequest, RecipesIndexCache, RecipesResolver, ResolvedRecipe, ResolveOptions } from "../../types.js";
import { Trust } from "../trust.js";
import { showNamespace, showRecipe } from "./catalog.js";
import { addRepo, listRepos, removeRepo, searchRepos } from "./repo.js";
import { addSubscription, laterSetters, listSubscriptions, registerSubscriptionIntents, removeSubscription, toggleSubscription, updateSubscriptions } from "./subscription.js";
import { planUpdate } from "../update-plan.js";
import { subscriptionToggleOutputs, updatePlanOutputs } from "./subscription-outputs.js";
import { NoVersionSatisfiesError, resolveWanted, wantedOf } from "../../part-b/resolver/resolve.js";
import { PinnedRequirementError, sousVersionFacts } from "../../part-b/resolver/usability.js";
import { ChangesService } from "../../part-b/published/changes-service.js";

const hash = "sha256-aa" as const;

function index(recipes: Record<string, string[]>, variables: Record<string, string[]> = {}): IndexFile {
    const namespaces = Object.fromEntries([...new Set(Object.keys(recipes).map((key) => key.split("/")[0]!))].map((namespace) => [namespace, { description: `The ${namespace} namespace` }]));

    return {
        formatVersion: 1,
        name: "r",
        generatedAt: "2026-01-01T00:00:00Z",
        generator: "0.2.34",
        namespaces,
        recipes: Object.fromEntries(
            Object.entries(recipes).map(([key, versions]) => [
                key,
                {
                    path: key,
                    description: `About ${key}`,
                    versions: Object.fromEntries(
                        versions.map((version) => [
                            version,
                            {
                                hash,
                                tag: `${key}@${version}`,
                                prerelease: false,
                                variables: (variables[`${key}@${version}`] ?? []).map((name) => ({ name, type: "string", prompt: name, description: `The ${name}`, example: "x", required: true, secret: false, scope: "shared" })),
                            },
                        ]),
                    ),
                },
            ]),
        ),
    } as IndexFile;
}

/** A resolver that picks the newest version an index offers, or the kept one, for the recipes a ref names. */
function fakeResolver(indexes: Map<string, IndexFile>, missingRepos: RecipeRequest[] = []): RecipesResolver & { calls: RecipeRequest[][] } {
    const calls: RecipeRequest[][] = [];

    return {
        calls,
        async resolve(requests: readonly RecipeRequest[], options: ResolveOptions = {}) {
            calls.push([...requests]);

            const resolved: ResolvedRecipe[] = [];
            const pool = options.indexes ?? indexes;

            for (const request of requests) {
                for (const [repo, file] of pool) {
                    for (const [key, recipe] of Object.entries(file.recipes)) {
                        const [namespace, name] = key.split("/") as [string, string];
                        const named = request.ref.kind === "namespace" ? request.ref.name === namespace : request.ref.name === name && request.ref.namespace?.name === namespace;

                        if (!named) {
                            continue;
                        }

                        const versions = Object.keys(recipe.versions).sort();
                        const version = options.keep?.[key] ?? versions[versions.length - 1]!;

                        resolved.push({
                            key,
                            namespace,
                            name,
                            repo,
                            identity: `github.com/acme/${repo}`,
                            version,
                            hash,
                            tag: `${key}@${version}`,
                            path: key,
                            kind: "subscribes",
                            requestedBy: [request.requestedBy],
                            ranges: [],
                            prerelease: false,
                            variables: recipe.versions[version]?.variables ?? [],
                        });
                    }
                }
            }

            return { resolved, missingRepos: missingRepos.length > 0 ? [{ name: "extra", url: "https://github.com/acme/extra", requiredBy: [] }] : [], unreadable: [], cycles: [] };
        },
        resolveSubscriptions: async () => ({ resolved: [], missingRepos: [], unreadable: [], cycles: [] }),
        subscriptionRequest: () => {
            throw new Error("set by setup()");
        },
        reachable: () => [],
    };
}

function fakeIndexCache(indexes: Map<string, IndexFile>, failing: string[] = []): RecipesIndexCache {
    const cached = (repo: string): CachedIndex | undefined => {
        const file = indexes.get(repo);

        return file === undefined ? undefined : { repo, index: file, source: "cache", meta: { url: "", identity: `github.com/acme/${repo}`, fetchedAt: "", lastCheckedAt: "2026-01-02T00:00:00Z", hash } };
    };

    return {
        get: async (repo) => {
            if (failing.includes(repo)) {
                throw new Error(`${repo} is offline`);
            }

            return { ...cached(repo)!, source: "network" };
        },
        fetchUpstream: async (target) => {
            if (failing.includes(target.name)) {
                throw new Error(`${target.name} is offline`);
            }

            return indexes.get(target.name)!;
        },
        ensureInStore: async () => {
            throw new Error("not used here");
        },
        getAll: async () => ({ indexes: [], failed: [] }),
        cached,
        isFresh: () => true,
        meta: (repo) => cached(repo)?.meta,
        firstStaleNotice: () => true,
        forget: async () => {},
        inDryRun: () => false,
        dryRunDirectory: () => undefined,
    };
}

const locations = {
    identity: (url: string) => url.replace(/^https:\/\//, "").toLowerCase(),
    identityOf: (repository: { host: string; owner: string; name: string }) => `${repository.host}/${repository.owner}/${repository.name}`.toLowerCase(),
    canonicalize: (url: string) => {
        const [host, owner, name] = url.replace(/^https:\/\//, "").split("/") as [string, string, string];

        return { host, owner, name, httpsUrl: url, sshUrl: "" };
    },
    hostFor: () => ({ id: "github" }),
    hosts: () => [{ id: "github" }, { id: "gitlab" }, { id: "local" }, { id: "gitea" }],
    host: (id: string) => (["github", "gitlab", "local", "gitea"].includes(id) ? { id } : undefined),
};

interface Setup {
    data?: JsonObject;
    lock?: Lockfile;
    indexes?: Record<string, IndexFile>;
    managed?: Record<string, JsonObject>;
    layers?: Record<string, string[]>;
    failing?: string[];
    missing?: boolean;
    services?: Record<string, unknown>;
    entities?: Record<string, Array<{ id: string }>>;
}

/**
 * A stand-in for `recipe-answers.asking` and `recipe-answers.definitions`: `hold` records what it was
 * asked and when, then either fails (as a question nobody can answer does) or holds one answer whose
 * `write` is recorded.
 */
function askingStandIn(events: string[], fails?: Error) {
    return {
        "recipe-answers.definitions": { listSync: () => [], combine: (variables: unknown[]) => variables },
        "recipe-answers.asking": {
            hold: vi.fn(async (variables: Array<{ key: string }>, input: { within: readonly string[]; answer?: readonly string[] }) => {
                events.push(`ask ${variables.map((variable) => variable.key).join(",")} within ${input.within.join(",")}${input.answer === undefined ? "" : ` answer ${input.answer.join(",")}`}`);

                if (fails !== undefined) {
                    throw fails;
                }

                return { outputs: IntentOutputs.of({ answered: [] }), empty: false, write: async () => void events.push("write answers") };
            }),
        },
    };
}

function setup(options: Setup = {}) {
    const indexes = new Map(Object.entries(options.indexes ?? { r: index({ "workflow/task-files": ["1.0.0", "1.1.0"], "workflow/reviews": ["0.1.0"], "tools/helper": ["2.0.0"] }) }));
    const managed = memoryManaged(options.managed ?? {});
    const lock = memoryLock(options.lock ?? { formatVersion: 1, repos: {}, recipes: {} });
    const refs = shortRefs();
    const resolver = fakeResolver(indexes, options.missing === true ? [{} as RecipeRequest] : []);
    const services: Record<string, unknown> = {
        "confd.managed": managed,
        "recipes.lock": lock,
        "recipes.index-cache": fakeIndexCache(indexes, options.failing),
        "recipes.resolver": resolver,
        "refs.resolver": refs.resolver,
        "refs.format": refs.format,
        "refs.locations": locations,
        "refs.picker": { pick: vi.fn(async (matches: unknown[]) => matches[0]) },
        ...options.services,
    };
    const data = options.data ?? { repos: { r: { url: "https://github.com/acme/r" } }, subscriptions: {} };
    const reader = serviceReader(services);
    const config: BuiltConfig = builtConfig(data, {
        services,
        ...(options.layers === undefined ? {} : { layers: options.layers }),
        ...(options.entities === undefined ? {} : { entities: options.entities }),
    });

    services["recipes.trust"] = new Trust(config, reader);
    services["recipes.changes"] = new ChangesService({ services: reader });
    // The request a configured subscription makes, read the way the real resolver reads it.
    resolver.subscriptionRequest = (key: string): RecipeRequest => {
        const entry = ((data.subscriptions ?? {}) as Record<string, { range?: string; prerelease?: boolean }>)[key] ?? {};

        return {
            ref: refs.format.parseNamedRef(key, "config"),
            ...(entry.range === undefined ? {} : { range: entry.range }),
            ...(entry.prerelease === true ? { prerelease: true } : {}),
            requestedBy: "project",
            kind: "subscribes",
        };
    };

    return { config, managed, lock, resolver, services };
}

const pinned: Lockfile = {
    formatVersion: 1,
    repos: { r: { url: "https://github.com/acme/r", identity: "github.com/acme/r" } },
    recipes: {
        "workflow/task-files": { repo: "r", version: "1.0.0", hash, requestedBy: ["project"], kind: "subscribes" },
        "tools/helper": { repo: "r", version: "2.0.0", hash, requestedBy: ["workflow/task-files"], kind: "depends" },
    },
};

describe("subscription.disable and subscription.enable", () => {
    /** Disabling overwrites only `enabled` in conf.d/510, keeping every other field. */
    it("should switch a subscription off, keeping its other fields and its pins", async () => {
        const { config, managed, lock } = setup({
            data: { repos: { r: { url: "https://github.com/acme/r" } }, subscriptions: { "workflow/task-files": { range: "^1.0.0" } } },
            managed: { "510-subscriptions.jsonc": { subscriptions: { "workflow/task-files": { range: "^1.0.0", addedBy: "user" } } } },
            lock: pinned,
        });
        const ctx = context(config, { intents: ["build"] });
        const result = await toggleSubscription({ ref: "workflow/task-files", noBuild: true }, ctx, false);

        expect(result).toMatchObject({ key: "workflow/task-files", enabled: false, changed: true, file: "/project/.sous/conf.d/510-subscriptions.jsonc" });
        expect(managed.files["510-subscriptions.jsonc"]).toEqual({ subscriptions: { "workflow/task-files": { range: "^1.0.0", addedBy: "user", enabled: false } } });
        expect(lock.current).toBe(pinned);
        expect(result.followUps).toEqual([{ intent: "build", skipped: "--no-build" }]);
        expect(ctx.configChanged).toHaveBeenCalled();
    });

    /** A subscription written in the user's own file is switched off from the managed file, which wins over it. */
    it("should switch off a subscription the managed file does not hold, and build afterwards", async () => {
        const { config, managed } = setup({ data: { repos: {}, subscriptions: { workflow: {} } } });
        const ctx = context(config, { intents: ["build"] });
        const result = await toggleSubscription({ ref: "workflow" }, ctx, false);

        expect(managed.files["510-subscriptions.jsonc"]).toEqual({ subscriptions: { workflow: { enabled: false } } });
        expect(result.followUps).toEqual([{ intent: "build", result: { ran: "build" }, outputs: expect.anything() }]);
    });

    /** Enabling a subscription already on changes nothing. */
    it("should report nothing changed", async () => {
        const { config } = setup({ data: { repos: {}, subscriptions: { workflow: {} } }, managed: { "510-subscriptions.jsonc": { subscriptions: { workflow: { enabled: true } } } } });
        const result = await toggleSubscription({ ref: "workflow" }, context(config), true);

        expect(result).toMatchObject({ changed: false, followUps: [{ intent: "build", skipped: "nothing changed" }] });
    });

    /** A layer after 510 still wins; sous says so and lets it. */
    it("should warn when a later layer sets enabled", async () => {
        const { config } = setup({
            data: { repos: {}, subscriptions: { workflow: { enabled: false } } },
            layers: { "subscriptions.workflow.enabled": ["confd/510-subscriptions.jsonc", "confd/610-mac.jsonc"] },
        });
        const ctx = context(config);

        expect(laterSetters(config, "workflow")).toEqual(["conf.d/610-mac.jsonc"]);
        await toggleSubscription({ ref: "workflow", noBuild: true }, ctx, true);
        expect(ctx.reporter.at("warning")[0]).toMatch(/conf.d\/610-mac.jsonc also sets subscriptions.workflow.enabled/);
    });

    /**
     * With `enabled: true` in 510 and `false` in a later 520-local.jsonc, enabling warns that 520
     * still wins, and the summary says the subscription is still off because of 520, not that it
     * is now on (#204 bug 25).
     *
     * toggleSubscription({ ref: "workflow" }, ctx, true)
     * // -> Enabled: no; "... is still switched off, because conf.d/520-local.jsonc switches it off ..."
     */
    it("should report a subscription a later layer keeps off as still off when enabling", async () => {
        const { config } = setup({
            data: { repos: {}, subscriptions: { workflow: { enabled: false } } },
            managed: { "510-subscriptions.jsonc": { subscriptions: { workflow: { addedBy: "user", enabled: true } } } },
            layers: { "subscriptions.workflow.enabled": ["confd/510-subscriptions.jsonc", "confd/520-local.jsonc"] },
        });
        const ctx = context(config, { intents: ["build"] });
        const result = await toggleSubscription({ ref: "workflow" }, ctx, true);
        const text = subscriptionToggleOutputs(ctx, result)
            .toArray()
            .map((output) => `${output.summary ?? ""}\n${output.result?.toText() ?? ""}`)
            .join("\n");

        expect(ctx.reporter.at("warning")[0]).toMatch(/conf.d\/520-local.jsonc also sets subscriptions.workflow.enabled/);
        expect(text).toMatch(/Enabled\s*:?\s*no/);
        expect(text).not.toContain("now switched on");
        expect(text).toContain("still switched off, because conf.d/520-local.jsonc switches it off");
        expect(result.followUps).toEqual([{ intent: "build", skipped: "nothing changed" }]);
    });

    /**
     * Disabling there changes 510 from true to false. The summary says so rather than "nothing
     * changed", and there is no warning, since 520 agrees (#204 bug 25).
     *
     * toggleSubscription({ ref: "workflow" }, ctx, false)
     * // 510: enabled false; no warning; the summary names the change in 510
     */
    it("should report the change in 510 and not warn when a later layer agrees", async () => {
        const { config, managed } = setup({
            data: { repos: {}, subscriptions: { workflow: { enabled: false } } },
            managed: { "510-subscriptions.jsonc": { subscriptions: { workflow: { addedBy: "user", enabled: true } } } },
            layers: { "subscriptions.workflow.enabled": ["confd/510-subscriptions.jsonc", "confd/520-local.jsonc"] },
        });
        const ctx = context(config, { intents: ["build"] });
        const result = await toggleSubscription({ ref: "workflow" }, ctx, false);
        const text = subscriptionToggleOutputs(ctx, result)
            .toArray()
            .map((output) => `${output.summary ?? ""}\n${output.result?.toText() ?? ""}`)
            .join("\n");

        expect(managed.files["510-subscriptions.jsonc"]).toEqual({ subscriptions: { workflow: { addedBy: "user", enabled: false } } });
        expect(ctx.reporter.at("warning")).toEqual([]);
        expect(text).not.toContain("nothing changed");
        expect(text).toContain("conf.d/510-subscriptions.jsonc now switches it off too");
    });

    /**
     * Disabling a recipe that enabled recipes depend on changes nothing in the build; the output
     * says so in one line naming them (#204 bug 24).
     *
     * toggleSubscription({ ref: "acme/base" }, ctx, false)
     * // -> "acme/base is switched off but still built: acme/gadget and acme/widget depend on it."
     */
    it("should say when a disabled recipe is still built because enabled recipes depend on it", async () => {
        const based: Lockfile = {
            formatVersion: 1,
            repos: { r: { url: "https://github.com/acme/r", identity: "github.com/acme/r" } },
            recipes: {
                "acme/base": { repo: "r", version: "1.0.0", hash, requestedBy: ["project", "acme/widget", "acme/gadget"], kind: "subscribes" },
                "acme/widget": { repo: "r", version: "1.0.0", hash, requestedBy: ["project"], kind: "subscribes" },
                "acme/gadget": { repo: "r", version: "1.0.0", hash, requestedBy: ["project"], kind: "subscribes" },
            },
        };
        const { config } = setup({
            data: { repos: { r: { url: "https://github.com/acme/r" } }, subscriptions: { "acme/base": {}, "acme/widget": {}, "acme/gadget": {} } },
            managed: { "510-subscriptions.jsonc": { subscriptions: { "acme/base": { addedBy: "user" }, "acme/widget": { addedBy: "user" }, "acme/gadget": { addedBy: "user" } } } },
            lock: based,
        });
        const ctx = context(config);
        const result = await toggleSubscription({ ref: "acme/base", noBuild: true }, ctx, false);
        const text = subscriptionToggleOutputs(ctx, result)
            .toArray()
            .map((output) => `${output.summary ?? ""}\n${output.result?.toText() ?? ""}`)
            .join("\n");

        expect(text).toContain("acme/base is switched off but still built: acme/gadget and acme/widget depend on it.");
    });

    /**
     * Enabling removes the `enabled` that disabling wrote, so conf.d/510 returns to what it held
     * before, rather than keeping `"enabled": true` (#204 bug 13).
     *
     * // 510: { "workflow/task-files": { range: "^1.0.0", addedBy: "user", enabled: false } }
     * toggleSubscription({ ref: "workflow/task-files" }, ctx, true)
     * // 510: { "workflow/task-files": { range: "^1.0.0", addedBy: "user" } }
     */
    it("should switch a subscription back on by removing the enabled it wrote", async () => {
        const on = setup({ data: { repos: {}, subscriptions: { "workflow/task-files": { range: "^1.0.0" } } } }).config;
        const { config, managed } = setup({
            data: { repos: {}, subscriptions: { "workflow/task-files": { range: "^1.0.0", enabled: false } } },
            managed: { "510-subscriptions.jsonc": { subscriptions: { "workflow/task-files": { range: "^1.0.0", addedBy: "user", enabled: false } } } },
        });
        const result = await toggleSubscription({ ref: "workflow/task-files", noBuild: true }, context(config, { next: on }), true);

        expect(result).toMatchObject({ enabled: true, changed: true });
        expect(managed.files["510-subscriptions.jsonc"]).toEqual({ subscriptions: { "workflow/task-files": { range: "^1.0.0", addedBy: "user" } } });
    });

    /**
     * An entry disabling wrote only to hold `enabled`, for a subscription another file defines (core,
     * or one in the user's own file), is removed whole.
     *
     * // 510: { core: { enabled: false } }; core is defined by sous itself
     * toggleSubscription({ ref: "core" }, ctx, true) // 510: {}
     */
    it("should remove an entry that held only enabled when another file defines the subscription", async () => {
        const on = setup({ data: { repos: {}, subscriptions: { core: {} } } }).config;
        const { config, managed } = setup({
            data: { repos: {}, subscriptions: { core: { enabled: false } } },
            managed: { "510-subscriptions.jsonc": { subscriptions: { core: { enabled: false } } } },
            layers: { "subscriptions.core": ["recipes.core", "confd/510-subscriptions.jsonc"] },
        });

        await toggleSubscription({ ref: "core", noBuild: true }, context(config, { next: on }), true);

        expect(managed.files["510-subscriptions.jsonc"]).toEqual({ subscriptions: {} });
    });

    /**
     * When a file applied before 510 switches it off, only a value in 510 wins over it, so enabling
     * writes `"enabled": true` there.
     *
     * // the user's own file: { workflow: { enabled: false } }; 510 holds nothing for it
     * toggleSubscription({ ref: "workflow" }, ctx, true) // 510: { workflow: { enabled: true } }
     */
    it("should write enabled true when an earlier file switches the subscription off", async () => {
        const { config, managed } = setup({ data: { repos: {}, subscriptions: { workflow: { enabled: false } } } });

        await toggleSubscription({ ref: "workflow", noBuild: true }, context(config), true);

        expect(managed.files["510-subscriptions.jsonc"]).toEqual({ subscriptions: { workflow: { enabled: true } } });
    });

    /**
     * When removing 510's value still leaves it switched off by an earlier file, enabling writes
     * `"enabled": true` after all.
     *
     * // the user's own file and 510 both say enabled: false
     * toggleSubscription({ ref: "workflow" }, ctx, true) // 510: { workflow: { addedBy: "user", enabled: true } }
     */
    it("should write enabled true when an earlier file still switches it off once 510's value is gone", async () => {
        const { config, managed } = setup({
            data: { repos: {}, subscriptions: { workflow: { enabled: false } } },
            managed: { "510-subscriptions.jsonc": { subscriptions: { workflow: { addedBy: "user", enabled: false } } } },
        });

        await toggleSubscription({ ref: "workflow", noBuild: true }, context(config), true);

        expect(managed.files["510-subscriptions.jsonc"]).toEqual({ subscriptions: { workflow: { addedBy: "user", enabled: true } } });
    });

    /** Toggling a subscription the project does not have is an error listing what it has. */
    it("should refuse an unknown subscription", async () => {
        const { config } = setup({ data: { repos: {}, subscriptions: { core: {} } } });

        await expect(toggleSubscription({ ref: "nope" }, context(config), false)).rejects.toThrow(/does not subscribe to 'nope'/);
    });
});

describe("subscription.remove", () => {
    /** Removing deletes the managed entry and releases its recipes, refcounted. */
    it("should remove the entry and what only it held", async () => {
        const { config, managed, lock } = setup({
            data: { repos: { r: { url: "https://github.com/acme/r" } }, subscriptions: { "workflow/task-files": {} } },
            managed: { "510-subscriptions.jsonc": { subscriptions: { "workflow/task-files": { addedBy: "user" } } } },
            lock: pinned,
        });
        const result = await removeSubscription({ ref: "workflow/task-files", noBuild: true }, context(config));

        expect(result.diff.removed.map((change) => change.key).sort()).toEqual(["tools/helper", "workflow/task-files"]);
        expect(lock.current.recipes).toEqual({});
        expect(managed.files["510-subscriptions.jsonc"]).toEqual({ subscriptions: {} });
        expect(result.optedOut).toBe(false);
    });

    /** A subscription sous provides itself is switched off instead. */
    it("should opt out of a built-in subscription", async () => {
        const { config, managed } = setup({ data: { repos: {}, subscriptions: { core: { range: "0.2.34", addedBy: "sous" } } } });
        const result = await removeSubscription({ ref: "core", dryRun: false, noBuild: true }, context(config));

        expect(result.optedOut).toBe(true);
        expect(managed.files["510-subscriptions.jsonc"]).toEqual({ subscriptions: { core: { enabled: false } } });
    });

    /**
     * Removing core switches it off, which keeps its pins, the same as `subscription disable core`
     * (#204 bug 26).
     *
     * // lock: core/sous-skills 0.2.34
     * removeSubscription({ ref: "core" }) // 510: { core: { enabled: false } }; lock unchanged
     */
    it("should keep the pins of a built-in subscription it switches off", async () => {
        const corePinned: Lockfile = {
            formatVersion: 1,
            repos: { r: { url: "https://github.com/acme/r", identity: "github.com/acme/r" } },
            recipes: { "core/sous-skills": { repo: "r", version: "0.2.34", hash, requestedBy: ["project"], kind: "subscribes" } },
        };
        const { config, lock } = setup({ data: { repos: {}, subscriptions: { core: { range: "0.2.34", addedBy: "sous" } } }, lock: corePinned });
        const result = await removeSubscription({ ref: "core", noBuild: true }, context(config));

        expect(result.diff.unchanged).toBe(true);
        expect(lock.current.recipes["core/sous-skills"]).toEqual(corePinned.recipes["core/sous-skills"]);
    });

    /** One written in the user's own file is not sous's to delete; the error names `disable`. */
    it("should refuse to delete what the user wrote", async () => {
        const { config } = setup({ data: { repos: {}, subscriptions: { workflow: {} } } });

        await expect(removeSubscription({ ref: "workflow" }, context(config))).rejects.toMatchObject({ details: expect.arrayContaining([expect.stringMatching(/subscription disable workflow/)]) });
    });

    /** A dry run writes nothing. */
    it("should write nothing on a dry run", async () => {
        const { config, managed, lock } = setup({
            data: { repos: {}, subscriptions: { "workflow/task-files": {} } },
            managed: { "510-subscriptions.jsonc": { subscriptions: { "workflow/task-files": {} } } },
            lock: pinned,
        });
        const result = await removeSubscription({ ref: "workflow/task-files", dryRun: true }, context(config));

        expect(result.diff.removed).toHaveLength(2);
        expect(lock.current).toBe(pinned);
        expect(managed.files["510-subscriptions.jsonc"]).toEqual({ subscriptions: { "workflow/task-files": {} } });
    });
});

describe("subscription.add", () => {
    /**
     * Adding back a built-in subscription that was switched off clears the opt-out, rather than
     * replacing it with an entry of the user's (#204 bug 26), and asks for the version sous ships.
     *
     * // 510: { core: { enabled: false } }
     * addSubscription({ ref: "core", yes: true }) // 510: {}; core resolved at range 0.2.34
     */
    it("should clear the opt-out when a built-in subscription is added back", async () => {
        const indexes = { r: index({ "core/sous-skills": ["0.2.33", "0.2.34"] }) };
        const { config, managed, resolver } = setup({
            indexes,
            data: { repos: { r: { url: "https://github.com/acme/r" } }, subscriptions: { core: { range: "0.2.34", addedBy: "sous", enabled: false } } },
            managed: { "510-subscriptions.jsonc": { subscriptions: { core: { enabled: false } } } },
            layers: { "subscriptions.core": ["recipes.core", "confd/510-subscriptions.jsonc"] },
        });
        const on = setup({ indexes, data: { repos: { r: { url: "https://github.com/acme/r" } }, subscriptions: { core: { range: "0.2.34", addedBy: "sous" } } } }).config;

        await addSubscription({ ref: "core", yes: true, noBuild: true }, context(config, { intents: ["vars.ask", "build"], next: on }));

        expect(managed.files["510-subscriptions.jsonc"]).toEqual({ subscriptions: {} });
        expect(resolver.calls.flat().every((request) => request.range === "0.2.34")).toBe(true);
    });

    /**
     * When the lockfile pins core at a version other than the installed sous, subscribing moves
     * core too, and the plan shown before the question says so (#229). When core is already
     * there, the plan says nothing about core.
     *
     * // core range 0.2.34 (the installed sous), lock core/sous-skills 0.2.33
     * addSubscription({ ref: "workflow/task-files" })
     * // -> "It also moves core/sous-skills from version 0.2.33 to version 0.2.34: ..."
     */
    it("should say before asking that subscribing also moves the built-in core pin", async () => {
        const indexes = { r: index({ "workflow/task-files": ["1.0.0"], "core/sous-skills": ["0.2.33", "0.2.34"] }) };
        const data = { repos: { r: { url: "https://github.com/acme/r" } }, subscriptions: { core: { range: "0.2.34", addedBy: "sous" } } };
        const coreAt = (version: string): Lockfile => ({
            formatVersion: 1,
            repos: { r: { url: "https://github.com/acme/r", identity: "github.com/acme/r" } },
            recipes: { "core/sous-skills": { repo: "r", version, hash, requestedBy: ["project"], kind: "subscribes" } },
        });
        const prompts = (version: string) => {
            const ctx = context(setup({ indexes, data, lock: coreAt(version) }).config);

            return addSubscription({ ref: "workflow/task-files", dryRun: true }, ctx).then(() => ctx.reporter.at("notice").join("\n"));
        };

        expect(await prompts("0.2.33")).toContain(
            "It also moves core/sous-skills from version 0.2.33 to version 0.2.34, because the subscription to 'core' is one sous provides itself and follows the installed sous, version 0.2.34.",
        );
        expect(await prompts("0.2.34")).not.toContain("core");
    });

    /**
     * Subscribing resolves, asks the recipes' questions and holds the answers, writes the lockfile
     * and conf.d/510, then the answers, then runs the build through ctx.run.
     */
    it("should subscribe, ask before writing, and run the build", async () => {
        const events: string[] = [];
        const indexes = { r: index({ "workflow/task-files": ["1.0.0", "1.1.0"] }, { "workflow/task-files@1.1.0": ["apiUrl"] }) };
        const { config, managed, lock } = setup({ indexes, services: askingStandIn(events) });
        const ctx = context(config, { intents: ["vars.ask", "build"] });
        const result = await addSubscription({ ref: "workflow/task-files@^1.0.0", yes: true, answer: ["apiUrl=https://x"] }, ctx);

        expect(result).toMatchObject({ key: "workflow/task-files", ref: "workflow/task-files@^1.0.0", dryRun: false });
        expect(lock.current.recipes["workflow/task-files"]).toMatchObject({ version: "1.1.0", requestedBy: ["project"] });
        expect(lock.current.repos.r).toEqual({ url: "https://github.com/acme/r", identity: "github.com/acme/r" });
        expect((managed.files["510-subscriptions.jsonc"] as { subscriptions: Record<string, unknown> }).subscriptions["workflow/task-files"]).toMatchObject({ range: "^1.0.0", addedBy: "user" });
        expect(events).toEqual(["ask workflow/task-files.apiUrl within workflow/task-files answer apiUrl=https://x", "write answers"]);
        expect(result.followUps.map((entry) => entry.intent)).toEqual(["vars.ask", "build"]);
        expect(ctx.run).toHaveBeenCalledTimes(1);
        expect(ctx.run).toHaveBeenCalledWith("build", {});
        expect(ctx.emit).toHaveBeenCalledWith("recipes.locked", expect.objectContaining({ path: "/project/.sous/sous.lock.json" }));
    });

    /**
     * A question that fails (nobody to ask it, declined, or interrupted with Ctrl-C) fails the
     * subscription before anything is written (#230 item 1): no 510 entry, no lockfile change.
     *
     * addSubscription({ ref: "workflow/task-files", yes: true })   // the question throws
     * // -> throws; nothing written; nothing run
     */
    it("should write nothing when a question fails", async () => {
        const events: string[] = [];
        const interrupted = new Error("Interrupted");
        const indexes = { r: index({ "workflow/task-files": ["1.0.0"] }, { "workflow/task-files@1.0.0": ["apiUrl"] }) };
        const { config, managed, lock } = setup({ indexes, services: askingStandIn(events, interrupted) });
        const ctx = context(config, { intents: ["vars.ask", "build"] });

        await expect(addSubscription({ ref: "workflow/task-files", yes: true }, ctx)).rejects.toBe(interrupted);
        expect(events).toEqual(["ask workflow/task-files.apiUrl within workflow/task-files"]);
        expect(managed.files).toEqual({});
        expect(lock.current.recipes).toEqual({});
        expect(ctx.emit).not.toHaveBeenCalled();
        expect(ctx.run).not.toHaveBeenCalled();
    });

    /**
     * The range a subscription is recorded with is in the plan shown before the question and in
     * the result: none means any version (#230 item 3).
     *
     * addSubscription({ ref: "workflow/reviews" })        // -> "... the version range 'any version', ..."
     * addSubscription({ ref: "workflow/reviews@^0.1.0" }) // -> "... the version range '^0.1.0', ..."
     */
    it("should say the version range the subscription is recorded with", async () => {
        const plan = async (ref: string) => {
            const ctx = context(setup().config, { intents: ["vars.ask", "build"] });
            const result = await addSubscription({ ref, dryRun: true }, ctx);

            return { notice: ctx.reporter.at("notice").join("\n"), result };
        };
        const any = await plan("workflow/reviews");
        const ranged = await plan("workflow/reviews@^0.1.0");

        expect(any.notice).toContain("It is recorded with the version range 'any version', so an update may move it to any newer version, a new major version included.");
        expect(any.result.range).toBeUndefined();
        expect(ranged.notice).toContain("It is recorded with the version range '^0.1.0', so an update moves it only to versions in that range.");
        expect(ranged.result.range).toBe("^0.1.0");
    });

    /**
     * After writing the subscription and the answers, subscribing refreshes the chain's config
     * (ctx.refreshConfig()), so the build sees both.
     */
    it("should refresh the config after writing and before the build", async () => {
        const events: string[] = [];
        const indexes = { r: index({ "workflow/task-files": ["1.0.0"] }, { "workflow/task-files@1.0.0": ["apiUrl"] }) };
        const { config } = setup({ indexes, services: askingStandIn(events) });
        const next = { ...config, buildNumber: 99 } as typeof config;
        const ctx = context(config, { intents: ["vars.ask", "build"], next });
        const refresh = ctx.refreshConfig as unknown as { mock: { calls: unknown[] } };

        ctx.run.mockImplementation(async (intent: string) => {
            events.push(`${intent} on build ${ctx.config.buildNumber} after ${refresh.mock.calls.length} refresh`);

            return IntentOutputs.of({ ran: intent });
        });

        await addSubscription({ ref: "workflow/task-files", yes: true }, ctx);

        expect(events).toEqual(["ask workflow/task-files.apiUrl within workflow/task-files", "write answers", "build on build 99 after 1 refresh"]);
    });

    /** A one-word ref is settled against the indexes; a dry run writes and runs nothing. */
    it("should settle a one-word ref and write nothing on a dry run", async () => {
        const { config, managed, lock } = setup();
        const ctx = context(config, { intents: ["vars.ask", "build"] });
        const result = await addSubscription({ ref: "reviews", dryRun: true }, ctx);

        expect(result).toMatchObject({ key: "workflow/reviews", resolvedFrom: "reviews", dryRun: true });
        expect(result.diff.added.map((change) => change.key)).toEqual(["workflow/reviews"]);
        expect(managed.files).toEqual({});
        expect(lock.current.recipes).toEqual({});
        expect(ctx.run).not.toHaveBeenCalled();
    });

    /**
     * A new subscription is resolved together with every other subscription switched on here,
     * holding the locked versions, so a shared pin moves only where every range allows it.
     *
     * subscribed: workflow/task-files (locked 1.0.0); sous subscription add workflow/reviews
     * // -> one resolve asks for both, keeping task-files at 1.0.0
     */
    it("should resolve a new subscription together with the others", async () => {
        const { config, lock, resolver } = setup({
            data: { repos: { r: { url: "https://github.com/acme/r" } }, subscriptions: { "workflow/task-files": { range: "^1.0.0" } } },
            lock: pinned,
        });
        const asked: Array<{ refs: string[]; keep?: Readonly<Record<string, string>> }> = [];
        const original = resolver.resolve.bind(resolver);

        resolver.resolve = async (requests, options = {}) => {
            asked.push({ refs: requests.map((request) => request.ref.name), ...(options.keep === undefined ? {} : { keep: options.keep }) });

            return original(requests, options);
        };

        const ctx = context(config, { intents: ["vars.ask", "build"] });

        await addSubscription({ ref: "workflow/reviews", yes: true }, ctx);

        expect(asked.at(-1)).toEqual({ refs: ["task-files", "reviews"], keep: { "workflow/task-files": "1.0.0", "tools/helper": "2.0.0" } });
        expect(lock.current.recipes["workflow/task-files"]).toMatchObject({ version: "1.0.0", requestedBy: ["project"] });
        expect(lock.current.recipes["workflow/reviews"]).toMatchObject({ version: "0.1.0", requestedBy: ["project"] });
    });

    /**
     * A new subscription that would need a version outside another subscription's range is refused,
     * naming each holder and its range, and nothing is written.
     *
     * workflow/task-files needs tools/helper@^2, workflow/reviews needs ^3
     * // -> "Sous cannot subscribe to 'workflow/reviews' alongside this project's other subscriptions."
     */
    it("should refuse a new subscription that breaks another subscription's range", async () => {
        const { config, managed, lock, resolver } = setup({
            data: { repos: { r: { url: "https://github.com/acme/r" } }, subscriptions: { "workflow/task-files": { range: "^1.0.0" } } },
            lock: pinned,
        });
        const original = resolver.resolve.bind(resolver);

        resolver.resolve = async (requests, options = {}) => {
            if (requests.length > 1) {
                throw new NoVersionSatisfiesError(
                    "tools/helper",
                    [
                        { range: "^2", requestedBy: "workflow/task-files" },
                        { range: "^3", requestedBy: "workflow/reviews" },
                    ],
                    "No published version of 'tools/helper' satisfies what was asked for.",
                    { details: [] },
                );
            }

            return original(requests, options);
        };

        const ctx = context(config, { intents: ["vars.ask", "build"] });

        await expect(addSubscription({ ref: "workflow/reviews", yes: true }, ctx)).rejects.toMatchObject({
            message: "Sous cannot subscribe to 'workflow/reviews' alongside this project's other subscriptions.",
            details: ["No published version of 'tools/helper' satisfies every recipe that needs it: '^2' from 'workflow/task-files', '^3' from 'workflow/reviews'.", "Nothing was written."],
        });
        expect(managed.files).toEqual({});
        expect(lock.current).toBe(pinned);
    });

    /** Without --yes and with no way to ask, it fails naming --yes. */
    it("should need --yes when it cannot ask", async () => {
        const { config } = setup();

        await expect(addSubscription({ ref: "workflow" }, context(config))).rejects.toSatisfy((error: unknown) => isSousErrorOfKind(error, "non-interactive"));
    });

    /**
     * A name nothing publishes is an error naming the repositories checked just now, and it never
     * suggests adding a repository as if none were added.
     *
     * addSubscription({ ref: "nothing" }) // -> "Nothing called 'nothing' was found…", "Checked just now: r."
     */
    it("should explain a ref that names nothing", async () => {
        const { config } = setup();

        await expect(addSubscription({ ref: "nothing", yes: true }, context(config))).rejects.toMatchObject({
            details: expect.arrayContaining([
                "Checked just now: r.",
                "Check the spelling, or run 'sous repo search nothing' to look for something like it. If a repository this project has not added publishes it, add that one with 'sous repo add <url>'.",
            ]),
        });
    });

    /**
     * A recipe released moments ago is missing from the cached index, so a miss reads the indexes
     * upstream once and searches again (#133).
     *
     * // cached index of r: no 'fresh'; upstream: workflow/fresh 1.0.0
     * addSubscription({ ref: "fresh" }) // -> subscribes to workflow/fresh
     */
    it("should read the indexes upstream once when a ref is missing from the cached copies", async () => {
        const cachedIndex = index({ "workflow/task-files": ["1.0.0"] });
        const upstreamIndex = index({ "workflow/task-files": ["1.0.0"], "workflow/fresh": ["1.0.0"] });
        const upstreamReads: string[] = [];
        const cache: RecipesIndexCache = {
            ...fakeIndexCache(new Map([["r", cachedIndex]])),
            // The cached copy is fresh; only a `latest` read goes upstream.
            get: async (repo, options) => {
                if (options?.latest === true) {
                    upstreamReads.push(repo);

                    return { repo, index: upstreamIndex, source: "network" };
                }

                return { repo, index: cachedIndex, source: "cache" };
            },
        };
        const { config } = setup({ indexes: { r: cachedIndex }, services: { "recipes.index-cache": cache } });

        await expect(addSubscription({ ref: "fresh", yes: true, dryRun: true }, context(config))).resolves.toBeDefined();
        expect(upstreamReads).toEqual(["r"]);
    });

    /**
     * A URL that reads as more than one repository (GitLab's nested groups) settles on the reading
     * in the repository the project trusts, even when that reading is listed second, so
     * `--accept-first` never takes a repository that does not exist (#204 bug 31).
     *
     * trusted: r = https://github.com/acme/r, publishing acme/widget
     * addSubscription({ ref: "https://github.com/acme/r/acme/widget", acceptFirst: true })
     * // readings: namespace 'widget' in github.com/acme/r/acme, recipe 'acme/widget' in github.com/acme/r
     * // -> subscribes to acme/widget in r; nothing asks which repository was meant
     */
    it("should take the reading in a trusted repository when a URL reads as several", async () => {
        const url = "https://github.com/acme/r/acme/widget";
        const located = (identity: string) => ({ kind: "repo" as const, location: { identity, url: `https://${identity}`, provider: "github" } });
        const readings = [
            { kind: "namespace", name: "widget", repo: located("github.com/acme/r/acme") },
            { kind: "recipe", name: "widget", namespace: { kind: "namespace", name: "acme", repo: located("github.com/acme/r") } },
        ];
        const refs = shortRefs();
        const resolver = { ...refs.resolver, parse: (input: string) => (input.trim() === url ? { input, refs: readings, dropped: [], warnings: [], usedLookup: false } : refs.resolver.parse(input, "commandLine")) };
        const picker = { pick: vi.fn(async (matches: unknown[]) => matches[0]) };
        const { config } = setup({ indexes: { r: index({ "acme/widget": ["1.0.0"] }) }, services: { "refs.resolver": resolver, "refs.picker": picker } });

        const result = await addSubscription({ ref: url, yes: true, acceptFirst: true, dryRun: true }, context(config));

        expect(result).toMatchObject({ key: "acme/widget", trusted: [] });
        expect(picker.pick).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ prompt: expect.stringContaining("more than one repository") }), expect.anything());
    });

    /**
     * A dry run never reads a repository the project does not trust yet, and says which one it did
     * not read (#332).
     *
     * addSubscription({ ref: "https://github.com/acme/new/tools/delta", dryRun: true })
     * // -> no index read; "... so 'new' (https://github.com/acme/new) was not read."
     */
    it("should not read an untrusted repository on a dry run, and say so", async () => {
        const url = "https://github.com/acme/new/tools/delta";
        const location = { identity: "github.com/acme/new", url: "https://github.com/acme/new", provider: "github" };
        const readings = [{ kind: "recipe", name: "delta", namespace: { kind: "namespace", name: "tools", repo: { kind: "repo" as const, location } } }];
        const refs = shortRefs();
        const resolver = { ...refs.resolver, parse: (input: string) => (input.trim() === url ? { input, refs: readings, dropped: [], warnings: [], usedLookup: false } : refs.resolver.parse(input, "commandLine")) };
        const reads: string[] = [];
        const cache: RecipesIndexCache = {
            ...fakeIndexCache(new Map([["r", index({ "workflow/task-files": ["1.0.0"] })]])),
            get: async (repo) => {
                reads.push(repo);

                throw new Error(`${repo} was read`);
            },
        };
        const { config } = setup({ indexes: { r: index({ "workflow/task-files": ["1.0.0"] }) }, services: { "refs.resolver": resolver, "recipes.index-cache": cache } });
        const ctx = context(config);

        await addSubscription({ ref: url, yes: true, dryRun: true }, ctx).catch(() => undefined);

        expect(reads).toEqual([]);
        expect(ctx.reporter.at("notice").join("\n")).toMatch(/does not trust yet, so '[a-z-]+' \(https:\/\/github\.com\/acme\/new\) was not read\./);
    });

    /** A repository a dependency needs that has no URL stops the install, saying how to add it. */
    it("should stop on a repository it cannot trust", async () => {
        const { config } = setup({ missing: true });
        const ctx = context(config, { prompter: scriptedPrompter([true]) });

        await expect(addSubscription({ ref: "workflow", yes: true, dryRun: true }, ctx)).resolves.toMatchObject({ trusted: ["extra"] });
    });
});

describe("subscription.list", () => {
    /** Every declared subscription, switched-off ones included, with its pins and, with --latest, newer versions in range. */
    it("should list subscriptions with pins, latest and newer versions", async () => {
        const { config } = setup({ data: { repos: {}, subscriptions: { "workflow/task-files": { range: "^1.0.0" }, old: { enabled: false } } }, lock: pinned });
        const listings = await listSubscriptions({ latest: true }, context(config));

        expect(listings).toEqual([
            { key: "old", range: undefined, enabled: false, addedBy: undefined, pinned: [], latest: [], newer: [] },
            {
                key: "workflow/task-files",
                range: "^1.0.0",
                enabled: true,
                addedBy: undefined,
                pinned: [{ key: "workflow/task-files", version: "1.0.0" }],
                latest: [{ key: "workflow/task-files", version: "1.1.0" }],
                newer: [{ key: "workflow/task-files", version: "1.1.0" }],
            },
        ]);
    });
});

describe("recipe.plan-update and update", () => {
    const data = { repos: { r: { url: "https://github.com/acme/r" } }, subscriptions: { "workflow/task-files": {}, core: { range: "0.2.34", addedBy: "sous" }, gone: { enabled: false } } };

    /** A plan says what the lockfile would become, writing nothing. */
    it("should plan an update without writing", async () => {
        const indexes = { r: index({ "workflow/task-files": ["1.0.0", "1.1.0"], "tools/helper": ["2.0.0"] }, { "workflow/task-files@1.1.0": ["newQuestion"] }) };
        const { config, lock } = setup({ data, lock: pinned, indexes });
        const plan = await planUpdate({}, context(config));

        expect(plan.scope).toEqual({ kind: "all" });
        expect(plan.diff.updated).toEqual([{ key: "workflow/task-files", from: "1.0.0", to: "1.1.0" }]);
        expect(plan.lockfile.recipes["workflow/task-files"]?.version).toBe("1.1.0");
        expect(plan.newVariables).toMatchObject([{ recipe: "workflow/task-files", definition: { name: "newQuestion" }, answered: false }]);
        expect(plan.switchedOff).toEqual(["gone"]);
        expect(lock.current).toBe(pinned);
    });

    /**
     * Under each moved pin the plan says what the update changes, from the index (ADR 0052): here
     * the new question, and that neither version records its contents.
     *
     * updatePlanOutputs(plan); // "- Updating workflow/task-files ..." then "  Variables: asks one new question, newQuestion"
     */
    it("should summarize what each moved pin changes under its line", async () => {
        const indexes = { r: index({ "workflow/task-files": ["1.0.0", "1.1.0"], "tools/helper": ["2.0.0"] }, { "workflow/task-files@1.1.0": ["newQuestion"] }) };
        const plan = await planUpdate({}, context(setup({ data, lock: pinned, indexes }).config));
        const text = updatePlanOutputs(plan).map((output) => output.result?.toText() ?? "").join("\n");

        expect(plan.changes?.map((change) => change.summary)).toEqual([
            [
                { label: "Contents", value: "the contents summary is not available for versions 1.0.0 and 1.1.0, because they were released before sous recorded what each version installs" },
                { label: "Variables", value: "asks one new question, newQuestion" },
                { label: "Dependencies", value: "not recorded in the index for versions 1.0.0 and 1.1.0" },
            ],
        ]);
        expect(text).toContain("- Updating workflow/task-files from version 1.0.0 to version 1.1.0\n  Contents: the contents summary is not available");
        expect(text).toContain("  Variables: asks one new question, newQuestion");
    });

    /**
     * The built-in `core` subscription follows the installed sous: when the lockfile pins core at
     * another version, the plan moves it and says why, rather than claiming core stays (#229
     * defect 6). When core is already at the installed version, the plan says nothing about it.
     *
     * // core range 0.2.34 (the installed sous), lock core/sous-skills 0.2.33
     * planUpdate({}) // diff: Updating core/sous-skills from version 0.2.33 to version 0.2.34
     */
    it("should move the built-in core pin to the installed sous version, and say nothing when it is there already", async () => {
        const indexes = { r: index({ "workflow/task-files": ["1.0.0", "1.1.0"], "tools/helper": ["2.0.0"], "core/sous-skills": ["0.2.33", "0.2.34"] }) };
        const coreAt = (version: string): Lockfile => ({
            ...pinned,
            recipes: { ...pinned.recipes, "core/sous-skills": { repo: "r", version, hash, requestedBy: ["project"], kind: "subscribes" } },
        });

        const behind = await planUpdate({}, context(setup({ data, lock: coreAt("0.2.33"), indexes }).config));
        const behindText = updatePlanOutputs(behind).map((output) => output.result?.toText() ?? "").join("\n");

        expect(behind.diff.updated).toContainEqual({ key: "core/sous-skills", from: "0.2.33", to: "0.2.34" });
        expect(behind.lockfile.recipes["core/sous-skills"]?.version).toBe("0.2.34");
        expect(behindText).not.toContain("stays at");
        expect(behindText).toContain("The subscription to 'core' is one sous provides itself and follows the installed sous, version 0.2.34");

        const current = await planUpdate({}, context(setup({ data, lock: coreAt("0.2.34"), indexes }).config));
        const currentText = updatePlanOutputs(current).map((output) => output.result?.toText() ?? "").join("\n");

        expect(current.diff.updated.map((change) => change.key)).toEqual(["workflow/task-files"]);
        expect(currentText).not.toContain("'core'");
    });

    /** A ref narrows the scope; pins outside it are kept. */
    it("should narrow the plan to a ref", async () => {
        const { config, resolver } = setup({ data, lock: pinned });
        const plan = await planUpdate({ ref: "tools/helper" }, context(config));

        expect(plan.scope).toEqual({ kind: "recipe", repo: "r", key: "tools/helper" });
        expect(plan.diff.updated).toEqual([]);
        expect(resolver.calls.length).toBe(1);
    });

    /** An unreachable repository keeps its pins and is reported. */
    it("should keep the pins of an unreachable repository", async () => {
        const alone: Lockfile = { ...pinned, recipes: { "workflow/task-files": pinned.recipes["workflow/task-files"]! } };
        const { config } = setup({ data, lock: alone, failing: ["r"] });
        const plan = await planUpdate({}, context(config));

        expect(plan.unreachable).toEqual([{ repo: "r", reason: "r is offline" }]);
        expect(plan.diff.unchanged).toBe(true);
    });

    /** Applying asks once (--yes answers it), writes the plan's lockfile, then builds. */
    it("should apply a plan", async () => {
        const { config, lock } = setup({ data, lock: pinned });
        const ctx = context(config, { intents: ["build"] });

        ctx.run.mockImplementation(async (intent: string, input: unknown) => (intent === "recipe.plan-update" ? IntentOutputs.of(await planUpdate(input as never, ctx)) : IntentOutputs.of({ ran: intent })));

        const result = await updateSubscriptions({ yes: true }, ctx);

        expect(result).toMatchObject({ applied: true, nothingToUpdate: false });
        expect(lock.current.recipes["workflow/task-files"]?.version).toBe("1.1.0");
        expect(ctx.run).toHaveBeenLastCalledWith("build", {});
    });

    /**
     * An update that moves nothing still builds the project, unless --no-build is given (ADR 0053),
     * so `sous update` and `sous build --update` do the same thing.
     *
     * sous update;            // nothing to update -> build {}
     * sous update --no-build; // -> no build, followUps [{ intent: "build", skipped: "--no-build" }]
     */
    it("should build even when nothing moved, unless --no-build", async () => {
        const current: Lockfile = { ...pinned, recipes: { "workflow/task-files": { ...pinned.recipes["workflow/task-files"]!, version: "1.1.0" } } };
        const run = async (input: Record<string, unknown>) => {
            const { config } = setup({ data, lock: current });
            const ctx = context(config, { intents: ["build"] });

            ctx.run.mockImplementation(async (intent: string, given: unknown) => (intent === "recipe.plan-update" ? IntentOutputs.of(await planUpdate(given as never, ctx)) : IntentOutputs.of({ ran: intent })));

            return { result: await updateSubscriptions(input, ctx), ctx };
        };

        const built = await run({});

        expect(built.result.nothingToUpdate).toBe(true);
        expect(built.ctx.run).toHaveBeenLastCalledWith("build", {});

        const skipped = await run({ noBuild: true });

        expect(skipped.result.followUps).toEqual([{ intent: "build", skipped: "--no-build" }]);
        expect(skipped.ctx.run).not.toHaveBeenCalledWith("build", expect.anything());
    });

    /**
     * Under `sous build --update` (buildFollows), the update runs no build of its own: the command
     * that started it builds next, once.
     *
     * update { yes: true, buildFollows: true }; // -> no build call, followUps build skipped "sous build --update builds next"
     */
    it("should leave the build to sous build --update", async () => {
        const { config } = setup({ data, lock: pinned });
        const ctx = context(config, { intents: ["build"] });

        ctx.run.mockImplementation(async (intent: string, input: unknown) => (intent === "recipe.plan-update" ? IntentOutputs.of(await planUpdate(input as never, ctx)) : IntentOutputs.of({ ran: intent })));

        const result = await updateSubscriptions({ yes: true, buildFollows: true }, ctx);

        expect(result.applied).toBe(true);
        expect(ctx.run).not.toHaveBeenCalledWith("build", expect.anything());
        expect(result.followUps.find((entry) => entry.intent === "build")).toEqual({ intent: "build", skipped: "sous build --update builds next" });
    });
});

describe("repo intents", () => {
    /** Adding trusts first, writes conf.d/500 as added by the user, then reads the index. */
    it("should add a repository", async () => {
        const { config, managed } = setup({ data: { repos: {}, subscriptions: {} }, indexes: { acme: index({ "a/b": ["1.0.0"] }) } });
        const result = await addRepo({ url: "https://github.com/acme/acme", yes: true }, context(config));

        expect(result).toMatchObject({ name: "acme", provider: "github", alreadyTrusted: false, namespaces: ["a"], recipeCount: 1 });
        expect((managed.files["500-repos.jsonc"] as { repos: Record<string, unknown> }).repos.acme).toMatchObject({ url: "https://github.com/acme/acme", addedBy: "user" });
    });

    /** --provider takes any loaded repository-host id, a plugin's own included. */
    it("should accept a provider a plugin adds, and refuse one no plugin provides", async () => {
        const { config } = setup({ data: { repos: {}, subscriptions: {} }, indexes: { acme: index({ "a/b": ["1.0.0"] }) } });

        expect(await addRepo({ url: "https://git.example/acme/acme", provider: "gitea", yes: true }, context(config))).toMatchObject({ provider: "gitea" });
        await expect(addRepo({ url: "https://git.example/acme/acme", provider: "nowhere", yes: true }, context(config))).rejects.toMatchObject({
            message: "'nowhere' is not a repository host sous knows.",
            details: [expect.stringContaining("gitea, github, gitlab, local")],
        });
    });

    /** A typed path is checked by the host that reads it, which explains a path mistake. */
    it("should let the host of a typed path check it before anything is written", async () => {
        const checked: Array<[string, string]> = [];
        const local = {
            id: "local",
            checkTypedPath: (typed: string, resolved: string) => {
                checked.push([typed, resolved]);
                throw new Error(`The directory '${typed}' is not a sous repository.`);
            },
        };
        const { config, managed } = setup({ data: { repos: {}, subscriptions: {} }, entities: { "repository-host": [local] } });

        await expect(addRepo({ url: "/tmp", provider: "local", yes: true }, context(config))).rejects.toThrow(/is not a sous repository/);
        expect(checked).toEqual([["/tmp", "/tmp"]]);
        expect(managed.files["500-repos.jsonc"]).toBeUndefined();
    });

    /** A name already used by a different repository is refused. */
    it("should refuse a clashing name", async () => {
        const { config } = setup();

        await expect(addRepo({ url: "https://github.com/other/r", yes: true }, context(config))).rejects.toThrow(/already has a repository called 'r'/);
    });

    /** Removing reports what goes, the built files from compiler.state included, then removes subscriptions and the entry. */
    it("should remove a repository and what resolves into it", async () => {
        const { config, managed, lock } = setup({
            data: { repos: { r: { url: "https://github.com/acme/r" } }, subscriptions: { "workflow/task-files": {} } },
            managed: { "500-repos.jsonc": { repos: { r: { url: "https://github.com/acme/r" } } }, "510-subscriptions.jsonc": { subscriptions: { "workflow/task-files": {} } } },
            lock: pinned,
            services: { "compiler.state": { filesFrom: () => [{ dest: "/project/.claude/skills/a.md" }, { dest: "/project/.claude/skills/a.md" }] } },
        });
        const ctx = context(config);
        const result = await removeRepo({ repo: "r", yes: true, noBuild: true }, ctx);

        expect(result).toMatchObject({ subscriptions: ["workflow/task-files"], outputs: ["/project/.claude/skills/a.md"], optedOut: false });
        // With --yes nothing is asked, so the plan travels in the result for the view to print.
        expect(result.plan).toContain("Removing r deletes 1 built file on the next build:");
        expect(managed.files["500-repos.jsonc"]).toEqual({ repos: {} });
        expect(lock.current.recipes).toEqual({});
    });

    /** Listing shows every configured repository with its index facts. */
    it("should list repositories", async () => {
        const { config } = setup({ data: { repos: { r: { url: "https://github.com/acme/r" }, off: { url: "https://github.com/acme/off", enabled: false } }, subscriptions: {} } });
        const listings = await listRepos({}, context(config));

        expect(listings.map((listing) => [listing.name, listing.enabled, listing.recipeCount])).toEqual([
            ["off", false, undefined],
            ["r", true, 3],
        ]);
    });

    /**
     * An entry with no URL (one that only switches off a repository sous no longer provides, such
     * as `sous-recipes`) names no repository, so the listing leaves it out.
     *
     * repos: { r: { url }, "sous-recipes": { enabled: false } } // -> lists only r
     */
    it("should leave out an entry with no url", async () => {
        const { config } = setup({ data: { repos: { r: { url: "https://github.com/acme/r" }, "sous-recipes": { enabled: false } }, subscriptions: {} } });
        const listings = await listRepos({}, context(config));

        expect(listings.map((listing) => listing.name)).toEqual(["r"]);
    });

    /** Search ranks exact names first, and finds variables. */
    it("should search namespaces, recipes and variables", async () => {
        const { config } = setup({ indexes: { r: index({ "workflow/task-files": ["1.0.0"], "tasks/other": ["1.0.0"] }, { "workflow/task-files@1.0.0": ["taskDir"] }) } });
        const matches = await searchRepos({ text: "task" }, context(config));

        expect(matches.map((match) => `${match.kind} ${match.key} ${match.score}`)).toEqual([
            "namespace tasks 75",
            "recipe tasks/other 75",
            "recipe workflow/task-files 75",
            "variable workflow/task-files.taskDir 70",
        ]);
    });
});

describe("catalog intents", () => {
    /** A namespace shows with its recipes; a recipe ref is told it is not a namespace. */
    it("should show a namespace", async () => {
        const { config } = setup();
        const ctx = context(config);

        await expect(showNamespace({ ref: "workflow" }, ctx)).resolves.toMatchObject({ namespace: "workflow", recipes: [{ key: "workflow/reviews" }, { key: "workflow/task-files" }] });
        await expect(showNamespace({ ref: "workflow/reviews" }, ctx)).rejects.toThrow(/names the recipe 'workflow\/reviews', not a namespace/);
    });

    /** A recipe shows from its index when its files are not here; a namespace name is explained. */
    it("should show a recipe", async () => {
        const { config } = setup({ services: { "formats.manifests": { readRecipe: async () => undefined } } });
        const ctx = context(config);

        await expect(showRecipe({ ref: "task-files" }, ctx)).resolves.toMatchObject({ key: "workflow/task-files", latest: "1.1.0", manifestRead: false });
        await expect(showRecipe({ ref: "tools" }, ctx)).rejects.toThrow(/publishes a recipe called 'tools'/);
    });

    /**
     * A recipe's latest version is the newest this Sous can use, unless the chain's
     * `--skip-sous-version-checks` gets past every `requires.sous`.
     *
     * 1.1.0 requires Sous >=1.9.0, running 0.0.0     // -> latest "1.0.0"
     * the same, with --skip-sous-version-checks      // -> latest "1.1.0"
     */
    it("should show the newest version this Sous can use, or the newest of all when Sous version checks are skipped", async () => {
        const published = index({ "workflow/task-files": ["1.0.0", "1.1.0"] });

        published.recipes["workflow/task-files"]!.versions["1.1.0"]!.requires = { sous: ">=1.9.0" };

        const { config } = setup({ indexes: { r: published }, services: { "formats.manifests": { readRecipe: async () => undefined } } });
        const skipping = Object.assign(context(config), { globals: { "skip-sous-version-checks": true } });

        await expect(showRecipe({ ref: "task-files" }, context(config))).resolves.toMatchObject({ latest: "1.0.0" });
        await expect(showRecipe({ ref: "task-files" }, skipping)).resolves.toMatchObject({ latest: "1.1.0" });
    });
});

describe("the update command's registration", () => {
    /** Registers the subscription intents against a stand-in that records them. */
    function registered(): Map<string, { internal?: boolean; cli?: { aliases?: ReadonlyArray<readonly string[]>; positional?: readonly string[] } }> {
        const intents = new Map();
        const sous = { intents: { add: (definition: { intent: string }) => intents.set(definition.intent, definition) } };

        registerSubscriptionIntents(sous as never);

        return intents;
    }

    /**
     * `sous update` updates the project's recipes; `sous subscription update` and
     * `sous recipe update` are the same command, and the plan is internal.
     *
     * update       -> aliases: subscription update, recipe update
     * recipe.plan-update  -> internal, no command
     */
    it("should register update with both old spellings as aliases, and keep the plan internal", () => {
        const intents = registered();

        expect(intents.get("update")?.cli).toMatchObject({
            aliases: [
                ["subscription", "update"],
                ["recipe", "update"],
            ],
            positional: ["ref"],
        });
        expect(intents.get("recipe.plan-update")?.internal).toBe(true);
        expect(intents.has("subscription.update")).toBe(false);
        expect(intents.has("recipe.update")).toBe(false);
    });
});

describe("recommendations on subscription.add and update", () => {
    /** The index `r`, whose workflow/task-files 1.1.0 recommends tools/helper (with a reason) and the whole quality namespace. */
    function recommendingIndex(): IndexFile {
        const file = index({ "workflow/task-files": ["1.0.0", "1.1.0"], "tools/helper": ["2.0.0"], "quality/coverage": ["1.0.0"] });

        file.recipes["workflow/task-files"]!.versions["1.1.0"]!.recommends = [
            { key: "tools/helper", declared: "tools/helper", range: "^2.0.0", reason: "Helps\u001b[1m a lot\u001b[0m." },
            { key: "quality", declared: "quality" },
        ];

        return file;
    }

    /** A context for adding workflow/task-files, with the given prompter and recorded declines. */
    function adding(options: { prompter?: Prompter; declined?: string[] } = {}) {
        const managed: Record<string, JsonObject> = options.declined === undefined ? {} : { "510-subscriptions.jsonc": { declinedRecommendations: options.declined } };
        const data = { repos: { r: { url: "https://github.com/acme/r" } }, subscriptions: {}, ...(options.declined === undefined ? {} : { declinedRecommendations: options.declined }) };
        const built = setup({ indexes: { r: recommendingIndex() }, data, managed });
        const ctx = context(built.config, { intents: ["build"], ...(options.prompter === undefined ? {} : { prompter: options.prompter }) });

        return { ...built, ctx };
    }

    /** The subscription.add runs a context made, other than its build. */
    const additions = (ctx: ReturnType<typeof context>) => ctx.run.mock.calls.filter(([intent]) => intent === "subscription.add").map(([, input]) => input);

    /**
     * In a terminal, each recommendation is asked about, default no, with its reason shown. A yes
     * subscribes to it as the project's own subscription (without its own build); a no records it
     * under `declinedRecommendations` in conf.d/510.
     *
     * // workflow/task-files recommends tools/helper and quality; answers: subscribe yes, helper yes, quality no
     * // -> subscription.add { ref: "r:tools/helper", recommendedBy: "workflow/task-files", noBuild: true }; 510 declines "quality"
     */
    it("should ask about each recommendation and settle it by the answer", async () => {
        const prompter = scriptedPrompter([true, false]);
        const { ctx, managed } = adding({ prompter });
        const result = await addSubscription({ ref: "workflow/task-files", yes: true }, ctx);

        expect(prompter.asked).toEqual(["Subscribe to 'tools/helper' too?", "Subscribe to the whole namespace 'quality' too?"]);
        expect(ctx.reporter.messages.map((entry) => JSON.stringify(entry.message)).join("\n")).toContain("Helps a lot.");
        expect(additions(ctx)).toEqual([{ ref: "r:tools/helper", recommendedBy: "workflow/task-files", noBuild: true, yes: true }]);
        expect((managed.files["510-subscriptions.jsonc"] as { declinedRecommendations?: string[] }).declinedRecommendations).toEqual(["quality"]);
        expect(result.recommendations?.accepted.map((entry) => entry.target)).toEqual(["tools/helper"]);
        expect(result.recommendations?.declined.map((entry) => entry.target)).toEqual(["quality"]);
        expect(ctx.run).toHaveBeenLastCalledWith("build", {});
    });

    /**
     * Without a terminal and without a switch, recommendations are neither accepted nor declined:
     * they are returned as pending, nothing is recorded, and the command does not fail.
     */
    it("should leave recommendations pending without a terminal, even with --yes", async () => {
        const { ctx, managed } = adding();
        const result = await addSubscription({ ref: "workflow/task-files", yes: true }, ctx);

        expect(result.recommendations?.pending.map((entry) => [entry.target, entry.ref, entry.reason])).toEqual([
            ["tools/helper", "r:tools/helper", "Helps a lot."],
            ["quality", "r:quality", undefined],
        ]);
        expect(additions(ctx)).toEqual([]);
        expect((managed.files["510-subscriptions.jsonc"] as { declinedRecommendations?: string[] }).declinedRecommendations).toBeUndefined();
    });

    /** `--accept-recommendations` subscribes to each one, passing the switch on so their own recommendations are accepted too. */
    it("should accept every recommendation with --accept-recommendations", async () => {
        const { ctx } = adding();
        const result = await addSubscription({ ref: "workflow/task-files", yes: true, acceptRecommendations: true }, ctx);

        expect(additions(ctx)).toEqual([
            { ref: "r:tools/helper", recommendedBy: "workflow/task-files", noBuild: true, yes: true, acceptRecommendations: true },
            { ref: "r:quality", recommendedBy: "workflow/task-files", noBuild: true, yes: true, acceptRecommendations: true },
        ]);
        expect(result.recommendations?.accepted).toHaveLength(2);
    });

    /** `--decline-recommendations` records every one, and a target declined before is not offered again. */
    it("should decline every recommendation with --decline-recommendations, and not offer a declined one again", async () => {
        const first = adding();

        await addSubscription({ ref: "workflow/task-files", yes: true, declineRecommendations: true }, first.ctx);

        expect((first.managed.files["510-subscriptions.jsonc"] as { declinedRecommendations?: string[] }).declinedRecommendations).toEqual(["tools/helper", "quality"]);

        const again = adding({ declined: ["tools/helper", "quality"] });
        const result = await addSubscription({ ref: "workflow/task-files", yes: true }, again.ctx);

        expect(result.recommendations).toEqual({ accepted: [], declined: [], pending: [], failed: [] });
    });

    /**
     * With --accept-recommendations, an answer given up front for a recommended recipe's variable
     * does not fail the subscription: it is left out of this subscription's questions and passed on
     * to the subscription that accepts the recommendation.
     *
     * addSubscription({ ref: "workflow/task-files", acceptRecommendations: true, answer: ["apiUrl=https://x", "region=eu"] })
     * // -> asks within workflow/task-files with apiUrl only; subscription.add of r:tools/helper gets both answers
     */
    it("should leave an answer for a recommended recipe to the subscription that accepts it", async () => {
        const events: string[] = [];
        const file = recommendingIndex();

        file.recipes["workflow/task-files"]!.versions["1.1.0"]!.variables = index({ "workflow/task-files": ["1.1.0"] }, { "workflow/task-files@1.1.0": ["apiUrl"] }).recipes["workflow/task-files"]!.versions["1.1.0"]!.variables;

        const preanswers = {
            read: async (inputs: { answer?: string[] }) => (inputs.answer ?? []).map((entry) => ({ name: entry.split("=")[0]!, value: entry.split("=").slice(1).join("="), from: "--answer" })),
            match: (answers: Array<{ name: string }>, variables: Array<{ definition: { name: string } }>) => {
                for (const answer of answers) {
                    if (!variables.some((variable) => variable.definition.name === answer.name)) {
                        throw new Error(`nothing defines ${answer.name}`);
                    }
                }

                return [];
            },
        };
        const { config } = setup({ indexes: { r: file }, services: { ...askingStandIn(events), "recipe-answers.preanswers": preanswers } });
        const ctx = context(config, { intents: ["build"] });

        await addSubscription({ ref: "workflow/task-files", yes: true, acceptRecommendations: true, answer: ["apiUrl=https://x", "region=eu"] }, ctx);

        expect(events[0]).toBe("ask workflow/task-files.apiUrl within workflow/task-files answer apiUrl=https://x");
        expect(additions(ctx)[0]).toMatchObject({ ref: "r:tools/helper", answer: ["apiUrl=https://x", "region=eu"] });
    });

    /** Both switches together are refused before anything runs. */
    it("should refuse both switches together", async () => {
        const { ctx, managed } = adding();

        await expect(addSubscription({ ref: "workflow/task-files", yes: true, acceptRecommendations: true, declineRecommendations: true }, ctx)).rejects.toThrow(
            "'--accept-recommendations' and '--decline-recommendations' cannot be used together.",
        );
        expect(managed.files).toEqual({});
    });

    /** Subscribing to a target declined earlier removes it from `declinedRecommendations`. */
    it("should clear a decline when the declined target is subscribed to", async () => {
        const { ctx, managed } = adding({ declined: ["workflow/task-files", "quality"] });

        await addSubscription({ ref: "workflow/task-files", yes: true }, ctx);

        expect((managed.files["510-subscriptions.jsonc"] as { declinedRecommendations?: string[] }).declinedRecommendations).toEqual(["quality"]);
    });

    /**
     * Accepting a recommendation answered the subscribe question, so the subscription it runs asks
     * nothing more, even with no terminal and no --yes.
     */
    it("should not ask the subscribe question again for an accepted recommendation", async () => {
        const { config, lock } = setup();
        const result = await addSubscription({ ref: "workflow/task-files", recommendedBy: "quality/review", noBuild: true }, context(config));

        expect(result.key).toBe("workflow/task-files");
        expect(lock.current.recipes["workflow/task-files"]).toBeDefined();
    });

    /** A dry run lists what would be offered, and asks and writes nothing. */
    it("should list what a dry run would offer", async () => {
        const prompter = scriptedPrompter([]);
        const { ctx, managed } = adding({ prompter });
        const result = await addSubscription({ ref: "workflow/task-files", dryRun: true }, ctx);

        expect(result.recommendations?.pending.map((entry) => entry.target)).toEqual(["tools/helper", "quality"]);
        expect(prompter.asked).toEqual([]);
        expect(managed.files).toEqual({});
    });

    /**
     * `sous update` offers every recommendation still outstanding, even when nothing moves, so one
     * left pending earlier is asked about again; an accepted one is then built.
     */
    it("should offer outstanding recommendations during an update with nothing to update", async () => {
        const lockAt: Lockfile = {
            formatVersion: 1,
            repos: { r: { url: "https://github.com/acme/r", identity: "github.com/acme/r" } },
            recipes: { "workflow/task-files": { repo: "r", version: "1.1.0", hash, requestedBy: ["project"], kind: "subscribes" } },
        };
        const data = { repos: { r: { url: "https://github.com/acme/r" } }, subscriptions: { "workflow/task-files": {} } };
        const { config } = setup({ data, lock: lockAt, indexes: { r: recommendingIndex() } });
        const prompter = scriptedPrompter([true, false]);
        const ctx = context(config, { intents: ["build"], prompter });

        ctx.run.mockImplementation(async (intent: string, input: unknown) =>
            intent === "recipe.plan-update" ? IntentOutputs.of(await planUpdate(input as never, ctx)) : intent === "subscription.add" ? IntentOutputs.of({ recommendations: undefined }) : IntentOutputs.of({ ran: intent }),
        );

        const result = await updateSubscriptions({}, ctx);

        expect(result.nothingToUpdate).toBe(true);
        expect(result.plan.recommendations.map((entry) => [entry.target, entry.new === true])).toEqual([
            ["tools/helper", false],
            ["quality", false],
        ]);
        expect(prompter.asked).toEqual(["Subscribe to 'tools/helper' too?", "Subscribe to the whole namespace 'quality' too?"]);
        expect(result.recommendations?.accepted.map((entry) => entry.target)).toEqual(["tools/helper"]);
        expect(ctx.run).toHaveBeenLastCalledWith("build", {});
    });

    /** Both commands take the two switches; `--yes` says it leaves recommendations pending. */
    it("should register the switches on subscription add and update", () => {
        const intents = new Map<string, { input: { "~standard": { jsonSchema: { input: () => unknown } } }; cli?: { flags?: Record<string, unknown> } }>();

        registerSubscriptionIntents({ intents: { add: (definition: { intent: string }) => intents.set(definition.intent, definition as never) } } as never);

        for (const name of ["subscription.add", "update"]) {
            const schema = JSON.stringify(intents.get(name)?.input["~standard"].jsonSchema.input());

            expect(schema).toContain("acceptRecommendations");
            expect(schema).toContain("declineRecommendations");
            expect(schema).toContain("leave recommendations pending");
        }

        expect(intents.get("subscription.add")?.cli?.flags?.recommendedBy).toEqual({ hidden: true });
    });
});

describe("update with versions this Sous cannot use", () => {
    const data = { repos: { r: { url: "https://github.com/acme/r" } }, subscriptions: { "workflow/task-files": {} } };
    const onlyTaskFiles: Lockfile = {
        formatVersion: 1,
        repos: { r: { url: "https://github.com/acme/r", identity: "github.com/acme/r" } },
        recipes: { "workflow/task-files": { repo: "r", version: "1.0.0", hash, requestedBy: ["project"], kind: "subscribes" } },
    };

    /**
     * Sets up an update over workflow/task-files, pinned at 1.0.0, with the real resolver
     * (`resolveWanted`) choosing among the given versions, those in `requiresNewer` requiring
     * Sous >=1.9.0. The context names no Sous version, so it runs as 0.0.0. `globals` are the
     * chain's global flags, which the stand-in resolver reads through `ResolveOptions.checks`.
     */
    function updating(versions: string[], requiresNewer: string[], globals: Record<string, unknown> = {}) {
        const published = index({ "workflow/task-files": versions });

        for (const version of requiresNewer) {
            published.recipes["workflow/task-files"]!.versions[version]!.requires = { sous: ">=1.9.0" };
        }

        const { config, lock, resolver, services } = setup({ data, lock: onlyTaskFiles, indexes: { r: published } });
        const pins = (): Record<string, string> => Object.fromEntries(Object.entries(lock.current.recipes).map(([key, entry]) => [key, entry.version]));

        services["recipes.resolver"] = {
            ...resolver,
            resolve: (requests: readonly RecipeRequest[], options: ResolveOptions = {}) =>
                resolveWanted(
                    requests.map((request) => ({ ...wantedOf(request.ref)!, requestedBy: request.requestedBy, ...(request.kind === undefined ? {} : { kind: request.kind }) })),
                    {
                        indexes: options.indexes ?? new Map([["r", published]]),
                        repos: { r: { url: "https://github.com/acme/r", identity: "github.com/acme/r" } },
                        loadManifest: () => ({ depends: [], subscribes: [] }),
                        parseDependency: () => [],
                        usability: { ...sousVersionFacts(undefined, options.checks ?? { env: {} }), leftOut: () => [], allLeftOut: () => [] },
                        pinned: pins(),
                        ...(options.keep === undefined ? {} : { keep: options.keep }),
                    },
                ),
        };

        const ctx = Object.assign(context(config, { intents: ["build"] }), { globals });

        ctx.run.mockImplementation(async (intent: string, input: unknown) => (intent === "recipe.plan-update" ? IntentOutputs.of(await planUpdate(input as never, ctx)) : IntentOutputs.of({ ran: intent })));

        return { ctx, lock };
    }

    /**
     * `sous update` moves a pin this Sous cannot use up to a newer version it can use, and says which
     * newer version it held back.
     *
     * pinned 1.0.0 (requires >=1.9.0); 1.1.0 usable; 1.2.0 requires >=1.9.0
     * // -> pin moves to 1.1.0; warning "workflow/task-files 1.2.0 requires Sous >=1.9.0; using workflow/task-files 1.1.0, instead. ..."
     */
    it("should move a pin this Sous cannot use up to a newer usable version", async () => {
        const { ctx, lock } = updating(["1.0.0", "1.1.0", "1.2.0"], ["1.0.0", "1.2.0"]);

        await updateSubscriptions({ yes: true }, ctx);

        expect(lock.current.recipes["workflow/task-files"]?.version).toBe("1.1.0");
        expect(ctx.reporter.at("warning")).toContain(
            'workflow/task-files 1.2.0 requires Sous >=1.9.0; using workflow/task-files 1.1.0, instead. Run "sous upgrade" to use workflow/task-files 1.2.0.',
        );
    });

    /**
     * `sous update` never moves a pin down: when the pinned version is one this Sous cannot use and
     * only older versions are usable, it stops before writing anything, saying the project cannot be
     * updated.
     *
     * pinned 1.1.0 (requires >=1.9.0); only 1.0.0 usable // -> stops; the lockfile is unchanged
     */
    it("should stop without writing when only older versions are usable", async () => {
        const { ctx, lock } = updating(["1.0.0", "1.1.0"], ["1.1.0"]);
        const before = { ...onlyTaskFiles, recipes: { "workflow/task-files": { ...onlyTaskFiles.recipes["workflow/task-files"]!, version: "1.1.0" } } };

        lock.current = before;

        const error = await updateSubscriptions({ yes: true }, ctx).then(
            () => undefined,
            (caught: unknown) => caught as PinnedRequirementError,
        );

        expect(error).toBeInstanceOf(PinnedRequirementError);
        expect(error?.message).toBe(
            "workflow/task-files is pinned at 1.1.0 for this project, via the project lockfile. That recipe requires Sous >=1.9.0; your current version of Sous (0.0.0) does not meet the requirement.",
        );
        expect(error?.details[0]).toBe("Before Sous can update this project, you must do one of the following:");
        expect(lock.current).toBe(before);
    });

    /**
     * `--skip-sous-version-checks` gets past every version's `requires.sous`: the update takes the
     * newest version in range, and says nothing about a version held back.
     *
     * pinned 1.0.0; 1.1.0 and 1.2.0 require >=1.9.0; --skip-sous-version-checks // -> pin moves to 1.2.0
     */
    it("should take the newest version when the flag skips Sous version checks", async () => {
        const { ctx, lock } = updating(["1.0.0", "1.1.0", "1.2.0"], ["1.1.0", "1.2.0"], { "skip-sous-version-checks": true });

        await updateSubscriptions({ yes: true }, ctx);

        expect(lock.current.recipes["workflow/task-files"]?.version).toBe("1.2.0");
        expect(ctx.reporter.at("warning").join("\n")).not.toContain("requires Sous");
    });
});
