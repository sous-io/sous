import { describe, expect, it } from "vitest";
import { ConfigError, SousRequirementError } from "@sous-io/sous-plugin-api";
import type { BuildPrepareResult } from "../src/types.js";
import { isLocked } from "../src/prepare.js";
import { harness, locked, plugin } from "./helpers.js";

describe("build.prepare", () => {
    /**
     * A switched-on subscription the lockfile does not pin yet is locked, keeping every pin there
     * is, and the config is marked changed so the next chain sees it.
     *
     * subscriptions: { acme: {} }, lockfile empty; // -> locked.added [acme/jira 1.0.0]
     */
    it("should lock a new subscription and mark the config changed", async () => {
        const h = await harness({
            world: (world) => {
                world.config = { subscriptions: { acme: {} } };
                world.published = { "acme/jira": { repo: "acme", namespace: "acme", version: "1.0.0" } };
            },
        });
        const before = h.engine.config.buildNumber;
        const result = await h.run<BuildPrepareResult>("build.prepare", { offline: true });

        expect(result.locked.added).toEqual([{ key: "acme/jira", to: "1.0.0" }]);
        expect(h.world.lockfile.recipes["acme/jira"]?.version).toBe("1.0.0");
        expect(h.world.resolveCalls[0]).toEqual({ keep: {}, keepPins: {}, download: true, checks: "passed" });

        await h.run("build.prepare", { offline: true });
        expect(h.engine.config.buildNumber).toBeGreaterThan(before);
    });

    /**
     * A new subscription whose recipe's manifest cannot be read is not locked: a lockfile written
     * then would leave out what it depends on (#291). The build says so.
     *
     * subscriptions: { acme: {} }, acme/jira unreadable; // -> no lockfile write, "The lockfile was not written, ..."
     */
    it("should not write the lockfile while a recipe cannot be read", async () => {
        const h = await harness({
            world: (world) => {
                world.config = { subscriptions: { acme: {} } };
                world.published = { "acme/jira": { repo: "acme", namespace: "acme", version: "1.0.0" } };
                world.unreadable = ["acme/jira"];
            },
        });
        const result = await h.run<BuildPrepareResult>("build.prepare", { offline: true });

        expect(result.locked.unchanged).toBe(true);
        expect(h.world.lockWrites).toEqual([]);
        expect(h.reporter.messages.map((entry) => String(entry.message))).toContain("The lockfile was not written, because sous could not read what acme/jira depends on.");
    });

    /**
     * A switched-off subscription is not locked, and a locked one is not resolved again.
     *
     * subscriptions: { off: { enabled: false }, acme: {} } with acme/jira pinned; // -> no resolve
     */
    it("should leave switched-off and already locked subscriptions alone", async () => {
        const h = await harness({
            world: (world) => {
                world.config = { subscriptions: { off: { enabled: false }, acme: {} } };
                world.lockfile = { formatVersion: 1, repos: {}, recipes: { "acme/jira": locked("1.0.0") } } as never;
            },
        });
        const result = await h.run<BuildPrepareResult>("build.prepare", { offline: true });

        expect(result.locked.unchanged).toBe(true);
        expect(h.world.resolveCalls).toEqual([]);
        expect(h.world.lockWrites).toEqual([]);
    });

    /**
     * A repository whose index hash the lockfile lacks regains it once the cache has one, though
     * no pin changed; a dry run writes nothing (gh-204, bug 36).
     *
     * repos.acme without indexHash, cache hash H; // -> lockfile repos.acme.indexHash = H
     */
    it("should write a repository's missing index hash once the cache has one", async () => {
        const setUp = () =>
            harness({
                world: (world) => {
                    world.config = { subscriptions: { acme: {} } };
                    world.lockfile = { formatVersion: 1, repos: { acme: { url: "https://x" } }, recipes: { "acme/jira": locked("1.0.0") } } as never;
                    world.indexHashes = { acme: "sha256-h" };
                },
            });

        const dry = await setUp();
        await dry.run<BuildPrepareResult>("build.prepare", { offline: true, dryRun: true });
        expect(dry.world.lockWrites).toEqual([]);

        const h = await setUp();
        const before = h.engine.config.buildNumber;
        const result = await h.run<BuildPrepareResult>("build.prepare", { offline: true });

        expect(h.world.lockfile.repos["acme"]?.indexHash).toBe("sha256-h");
        expect(result.locked.unchanged).toBe(true);
        expect(h.engine.config.buildNumber).toBe(before);
    });

    /**
     * What the store is missing is restored; skipped recipes and unanswered variables are listed;
     * active core recipes count as seeded; `build.prepared` fires with the result.
     *
     * build.prepare; // -> { restored: ["acme/jira"], skipped: [...], seeded: ["core/sous"] }
     */
    it("should restore, list skipped recipes and fire build.prepared", async () => {
        const events: unknown[] = [];
        const h = await harness({
            world: (world) => {
                world.lockfile = { formatVersion: 1, repos: {}, recipes: { "acme/jira": locked("1.0.0") } } as never;
                world.restoreReport = { restored: ["acme/jira"], alreadyPresent: [], failed: [] };
                world.skipped = [{ key: "acme/off", reason: "subscription-disabled", message: "" }];
                world.active = [{ id: "core/sous", source: "core" } as never, { id: "acme/jira", source: "store" } as never];
            },
            extra: [plugin("listener", (sous) => sous.on("build.prepared", (event) => void events.push(event.payload)))],
        });
        const result = await h.run<BuildPrepareResult>("build.prepare", { offline: true });

        expect(events).toEqual([result]);
        expect(result.restored.restored).toEqual(["acme/jira"]);
        expect(result.skipped.map((skipped) => skipped.key)).toEqual(["acme/off"]);
        expect(result.seeded).toEqual(["core/sous"]);
        expect(h.world.restoreCalls).toEqual([{}]);
        expect(h.world.indexCalls).toBe(0);
    });

    /**
     * Upstream: a newer in-range version is reported, not installed, unless the repository or the
     * subscription prefers newer versions, which moves the pin and restores it.
     *
     * acme/jira pinned 1.0.0, 1.2.0 published; // -> newer [{ from: "1.0.0", to: "1.2.0" }]
     * with repos.acme.alwaysPull;              // -> locked.updated, restore { keys: ["acme/jira"] }
     */
    it("should report newer versions, and move the ones that prefer them", async () => {
        const setUp = (alwaysPull: boolean) =>
            harness({
                world: (world) => {
                    world.config = { subscriptions: { acme: {} }, repos: { acme: { url: "https://x", alwaysPull } } };
                    world.lockfile = { formatVersion: 1, repos: {}, recipes: { "acme/jira": locked("1.0.0") } } as never;
                    world.published = { "acme/jira": { repo: "acme", namespace: "acme", version: "1.2.0" } };
                    world.indexes = { indexes: [{ repo: "acme", source: "network" } as never], failed: [] };
                },
            });

        const reported = await setUp(false);
        const report = await reported.run<BuildPrepareResult>("build.prepare");

        expect(report.newer).toEqual([{ key: "acme/jira", from: "1.0.0", to: "1.2.0" }]);
        expect(report.checkedUpstream).toBe(true);
        expect(report.locked.unchanged).toBe(true);

        const moving = await setUp(true);
        const moved = await moving.run<BuildPrepareResult>("build.prepare");

        expect(moved.newer).toEqual([]);
        expect(moved.locked.updated).toEqual([{ key: "acme/jira", from: "1.0.0", to: "1.2.0" }]);
        expect(moving.world.restoreCalls).toEqual([{}, { keys: ["acme/jira"] }]);
    });

    /**
     * In continuous integration (a truthy `CI`), always-pull moves nothing: the lockfile is used
     * exactly as committed, and the versions always-pull would have moved are listed with the
     * setting that asks for them. A dry run in CI behaves the same.
     *
     * CI=true, acme/jira pinned 1.0.0, 1.2.0 published, repos.acme.alwaysPull
     * // -> locked.unchanged, heldInCI [{ key: "acme/jira", from: "1.0.0", to: "1.2.0", setBy }], no move restored
     */
    it("should move nothing in CI, listing what always-pull would have moved", async () => {
        for (const dryRun of [false, true]) {
            const h = await harness({
                env: { CI: "true" },
                world: (world) => {
                    world.config = { subscriptions: { acme: {} }, repos: { acme: { url: "https://x", alwaysPull: true } } };
                    world.lockfile = { formatVersion: 1, repos: {}, recipes: { "acme/jira": locked("1.0.0") } } as never;
                    world.published = { "acme/jira": { repo: "acme", namespace: "acme", version: "1.2.0" } };
                    world.indexes = { indexes: [{ repo: "acme", source: "network" } as never], failed: [] };
                },
            });
            const report = await h.run<BuildPrepareResult>("build.prepare", { dryRun });

            expect(report.locked.unchanged).toBe(true);
            expect(report.pulled).toBeUndefined();
            expect(report.heldInCI).toEqual([expect.objectContaining({ key: "acme/jira", from: "1.0.0", to: "1.2.0" })]);
            expect(report.heldInCI![0]!.setBy).not.toBe("");
            expect(h.world.lockWrites).toEqual([]);
            expect(h.world.restoreCalls.filter((call) => call.keys !== undefined)).toEqual([]);
        }
    });

    /**
     * A `CI` set to an "off" spelling is not continuous integration, so always-pull moves as usual.
     *
     * CI=false, repos.acme.alwaysPull; // -> locked.updated [1.0.0 -> 1.2.0]
     */
    it("should move as usual when CI is set to an off spelling", async () => {
        const h = await harness({
            env: { CI: "false" },
            world: (world) => {
                world.config = { subscriptions: { acme: {} }, repos: { acme: { url: "https://x", alwaysPull: true } } };
                world.lockfile = { formatVersion: 1, repos: {}, recipes: { "acme/jira": locked("1.0.0") } } as never;
                world.published = { "acme/jira": { repo: "acme", namespace: "acme", version: "1.2.0" } };
                world.indexes = { indexes: [{ repo: "acme", source: "network" } as never], failed: [] };
            },
        });
        const report = await h.run<BuildPrepareResult>("build.prepare");

        expect(report.heldInCI).toBeUndefined();
        expect(report.locked.updated).toEqual([{ key: "acme/jira", from: "1.0.0", to: "1.2.0" }]);
    });

    /**
     * `latest` reads every trusted index upstream whatever its age, once, and the upstream check
     * uses what it read; without it, the cache's freshness decides. It reads even with nothing
     * pinned yet, and never with `offline`.
     *
     * build.prepare { latest: true }; // -> getAll called once, with { latest: true }
     */
    it("should read every index upstream once with latest", async () => {
        const setUp = (pinned: boolean) =>
            harness({
                world: (world) => {
                    world.config = { subscriptions: {}, repos: { acme: { url: "https://x" } } };
                    world.lockfile = { formatVersion: 1, repos: {}, recipes: pinned ? { "acme/jira": locked("1.0.0") } : {} } as never;
                    world.published = { "acme/jira": { repo: "acme", namespace: "acme", version: "1.2.0" } };
                    world.indexes = { indexes: [{ repo: "acme", source: "network" } as never], failed: [] };
                },
            });

        const pinned = await setUp(true);
        const report = await pinned.run<BuildPrepareResult>("build.prepare", { latest: true });

        expect(pinned.world.indexOptions).toEqual([{ latest: true }]);
        expect(report.newer).toEqual([{ key: "acme/jira", from: "1.0.0", to: "1.2.0" }]);

        const plain = await setUp(true);

        await plain.run<BuildPrepareResult>("build.prepare");
        expect(plain.world.indexOptions).toEqual([{}]);

        const empty = await setUp(false);

        await empty.run<BuildPrepareResult>("build.prepare", { latest: true });
        expect(empty.world.indexOptions).toEqual([{ latest: true }]);

        const offline = await setUp(true);

        await offline.run<BuildPrepareResult>("build.prepare", { latest: true, offline: true });
        expect(offline.world.indexOptions).toEqual([]);
    });

    /**
     * Each newer version found and each pin moved carries what the update changes, from
     * `recipes.changes` (ADR 0052), once per recipe and pair of versions.
     *
     * acme/jira pinned 1.0.0, 1.2.0 published; // -> changes [{ key: "acme/jira", from: "1.0.0", to: "1.2.0", summary }]
     */
    it("should carry what each newer version and each moved pin changes", async () => {
        const summary = [{ label: "Added", value: "the skill triage" }];
        const setUp = (alwaysPull: boolean) =>
            harness({
                world: (world) => {
                    world.config = { subscriptions: { acme: {} }, repos: { acme: { url: "https://x", alwaysPull } } };
                    world.lockfile = { formatVersion: 1, repos: {}, recipes: { "acme/jira": locked("1.0.0") } } as never;
                    world.published = { "acme/jira": { repo: "acme", namespace: "acme", version: "1.2.0" } };
                    world.indexes = { indexes: [{ repo: "acme", source: "network" } as never], failed: [] };
                    world.changeSummaries = { "acme/jira 1.0.0 1.2.0": summary };
                },
            });

        for (const alwaysPull of [false, true]) {
            const result = await (await setUp(alwaysPull)).run<BuildPrepareResult>("build.prepare");

            expect(result.changes).toEqual([{ key: "acme/jira", repo: "r", from: "1.0.0", to: "1.2.0", summary }]);
        }
    });

    /**
     * A dry run checks upstream as the real build does and shows what always-pull would move, but
     * writes the lockfile only as a dry run and fetches nothing it moved.
     *
     * acme/jira pinned 1.0.0, 1.2.0 published, repos.acme.alwaysPull, dryRun
     * // -> locked.updated [1.0.0 -> 1.2.0], every lock write a dry run, no restore
     */
    it("should show what always-pull would move on a dry run, writing nothing", async () => {
        const h = await harness({
            world: (world) => {
                world.config = { subscriptions: { acme: {} }, repos: { acme: { url: "https://x", alwaysPull: true } } };
                world.lockfile = { formatVersion: 1, repos: {}, recipes: { "acme/jira": locked("1.0.0") } } as never;
                world.published = { "acme/jira": { repo: "acme", namespace: "acme", version: "1.2.0" } };
                world.indexes = { indexes: [{ repo: "acme", source: "network" } as never], failed: [] };
            },
        });
        const report = await h.run<BuildPrepareResult>("build.prepare", { dryRun: true });

        expect(report.checkedUpstream).toBe(true);
        expect(report.locked.updated).toEqual([{ key: "acme/jira", from: "1.0.0", to: "1.2.0" }]);
        expect(h.world.lockWrites.every((write) => write.dryRun)).toBe(true);
        expect(h.world.restoreCalls).toEqual([]);
    });

    /**
     * Always-pull carries down: a recipe a subscription brings in moves when that subscription
     * always pulls, even from another repository, and the move says which setting asked for it; a
     * `false` on the recipe itself keeps its pin, and an unrelated recipe stays.
     *
     * omakase/house always pulls and holds acme/member and other/lib; acme/stay says false
     * // -> acme/member and other/lib move; acme/stay and lone/recipe are only reported
     */
    it("should move what an always-pull recipe brings in, and say why", async () => {
        const h = await harness({
            world: (world) => {
                world.config = { subscriptions: { "omakase/house": { alwaysPull: true }, "lone/recipe": {} }, versions: { "acme/stay": { alwaysPull: false } } };
                world.lockfile = {
                    formatVersion: 1,
                    repos: {},
                    recipes: {
                        "omakase/house": locked("1.0.0"),
                        "acme/member": { ...locked("1.0.0"), requestedBy: ["omakase/house"], kind: "subscribes" },
                        "acme/stay": { ...locked("1.0.0"), requestedBy: ["omakase/house"], kind: "subscribes" },
                        "other/lib": { ...locked("1.0.0"), repo: "other", requestedBy: ["acme/member"], kind: "depends" },
                        "lone/recipe": locked("1.0.0"),
                    },
                } as never;
                world.published = {
                    "omakase/house": { repo: "acme", namespace: "omakase", version: "1.0.0" },
                    "acme/member": { repo: "acme", namespace: "acme", version: "1.1.0", requestedBy: ["omakase/house"] },
                    "acme/stay": { repo: "acme", namespace: "acme", version: "1.1.0", requestedBy: ["omakase/house"] },
                    "other/lib": { repo: "other", namespace: "other", version: "2.0.0", requestedBy: ["acme/member"] },
                    "lone/recipe": { repo: "acme", namespace: "lone", version: "1.5.0" },
                };
                world.indexes = { indexes: [{ repo: "acme", source: "network" } as never, { repo: "other", source: "network" } as never], failed: [] };
            },
        });
        const result = await h.run<BuildPrepareResult>("build.prepare");

        expect(result.newer).toEqual([
            { key: "acme/stay", from: "1.0.0", to: "1.1.0" },
            { key: "lone/recipe", from: "1.0.0", to: "1.5.0" },
        ]);
        expect(result.pulled).toEqual([
            { key: "acme/member", to: "1.1.0", setBy: "'omakase/house', which brings it in" },
            { key: "other/lib", to: "2.0.0", setBy: "'acme/member', which brings it in" },
        ]);
        expect(result.locked.updated.map((change) => change.key)).toEqual(["acme/member", "other/lib"]);
    });

    /**
     * A subscription entry and a `versions` entry for one key that disagree are warned about once
     * per build, naming the value used; a pin the project's range setting no longer allows is
     * locked again.
     *
     * subscriptions: { acme: { alwaysPull: true } }, versions: { acme: { alwaysPull: false, range: "^2" } }, acme/jira pinned 1.0.0
     * // -> a warning; a resolve that relocks acme/jira
     */
    it("should warn about a disagreement and relock a pin outside the project's range", async () => {
        const h = await harness({
            world: (world) => {
                world.config = { subscriptions: { acme: { alwaysPull: true } }, versions: { acme: { alwaysPull: false, range: "^2" } } };
                world.lockfile = { formatVersion: 1, repos: {}, recipes: { "acme/jira": locked("1.0.0") } } as never;
                world.published = { "acme/jira": { repo: "acme", namespace: "acme", version: "2.0.0" } };
            },
        });

        await h.run<BuildPrepareResult>("build.prepare", { offline: true });

        expect(h.reporter.messages.map((entry) => String(entry.message)).join("\n")).toContain(
            "The subscription to 'acme' sets alwaysPull to true, and its entry under 'versions' sets it to false. This build uses the subscription's value, true.",
        );
        expect(h.world.resolveCalls).toHaveLength(1);
    });

    /**
     * A version pinned for one holder alone is compared with the version the newest resolve gives
     * that holder: its own pin there, else the shared version, which the resolver chose within that
     * holder's range. Each is reported apart from the shared version, naming its holder.
     *
     * acme/lib 2.0.0 shared, 1.0.0 for acme/one and for acme/two alone;
     * newest: 2.1.0 shared, 1.3.0 for acme/one alone, acme/two on the shared version
     * // -> newer [2.0.0 -> 2.1.0, 1.0.0 -> 1.3.0 for acme/one, 1.0.0 -> 2.1.0 for acme/two]
     */
    it("should report a newer version of a version pinned for one holder alone, naming the holder", async () => {
        const h = await harness({
            world: (world) => {
                world.config = { subscriptions: {} };
                world.lockfile = {
                    formatVersion: 1,
                    repos: {},
                    recipes: {
                        "acme/lib": {
                            ...locked("2.0.0"),
                            requestedBy: ["acme/one", "acme/three", "acme/two"],
                            kind: "depends",
                            pins: { "acme/one": { version: "1.0.0", hash: "h" }, "acme/two": { version: "1.0.0", hash: "h" } },
                        },
                    },
                } as never;
                world.published = { "acme/lib": { repo: "acme", namespace: "acme", version: "2.1.0", requestedBy: ["acme/one", "acme/three", "acme/two"], pins: { "acme/one": "1.3.0" } } };
                world.indexes = { indexes: [{ repo: "acme", source: "network" } as never], failed: [] };
            },
        });
        const report = await h.run<BuildPrepareResult>("build.prepare");

        expect(report.newer).toEqual([
            { key: "acme/lib", from: "2.0.0", to: "2.1.0" },
            { key: "acme/lib", from: "1.0.0", to: "1.3.0", holder: "acme/one" },
            { key: "acme/lib", from: "1.0.0", to: "2.1.0", holder: "acme/two" },
        ]);
        expect(report.locked.unchanged).toBe(true);
    });

    /**
     * A repository that could not be read is a warning, never a failure.
     *
     * getAll -> failed [{ repo: "acme" }]; // -> warning "Sous could not check the repository 'acme'..."
     */
    it("should warn about an upstream check that failed and go on", async () => {
        const h = await harness({
            world: (world) => {
                world.lockfile = { formatVersion: 1, repos: {}, recipes: { "acme/jira": locked("1.0.0") } } as never;
                world.indexes = { indexes: [], failed: [{ repo: "acme", attempts: [{ strategy: "http", reason: "403" }], fixes: [] }] };
            },
        });
        const result = await h.run<BuildPrepareResult>("build.prepare");

        expect(result.checkedUpstream).toBe(false);
        expect(h.reporter.at("warning").join("\n")).toContain("Sous could not check the repository 'acme' for a newer version");
    });

    /**
     * A repository whose upstream check failed, and whose cached copy answered instead, is a
     * warning naming why, printed once however many builds this process runs; the newer versions
     * that copy shows are marked as coming from it.
     *
     * getAll -> [{ repo: "acme", source: "stale", problem: "could not read ..." }]
     * // -> warning "Sous could not check the repository 'acme' for a newer version, so this build uses the copy of its index that it already had."
     * // -> newer [{ key: "acme/jira", from: "1.0.0", to: "1.2.0", staleIndex: true }]
     */
    it("should warn once about a stale fallback, and mark the newer versions it shows", async () => {
        const h = await harness({
            world: (world) => {
                world.config = { subscriptions: { acme: {} }, repos: { acme: { url: "https://x" } } };
                world.lockfile = { formatVersion: 1, repos: {}, recipes: { "acme/jira": locked("1.0.0") } } as never;
                world.published = { "acme/jira": { repo: "acme", namespace: "acme", version: "1.2.0" } };
                world.indexes = { indexes: [{ repo: "acme", source: "stale", problem: "could not read github.com/acme/recipes." } as never], failed: [] };
            },
        });
        const first = await h.run<BuildPrepareResult>("build.prepare");

        await h.run<BuildPrepareResult>("build.prepare");

        const warnings = h.reporter.at("warning").filter((text) => text.includes("Sous could not check the repository 'acme'"));

        expect(warnings).toEqual([
            "Sous could not check the repository 'acme' for a newer version, so this build uses the copy of its index that it already had.\n  could not read github.com/acme/recipes.",
        ]);
        expect(first.checkedUpstream).toBe(false);
        expect(first.newer).toEqual([{ key: "acme/jira", from: "1.0.0", to: "1.2.0", staleIndex: true }]);
    });
});

describe("isLocked()", () => {
    const lockfile = (recipes: Record<string, ReturnType<typeof locked>>) => ({ formatVersion: 1, repos: {}, recipes }) as never;

    /**
     * A recipe subscription is locked when its key is pinned for the project within range; a
     * namespace when every pin under it is.
     *
     * isLocked("acme/jira", { range: "^1" }, { "acme/jira": 1.4.0 }); // -> true
     */
    it("should check the pin, its holder and its range", () => {
        expect(isLocked("acme/jira", {}, lockfile({ "acme/jira": locked("1.4.0") }))).toBe(true);
        expect(isLocked("acme/jira", { range: "^2" }, lockfile({ "acme/jira": locked("1.4.0") }))).toBe(false);
        expect(isLocked("acme", { range: "^1" }, lockfile({ "acme/jira": locked("1.4.0"), "acme/x": locked("1.0.0") }))).toBe(true);
        expect(isLocked("acme", {}, lockfile({ "other/x": locked("1.0.0") }))).toBe(false);
        expect(isLocked("acme/jira", {}, lockfile({ "acme/jira": { ...locked("1.0.0"), requestedBy: ["acme/base"] } }))).toBe(false);
    });

    /**
     * The retired recipes the lockfile pins are listed, except one skipped on this machine, which is
     * not built here.
     *
     * retired: acme/widget, acme/off (skipped) // -> retired: [acme/widget]
     */
    it("should list the retired recipes built here", async () => {
        const widget = { key: "acme/widget", repo: "acme", version: "0.1.2", requestedBy: ["project"], subscription: "acme/widget", replacements: [] };
        const h = await harness({
            world: (world) => {
                world.retired = [widget, { ...widget, key: "acme/off", subscription: "acme/off" }];
                world.skipped = [{ key: "acme/off", reason: "subscription-disabled", message: "" }];
            },
        });
        const result = await h.run<BuildPrepareResult>("build.prepare", { offline: true });

        expect(result.retired).toEqual([widget]);
    });
});

describe("build.prepare with versions this Sous cannot use", () => {
    const HELD_BACK = 'acme/jira 1.4.0 requires Sous >=1.9.0; using acme/jira 1.3.2, instead. Run "sous upgrade" to use acme/jira 1.4.0.';

    /**
     * A resolve whose result the build writes says each newer version in range it held back, once,
     * in the resolver's own words, and passes the chain's switches (`checks`) so
     * `--skip-sous-version-checks` reaches it.
     *
     * subscriptions: { acme: {} }, lockfile empty, 1.4.0 held back // -> warning HELD_BACK, once
     */
    it("should say once which newer version a resolve held back", async () => {
        const h = await harness({
            world: (world) => {
                world.config = { subscriptions: { acme: {} } };
                world.published = { "acme/jira": { repo: "acme", namespace: "acme", version: "1.3.2" } };
                world.heldBack = [
                    {
                        key: "acme/jira",
                        repo: "acme",
                        version: "1.4.0",
                        reason: { kind: "requires-sous", range: ">=1.9.0" },
                        using: "1.3.2",
                        usingFormat: 1,
                        sousVersion: "1.8.3",
                        message: HELD_BACK,
                    },
                ];
            },
        });

        await h.run<BuildPrepareResult>("build.prepare", { offline: true });

        expect(h.reporter.at("warning").filter((message) => message === HELD_BACK)).toHaveLength(1);
        expect(h.world.resolveCalls[0]?.checks).toBe("passed");
    });

    /**
     * A resolve that stops at a pinned version this Sous cannot use stops the build with that
     * message, instead of being printed as a problem and built around; so does an unmet Sous
     * requirement, and a pinned entry this Sous cannot read at all (a `ConfigError` with `pinned`).
     *
     * resolve throws "acme/jira is pinned at 1.4.0 ..." // -> build.prepare rejects with it
     */
    it("should stop at a pinned version this Sous cannot use, with its message", async () => {
        const pinned = { key: "acme/jira", version: "1.4.0", reason: { kind: "unreadable-entry" as const }, sousVersion: "1.8.3" };
        const errors = [
            Object.assign(new ConfigError("acme/jira is pinned at 1.4.0 for this project, via the project lockfile. That version is published in a form your current version of Sous (1.8.3) cannot read."), {
                pinned,
                purpose: "build",
            }),
            new SousRequirementError("acme/jira is pinned at 1.4.0 for this project, via the project lockfile.", { subject: "acme/jira", range: ">=1.9.0", running: "1.8.3" }),
        ];

        for (const error of errors) {
            const h = await harness({
                world: (world) => {
                    world.config = { subscriptions: { acme: {} } };
                    world.published = { "acme/jira": { repo: "acme", namespace: "acme", version: "1.4.0" } };
                    world.resolveError = error;
                },
            });

            await expect(h.run<BuildPrepareResult>("build.prepare", { offline: true })).rejects.toBe(error);
            expect(h.world.lockWrites).toEqual([]);
        }
    });

    /**
     * Any other resolve error is still printed as a problem, and the build goes on.
     *
     * resolve throws "the network is down" // -> problem "Sous could not work out which version of 'acme' to use, ..."
     */
    it("should still print any other resolve error as a problem", async () => {
        const h = await harness({
            world: (world) => {
                world.config = { subscriptions: { acme: {} } };
                world.published = { "acme/jira": { repo: "acme", namespace: "acme", version: "1.4.0" } };
                world.resolveError = new Error("the network is down");
            },
        });

        await h.run<BuildPrepareResult>("build.prepare", { offline: true });

        expect(h.reporter.at("warning")).toContain("Sous could not work out which version of 'acme' to use, so nothing from it was compiled.\n  the network is down");
    });
});
