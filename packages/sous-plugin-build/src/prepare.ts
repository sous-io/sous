import { inContinuousIntegration, IntentOutputs, needsNewerSous, type Context } from "@sous-io/sous-plugin-api";
import type { HeldBackVersion, LockDiff, PinnedUnusableStop, RecipesIndexCache, RecipesLock, RecipesResolver, RecipesVersions, ResolvedRecipe, ResolveResult, RestoreReport, SubscriptionEntry, VersionChanges } from "@sous-io/sous-plugin-recipes/types";
import semver from "semver";
import type { BuildPrepareInput, BuildPrepareResult } from "./types.js";

/** The lockfile, as `recipes.lock` reads it. */
type Lockfile = ReturnType<RecipesLock["read"]>;

/** The holder a subscription's own pins are requested by. */
const PROJECT_HOLDER = "project";

/** The `addedBy` of a subscription sous provides itself. */
const BUILT_IN_ADDED_BY = "sous";

/** A lock diff that changed nothing. */
export const NO_CHANGE: LockDiff = Object.freeze({
    added: [],
    removed: [],
    updated: [],
    changed: [],
    reposAdded: [],
    reposRemoved: [],
    unchanged: true,
}) as LockDiff;

/** A restore that restored nothing. */
export const NOTHING_RESTORED: RestoreReport = Object.freeze({ restored: [], alreadyPresent: [], failed: [] }) as RestoreReport;

/**
 * `build.prepare` (internal): gets the project's recipes ready to compile. In order:
 *
 * 1. seeding the core recipe: the `recipes.core` contributor does this while the config is built,
 *    so this only lists the core recipes that are active;
 * 2. locking every switched-on subscription the lockfile does not pin yet;
 * 3. restoring what the store is missing, at exactly the pinned versions;
 * 4. checking upstream: a recipe for which always-pull is on (`recipes.versions`: its own entry,
 *    its namespace's, a recipe that brings it in and always pulls, or its repository's) moves to
 *    the newest version in range; every other newer version is only reported. In continuous
 *    integration (`inContinuousIntegration`) nothing moves: the versions always-pull would have
 *    moved are listed (`heldInCI`), so a CI build uses exactly the committed lockfile;
 * 5. finding the pinned recipes their repository retired, from the indexes now cached.
 *
 * With `latest`, every trusted index is read upstream first, whatever its age, and cached.
 *
 * A dry run reads upstream exactly when the real run would and writes nothing: the index cache
 * keeps what it read in memory and what it downloads goes to a temporary directory
 * (`recipes.index-cache`), so it shows what a real build would lock and move. A failed upstream check is reported and then
 * ignored, because a build must not depend on the network being up; an error saying the project
 * needs a newer Sous, or that the lockfile pins a version this Sous cannot use, stops the build
 * instead, with its own message. Every newer version in range that a resolve it writes held back,
 * because this Sous cannot use it, is said once. When the lockfile changed, the config is marked
 * changed, so the next chain sees the recipes it now pins.
 */
export async function prepare(input: BuildPrepareInput, ctx: Context): Promise<IntentOutputs<BuildPrepareResult>> {
    // Internal: what it did is reported by `build` as it runs, so it returns the result as data only.
    return IntentOutputs.of(await prepareProject(input, ctx));
}

async function prepareProject(input: BuildPrepareInput, ctx: Context): Promise<BuildPrepareResult> {
    const dryRun = input.dryRun === true;
    const lock = ctx.services.get("recipes.lock");
    const resolver = ctx.services.get("recipes.resolver");
    const active = ctx.services.get("recipes.active");
    const subscriptions = switchedOn(ctx.config.get("subscriptions") ?? {});

    const seeded = active
        .list()
        .filter((recipe) => recipe.source === "core")
        .map((recipe) => recipe.id);

    let current = lock.read();
    let locked: LockDiff = NO_CHANGE;
    const versions = ctx.services.has("recipes.versions") ? ctx.services.get("recipes.versions") : undefined;

    warnAboutDisagreements(versions, ctx);

    const heldBack = heldBackReporter(ctx);

    // 1b. `--latest`: every trusted index is read upstream now, whatever its age, and cached (kept in
    // memory by a dry run), so locking, always-pull and the newer-version report all use it.
    const refreshed = input.latest === true && input.offline !== true ? await readLatest(ctx) : undefined;

    // 2. Lock new subscriptions, what the project's own recipes need from other repositories, and
    // the recipes whose pin the project's range setting no longer allows.
    const unlocked = Object.entries(subscriptions).filter(([key, entry]) => !isLocked(key, entry, current));
    // A resolver that knows nothing of the project's own recipes (a stand-in) leaves their holds alone.
    const projectChanged = resolver.projectRequests !== undefined && !projectHoldsMatch(resolver.projectRequests(), current);
    const outOfRange = versions === undefined ? [] : pinsOutsideProjectRange(current, versions);

    if (unlocked.length > 0 || projectChanged || outOfRange.length > 0) {
        try {
            // A recipe whose index does not record what it depends on is downloaded to read it
            // (by a dry run too, into its temporary directory).
            const resolved = await resolver.resolveSubscriptions({ ...lock.held(current), download: true, checks: ctx });

            warnAboutProblems(resolved, ctx);
            heldBack.report(resolved.heldBack);

            // A lockfile written without an unread recipe's dependencies would drop their pins (#291).
            if (resolved.unreadable.length === 0) {
                const next = lock.fromResolved(resolved.resolved, current);

                locked = await lock.write(next, { dryRun });
                current = next;
            } else {
                ctx.reporter.problem(unreadableNotWritten(resolved.unreadable));
            }
        } catch (error) {
            if (stopsTheBuild(error)) {
                throw error;
            }

            const keys = [...unlocked.map(([key]) => `'${key}'`), ...outOfRange.map((key) => `'${key}'`), ...(projectChanged ? ["what this project's own recipes depend on"] : [])].join(", ");

            ctx.reporter.problem(`Sous could not work out which version of ${keys} to use, so nothing from it was compiled.`, { cause: describe(error) });
        }
    }

    // 3. Restore.
    let restored: RestoreReport = NOTHING_RESTORED;

    if (!dryRun && Object.keys(current.recipes).length > 0) {
        try {
            restored = await lock.restore();
        } catch (error) {
            if (stopsTheBuild(error)) {
                throw error;
            }

            ctx.reporter.problem(`Sous could not restore the recipes this project's lockfile pins.`, { cause: describe(error) });
        }
    }

    // 4. Check upstream.
    let checkedUpstream = false;
    const newer: NewerVersion[] = [];
    const pulled: NonNullable<BuildPrepareResult["pulled"]>[number][] = [];
    const heldInCI: NonNullable<BuildPrepareResult["heldInCI"]>[number][] = [];

    if (input.offline !== true && Object.keys(current.recipes).length > 0) {
        const upstream = await checkUpstream(ctx, current, versions, refreshed);

        checkedUpstream = upstream.checked;
        newer.push(...upstream.newer);

        // In CI the build uses exactly the committed lockfile: always-pull moves nothing, and the
        // versions it would have moved are listed instead. `sous update` moves pins in CI.
        if (upstream.moved.length > 0 && inContinuousIntegration(ctx.env)) {
            heldInCI.push(...upstream.moved);
        } else if (upstream.moved.length > 0) {
            pulled.push(...upstream.moved.map((change) => ({ key: change.key, to: change.to, ...(change.holder === undefined ? {} : { holder: change.holder }), setBy: change.setBy })));

            const movedKeys = new Set(upstream.moved.map((change) => change.key));
            try {
                const resolved = await resolver.resolveSubscriptions({ ...lock.held(current, movedKeys), download: true, checks: ctx });

                if (resolved.unreadable.length > 0) {
                    throw new Error(unreadableNotWritten(resolved.unreadable));
                }

                heldBack.report(resolved.heldBack);

                const next = lock.fromResolved(resolved.resolved, current);

                locked = mergeDiffs(locked, await lock.write(next, { dryRun }));
                current = next;

                // A dry run compiles the versions it already had, so it fetches none of the moved ones.
                if (!dryRun) {
                    restored = mergeRestores(restored, await lock.restore({ keys: [...movedKeys] }));
                }
            } catch (error) {
                if (stopsTheBuild(error)) {
                    throw error;
                }

                ctx.reporter.problem(`Sous could not move to the newer recipe versions, so this build uses the versions it already had.`, { cause: describe(error) });
            }
        }
    }

    // A repository whose index hash the lockfile lacks regains it once the cache has one, and an
    // override file added or dropped since the last write moves pins between the project lockfile
    // and the override lockfile; no pin changes, so the config is not marked changed for either.
    const hashed = lock.withIndexHashes(current);

    if (!dryRun && (hashed !== current || !lock.inPlace())) {
        await lock.write(hashed);
    }

    if (!locked.unchanged && !dryRun) {
        ctx.configChanged();
    }

    const skipped = active.skipped();
    const { unanswered, unanswerable, emptyAnswers } = ctx.services.get("recipe-answers.answers").get();
    const followsSous = builtInPins(subscriptions, current);
    // 5. A retired recipe skipped on this machine is not built here, so nothing is said about it.
    const notBuilt = new Set(skipped.map((recipe) => recipe.key));
    const retired = lock.retired(current).filter((recipe) => !notBuilt.has(recipe.key));
    const changes = updateChanges(ctx, locked, [...newer, ...heldInCI], current);
    const result: BuildPrepareResult = {
        seeded,
        locked,
        restored,
        newer,
        checkedUpstream,
        skipped,
        unanswered,
        unanswerable,
        ...(emptyAnswers === undefined || emptyAnswers.length === 0 ? {} : { emptyAnswers }),
        ...(followsSous.length === 0 ? {} : { followsSous }),
        ...(pulled.length === 0 ? {} : { pulled }),
        ...(heldInCI.length === 0 ? {} : { heldInCI }),
        ...(retired.length === 0 ? {} : { retired }),
        ...(changes.length === 0 ? {} : { changes }),
    };

    await ctx.emit("build.prepared", result);

    return result;
}

/**
 * Whether an error must stop the build rather than be printed as a problem: the project needs a
 * newer Sous (`needsNewerSous`), or the lockfile pins a version this Sous cannot use
 * (`PinnedUnusableStop`, recognized by its `pinned` facts), whose message says what to do.
 */
function stopsTheBuild(error: unknown): boolean {
    return needsNewerSous(error) || (typeof error === "object" && error !== null && (error as Partial<PinnedUnusableStop>).pinned !== undefined);
}

/**
 * Prints, once each, the sentence for every newer version in range a resolve that this build
 * writes left out because this Sous cannot use it (`HeldBackVersion.message`). The upstream check's
 * own resolve, which only looks, says nothing: its newest versions move only through always-pull,
 * whose resolve reports them.
 */
function heldBackReporter(ctx: Context): { report(held: readonly HeldBackVersion[] | undefined): void } {
    const said = new Set<string>();

    return {
        report(held) {
            for (const one of held ?? []) {
                if (!said.has(one.message)) {
                    said.add(one.message);
                    ctx.reporter.warning(one.message);
                }
            }
        },
    };
}

/** A newer version of one locked version; `holder` is set for a version pinned for that holder alone. */
type NewerVersion = BuildPrepareResult["newer"][number];

/**
 * What each pin the build moved, and each newer version it found, changes (ADR 0052), from the
 * indexes `recipes.changes` reads; one entry per distinct recipe and pair of versions.
 */
function updateChanges(ctx: Context, locked: LockDiff, newer: readonly NewerVersion[], lockfile: Lockfile): VersionChanges[] {
    const service = ctx.services.get("recipes.changes");
    const seen = new Set<string>();
    const found: VersionChanges[] = [];

    for (const change of [...locked.updated, ...newer]) {
        const id = `${change.key}\0${change.from}\0${change.to}`;

        if (change.from === undefined || change.to === undefined || seen.has(id)) {
            continue;
        }

        seen.add(id);
        found.push(service.between({ key: change.key, from: change.from, to: change.to, lockfile }));
    }

    return found;
}

/** What looking upstream found. */
interface UpstreamReport {
    /** Whether any index was read from upstream. */
    checked: boolean;
    /** Newer versions of recipes that always pull: these move, each with where its setting came from. */
    moved: Array<NewerVersion & { setBy: string }>;
    /** Newer versions of every other recipe: only reported. */
    newer: NewerVersion[];
}

/** What reading every trusted index gave: `recipes.index-cache` `getAll`. */
type AllIndexes = Awaited<ReturnType<RecipesIndexCache["getAll"]>>;

/**
 * Reads every trusted repository's index upstream, whatever its age (`--latest`), and caches it.
 * `undefined` when the read itself failed, which is reported; the upstream check then reads the
 * indexes as it would without `--latest`.
 */
async function readLatest(ctx: Context): Promise<AllIndexes | undefined> {
    try {
        return await ctx.services.get("recipes.index-cache").getAll({ latest: true });
    } catch (error) {
        ctx.reporter.problem(`Sous could not read the repositories' indexes upstream, so this build uses the copies it already had.`, { cause: describe(error) });

        return undefined;
    }
}

/**
 * Refreshes the indexes the freshness window says are due (or takes the ones `--latest` just
 * read), then resolves every subscription with nothing held, so each recipe resolves to the newest
 * version its ranges allow. A failed read is a warning; the cached index answers instead.
 */
async function checkUpstream(ctx: Context, current: Lockfile, versions: RecipesVersions | undefined, refreshed?: AllIndexes): Promise<UpstreamReport> {
    const report: UpstreamReport = { checked: false, moved: [], newer: [] };
    let indexes;

    try {
        indexes = refreshed ?? (await ctx.services.get("recipes.index-cache").getAll());
    } catch (error) {
        ctx.reporter.problem(`Sous could not check upstream for newer recipe versions, so this build uses the versions it already had.`, { cause: describe(error) });

        return report;
    }

    report.checked = indexes.indexes.some((index) => index.source === "network");

    // Upstream failed and the cached copy answers instead: say so once per repository, and mark
    // the newer versions that copy shows, since a newer index may show others.
    const stale = new Set<string>();

    for (const index of indexes.indexes) {
        if (index.source !== "stale") {
            continue;
        }

        stale.add(index.repo);

        if (ctx.services.get("recipes.index-cache").firstStaleNotice(index.repo)) {
            ctx.reporter.problem(`Sous could not check the repository '${index.repo}' for a newer version, so this build uses the copy of its index that it already had.`, {
                subject: index.repo,
                ...(index.problem ? { cause: index.problem } : {}),
            });
        }
    }

    for (const failure of indexes.failed) {
        const reasons = failure.attempts.map((attempt) => `${attempt.strategy}: ${attempt.reason}`).join("\n");

        ctx.reporter.problem(`Sous could not check the repository '${failure.repo}' for a newer version, so this build uses the versions it already had.`, {
            subject: failure.repo,
            ...(reasons ? { cause: reasons } : {}),
        });
    }

    let latest: ResolveResult;

    try {
        latest = await ctx.services.get("recipes.resolver").resolveSubscriptions({ quiet: true, checks: ctx });
    } catch (error) {
        if (stopsTheBuild(error)) {
            throw error;
        }

        ctx.reporter.problem(`Sous could not work out the newest recipe versions, so this build uses the versions it already had.`, { cause: describe(error) });

        return report;
    }

    for (const recipe of latest.resolved) {
        const pinned = current.recipes[recipe.key];

        if (!pinned) {
            continue;
        }

        // The most specific always-pull setting decides, carried down from the recipes that bring it in.
        const setting = versions?.alwaysPull(recipe.key, { lockfile: current, repo: recipe.repo });

        for (const found of newerVersions(recipe, pinned)) {
            const change = stale.has(recipe.repo) ? { ...found, staleIndex: true as const } : found;

            if (setting?.value === true) {
                report.moved.push({ ...change, setBy: versions!.describeSource(setting.source) });
            } else {
                report.newer.push(change);
            }
        }
    }

    return report;
}

/**
 * The locked recipes whose version the project's range setting (`recipes.versions`) no longer
 * allows, such as after a `versions` range was written by hand.
 *
 * ```ts
 * // the lockfile pins workflow/task-files at 2.0.0; versions: { workflow: { range: "^1" } }
 * pinsOutsideProjectRange(lock, versions); // ["workflow/task-files"]
 * ```
 */
export function pinsOutsideProjectRange(lockfile: Lockfile, versions: RecipesVersions): string[] {
    return Object.entries(lockfile.recipes)
        .filter(([key, entry]) => {
            const range = versions.range(key, { lockfile, repo: entry.repo }).value;

            return range !== "*" && semver.validRange(range) !== null && semver.valid(entry.version) !== null && !semver.satisfies(entry.version, range, { includePrerelease: true });
        })
        .map(([key]) => key);
}

/**
 * Warns, once per build, about each key whose subscription entry and `versions` entry set one
 * field differently: the subscription entry's value is the one used.
 */
function warnAboutDisagreements(versions: RecipesVersions | undefined, ctx: Context): void {
    for (const found of versions?.disagreements() ?? []) {
        ctx.reporter.warn(
            `The subscription to '${found.key}' sets ${found.field} to ${JSON.stringify(found.subscription)}, and its entry under 'versions' sets it to ${JSON.stringify(found.versions)}. This build uses the subscription's value, ${JSON.stringify(found.subscription)}.`,
        );
    }
}

/**
 * The locked versions of one recipe the newest resolve moves forward: the shared version against
 * the newest shared one, and each holder's own pin against the version the newest resolve gives
 * that holder (its own pin there, else the shared version), which the resolver chose within that
 * holder's range.
 *
 * ```ts
 * // locked: 1.0.0, pinned 1.0.0 for lib/two; newest: 2.1.0, pinned 1.4.0 for lib/two
 * newerVersions(latest, locked);
 * // [{ key, from: "1.0.0", to: "2.1.0" }, { key, from: "1.0.0", to: "1.4.0", holder: "lib/two" }]
 * ```
 */
function newerVersions(latest: ResolvedRecipe, locked: Lockfile["recipes"][string]): NewerVersion[] {
    const found: NewerVersion[] = [];

    if (isNewer(latest.version, locked.version)) {
        found.push({ key: latest.key, from: locked.version, to: latest.version });
    }

    for (const [holder, pin] of Object.entries(locked.pins ?? {})) {
        if (!latest.requestedBy.includes(holder)) {
            continue;
        }

        const to = latest.pins?.find((candidate) => candidate.holder === holder)?.version ?? latest.version;

        if (isNewer(to, pin.version)) {
            found.push({ key: latest.key, from: pin.version, to, holder });
        }
    }

    return found;
}

function isNewer(candidate: string, pinned: string): boolean {
    const a = semver.valid(candidate);
    const b = semver.valid(pinned);

    return a !== null && b !== null && semver.gt(a, b);
}

/** The subscriptions switched on on this machine. */
export function switchedOn(subscriptions: Readonly<Record<string, SubscriptionEntry>>): Record<string, SubscriptionEntry> {
    return Object.fromEntries(Object.entries(subscriptions).filter(([, entry]) => entry.enabled !== false));
}

/**
 * The pins held by the switched-on subscriptions sous provides itself (`addedBy: "sous"`, which is
 * `core`), each with that subscription's range: the installed sous version.
 *
 * ```ts
 * builtInPins({ core: { range: "1.0.16", addedBy: "sous" } }, lock); // lock pins core/sous-skills
 * // -> [{ key: "core/sous-skills", subscription: "core", version: "1.0.16" }]
 * ```
 */
export function builtInPins(subscriptions: Readonly<Record<string, SubscriptionEntry>>, lockfile: Lockfile): NonNullable<BuildPrepareResult["followsSous"]> {
    return Object.entries(subscriptions)
        .filter(([, entry]) => entry.addedBy === BUILT_IN_ADDED_BY && entry.range !== undefined)
        .flatMap(([subscription, entry]) =>
            Object.keys(lockfile.recipes)
                .filter((key) => (key === subscription || key.startsWith(`${subscription}/`)) && lockfile.recipes[key]!.requestedBy.includes(PROJECT_HOLDER))
                .map((key) => ({ key, subscription, version: entry.range! })),
        );
}

/**
 * Whether the lockfile already pins a subscription: a recipe key pins itself, a namespace pins
 * every locked recipe under it; each must be held by the project and satisfy the range.
 */
export function isLocked(key: string, entry: SubscriptionEntry, lockfile: Lockfile): boolean {
    const matches = key.includes("/")
        ? [lockfile.recipes[key]].filter((locked) => locked !== undefined)
        : Object.entries(lockfile.recipes)
              .filter(([lockedKey]) => lockedKey.startsWith(`${key}/`))
              .map(([, locked]) => locked);

    if (matches.length === 0) {
        return false;
    }

    const range = entry.range;
    const includePrerelease = entry.prerelease === true;

    return matches.every((locked) => {
        if (!locked.requestedBy.includes(PROJECT_HOLDER)) {
            return false;
        }

        if (range === undefined || range === "*") {
            return true;
        }

        return semver.satisfies(locked.version, range, { includePrerelease });
    });
}

/** One request a project recipe makes, as `recipes.resolver` gives it. */
type ProjectRequest = ReturnType<NonNullable<RecipesResolver["projectRequests"]>>[number];

/**
 * Whether the lockfile holds exactly what the project's own recipes request: every request is
 * pinned for its project recipe within its range, and nothing is pinned for a holder that is
 * neither the project, a pinned recipe, nor a request's project recipe still asking for it.
 *
 * ```ts
 * // tooling/review-helpers depends on workflow/task-files; the lockfile pins it for that holder
 * projectHoldsMatch([{ ref, requestedBy: "tooling/review-helpers", kind: "depends" }], lock); // true
 * ```
 */
export function projectHoldsMatch(requests: readonly ProjectRequest[], lockfile: Lockfile): boolean {
    const covers = new Map<string, Array<{ key: string; namespace: boolean }>>();

    for (const request of requests) {
        const ref = request.ref;
        const key = ref.kind === "namespace" ? ref.name : `${ref.namespace?.name ?? ""}/${ref.name}`;
        const namespace = ref.kind === "namespace";
        const range = (ref.kind === "recipe" ? ref.range : undefined) ?? request.range;
        const held = Object.entries(lockfile.recipes).filter(
            ([locked, entry]) => (namespace ? locked.startsWith(`${key}/`) : locked === key) && entry.requestedBy.includes(request.requestedBy),
        );

        if (held.length === 0) {
            return false;
        }

        if (range !== undefined && range !== "*" && held.some(([, entry]) => !semver.satisfies(entry.pins?.[request.requestedBy]?.version ?? entry.version, range, { includePrerelease: request.prerelease === true }))) {
            return false;
        }

        covers.set(request.requestedBy, [...(covers.get(request.requestedBy) ?? []), { key, namespace }]);
    }

    // A hold left by a project recipe that no longer asks for it (or no longer exists).
    for (const [locked, entry] of Object.entries(lockfile.recipes)) {
        for (const holder of entry.requestedBy) {
            if (holder === PROJECT_HOLDER || Object.hasOwn(lockfile.recipes, holder)) {
                continue;
            }

            if (!(covers.get(holder) ?? []).some((cover) => (cover.namespace ? locked.startsWith(`${cover.key}/`) : locked === cover.key))) {
                return false;
            }
        }
    }

    return true;
}

/** Reports what a resolve could not do: a repository to trust, a manifest it could not read, a cycle. */
function warnAboutProblems(resolved: ResolveResult, ctx: Context): void {
    for (const missing of resolved.missingRepos) {
        const by = missing.requiredBy.map((entry) => entry.ref).join(", ");

        ctx.reporter.problem(
            `Sous could not lock ${by || "a subscription"}: it needs the repository '${missing.name}', which this project does not trust yet, so nothing from it was compiled.`,
            { subject: missing.name, hint: `Run 'sous repo add ${missing.url ?? missing.name}' to trust it.` },
        );
    }

    for (const key of resolved.unreadable) {
        ctx.reporter.problem(`Sous could not read the manifest of '${key}', so nothing from it was compiled.`, { subject: key });
    }

    for (const cycle of resolved.cycles) {
        ctx.reporter.warn(`These recipes depend on each other in a cycle: ${cycle.join(" -> ")}.`);
    }
}

/** Why the lockfile was not written: what some recipes depend on could not be read. */
function unreadableNotWritten(keys: readonly string[]): string {
    return `The lockfile was not written, because sous could not read what ${keys.length === 1 ? `${keys[0]} depends` : `${keys.join(", ")} depend`} on.`;
}

/** Two lock diffs as one. */
export function mergeDiffs(first: LockDiff, second: LockDiff): LockDiff {
    if (first.unchanged) {
        return second;
    }

    if (second.unchanged) {
        return first;
    }

    return {
        added: [...first.added, ...second.added],
        removed: [...first.removed, ...second.removed],
        updated: [...first.updated, ...second.updated],
        changed: [...first.changed, ...second.changed],
        reposAdded: [...new Set([...first.reposAdded, ...second.reposAdded])],
        reposRemoved: [...new Set([...first.reposRemoved, ...second.reposRemoved])],
        unchanged: false,
    };
}

function mergeRestores(first: RestoreReport, second: RestoreReport): RestoreReport {
    return {
        restored: [...new Set([...first.restored, ...second.restored])],
        alreadyPresent: [...new Set([...first.alreadyPresent, ...second.alreadyPresent])],
        failed: [...first.failed, ...second.failed],
    };
}

function describe(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
