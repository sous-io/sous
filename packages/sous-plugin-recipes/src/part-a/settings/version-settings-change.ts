/**
 * What `sous set` and `sous unset` do for the settings this plugin registers (`always-pull`,
 * `range`, `prerelease`, `enabled`): settle what each ref names, write the field where the
 * project keeps it, resolve the lockfile again for what the change moves, and build.
 *
 * Where a field is written (ADR 0049, decision 10):
 *
 * - a repository: its entry under `repos`, in `conf.d/500-repos.jsonc`;
 * - a namespace or recipe the project subscribes to: its subscription entry, in
 *   `conf.d/510-subscriptions.jsonc`;
 * - any other namespace or recipe: its entry under `versions`, in `conf.d/530-versions.jsonc`.
 *
 * Only the one field is written; every other field of the entry, in any file, is kept.
 */

import semver from "semver";
import { SousError, type Context, type IntentOutput } from "@sous-io/sous-plugin-api";
import type { Lockfile } from "@sous-io/sous-plugin-formats/types";
import type { ConfdManaged } from "@sous-io/sous-plugin-confd/types";
import { OVERRIDE_SCOPE_FLAGS, writeTargetFor } from "@sous-io/sous-lib-override-flags";
import { OVERRIDE_CONTRIBUTORS } from "@sous-io/sous-plugin-overrides";
import type { IntentFollowUp, LockDiff, VersionSettingField } from "../../types.js";
import type { SettingChangeRequest } from "@sous-io/sous-plugin-settings/types";
import { loadCatalog, readingsOf } from "../catalog-context.js";
import { namespaceOfKey } from "../catalog.js";
import { buildFollowUp } from "../followups.js";
import { dryRunOutput, finishWithFollowUps, lockfileOutput, noteOutput, tableOutput, underHeading, type RanFollowUp } from "../outputs.js";
import { configuredRepos, configuredSubscriptions, contributorLabel, managedContributor, managedLayerOf, setEntryField } from "../project.js";
import { isShortNamed } from "../subscriptions.js";
import { resolveUpdateScope } from "../update-plan.js";
import { toggleSubscription } from "../intents/subscription.js";
import { describeError, sortBytewise } from "../util.js";
import { publishedOrRetired } from "../../part-b/support.js";

/** What a ref named: a repository, a namespace or a recipe, as stored. */
export interface SettingTarget {
    readonly kind: "repository" | "namespace" | "recipe";
    readonly key: string;
    /** The repository a namespace or recipe was found in, when the catalog found it. */
    readonly repo?: string;
}

/** Where one field of one target is written. */
interface FieldLocation {
    readonly topKey: "repos" | "subscriptions" | "versions";
    readonly key: string;
}

/** One field written, or that would be. */
export interface PlannedSettingChange {
    readonly target: string;
    readonly kind: SettingTarget["kind"];
    readonly field: VersionSettingField | "enabled";
    /** Where it is written: `conf.d/510-subscriptions.jsonc`, or the override file in full. */
    readonly file: string;
    readonly topKey: FieldLocation["topKey"];
    readonly before?: unknown;
    /** `undefined` clears it. */
    readonly after?: unknown;
}

/** What a change did. */
export interface VersionSettingChangeResult {
    readonly setting: string;
    readonly changes: PlannedSettingChange[];
    readonly diff: LockDiff;
    readonly dryRun: boolean;
    readonly followUps: IntentFollowUp[];
}

/** A target in words: `the namespace 'workflow'`. */
export function describeTarget(target: Pick<SettingTarget, "kind" | "key">): string {
    return target.kind === "recipe" ? `'${target.key}'` : `the ${target.kind} '${target.key}'`;
}

/**
 * Settles what each ref names, through the catalog and the refs resolver, as `sous update` does. A
 * namespace or recipe no index knows (no index read yet) is still settled when the config names
 * it under `subscriptions` or `versions`.
 */
export async function resolveTargets(ctx: Context, refs: readonly string[], acceptFirst: boolean | undefined): Promise<SettingTarget[]> {
    const catalog = await loadCatalog(ctx);
    const targets: SettingTarget[] = [];

    for (const ref of refs) {
        try {
            const scope = await resolveUpdateScope(ctx, { ref, ...(acceptFirst === undefined ? {} : { acceptFirst }) }, catalog.inputs);

            switch (scope.kind) {
                case "repository":
                    targets.push({ kind: "repository", key: scope.repo });
                    break;
                case "namespace":
                    targets.push({ kind: "namespace", key: scope.namespace, repo: scope.repo });
                    break;
                case "recipe":
                    targets.push({ kind: "recipe", key: scope.key, repo: scope.repo });
                    break;
                case "all":
                    break;
            }
        } catch (error) {
            const known = configuredKey(ctx, ref);

            if (known === undefined) {
                throw error;
            }

            targets.push(known);
        }
    }

    // One target named twice is changed once.
    return targets.filter((target, index) => targets.findIndex((other) => other.kind === target.kind && other.key === target.key) === index);
}

/** A namespace or recipe the config names under `subscriptions` or `versions`, by a short ref. */
function configuredKey(ctx: Context, ref: string): SettingTarget | undefined {
    const short = readingsOf(ctx, ref).find(isShortNamed);

    if (short === undefined) {
        return undefined;
    }

    const key = ctx.services.get("refs.format").key(short);
    const named = { ...configuredSubscriptions(ctx.config), ...(ctx.config.get<Record<string, unknown>>("versions") ?? {}) };

    return Object.hasOwn(named, key) ? { kind: key.includes("/") ? "recipe" : "namespace", key } : undefined;
}

/** Every subscription entry, as targets (`--all`). */
export function everySubscription(ctx: Context): SettingTarget[] {
    return sortBytewise(Object.keys(configuredSubscriptions(ctx.config))).map((key) => ({ kind: key.includes("/") ? "recipe" : "namespace", key }));
}

/** Where a field of a target is written, or an error when the field does not apply to it. */
export function locationFor(ctx: Pick<Context, "config">, target: SettingTarget, field: VersionSettingField | "enabled", setting: string): FieldLocation {
    if (target.kind === "repository") {
        if (field === "prerelease") {
            throw new SousError(`The ${setting} setting applies to namespaces and recipes, not to a repository such as '${target.key}'.`);
        }

        return { topKey: "repos", key: target.key };
    }

    if (Object.hasOwn(configuredSubscriptions(ctx.config), target.key)) {
        return { topKey: "subscriptions", key: target.key };
    }

    if (field === "enabled") {
        throw new SousError(`This project does not subscribe to ${describeTarget(target)} directly, so there is no subscription to switch on or off.`, {
            details: ["The enabled setting applies to subscriptions and repositories."],
        });
    }

    return { topKey: "versions", key: target.key };
}

/** The value a top-level entry holds for a field in the built config. */
function storedValue(ctx: Pick<Context, "config">, location: FieldLocation, field: string): unknown {
    const entries = ctx.config.get<Record<string, Record<string, unknown> | undefined>>(location.topKey) ?? {};

    return entries[location.key]?.[field];
}

/**
 * The files other than the managed one that set a field, as a person names them.
 *
 * @param override - The managed files written, when they are an override folder's.
 */
function otherSetters(ctx: Pick<Context, "config">, location: FieldLocation, field: string, override?: ConfdManaged): string[] {
    const own = managedContributor(managedLayerOf(location.topKey).file, override);
    const contributors = ctx.config.layers([location.topKey, location.key, field]).map((layer) => layer.contributor);

    return [...new Set(contributors.filter((contributor) => contributor !== own))].map(contributorLabel);
}

/** The locked recipes a target covers: the recipe, every recipe in the namespace, or every recipe from the repository. */
function coveredKeys(lock: { recipes: Readonly<Record<string, { repo: string }>> }, target: SettingTarget): string[] {
    return Object.entries(lock.recipes)
        .filter(([key, entry]) => (target.kind === "recipe" ? key === target.key : target.kind === "namespace" ? namespaceOfKey(key) === target.key : entry.repo === target.key))
        .map(([key]) => key);
}

/**
 * Warns about a range no published version satisfies, for each recipe the target covers (the
 * locked ones, else every one the cached indexes list), naming the newest published version, and
 * asks once whether to go on. Returns `false` when the answer is no.
 */
async function confirmRangeHasVersions(ctx: Context, targets: readonly SettingTarget[], range: string, request: SettingChangeRequest): Promise<boolean> {
    if (range === "*") {
        return true;
    }

    const catalog = await loadCatalog(ctx);
    const lock = catalog.inputs.lock;
    const unsatisfied: string[] = [];

    for (const target of targets) {
        const locked = coveredKeys(lock, target);

        for (const repo of catalog.inputs.repos) {
            const keys = Object.keys(repo.index.recipes).filter((key) =>
                locked.length > 0 ? locked.includes(key) && lock.recipes[key]?.repo === repo.name : target.kind === "recipe" ? key === target.key : target.kind === "namespace" ? namespaceOfKey(key) === target.key : repo.name === target.key,
            );

            for (const key of keys) {
                const versions = Object.keys(publishedOrRetired(repo.index, key)?.entry.versions ?? {}).filter((version) => semver.valid(version) !== null);

                if (versions.length > 0 && !versions.some((version) => semver.satisfies(version, range, { includePrerelease: true }))) {
                    const newest = versions.sort((left, right) => semver.rcompare(left, right))[0]!;

                    unsatisfied.push(`No published version of '${key}' satisfies ${range}; the newest is ${newest}.`);
                }
            }
        }
    }

    if (unsatisfied.length === 0) {
        return true;
    }

    for (const line of unsatisfied) {
        ctx.reporter.warning(line);
    }

    if (request.dryRun === true || request.yes === true) {
        return true;
    }

    return ctx.prompter.confirm({ message: `Set the range to ${range} anyway?`, answeredBy: "--yes", default: false });
}

/**
 * Changes one version setting (`alwaysPull`, `range`, `prerelease`) on the targets a request
 * names, resolves the lockfile again and builds; or, with `dryRun`, shows what would change.
 */
export async function changeVersionSetting(setting: string, field: VersionSettingField, request: SettingChangeRequest, ctx: Context): Promise<VersionSettingChangeResult> {
    const dryRun = request.dryRun === true;
    const { managed, target } = writeTargetFor(ctx, request.scope ?? "everyone");
    const override = target === undefined ? undefined : managed;
    const planned = await planChanges(ctx, setting, field, request, override);

    for (const range of new Set(planned.filter((change) => field === "range" && typeof change.after === "string").map((change) => change.after as string))) {
        const targets = planned.filter((change) => change.after === range).map((change) => ({ kind: change.kind, key: change.target }));

        if (!(await confirmRangeHasVersions(ctx, targets, range, request))) {
            throw new SousError("Nothing was written: the range was declined.");
        }
    }

    const lockService = ctx.services.get("recipes.lock");
    const before = lockService.read();
    const versionsBefore = ctx.services.get("recipes.versions");
    const pullingBefore = new Set(Object.keys(before.recipes).filter((key) => versionsBefore.shouldAlwaysPull(key, { lockfile: before })));
    const affected = new Set(planned.flatMap((change) => coveredKeys(before, { kind: change.kind, key: change.target })));

    // The config as it will be: written and built again, or, on a dry run, built in memory.
    const after = dryRun ? await whatIf(ctx, planned, override) : await writeAndRefresh(ctx, planned, managed);
    const diff = await relock(after, before, field, (key) => !pullingBefore.has(key) || affected.has(key), dryRun);

    const followUps: RanFollowUp[] = [await buildFollowUp(ctx, { ...(dryRun ? { dryRun } : {}), ...(request.noBuild === true ? { noBuild: true } : {}) })];

    return { setting, changes: planned, diff, dryRun, followUps };
}

/**
 * The changes a request asks for, each with where it is written and its value now.
 *
 * @param override - The managed files written, when they are an override folder's.
 */
async function planChanges(
    ctx: Context,
    setting: string,
    field: VersionSettingField | "enabled",
    request: SettingChangeRequest,
    override: ConfdManaged | undefined,
): Promise<PlannedSettingChange[]> {
    const pairs: Array<{ target: SettingTarget; value: unknown }> = [];

    if (request.all !== undefined) {
        for (const target of everySubscription(ctx)) {
            pairs.push({ target, value: request.all.value });
        }
    } else {
        for (const change of request.changes) {
            for (const target of await resolveTargets(ctx, [change.ref], request.acceptFirst)) {
                pairs.push({ target, value: change.value });
            }
        }
    }

    if (pairs.length === 0) {
        throw new SousError("There is nothing to change: this project has no subscriptions.");
    }

    return pairs.map(({ target, value }) => {
        const location = locationFor(ctx, target, field, setting);

        return {
            target: target.key,
            kind: target.kind,
            field,
            topKey: location.topKey,
            file: override === undefined ? `conf.d/${managedLayerOf(location.topKey).file}` : override.path(managedLayerOf(location.topKey).file),
            ...(storedValue(ctx, location, field) === undefined ? {} : { before: storedValue(ctx, location, field) }),
            ...(value === undefined ? {} : { after: value }),
        };
    });
}

/** Writes each change to its managed file (the project's, or an override folder's), then builds the config again from the files. */
async function writeAndRefresh(ctx: Context, planned: readonly PlannedSettingChange[], managed: ConfdManaged): Promise<Context> {

    for (const change of planned) {
        await setEntryField(managed, change.topKey, change.target, change.field, change.after);
    }

    ctx.configChanged();
    await ctx.refreshConfig();

    return ctx;
}

/**
 * A context whose config holds the changes, built in memory: nothing is written. A cleared field
 * is left out only when no file but the managed one sets it, as deleting it there would do.
 */
async function whatIf(ctx: Context, planned: readonly PlannedSettingChange[], override: ConfdManaged | undefined): Promise<Context> {
    const cleared = new Set(planned.filter((change) => change.after === undefined && otherSetters(ctx, { topKey: change.topKey, key: change.target }, change.field, override).length === 0).map((change) => `${change.topKey}\u0000${change.target}`));
    const built = await ctx.engine.buildConfig({
        extraContributors: [
            {
                id: "recipes/settings-what-if",
                applyOrder: 99999,
                // The planned change is shown as it would land: after every layer, override files included.
                after: ["*", OVERRIDE_CONTRIBUTORS],
                contribute: (config) => {
                    for (const change of planned) {
                        if (change.after !== undefined) {
                            config.atPath([change.topKey, change.target, change.field]).set(change.after);
                        } else if (cleared.has(`${change.topKey}\u0000${change.target}`)) {
                            config.atPath([change.topKey, change.target, change.field]).delete();
                        }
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
 * Resolves the lockfile again under the changed settings: every pin is held while every range
 * still allows it, except the recipes that always pull now and did not before (or that the change
 * covers), which move to the newest version in range. Writes it, unless this is a dry run.
 */
async function relock(ctx: Context, current: Lockfile, field: VersionSettingField, newlyAffected: (key: string) => boolean, dryRun: boolean): Promise<LockDiff> {
    const lockService = ctx.services.get("recipes.lock");
    const versions = ctx.services.get("recipes.versions");
    const unheld = Object.keys(current.recipes).filter((key) => versions.shouldAlwaysPull(key, { lockfile: current }) && newlyAffected(key));
    const unchanged = lockService.diff(current, current);

    if (unheld.length === 0 && field === "alwaysPull") {
        return unchanged;
    }

    try {
        const resolved = await ctx.services.get("recipes.resolver").resolveSubscriptions({
            ...lockService.held(current, unheld),
            ...(dryRun ? {} : { download: true }),
            ...(unheld.length > 0 && !dryRun ? { latest: true } : {}),
            quiet: true,
            checks: ctx,
        });

        if (resolved.unreadable.length > 0) {
            ctx.reporter.problem(`The lockfile was not resolved again, because sous could not read what ${resolved.unreadable.join(", ")} depends on.`);

            return unchanged;
        }

        const next = lockService.fromResolved(resolved.resolved, current);

        if (dryRun) {
            return lockService.diff(current, next);
        }

        const diff = await lockService.write(next);

        await ctx.emit("recipes.locked", { path: lockService.path(), diff });

        return diff;
    } catch (error) {
        ctx.reporter.problem(`The setting was ${dryRun ? "checked" : "written"}, but sous could not resolve the lockfile again, so the pins stay where they are.`, { cause: describeError(error) });

        return unchanged;
    }
}

/**
 * Switches subscriptions on or off (`enabled`) the way `sous subscription enable` and `disable`
 * do, and a repository by its entry's `enabled`; clearing it removes the field sous wrote.
 */
export async function changeEnabled(request: SettingChangeRequest, ctx: Context): Promise<VersionSettingChangeResult> {
    const dryRun = request.dryRun === true;
    const scope = request.scope ?? "everyone";
    // Each subscription switched goes through `toggleSubscription`, which shows the scope's notice itself.
    const { managed, target } = writeTargetFor(ctx, scope, { quiet: true });
    const planned = await planChanges(ctx, "enabled", "enabled", request, target === undefined ? undefined : managed);

    if (target?.notice !== undefined && !planned.some((change) => change.topKey === "subscriptions" && change.after !== undefined)) {
        ctx.reporter.note(target.notice);
    }
    const lockService = ctx.services.get("recipes.lock");
    const before = lockService.read();

    for (const change of planned) {
        if (change.topKey === "subscriptions" && change.after !== undefined) {
            await toggleSubscription(
                { ref: change.target, ...(dryRun ? { dryRun } : {}), noBuild: true, [OVERRIDE_SCOPE_FLAGS[scope].property]: true },
                ctx,
                change.after === true,
            );
        } else if (!dryRun) {
            await setEntryField(managed, change.topKey, change.target, "enabled", change.after);
        }
    }

    if (!dryRun) {
        ctx.configChanged();
        await ctx.refreshConfig();
    }

    const diff = lockService.diff(before, dryRun ? before : lockService.read());
    const followUps: RanFollowUp[] = [await buildFollowUp(ctx, { ...(dryRun ? { dryRun } : {}), ...(request.noBuild === true ? { noBuild: true } : {}) })];

    return { setting: "enabled", changes: planned, diff, dryRun, followUps };
}

/** A stored value in words. */
export function describeStored(field: PlannedSettingChange["field"], value: unknown): string {
    if (value === undefined) {
        return "not set";
    }

    if (field === "range") {
        return value === "*" ? "any version" : String(value);
    }

    if (field === "alwaysPull") {
        return value === true ? "always pulls" : "keeps its pin";
    }

    if (field === "enabled") {
        return value === true ? "on" : "off";
    }

    return value === true ? "yes" : "no";
}

/** The outputs of a change. */
export function settingChangeOutputs(ctx: Context, result: VersionSettingChangeResult) {
    const outputs: IntentOutput[] = [];

    if (result.dryRun) {
        outputs.push(dryRunOutput("Nothing will be written."));
    }

    outputs.push(
        tableOutput(
            [
                { key: "target", header: "Ref", kind: "path", overflow: "truncate", minWidth: 12 },
                { key: "before", header: "Before", overflow: "wrap", minWidth: 8 },
                { key: "after", header: "After", overflow: "wrap", minWidth: 8 },
                { key: "file", header: "Written to", kind: "path", overflow: "truncate", minWidth: 12 },
            ],
            result.changes.map((change) => ({
                target: change.kind === "recipe" ? change.target : `${change.target} (${change.kind})`,
                before: describeStored(change.field, change.before),
                after: change.after === undefined ? (change.before === undefined ? "not set" : "cleared") : describeStored(change.field, change.after),
                file: change.file,
            })),
        ),
    );

    for (const change of result.changes) {
        const others = otherSetters(ctx, { topKey: change.topKey, key: change.target }, change.field).filter((file) => file !== change.file);

        if (others.length > 0) {
            outputs.push(
                noteOutput(
                    change.after === undefined
                        ? `${others.join(" and ")} also ${others.length === 1 ? "sets" : "set"} ${result.setting} for ${describeTarget({ kind: change.kind, key: change.target })}, so that value still applies; sous never edits your own files.`
                        : `${others.join(" and ")} also ${others.length === 1 ? "sets" : "set"} ${result.setting} for ${describeTarget({ kind: change.kind, key: change.target })}; a file applied after ${change.file} wins over it.`,
                ),
            );
        }
    }

    outputs.push(lockfileOutput(result.diff, result.dryRun ? "The lockfile would not change." : "The lockfile did not change."));

    if (result.dryRun) {
        outputs.push(dryRunOutput("Nothing was written. Run the same command without '--dry-run' to change it."));
    }

    return finishWithFollowUps(
        ctx,
        underHeading(`Changing the ${result.setting} setting`, outputs),
        result,
        `The ${result.setting} setting was changed, but the build that followed failed; fix what the build reported above and run 'sous build' again.`,
    );
}
