/**
 * The subscription intents: `subscription.add`, `.remove`, `.enable`, `.disable`, `.list`, then
 * `update` (`sous update`, also `sous subscription update` and `sous recipe update`), which moves
 * pinned versions forward, and the internal `recipe.plan-update`, which plans that and writes nothing
 * (ported from `subscription-service.ts` and `src/commands/subscription/`).
 *
 * Subscribing checks everything before it writes anything (#230 item 1): repositories it needs are
 * trusted in memory (a "what if" config), its recipes are downloaded, and their questions are asked
 * through `recipe-answers.asking`, which holds the answers. Only then are the trust, the
 * subscription, the lockfile and the answers written, and `build` runs through `ctx.run`. `enable` and `disable` overwrite only `enabled` in
 * `conf.d/510-subscriptions.jsonc`, keeping every other field. Sous always reads the merged
 * config, so a later layer that sets `enabled: false` switches a subscription off.
 */

import { LogLevel, SousError, type BuiltConfig, type Context, type IntentOutputs, type Reporter, type Sous } from "@sous-io/sous-plugin-api";
import type { Lockfile } from "@sous-io/sous-plugin-formats/types";
import type { NamedRef, SousRef } from "@sous-io/sous-plugin-refs/types";
import semver from "semver";
import type {
    BrowsingFlags,
    LockDiff,
    LockWriteOptions,
    MissingRepo,
    RecipeRequest,
    RecommendationOutcome,
    RecipeUpdateInput,
    HeldBackVersion,
    LeftOutVersion,
    RecipeUpdatePlan,
    ResolvedRecipe,
    ResolveResult,
    SubscriptionAddInput,
    SubscriptionAddResult,
    SubscriptionEntry,
    SubscriptionListing,
    SubscriptionRemoveInput,
    SubscriptionRemoveResult,
    SubscriptionToggleInput,
    SubscriptionToggleResult,
    SubscriptionUpdateInput,
    SubscriptionUpdateResult,
} from "../../types.js";
import { reachableKeys, stillBuilt } from "../active.js";
import { findInCatalog, latestVersion } from "../catalog.js";
import { browseIndex, identityOf, loadCatalog, pickMatch, readingsOf, type CatalogContext } from "../catalog-context.js";
import { isBuiltInEntry, USER_ADDED_BY } from "../defaults.js";
import { askFollowUp, buildFollowUp } from "../followups.js";
import { applyResolution, builtInMoves, keysHeldBySubscription, PROJECT_HOLDER, type BuiltInMove, type LockRepoInput } from "../lock-holds.js";
import {
    clearSubscriptionEnabled,
    configuredSubscriptions,
    enabledSubscriptions,
    contributorLabel,
    managedContributor,
    managedEntries,
    setRecommendationDeclined,
    setSubscriptionEnabled,
    SUBSCRIPTIONS_LAYER,
    trustedRepos,
    writeSubscriptionEntry,
} from "../project.js";
import { isShortNamed, planSubscriptionRemoval, subscriptionKeyFor, writeSubscriptionRemoval } from "../subscriptions.js";
import { answersInPlay, checkProvidedAnswers, holdAnswers } from "../provided-answers.js";
import { checkRecommendationFlags, NO_RECOMMENDATIONS, offerRecommendations, recommendationPlanLine, RECOMMENDATIONS_PLAN_TITLE } from "../recommendation-offers.js";
import { outstandingRecommendations } from "../recommendations.js";
import { planQuestions } from "../questions.js";
import { isAsked, lockDiffList, type RanFollowUp } from "../outputs.js";
import { checkRequiredPlugins, downloadRecipes, ensureRequiredPlugins } from "../required-plugins.js";
import { needUrlError, trustEntry } from "../trust.js";
import { describeUpdateScope, emptyUpdateHeadline, isEmptyUpdate, planUpdate, resolveTogether } from "../update-plan.js";
import { describeError, nowIso, proposeRepoName, resolvedAtPin, sortBytewise } from "../util.js";
import { publishedOrRetired } from "../../part-b/support.js";
import { heldBackMessage, leftOutMessage, sousVersionFacts } from "../../part-b/resolver/usability.js";
import { subscriptionListOutputs } from "./catalog-outputs.js";
import { settingInEffect } from "../settings/version-setting-entities.js";
import {
    acceptFirst,
    acceptRecommendations,
    answer,
    answersFile,
    browsing,
    declineRecommendations,
    dryRun,
    inputSchema,
    latestFlag,
    noBuild,
    recommendedBy,
    yesFlag,
    yesFlagNoTrust,
    yesNotRecommendations,
    updateAnswerFlags,
} from "./schema.js";
import { chosenOverrideScope, overrideScopeFlags, writeTargetFor } from "@sous-io/sous-lib-override-flags";
import { isOverrideContributor } from "@sous-io/sous-plugin-overrides";
import type { ConfdManaged } from "@sous-io/sous-plugin-confd/types";
import { builtInMoveNote, recipeUpdateOutputs, subscriptionAddOutputs, subscriptionRemoveOutputs, subscriptionToggleOutputs, subscriptionUpdateOutputs } from "./subscription-outputs.js";

/** The most rounds of "resolve, trust what is missing, resolve again" one command runs. */
const MAX_TRUST_ROUNDS = 10;

/**
 * Rebuilds the config for the rest of this chain (`ctx.refreshConfig()`), so the steps after it,
 * `vars.ask` and `build` included, see what was just written. Returns the same context, which now
 * reads the new config.
 */
async function refreshed(ctx: Context): Promise<Context> {
    await ctx.refreshConfig();

    return ctx;
}

/** The repository records the lockfile writes, for the trusted repositories of a config. */
function lockRepoInputs(ctx: Context): Record<string, LockRepoInput> {
    const inputs: Record<string, LockRepoInput> = {};

    for (const [name, entry] of Object.entries(trustedRepos(ctx.config))) {
        const identity = identityOf(ctx, entry.url);

        inputs[name] = { url: entry.url, ...(identity === undefined ? {} : { identity }) };
    }

    return inputs;
}

/**
 * Builds the config again from the files as they are now, for the rest of this chain, which also
 * downloads what is newly pinned.
 */
async function rebuild(ctx: Context): Promise<Context | undefined> {
    try {
        return await refreshed(ctx);
    } catch (error) {
        ctx.reporter.warning(`The lockfile was written, but the recipes it pins could not all be downloaded yet: ${describeError(error)}`);

        return undefined;
    }
}

// --- subscription.add -----------------------------------------------------------------------------

/**
 * The repositories a subscription was told to trust, held in memory until everything else has
 * passed (#230 item 1): the rest of the command reads a "what if" config that trusts them, and
 * they are written to `conf.d/500-repos.jsonc` only with the subscription itself.
 */
type PendingTrust = MissingRepo[];

/**
 * A context whose config trusts the pending repositories too, built in memory: nothing is written.
 * Its services (the resolver, the index cache, the store) read the repositories as trusted.
 */
async function trustingInMemory(ctx: Context, pending: PendingTrust): Promise<Context> {
    const built = await ctx.engine.buildConfig({
        extraContributors: [
            {
                id: "recipes/pending-trust",
                contribute: (config) => {
                    for (const repo of pending) {
                        config.atPath(["repos", repo.name]).set(trustEntry(repo));
                    }
                },
            },
        ],
    });

    return Object.create(ctx, {
        config: { value: built },
        services: { value: built.services },
        entities: { value: built.entities },
    }) as Context;
}

/**
 * Asks whether to trust repositories, writing nothing: a repository with no URL fails now, and the
 * accepted ones join `pending`.
 */
async function decideTrust(ctx: Context, missing: readonly MissingRepo[], input: SubscriptionAddInput, pending: PendingTrust): Promise<void> {
    const needUrl = missing.filter((repo) => repo.url === undefined).map((repo) => repo.name);

    await ctx.services.get("recipes.trust").decide(missing, { ...(input.yes === undefined ? {} : { yes: input.yes }), ...(input.dryRun === undefined ? {} : { dryRun: input.dryRun }) }, ctx);

    if (needUrl.length > 0) {
        throw needUrlError(needUrl);
    }

    pending.push(...missing);
}

/** What the written ref names, fully qualified, and any repository it has to trust (held in `pending`). */
async function resolveWrittenRef(input: SubscriptionAddInput, ctx: Context, pending: PendingTrust): Promise<{ ref: NamedRef; ctx: Context }>{
    const readings = readingsOf(ctx, input.ref);
    const short = readings.find(isShortNamed);

    if (short !== undefined) {
        // A recipe ref spelled as published says what it names already.
        if (short.kind === "recipe" && short.namespace !== undefined) {
            const key = ctx.services.get("refs.format").key(short);

            if (key === key.toLowerCase()) {
                return { ref: short, ctx };
            }
        }

        const catalog = await loadCatalog(ctx);

        return { ref: await pickNamed(ctx, catalog, readings.filter(isShortNamed), input, short), ctx };
    }

    const located = readings.filter((reading): reading is NamedRef => (reading.kind === "namespace" || reading.kind === "recipe") && locationOf(reading) !== undefined);

    if (located.length === 0) {
        throw new SousError(`'${input.ref}' does not name a namespace or a recipe.`, {
            details: ["Write 'namespace', 'namespace/recipe', either with '@<range>', or either as 'repository:ref' or a repository URL."],
        });
    }

    const trust = ctx.services.get("recipes.trust");
    let current = ctx;

    // Readings in a repository the project trusts come first (#204 bug 31): on GitLab a nested group
    // reads several ways, and the first listed is the one '--accept-first' takes.
    located.sort((left, right) => Number(trust.isTrusted(locationOf(right)!.identity)) - Number(trust.isTrusted(locationOf(left)!.identity)));

    if (!located.some((reading) => trust.isTrusted(locationOf(reading)!.identity))) {
        let chosen: NamedRef = located[0]!;

        if (new Set(located.map((reading) => locationOf(reading)!.identity)).size > 1) {
            chosen = (await ctx.services.get("refs.picker").pick(located, {
                search: input.ref.trim(),
                prompt: `'${input.ref.trim()}' can be read as more than one repository. Which one?`,
                ...(input.acceptFirst === undefined ? {} : { acceptFirst: input.acceptFirst }),
            }, ctx)) as NamedRef;
        }

        const location = locationOf(chosen)!;
        const name = proposeRepoName(Object.keys(trustedRepos(ctx.config)), location.identity);

        await decideTrust(ctx, [{ name, url: location.url, identity: location.identity, provider: location.provider, requiredBy: [{ ref: input.ref.trim(), requestedBy: PROJECT_HOLDER }] }], input, pending);

        // A dry run reads nothing from a repository the project does not trust.
        if (input.dryRun === true) {
            ctx.reporter.dryRun(`A dry run reads nothing from a repository this project does not trust yet, so '${name}' (${location.url}) was not read.`);

            return { ref: chosen, ctx };
        }

        current = await trustingInMemory(ctx, pending);
    }

    const checkedNow = pending.length > 0;
    const catalog = await loadCatalog(current, { latest: checkedNow });

    return { ref: await pickNamed(current, catalog, located, input, located[0]!, checkedNow), ctx: current };
}

/** Where a named ref says its repository lives. */
function locationOf(ref: NamedRef): { identity: string; url: string; provider: string } | undefined {
    const repo = ref.kind === "namespace" ? ref.repo : (ref.namespace?.repo ?? ref.repo);

    return repo?.location;
}

/**
 * The one namespace or recipe the readings name in the catalog; a recipe keeps the range it was
 * written with. When nothing matches in cached indexes, the indexes are read upstream once and
 * searched again, since a recipe released moments ago is missing only from a cached copy (#133).
 *
 * @param checkedNow - True when the catalog's indexes were just read upstream.
 */
async function pickNamed(ctx: Context, catalog: CatalogContext, readings: readonly SousRef[], input: SubscriptionAddInput, written: NamedRef, checkedNow = false): Promise<NamedRef> {
    let searchedIn = catalog;
    let matches = findInCatalog(searchedIn.inputs, readings, ["namespace", "recipe"]);

    if (matches.length === 0 && !checkedNow) {
        searchedIn = await loadCatalog(ctx, { latest: true });
        matches = findInCatalog(searchedIn.inputs, readings, ["namespace", "recipe"]);
    }

    const match = await pickMatch(ctx, matches, input.ref.trim(), input.acceptFirst, () => {
        const searched = searchedIn.inputs.repos.map((repo) => repo.name);
        const failed = new Set(searchedIn.notChecked.map((entry) => entry.repo));
        const now = searched.filter((name) => !failed.has(name));
        const stale = searched.filter((name) => failed.has(name));

        return new SousError(`Nothing called '${input.ref.trim()}' was found: no namespace has that name, and no recipe does either.`, {
            details: [
                ...(searched.length === 0 ? ["No repository index could be read, so there was nothing to search."] : []),
                ...(now.length === 0 ? [] : [`Checked just now: ${now.join(", ")}.`]),
                ...(stale.length === 0 ? [] : [`Could not be checked just now, so the copies of their indexes that sous already had were searched: ${stale.join(", ")}.`]),
                ...(searchedIn.notFetched.length === 0 ? [] : [`Trusted, but their index has not been read, so nothing in them was searched: ${searchedIn.notFetched.join(", ")}.`]),
                `Check the spelling, or run 'sous repo search ${input.ref.trim()}' to look for something like it. If a repository this project has not added publishes it, add that one with 'sous repo add <url>'.`,
            ],
        });
    }, { announce: true });

    return match.ref.kind === "recipe" && written.kind === "recipe" && written.range !== undefined ? { ...match.ref, range: written.range } : match.ref;
}

/**
 * Reports what subscribing does to this project, before the subscribe question. `moves` are the
 * built-in pins (`core`) that subscribing moves to the installed sous version as well; `range` is
 * the version range the subscription is recorded with, none meaning any version.
 */
export function reportSubscriptionPlan(reporter: Reporter, key: string, ref: NamedRef, moves: readonly BuiltInMove[] = [], range?: string): void {
    reporter.list(
        [
            range === undefined
                ? "It is recorded with the version range 'any version', so an update may move it to any newer version, a new major version included."
                : `It is recorded with the version range '${range}', so an update moves it only to versions in that range.`,
            "The files it ships are compiled into this project's agent directories on the next build.",
            "Any scripts it ships can be run on this machine when an agent uses them. Sous does not run them itself, and cannot vouch for what they do.",
            "Variables it publishes that have no answer yet are asked about before anything is written, unless the recipe lets their default answer them, and the answers are written to this project's env files with the subscription.",
            "Its dependencies are pinned in this project's lockfile at the versions resolved now. A dependency in a repository this project does not trust is asked about by name first.",
            ...moves.map(
                (move) =>
                    `It also moves ${move.key} from version ${move.from} to version ${move.to}, because the subscription to '${move.subscription}' is one sous provides itself and follows the installed sous, version ${move.to}.`,
            ),
        ],
        {
            title:
                ref.kind === "namespace"
                    ? `Subscribing to '${key}' subscribes this project to the whole namespace '${ref.name}': every recipe in it, including ones published later.`
                    : `Subscribing to '${key}' installs the recipe '${ref.name}' from the namespace '${ref.namespace?.name ?? "?"}'.`,
        },
        LogLevel.Notice,
    );
}

/**
 * The request a new subscription makes. `builtInRange` is the range of a subscription sous provides
 * itself (`core`: the running sous version), which adding it back asks for instead.
 */
function newSubscriptionRequest(input: SubscriptionAddInput, ref: NamedRef, builtInRange?: string): RecipeRequest {
    const range = builtInRange ?? (ref.kind === "recipe" ? ref.range : undefined);

    return {
        ref,
        ...(range === undefined ? {} : { range }),
        ...(input.prerelease === true ? { prerelease: true } : {}),
        requestedBy: PROJECT_HOLDER,
        kind: "subscribes",
    };
}

/**
 * Resolves the new subscription together with every other subscription switched on here, holding
 * the locked versions while every range allows them (ADR 0023, decision 5), so adding it never moves
 * a shared pin outside another subscription's range. Returns what the lockfile takes (`all`) and
 * the new subscription's own closure (`resolved`), at the versions settled together. A new
 * subscription that cannot join the others is refused, naming each holder and its range.
 *
 * @param key - The new subscription's key; a subscription already configured under it is replaced.
 * @param alone - The new subscription's closure, resolved on its own (trust and downloads done).
 */
async function resolveWithOthers(
    ctx: Context,
    input: SubscriptionAddInput,
    key: string,
    ref: NamedRef,
    alone: readonly ResolvedRecipe[],
    builtInRange?: string,
): Promise<{ all: ResolvedRecipe[]; resolved: ResolvedRecipe[]; result: ResolveResult }> {
    const resolver = ctx.services.get("recipes.resolver");
    const lock = ctx.services.get("recipes.lock");
    const requests: Array<{ key: string; request: RecipeRequest }> = [];

    for (const other of sortBytewise(Object.keys(enabledSubscriptions(ctx.config)))) {
        if (other === key) {
            continue;
        }

        try {
            requests.push({ key: other, request: resolver.subscriptionRequest(other) });
        } catch {
            // A subscription whose key cannot be read takes no part, and keeps its pins.
        }
    }

    requests.push({ key, request: newSubscriptionRequest(input, ref, builtInRange) });

    const together = await resolveTogether(requests, (asked) => resolver.resolve(asked, { ...lock.held(lock.read()), checks: ctx }));
    const refused = together.failed.find((entry) => entry.key === key);

    if (refused !== undefined) {
        throw new SousError(`Sous cannot subscribe to '${input.ref.trim()}' alongside this project's other subscriptions.`, {
            details: [refused.reason, "Nothing was written."],
        });
    }

    const closure = new Set(alone.map((recipe) => recipe.key));
    const all = together.result.resolved;

    return { all, resolved: all.filter((recipe) => closure.has(recipe.key)), result: together.result };
}

/** Resolves a ref and everything beneath it, trusting new repositories as often as resolution turns them up. */
async function resolveClosure(
    input: SubscriptionAddInput,
    ref: NamedRef,
    start: Context,
    pending: PendingTrust,
    builtInRange?: string,
): Promise<{ resolved: ResolvedRecipe[]; unreadable: string[]; cycles: string[][]; ctx: Context }> {
    let ctx = start;

    for (let round = 0; ; round++) {
        // The index does not always say what a version depends on; then its manifest is read from
        // the store, so the resolver downloads a recipe not here yet. A dry run downloads it too,
        // into its temporary directory (`recipes.index-cache` `dryRunDirectory`).
        const result = await ctx.services.get("recipes.resolver").resolve([newSubscriptionRequest(input, ref, builtInRange)], {
            ...(input.prerelease === true ? { prerelease: true } : {}),
            download: true,
            checks: ctx,
        });
        const missing: MissingRepo[] = result.missingRepos;

        if (missing.length === 0 || round >= MAX_TRUST_ROUNDS) {
            if (missing.length > 0) {
                throw new SousError(`Resolving '${input.ref}' kept turning up repositories to trust: ${missing.map((repo) => repo.name).join(", ")}.`);
            }

            return { resolved: result.resolved, unreadable: result.unreadable, cycles: result.cycles, ctx };
        }

        await decideTrust(ctx, missing, input, pending);

        if (input.dryRun === true) {
            ctx.reporter.dryRun(`A dry run trusts nothing, so what ${sortBytewise(missing.map((repo) => repo.name)).join(", ")} would add is not resolved.`);

            return { resolved: result.resolved, unreadable: result.unreadable, cycles: result.cycles, ctx };
        }

        // Trusted in memory only; written with the subscription once everything has passed.
        ctx = await trustingInMemory(start, pending);
    }
}

/** `subscription.add`. */
export async function addSubscription(input: SubscriptionAddInput, ctx: Context): Promise<SubscriptionAddResult> {
    checkRecommendationFlags(input);

    const scope = chosenOverrideScope(input, "everyone", "subscription.add");
    // An accepted recommendation runs this again with the same flag; its notice was shown once.
    const { managed, target } = writeTargetFor(ctx, scope, { quiet: input.recommendedBy !== undefined });

    const pending: PendingTrust = [];
    const written = await resolveWrittenRef(input, ctx, pending);
    const format = ctx.services.get("refs.format");
    const key = format.key(written.ref);
    const canonical = format.format(written.ref);

    const moves = builtInMoves(written.ctx.services.get("recipes.lock").read(), enabledSubscriptions(written.ctx.config)).filter((move) => move.subscription !== key);
    // A subscription sous provides itself (`core`) keeps its own range: adding it back only switches it on.
    const builtIn = configuredSubscriptions(written.ctx.config)[key];
    const builtInRange = isBuiltInEntry(builtIn) ? builtIn?.range : undefined;
    // The range the subscription is recorded with; none means any version (#230 item 3).
    const range = isBuiltInEntry(builtIn) ? builtInRange : written.ref.kind === "recipe" ? written.ref.range : undefined;

    reportSubscriptionPlan(ctx.reporter, key, written.ref, moves, range);

    // Accepting a recommendation answered the subscribe question already.
    if (input.dryRun !== true && input.yes !== true && input.recommendedBy === undefined) {
        const proceed = await ctx.prompter.confirm({ message: `Subscribe to '${canonical}'?`, answeredBy: "--yes", default: true });

        if (!proceed) {
            throw new SousError(`Nothing was written: the subscription to '${canonical}' was declined.`);
        }
    }

    const alone = await resolveClosure(input, written.ref, written.ctx, pending, builtInRange);
    const current = alone.ctx;
    const settled = await resolveWithOthers(current, input, key, written.ref, alone.resolved, builtInRange);

    reportVersionChoices(ctx.reporter, settled.result);
    const closure = { ...alone, resolved: settled.resolved };
    const lockService = current.services.get("recipes.lock");
    const before = lockService.read();
    const after = applyResolution(before, settled.all, lockRepoInputs(current));
    const result = {
        ref: canonical,
        key,
        ...(input.ref.trim() === canonical ? {} : { resolvedFrom: input.ref.trim() }),
        resolved: closure.resolved,
        trusted: pending.map((repo) => repo.name),
        unreadable: closure.unreadable,
        cycles: closure.cycles,
        ...(range === undefined ? {} : { range }),
        dryRun: input.dryRun === true,
    };

    // Everything is checked before anything is written (#230 item 1), so a failed subscription
    // leaves the project exactly as it was: every recipe it installs is downloaded first, an answer
    // given up front that names nothing or does not fit fails, and the recipes' questions are asked
    // now, with the answers held until the subscription is written (a declined question, a question
    // that cannot be asked without a terminal, or Ctrl-C leaves nothing behind).
    if (input.dryRun !== true) {
        await requireDownloaded(current, closure.resolved, canonical);
    }

    // An answer given while accepting recommendations may be meant for a recommended recipe, which
    // is subscribed afterwards: those this subscription cannot use are left for it.
    const tolerant = input.recommendedBy !== undefined || input.acceptRecommendations === true;
    const answers = tolerant ? (await answersInPlay(current, closure.resolved, input, true)).flags : input;

    await checkProvidedAnswers(current, closure.resolved, answers, true);

    const held = input.dryRun === true ? undefined : await holdAnswers(current, closure.resolved, answers);

    // A recipe requiring a plugin that is not installed is refused, unless it is installed now.
    const installed = await ensureRequiredPlugins(current, closure.resolved, input, input.ref.trim());
    const installFollowUp = installed === undefined ? [] : [installed];

    const brought = new Set(closure.resolved.map((recipe) => recipe.key));

    if (input.dryRun === true) {
        const offered = outstandingRecommendations(current, { lock: after, from: brought, subscriptions: [key] });

        return {
            ...result,
            diff: lockService.diff(before, after),
            followUps: [...installFollowUp, { intent: "vars.ask", skipped: "--dry-run" }, { intent: "build", skipped: "--dry-run" }],
            questions: await planQuestions(current, closure.resolved),
            recommendations: { ...NO_RECOMMENDATIONS, pending: offered },
        };
    }

    // Every check passed: the repositories trusted along the way, the subscription, the lockfile and
    // the answers are written now.
    await ctx.services.get("recipes.trust").record(pending, { managed });

    const override = target === undefined ? undefined : managed;

    if (isBuiltInEntry(builtIn)) {
        // Clears the opt-out `remove` or `disable` wrote, rather than replacing sous's entry with one of the user's.
        await switchOn(current, key, builtIn?.enabled === false && laterSetters(current.config, key, override).length === 0, false, managed, override);
    } else {
        await writeSubscriptionEntry(managed, key, {
            ...(range === undefined ? {} : { range }),
            ...(input.prerelease === true ? { prerelease: true } : {}),
            ...(input.alwaysPull === true ? { alwaysPull: true } : {}),
            addedAt: nowIso(),
            addedBy: USER_ADDED_BY,
        });
    }

    // Subscribing to a target declined earlier is changing one's mind: the decline goes.
    await setRecommendationDeclined(managed, key, false);

    // The config does not show what was just written yet: an override's pins go to the override lockfile.
    const diff = await writeLock(current, after, target === undefined ? {} : { heldByOverrides: { subscriptions: [key], repos: pending.map((repo) => repo.name) } });

    await held?.write();
    ctx.configChanged();
    await rebuild(ctx);

    const asked: RanFollowUp =
        held === undefined
            ? { intent: "vars.ask", skipped: "no plugin provides vars.ask" }
            : { intent: "vars.ask", result: held.outputs.toPlain(), outputs: held.outputs as IntentOutputs<object> };

    // The recipes this subscription brought may recommend others: each is offered now, before the build.
    const recommendations = await offerRecommendations(ctx, input, outstandingRecommendations(ctx, { lock: ctx.services.get("recipes.lock").read(), from: brought, subscriptions: [key] }));
    const unusedAnswers = input.recommendedBy === undefined && input.acceptRecommendations === true ? (await answersInPlay(ctx, [], input, false)).left : [];

    if (unusedAnswers.length > 0) {
        ctx.reporter.warning(`Nothing subscribed defines a variable called ${unusedAnswers.map((name) => `'${name}'`).join(", ")}, so the answer given for it was not used.`);
    }

    return {
        ...result,
        diff,
        followUps: [...installFollowUp, asked, await buildFollowUp(ctx, input)],
        recommendations,
        ...(unusedAnswers.length === 0 ? {} : { unusedAnswers }),
    };
}

/**
 * Downloads every version a new subscription installs, and fails with nothing written when one
 * cannot be had: a subscription recorded without its files would stop every later command.
 */
async function requireDownloaded(ctx: Context, resolved: readonly ResolvedRecipe[], canonical: string): Promise<void> {
    const failed = await downloadRecipes(ctx, resolved);

    if (failed.length === 0) {
        return;
    }

    throw new SousError(`Sous could not download ${failed.length === 1 ? "a recipe" : `${failed.length} recipes`} the subscription to '${canonical}' installs, so nothing was written.`, {
        details: failed.map((entry) => `${entry.key} ${entry.version}: ${entry.reason}`),
    });
}

/** Writes the lockfile and fires `recipes.locked`. */
async function writeLock(ctx: Context, lockfile: Lockfile, options: LockWriteOptions = {}): Promise<LockDiff> {
    const lock = ctx.services.get("recipes.lock");
    const diff = await lock.write(lockfile, options);

    await ctx.emit("recipes.locked", { path: lock.path(), diff });

    return diff;
}

// --- subscription.remove ----------------------------------------------------------------------------

/** `subscription.remove`: removes one subscription and everything only it held, refcounted. */
export async function removeSubscription(input: SubscriptionRemoveInput, ctx: Context): Promise<SubscriptionRemoveResult> {
    const { managed } = writeTargetFor(ctx, chosenOverrideScope(input, "everyone", "subscription.remove"));
    const key = await subscriptionKeyFor(ctx, input.ref, Object.keys(configuredSubscriptions(ctx.config)));
    const lockService = ctx.services.get("recipes.lock");
    const before = lockService.read();
    const removal = await planSubscriptionRemoval(ctx, key, before, managed);
    const planned = { key, stayed: removal.stayed, optedOut: removal.optedOut, dryRun: input.dryRun === true };

    for (const stayed of removal.stayed) {
        ctx.reporter.note(`The recipe '${stayed.key}' stays, because ${stayed.heldBy.join(", ")} still holds it.`);
    }

    if (input.dryRun === true) {
        return { ...planned, diff: lockService.diff(before, removal.after), followUps: [{ intent: "build", skipped: "--dry-run" }] };
    }

    await writeSubscriptionRemoval(managed, removal);

    const diff = await writeLock(ctx, removal.after);

    ctx.configChanged();

    // The build that follows must see the subscription gone, or it would lock it again.
    if (input.noBuild !== true) {
        await rebuild(ctx);
    }

    return { ...planned, diff, followUps: [await buildFollowUp(ctx, input)] };
}

// --- subscription.enable and .disable ---------------------------------------------------------------

/** `subscription.enable` and `.disable`: overwrite only `enabled`, in the managed file. */
export async function toggleSubscription(input: SubscriptionToggleInput, ctx: Context, enabled: boolean): Promise<SubscriptionToggleResult> {
    const configured = configuredSubscriptions(ctx.config);
    const key = await subscriptionKeyFor(ctx, input.ref, Object.keys(configured));
    const { managed, target } = writeTargetFor(ctx, chosenOverrideScope(input, "everyone", enabled ? "subscription.enable" : "subscription.disable"));
    const override = target === undefined ? undefined : managed;
    const file = managed.path(SUBSCRIPTIONS_LAYER);

    if (!Object.hasOwn(configured, key)) {
        const known = sortBytewise(Object.keys(configured));

        throw new SousError(`This project does not subscribe to '${key}'.`, {
            details: [known.length > 0 ? `It subscribes to: ${known.join(", ")}.` : "It has no subscriptions yet.", `Subscribe with 'sous subscription add ${key}'.`],
        });
    }

    const wasOn = configured[key]?.enabled !== false;
    // A layer after 510 that sets `enabled` decides the merged value, whatever 510 says.
    const later = laterSetters(ctx.config, key, override);
    const decidedBy = later[later.length - 1];
    const effective = decidedBy === undefined ? enabled : wasOn;
    const effectiveChanged = effective !== wasOn;
    const edit = enabled
        ? await switchOn(ctx, key, !wasOn && decidedBy === undefined, input.dryRun === true, managed, override)
        : await setSubscriptionEnabled(managed, key, false, input.dryRun === true);
    const kept = effective ? [] : stillBuiltWhenOff(ctx, key);
    const facts = {
        key,
        enabled,
        file,
        changed: edit.changed,
        effective,
        effectiveChanged,
        ...(decidedBy === undefined ? {} : { decidedBy }),
        ...(kept.length === 0 ? {} : { stillBuilt: kept }),
    };

    // Only when that later value disagrees is it worth a warning.
    if (decidedBy !== undefined && effective !== enabled) {
        ctx.reporter.warning(`${decidedBy} also sets subscriptions.${key}.enabled and is applied after ${override === undefined ? `conf.d/${SUBSCRIPTIONS_LAYER}` : file}, so its value still wins.`);
    }

    if (input.dryRun === true || !edit.changed) {
        return { ...facts, dryRun: input.dryRun === true, followUps: [{ intent: "build", skipped: input.dryRun === true ? "--dry-run" : "nothing changed" }] };
    }

    ctx.configChanged();

    // The build that follows must see the subscription switched.
    if (effectiveChanged && input.noBuild !== true) {
        await rebuild(ctx);
    }

    return { ...facts, dryRun: false, followUps: effectiveChanged ? [await buildFollowUp(ctx, input)] : [{ intent: "build", skipped: "nothing changed" }] };
}

/**
 * What switching one subscription off leaves built anyway: its recipes that the subscriptions
 * still switched on depend on, one sentence each (#204 bug 24).
 */
function stillBuiltWhenOff(ctx: Context, key: string): string[] {
    const subscriptions = { ...configuredSubscriptions(ctx.config), [key]: { ...configuredSubscriptions(ctx.config)[key], enabled: false } };

    try {
        const lock = ctx.services.get("recipes.lock").read();

        return stillBuilt(lock, subscriptions, new Set(reachableKeys(lock, subscriptions))).map((entry) => entry.message);
    } catch {
        // A lockfile that cannot be read says nothing about what is built.
        return [];
    }
}

/**
 * Switches a subscription back on by removing the `enabled` that `disable` wrote into
 * `conf.d/510-subscriptions.jsonc`, so the committed file returns to what it held before (#204 bug
 * 13). `"enabled": true` is written only when something earlier in the config still switches it
 * off, since only an explicit value can win over that.
 *
 * @param mustTurnOn - True when the subscription is off now and no later layer decides it.
 * @param managed - The managed files written: the project's, or an override folder's.
 * @param override - `managed` again when it is an override folder's, else `undefined`.
 */
async function switchOn(ctx: Context, key: string, mustTurnOn: boolean, dryRun: boolean, managed: ConfdManaged, override: ConfdManaged | undefined): Promise<{ readonly changed: boolean }> {
    const own = (await managedEntries<SubscriptionEntry>(managed, SUBSCRIPTIONS_LAYER, "subscriptions"))[key];

    // 510 switches it on already: there is nothing to write, whatever a later file says.
    if (own?.enabled === true) {
        return { changed: false };
    }

    if (own?.enabled === undefined) {
        // The 510 entry holds no `enabled`, so another file switches it off: only a value here wins.
        return mustTurnOn ? setSubscriptionEnabled(managed, key, true, dryRun) : { changed: false };
    }

    // An entry `disable` wrote only to hold `enabled` goes too, when another file defines the subscription.
    const definedElsewhere = ctx.config.layers(["subscriptions", key]).some((layer) => layer.contributor !== managedContributor(SUBSCRIPTIONS_LAYER, override));
    const edit = await clearSubscriptionEnabled(managed, key, { dropEmpty: definedElsewhere, dryRun });

    if (dryRun || !mustTurnOn || !edit.changed) {
        return edit;
    }

    // An earlier file may still switch it off once 510's value is gone: then a value here must win.
    ctx.configChanged();
    await ctx.refreshConfig();

    return configuredSubscriptions(ctx.config)[key]?.enabled === false ? setSubscriptionEnabled(managed, key, true) : edit;
}

/**
 * The files that set `subscriptions.<key>.enabled` after the managed file: those applied after its
 * own layer, and every `conf.d` file that sorts after it. For an override folder's managed file
 * (`override`), whose layer may not exist yet, every other override file counts, since overrides
 * apply after the project's files.
 */
export function laterSetters(config: BuiltConfig, key: string, override?: ConfdManaged): string[] {
    const own = managedContributor(SUBSCRIPTIONS_LAYER, override);
    const contributors = config.layers(["subscriptions", key, "enabled"]).map((layer) => layer.contributor);
    const ownIndex = contributors.lastIndexOf(own);
    const laterWithoutOwn = (contributor: string): boolean => (override === undefined ? contributor.startsWith("confd/") && contributor > own : isOverrideContributor(contributor));
    const later = contributors.filter((contributor, index) => contributor !== own && (index > ownIndex && ownIndex !== -1 ? true : laterWithoutOwn(contributor)));

    return [...new Set(later)].map(contributorLabel);
}

// --- subscription.list ------------------------------------------------------------------------------

/** The cached index of a repository, or nothing when there is none or the repository is unknown. */
function safeCached<T>(cache: { cached(repo: string): T | undefined }, repo: string): T | undefined {
    try {
        return cache.cached(repo);
    } catch {
        return undefined;
    }
}

/** `subscription.list`: every subscription the config declares, switched-off ones included, with its pins. */
export async function listSubscriptions(input: BrowsingFlags, ctx: Context): Promise<SubscriptionListing[]> {
    const lock = ctx.services.get("recipes.lock").read();
    const configured = configuredSubscriptions(ctx.config);
    const cache = ctx.services.get("recipes.index-cache");
    const fresh = new Map<string, Awaited<ReturnType<typeof cache.get>> | undefined>();

    const indexOf = async (repo: string) => {
        if (!fresh.has(repo)) {
            try {
                fresh.set(repo, await browseIndex(ctx, repo, input));
            } catch {
                fresh.set(repo, safeCached(cache, repo));
            }
        }

        return fresh.get(repo);
    };

    const listings: SubscriptionListing[] = [];
    const usability = sousVersionFacts(ctx.engine, ctx);

    for (const key of sortBytewise(Object.keys(configured))) {
        const entry = configured[key]!;
        const pinned = keysHeldBySubscription(lock, key).map((held) => ({ key: held, version: lock.recipes[held]!.version }));
        const newer: Array<{ key: string; version: string }> = [];

        if (input.latest === true) {
            for (const pin of pinned) {
                const index = (await indexOf(lock.recipes[pin.key]!.repo))?.index;
                const versions = (index === undefined ? undefined : publishedOrRetired(index, pin.key)?.entry.versions) ?? {};
                const inRange = Object.fromEntries(
                    Object.entries(versions).filter(([version]) => semver.satisfies(version, entry.range ?? "*", { includePrerelease: entry.prerelease === true, loose: true })),
                );
                const best = latestVersion(inRange, usability);

                if (best !== undefined && semver.valid(pin.version, { loose: true }) !== null && semver.gt(best, pin.version, { loose: true })) {
                    newer.push({ key: pin.key, version: best });
                }
            }
        }

        const latest: Array<{ key: string; version?: string }> = [];

        for (const pin of pinned) {
            const index = (await indexOf(lock.recipes[pin.key]!.repo))?.index;
            const best = latestVersion((index === undefined ? undefined : publishedOrRetired(index, pin.key)?.entry.versions) ?? {}, usability);

            latest.push({ key: pin.key, ...(best === undefined ? {} : { version: best }) });
        }

        // The settings in effect, from the most specific level that sets each.
        const target = { kind: key.includes("/") ? ("recipe" as const) : ("namespace" as const), key, ...(pinned[0] === undefined ? {} : { repo: lock.recipes[pinned[0].key]!.repo }) };
        const inEffect = (field: "alwaysPull" | "range") => {
            const shown = settingInEffect(ctx, target, field);

            return { value: shown.value, from: shown.from };
        };

        listings.push({
            key,
            range: entry.range,
            enabled: entry.enabled !== false,
            addedBy: entry.addedBy,
            pinned,
            latest,
            ...(input.latest === true ? { newer } : {}),
            ...(ctx.services.has("recipes.versions") ? { alwaysPullInEffect: inEffect("alwaysPull"), rangeInEffect: inEffect("range") } : {}),
        });
    }

    return listings;
}

// --- update ---------------------------------------------------------------------------------------

/** Reports the update plan before the update question. */
export function reportUpdatePlan(reporter: Reporter, plan: RecipeUpdatePlan): void {
    const scope = describeUpdateScope(plan.scope);

    reportVersionChoices(reporter, plan);

    if (isEmptyUpdate(plan)) {
        reporter.notice(emptyUpdateHeadline(plan));
    } else {
        const moves = plan.diff.unchanged ? { items: ["No pin moves until the repositories below are trusted and read."], facts: [] } : lockDiffList(plan.diff, plan.changes);

        reporter.list(moves.items, { title: `Updating ${scope} changes the lockfile:`, facts: moves.facts }, LogLevel.Notice);
    }

    if (plan.missingRepos.length > 0) {
        reporter.list(
            plan.missingRepos.map((missing) => `${missing.name}${missing.url === undefined ? "" : ` at ${missing.url}`}, needed by ${missing.requiredBy.map((entry) => entry.requestedBy).join(", ")}`),
            {
                title: `A newer version needs ${plan.missingRepos.length === 1 ? "a repository" : "repositories"} this project does not trust yet. You are asked about each one by name before anything is fetched from it:`,
            },
            LogLevel.Notice,
        );
    }

    if (plan.recommendations.length > 0) {
        reporter.list(plan.recommendations.map(recommendationPlanLine), { title: RECOMMENDATIONS_PLAN_TITLE }, LogLevel.Notice);
    }

    // Only the questions the update will ask: not one already answered or answered by its default,
    // and not an optional one of standard priority.
    const unanswered = plan.newVariables.filter(isAsked);

    if (unanswered.length > 0 || plan.unreadable.length > 0) {
        const questions = unanswered.map((variable) => `${variable.recipe} asks ${variable.definition.name}: answer it with --answer ${variable.definition.name}=<value>`);

        if (plan.unreadable.length > 0) {
            questions.push(
                `Their repository's index does not record their questions, and sous could not download them to read them, so they cannot be listed: ${plan.unreadable.join(", ")}.`,
            );
        }

        reporter.list(questions, { title: "Questions the new versions ask that nothing answers yet:" }, LogLevel.Notice);
    }

    const notes: string[] = [];

    if (plan.unreadable.length > 0) {
        notes.push(`Their repository's index does not record what these versions depend on, and sous could not download them to read it, so their dependencies are not shown: ${plan.unreadable.join(", ")}.`);
    }

    for (const entry of plan.unreachable) {
        notes.push(`The index of '${entry.repo}' could not be fetched, so its pins stay where they are. ${firstLine(entry.reason)}`);
    }

    for (const entry of plan.failed) {
        notes.push(`The subscription to '${entry.key}' could not be resolved, so its pins stay where they are. ${firstLine(entry.reason)}`);
    }

    for (const repo of plan.linked) {
        notes.push(`The repository '${repo}' is linked to a working copy, so builds keep reading that checkout until it is unlinked; the pins above take effect then.`);
    }

    for (const entry of plan.builtIn) {
        notes.push(
            builtInMoveNote(entry),
        );
    }

    if (plan.switchedOff.length > 0) {
        notes.push(`Switched off, so left alone: ${plan.switchedOff.join(", ")}.`);
    }

    if (notes.length > 0) {
        reporter.list(notes, {}, LogLevel.Notice);
    }
}

/**
 * Says which newer versions a resolve left out because this Sous cannot use them, one warning each,
 * and, at the debug level, each version the indexes read publish in a form this Sous cannot read.
 */
function reportVersionChoices(reporter: Reporter, result: { readonly heldBack?: readonly HeldBackVersion[]; readonly leftOut?: readonly LeftOutVersion[] }): void {
    for (const entry of result.leftOut ?? []) {
        reporter.debug(leftOutMessage(entry));
    }

    for (const held of result.heldBack ?? []) {
        reporter.warning(heldBackMessage(held));
    }
}

/** The first line of a message, trimmed. */
function firstLine(text: string): string {
    return (text.split("\n")[0] ?? "").trim();
}

/**
 * Offers every recommendation still outstanding once an update is written (or found nothing to
 * update), so one left pending by an earlier run is offered again.
 */
async function offerAfterUpdate(ctx: Context, input: SubscriptionUpdateInput, lock: Lockfile): Promise<RecommendationOutcome> {
    return offerRecommendations(ctx, input, outstandingRecommendations(ctx, { lock }));
}

/** `update` (`sous update`): plans with `recipe.plan-update`, asks once, trusts what a newer version needs, then writes the lockfile. */
export async function updateSubscriptions(input: SubscriptionUpdateInput, ctx: Context): Promise<SubscriptionUpdateResult> {
    checkRecommendationFlags(input);
    // Before anything is planned or written: a plugin the active recipes or the project require is missing.
    checkRequiredPlugins(ctx);

    const planInput: RecipeUpdateInput = { ...(input.ref === undefined ? {} : { ref: input.ref }), ...(input.acceptFirst === undefined ? {} : { acceptFirst: input.acceptFirst }) };
    let plan = (await ctx.run("recipe.plan-update", planInput)).toPlain();
    const base = { trusted: [] as string[], dryRun: input.dryRun === true };

    // The index does not always say what a new version depends on: plan again, downloading those
    // versions, so their dependencies are in the plan. A dry run downloads them too, into its
    // temporary directory (`recipes.index-cache` `dryRunDirectory`).
    if (plan.unreadable.length > 0) {
        plan = await planUpdate(planInput, ctx, { download: true });
    }

    reportUpdatePlan(ctx.reporter, plan);

    const dryRunRecommendations = { ...NO_RECOMMENDATIONS, pending: plan.recommendations };

    if (input.dryRun === true) {
        return {
            ...base,
            plan,
            applied: false,
            nothingToUpdate: isEmptyUpdate(plan),
            followUps: isEmptyUpdate(plan) ? [{ intent: "build", skipped: "--dry-run" }] : [{ intent: "vars.ask", skipped: "--dry-run" }, { intent: "build", skipped: "--dry-run" }],
            recommendations: dryRunRecommendations,
        };
    }

    // With nothing to update, a recommendation left pending earlier is still offered, and the
    // project is built all the same: `sous update` always builds unless `--no-build` (ADR 0053).
    if (isEmptyUpdate(plan)) {
        const recommendations = await offerAfterUpdate(ctx, input, plan.lockfile);

        return {
            ...base,
            plan,
            applied: false,
            nothingToUpdate: true,
            followUps: [await buildFollowUp(ctx, input)],
            recommendations,
        };
    }

    if (input.yes !== true) {
        const proceed = await ctx.prompter.confirm({ message: "Update the lockfile?", answeredBy: "--yes", default: true });

        if (!proceed) {
            throw new SousError("Nothing was written: the update was declined.");
        }
    }

    let current = ctx;

    for (let round = 0; plan.missingRepos.length > 0; round++) {
        if (round >= MAX_TRUST_ROUNDS) {
            throw new SousError(`The update kept turning up repositories to trust: ${plan.missingRepos.map((repo) => repo.name).join(", ")}.`);
        }

        const done = await current.services.get("recipes.trust").confirm(plan.missingRepos, { ...(input.yes === undefined ? {} : { yes: input.yes }) }, current);

        if (done.needUrl.length > 0) {
            throw needUrlError(done.needUrl);
        }

        base.trusted.push(...done.added);
        ctx.configChanged();
        current = await refreshed(ctx);
        plan = await planUpdate(planInput, current, { download: true });
    }

    await writeLock(current, plan.lockfile);
    ctx.configChanged();
    await rebuild(current);

    // Offered before the questions, so an answer given up front for an accepted recipe finds it.
    const recommendations = await offerAfterUpdate(current, input, plan.lockfile);
    const asking = sortBytewise(new Set(plan.newVariables.map((variable) => variable.recipe)));

    return {
        ...base,
        plan,
        applied: true,
        nothingToUpdate: false,
        followUps: [await askFollowUp(ctx, input, asking), await buildFollowUp(ctx, input)],
        recommendations,
    };
}

/** Registers the subscription intents, `update` and `recipe.plan-update`. */
export function registerSubscriptionIntents(sous: Sous): void {
    const ref = { type: "string", description: "A namespace or a recipe: 'namespace', 'namespace/recipe', either with '@<range>' or as 'repository:ref'" } as const;
    const scopes = overrideScopeFlags("everyone");
    const toggleInput = inputSchema<SubscriptionToggleInput>({ ref, dryRun, noBuild, ...scopes }, ["ref"]);

    sous.intents.add({
        intent: "subscription.add",
        needsRecipeFiles: true,
        requiresProject: true,
        summary: "Subscribe this project to a recipe, or to a whole namespace of them",
        input: inputSchema<SubscriptionAddInput>(
            {
                ref,
                prerelease: { type: "boolean", description: "Let prerelease versions take part in range matching" },
                alwaysPull: { type: "boolean", description: "Install a newer in-range version whenever one exists" },
                yes: yesNotRecommendations,
                acceptRecommendations,
                declineRecommendations,
                recommendedBy,
                acceptFirst,
                dryRun,
                noBuild,
                answer,
                answersFile,
                installPlugins: { type: "boolean", description: "Install npm plugins the recipe requires" },
                ...scopes,
            },
            ["ref"],
        ),
        changesConfig: true,
        cli: {
            aliases: [["subscribe"]],
            positional: ["ref"],
            flags: { yes: yesFlag, recommendedBy: { hidden: true } },
            examples: [
                "sous subscription add workflow/task-files",
                "sous subscription add workflow/task-files@^1.2.0 --yes --answer apiUrl=https://api.example.com",
                "sous subscription add quality/code-review --yes --accept-recommendations",
                "sous subscription add workflow/task-files --for-me",
            ],
        },
        agent: {
            usage:
                "Run with --dry-run first to see what it installs, asks and recommends; pass --yes and --answer to subscribe without prompts. --yes does not accept recommendations: pass --accept-recommendations or --decline-recommendations to answer them, or they stay pending and are listed.",
        },
        handle: async (input, ctx) => subscriptionAddOutputs(ctx, await addSubscription(input, ctx)),
    });

    sous.intents.add({
        intent: "subscription.remove",
        requiresProject: true,
        summary: "Remove a subscription and the recipes only it held",
        input: inputSchema<SubscriptionRemoveInput>({ ref, yes: { type: "boolean", description: "Answer yes to every question" }, dryRun, noBuild, ...scopes }, ["ref"]),
        changesConfig: true,
        cli: { aliases: [["subscription", "rm"], ["unsubscribe"]], positional: ["ref"], flags: { yes: yesFlagNoTrust } },
        handle: async (input, ctx) => subscriptionRemoveOutputs(ctx, await removeSubscription(input, ctx)),
    });

    sous.intents.add({
        intent: "subscription.enable",
        requiresProject: true,
        summary: "Switch a subscription back on",
        input: toggleInput,
        changesConfig: true,
        cli: { positional: ["ref"] },
        handle: async (input, ctx) => subscriptionToggleOutputs(ctx, await toggleSubscription(input, ctx, true)),
    });

    sous.intents.add({
        intent: "subscription.disable",
        requiresProject: true,
        summary: "Switch a subscription off, keeping its pins",
        input: toggleInput,
        changesConfig: true,
        cli: { positional: ["ref"] },
        handle: async (input, ctx) => subscriptionToggleOutputs(ctx, await toggleSubscription(input, ctx, false)),
    });

    sous.intents.add({
        intent: "subscription.list",
        requiresProject: true,
        summary: "List what this project subscribes to",
        input: inputSchema<BrowsingFlags>(browsing),
        parallel: true,
        cli: { aliases: [["subscription", "ls"]], flags: { latest: latestFlag } },
        handle: async (input, ctx) => subscriptionListOutputs(ctx, input, await listSubscriptions(input, ctx)),
    });

    // `sous update` updates the project's recipes (it updated sous itself before 2026-11-18; that is
    // `sous upgrade` now). `subscription update` and `recipe update` are the same command; the
    // plan `recipe update` used to print is `sous update --dry-run`.
    sous.intents.add({
        intent: "update",
        needsRecipeFiles: true,
        requiresProject: true,
        summary: "Move this project's pinned recipe versions to the newest their ranges allow",
        description:
            "Reads every trusted repository's index upstream, whatever its age, moves the pins, then builds the project, even when no pin moved, unless --no-build is given.",
        input: inputSchema<SubscriptionUpdateInput>(
            {
                ref: { type: "string", description: "Only this repository, namespace or recipe" },
                ...updateAnswerFlags,
                dryRun,
                noBuild,
                buildFollows: { type: "boolean", description: "Leave the build to the 'sous build --update' that runs this update" },
            },
        ),
        changesConfig: true,
        cli: {
            aliases: [
                ["subscription", "update"],
                ["recipe", "update"],
            ],
            positional: ["ref"],
            flags: { yes: yesFlag, buildFollows: { hidden: true } },
            examples: ["sous update", "sous update --dry-run", "sous update --no-build", "sous update workflow", "sous update workflow/task-files --yes", "sous update --yes --decline-recommendations"],
        },
        agent: {
            usage:
                "Run with dryRun first to see the plan and the recommendations it would offer; pass yes and answer to update without prompts. yes does not accept recommendations: pass acceptRecommendations or declineRecommendations to answer them, or they stay pending and are listed.",
        },
        handle: async (input, ctx) => subscriptionUpdateOutputs(ctx, await updateSubscriptions(input, ctx)),
    });

    sous.intents.add({
        intent: "recipe.plan-update",
        requiresProject: true,
        summary: "Plan an update of pinned versions, writing nothing",
        input: inputSchema<RecipeUpdateInput>({ ref: { type: "string", description: "Only this repository, namespace or recipe" }, acceptFirst }),
        parallel: true,
        internal: true,
        handle: async (input, ctx) => recipeUpdateOutputs(await planUpdate(input, ctx)),
    });
}
