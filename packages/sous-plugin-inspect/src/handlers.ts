/**
 * The handlers of sous-plugin-inspect. Each reads only the engine and returns outputs (`./outputs.ts`
 * builds what people see). Secrets are hidden everywhere.
 */

import nodePath from "node:path";
import { applyPatch, getAtPath, isPatch, isPathPrefix, parsePath, pathsOverlap } from "@sous-io/sous-lib-documents";
import "@sous-io/sous-plugin-variables/types";
import "@sous-io/sous-plugin-confd/types";
import { overrideFileOf } from "@sous-io/sous-plugin-overrides";
import {
    IntentOutputs,
    NotFoundError,
    SousError,
    type BuiltConfig,
    type ConfigKeyEntity,
    type ConfigLayer,
    type PatchSet,
    type Context,
    type JsonObject,
    type JsonValue,
    type Patch,
    type PathSegment,
    type PluginInfo,
    type TimingEntry,
} from "@sous-io/sous-plugin-api";
import { configGetOutputs, configShowOutputs, configValidateOutputs, pluginsShowOutputs, timingsShowOutput } from "./outputs.js";
import { readRawConfigFiles } from "./raw.js";
import { KEY_NAME_POLICY, redactLayer, redactUnder, redactValue, servicePolicy, type SecretPolicy } from "./redact.js";
import type {
    ConfigGetInput,
    ConfigGetResult,
    ConfigShowInput,
    ConfigShowResult,
    ConfigValidateResult,
    ConfigValidateSummary,
    LayerView,
    PluginsShowInput,
    PluginsShowResult,
    TimingsShowInput,
    TimingsShowResult,
} from "./types.js";

/** The secret policy: `variables.secrets` when it is loaded, else the key-name rule. */
function policyOf(ctx: Context): SecretPolicy {
    return ctx.services.has("variables.secrets") ? servicePolicy(ctx.services.get("variables.secrets")) : KEY_NAME_POLICY;
}

/** The contributor of the main config file. */
const MAIN_CONTRIBUTOR = "config-files.main";

/** The prefix of the contributors of the patch files beside the main config file. */
const MAIN_PATCH_PREFIX = "config-files/";

/**
 * The config a `config show` or `config get` reads: the merged one every intent reads, or with
 * `harness`, that harness's own build. A harness with no build is a `NotFoundError` naming those
 * that have one.
 */
function configFor(ctx: Context, harness: string | undefined): BuiltConfig {
    if (harness === undefined) {
        return ctx.config;
    }

    const found = ctx.config.forHarness(harness);

    if (found === undefined) {
        const known = ctx.config.harnesses;

        throw new NotFoundError("harness", harness, `No config was built for the harness "${harness}".`, {
            details: [known.length > 0 ? `Configs were built for: ${known.join(", ")}.` : "No harness is registered, so only the config with no harness was built."],
        });
    }

    return found;
}

/**
 * Every change to a path, in order, with secrets hidden. A change that sets the value itself (or an
 * object around it) says what the value was and became; one that sets the value to what it already
 * was is left out, so each line is a real change. The changes of each config build are followed
 * separately, since each build starts from nothing.
 */
function layersOf(ctx: Context, config: BuiltConfig, path: string, policy: SecretPolicy): LayerView[] {
    const target = parsePath(path);
    const sources = sourcesOf(ctx, config);
    const views: LayerView[] = [];
    const before = new Map<string, JsonValue | undefined>();
    const touching = target.some((segment) => typeof segment === "number")
        ? itemLayers(config, target)
        : config.layers(path).map((layer) => ({ layer, patch: layer.patch, target }));

    for (const { layer, patch, target: at } of touching) {
        const view: LayerView = { ...redactLayer(layer, policy), ...withSource(sources.get(layer.contributor)) };
        const after = valueAfter(redactLayer({ ...layer, patch }, policy).patch, at);
        const was = before.get(layer.build);

        if (after === UNKNOWN) {
            views.push(view);
            continue;
        }

        if (JSON.stringify(after) === JSON.stringify(was)) {
            continue;
        }

        views.push({ ...view, change: { ...(was === undefined ? {} : { from: was }), ...(after === undefined ? {} : { to: after }) } });
        before.set(layer.build, after);
    }

    return views;
}

function withSource(source: string | undefined): { source?: string } {
    return source === undefined ? {} : { source };
}

/** A change that touches a path, with the index it used spelled out and the path as it stood then. */
interface TouchingLayer {
    readonly layer: ConfigLayer;
    /** The change, with an `insertAt` at `"end"` given the index it landed at. */
    readonly patch: Patch;
    /** The path, with each index where the item stood right after this change. */
    readonly target: readonly PathSegment[];
}

/**
 * The changes to the item a path with an index names: `compilation.targets[0]` is the item that
 * ends up first. Items move as others are added or removed before them, so the changes are
 * replayed to learn where each `"end"` landed, then followed back from the last one, moving the
 * index past each insert and removal before the item. A change to another item of the array is
 * left out, and so is everything before the change that added the item.
 *
 * demo.list: [1, 2] set, 3 appended, 0 prepended -> [0, 1, 2, 3]
 * demo.list[0] -> the prepend only
 */
function itemLayers(built: BuiltConfig, target: readonly PathSegment[]): TouchingLayer[] {
    const steps: { layer: ConfigLayer; patch: Patch }[] = [];
    let config: JsonValue | undefined = {};

    for (const contribution of built.contributions()) {
        const record = (patch: Patch, helpers: readonly string[]): void => {
            let applied = patch;

            if (patch.op === "insertAt" && patch.index === "end") {
                const array = getAtPath(config, parsePath(patch.path));
                applied = { ...patch, index: Array.isArray(array) ? array.length : 0 };
            }

            let failed = false;
            config = applyPatch(config, applied, { onProblem: () => void (failed = true) });

            if (!failed) {
                const { contributor, plugin, applyOrder, actualApplyOrder, build } = contribution;
                steps.push({ layer: { contributor, plugin, patch, helpers, applyOrder, actualApplyOrder, build }, patch: applied });
            }
        };
        const walkSet = (set: PatchSet, helpers: readonly string[]): void => {
            for (const item of set.patches) {
                if (isPatch(item)) {
                    record(item, helpers);
                } else {
                    walkSet(item, [...helpers, item.name]);
                }
            }
        };

        walkSet(contribution.patches, []);
    }

    const found: TouchingLayer[] = [];
    let at: PathSegment[] = [...target];

    for (let index = steps.length - 1; index >= 0; index--) {
        const { layer, patch } = steps[index]!;

        if (patch.op === "insertAt" || patch.op === "removeIndex") {
            const container = parsePath(patch.path);
            const position = at[container.length];

            if (container.length < at.length && isPathPrefix(container, at) && typeof position === "number") {
                const changed = patch.index as number;

                if (patch.op === "insertAt" && changed === position) {
                    found.push({ layer, patch, target: at });
                    break;
                }

                const moved = [...at];
                moved[container.length] = patch.op === "insertAt" ? (changed < position ? position - 1 : position) : changed <= position ? position + 1 : position;
                at = moved;
                continue;
            }

            if (isPathPrefix(at, container)) {
                found.push({ layer, patch, target: at });
            }

            continue;
        }

        if (pathsOverlap(primitiveTargetOf(patch), at)) {
            found.push({ layer, patch, target: at });
        }
    }

    return found.reverse();
}

/** The path a primitive change writes: the key or index it sets, or the array it changes. */
function primitiveTargetOf(patch: Patch): PathSegment[] {
    const container = parsePath(patch.path);

    switch (patch.op) {
        case "setKey":
        case "deleteKey":
        case "renameKey":
            return [...container, patch.key];
        case "insertAt":
            return container;
        default:
            return [...container, patch.index];
    }
}

/** Says a change's effect on a value cannot be read from the change alone. */
const UNKNOWN = Symbol("unknown");

/**
 * The value at `target` right after a change, read from the change alone: a change that sets the
 * value, or an object around it, tells it; one inside the value, or a rename, does not.
 */
function valueAfter(patch: Patch, target: readonly PathSegment[]): JsonValue | undefined | typeof UNKNOWN {
    if (patch.op === "renameKey") {
        return UNKNOWN;
    }

    const at = [...parsePath(patch.path), patch.op === "setKey" || patch.op === "deleteKey" ? patch.key : patch.index];

    if (!isPathPrefix(at, target)) {
        return UNKNOWN;
    }

    const rest = target.slice(at.length);

    switch (patch.op) {
        case "setKey":
        case "setIndex":
            return getAtPath(patch.value, rest);
        case "deleteKey":
            return undefined;
        case "insertAt":
        case "removeIndex":
            // Either shifts the items after it, so only a change at the index itself is known.
            return rest.length > 0 ? UNKNOWN : patch.op === "insertAt" ? patch.value : UNKNOWN;
    }
}

/**
 * The config file behind each file contributor: from the `.sous` directory (`conf.d/610-mac.jsonc`),
 * or the absolute path of an override file, which lies outside the project.
 */
function sourcesOf(ctx: Context, config: BuiltConfig): Map<string, string> {
    const sources = new Map<string, string>();
    const project = ctx.project;

    if (project === undefined) {
        return sources;
    }

    const fromSousDir = (file: string): string => {
        const relative = nodePath.relative(project.sousDir, file);

        return relative !== "" && !relative.startsWith("..") ? relative : file;
    };

    if (project.configPath !== undefined) {
        sources.set(MAIN_CONTRIBUTOR, fromSousDir(project.configPath));
    }

    for (const contribution of config.contributions()) {
        const override = overrideFileOf(contribution.contributor);

        if (override !== undefined) {
            sources.set(contribution.contributor, override);
        }

        if (contribution.contributor.startsWith(MAIN_PATCH_PREFIX)) {
            sources.set(contribution.contributor, fromSousDir(nodePath.join(project.sousDir, contribution.contributor.slice(MAIN_PATCH_PREFIX.length))));
        }
    }

    for (const file of ctx.services.has("confd.files") ? ctx.services.get("confd.files").list() : []) {
        sources.set(file.contributor, fromSousDir(file.path));
    }

    return sources;
}

/** `config.show`: the evaluated config, and with `layers` or `raw`, where it came from. */
export async function configShow(input: ConfigShowInput, ctx: Context): Promise<IntentOutputs<ConfigShowResult>> {
    const policy = policyOf(ctx);
    const config = configFor(ctx, input.harness);
    const result: ConfigShowResult = {
        config: redactValue(config.value() as JsonObject, policy),
        ...(input.harness === undefined ? {} : { harness: input.harness }),
        passes: config.passes,
        ...(input.layers === true ? { layers: layersOf(ctx, config, "", policy) } : {}),
        ...(input.raw === true ? { raw: await readRawConfigFiles(ctx.project, ctx.services, policy) } : {}),
    };

    return new IntentOutputs(configShowOutputs(result)).withData(result);
}

/** `config.get`: one value by path. A path with nothing at it gives `exists: false`. */
export async function configGet(input: ConfigGetInput, ctx: Context): Promise<IntentOutputs<ConfigGetResult>> {
    const config = configFor(ctx, input.harness);
    const exists = config.has(input.path);
    const value = exists ? config.get<JsonValue>(input.path) : undefined;
    const lastKey = input.path.split(/[.[\]"]+/).filter((part) => part !== "").pop() ?? "";
    const policy = policyOf(ctx);
    const shown = value === undefined ? undefined : redactUnder(lastKey, value, policy);

    const result: ConfigGetResult = {
        path: input.path,
        ...(input.harness === undefined ? {} : { harness: input.harness }),
        exists,
        value: shown,
        passes: config.passes,
        ...(input.layers === true ? { layers: layersOf(ctx, config, input.path, policy) } : {}),
        ...(input.raw === true ? { raw: await readRawConfigFiles(ctx.project, ctx.services, policy) } : {}),
    };

    return new IntentOutputs(configGetOutputs(result)).withData(result);
}

/**
 * `config.validate`: lists each top-level key the build ignored because no plugin defines it (the
 * build only warns about those, so this is the strict check for typos), checks each config key's
 * value against its schema, naming who set it, then resolves every `${var}` the way a build does,
 * so a cycle or a name defined nowhere shows here instead of in the middle of a build. A key the
 * config does not hold is not checked: the build already filled in every default it has.
 */
export async function configValidate(_input: unknown, ctx: Context): Promise<IntentOutputs<ConfigValidateResult>> {
    const issues: string[] = ctx.config.ignoredKeys.map(
        ({ key, setBy }) => `${key}: Not a known config key; likely a typo, or a key for a plugin that is not loaded or for a newer Sous.${setBy === undefined ? "" : ` (set by ${setBy})`}`,
    );

    for (const key of ctx.entities.list("config-key") as ConfigKeyEntity[]) {
        if (!ctx.config.has(key.id)) {
            continue;
        }

        const value = ctx.config.get(key.id);
        const result = await key.schema["~standard"].validate(value);

        if (result.issues === undefined) {
            continue;
        }

        const setBy = [...new Set(ctx.config.layers(key.id).map((layer) => layer.contributor))];
        const who = setBy.length > 0 ? ` (set by ${setBy.join(", ")})` : "";

        for (const issue of result.issues) {
            const inner = (issue.path ?? []).map((segment) => String(typeof segment === "object" ? segment.key : segment));
            const at = [key.id, ...inner].join(".");

            issues.push(`${at}: ${issue.message}${who}`);
        }
    }

    issues.push(...variableIssues(ctx));

    const result: ConfigValidateResult = { ok: issues.length === 0, issues, summary: summaryOf(ctx) };

    // A config with problems ends the command with exit code 1.
    return new IntentOutputs(configValidateOutputs(result), result.ok ? {} : { exitCode: 1 }).withData(result);
}

/** Resolves the root scope, then each target's and output's scope and values, as a build would. */
function variableIssues(ctx: Context): string[] {
    if (!ctx.services.has("variables.resolver")) {
        return [];
    }

    const resolver = ctx.services.get("variables.resolver");
    const targets = ctx.config.get<JsonValue[]>("compilation.targets") ?? [];
    const issues: string[] = [];
    const attempt = (work: () => void): boolean => {
        try {
            work();

            return true;
        } catch (error) {
            if (!(error instanceof SousError)) {
                throw error;
            }

            issues.push([error.message, ...error.details].join("\n"));

            return false;
        }
    };

    if (!attempt(() => resolver.scope({ level: "root" }))) {
        return issues;
    }

    for (const [target, value] of targets.entries()) {
        const { outputs, ...own } = (value ?? {}) as JsonObject;

        attempt(() => resolver.substituteValue(withoutVars(own), resolver.scope({ level: "target", target }), `compilation.targets[${target}]`));

        for (const [output, outputValue] of (Array.isArray(outputs) ? outputs : []).entries()) {
            attempt(() =>
                resolver.substituteValue(
                    withoutVars((outputValue ?? {}) as JsonObject),
                    resolver.scope({ level: "output", target, output }),
                    `compilation.targets[${target}].outputs[${output}]`,
                ),
            );
        }
    }

    return issues;
}

/** A value without its `_vars` block, which the scope already resolved. */
function withoutVars(value: JsonObject): JsonObject {
    const { _vars: _ignored, ...rest } = value;

    return rest;
}

/** The facts `config validate` prints under "Config is valid". */
function summaryOf(ctx: Context): ConfigValidateSummary {
    const confd = ctx.services.has("confd.files") ? ctx.services.get("confd.files").list().length : 0;
    const main = ctx.project?.configPath === undefined ? 0 : 1;
    const tools = ctx.config.get<JsonObject>("tools") ?? {};

    return {
        configFile: ctx.project?.configPath,
        layers: main + confd,
        targets: (ctx.config.get<JsonValue[]>("compilation.targets") ?? []).length,
        tools: Object.keys(tools),
    };
}

/** `plugins.show`: every loaded plugin, or the one named, with secrets in its options hidden. */
export function pluginsShow(input: PluginsShowInput, ctx: Context): IntentOutputs<PluginsShowResult> {
    const policy = policyOf(ctx);
    const plugins = ctx.engine.plugins().map((plugin) => (plugin.options === undefined ? plugin : { ...plugin, options: redactValue(plugin.options, policy) }));

    const done = (shown: PluginInfo[]): IntentOutputs<PluginsShowResult> => new IntentOutputs(pluginsShowOutputs(shown)).withData({ plugins: shown });

    if (input.name === undefined) {
        return done(plugins);
    }

    const found = plugins.filter((plugin) => plugin.name === input.name);

    if (found.length === 0) {
        throw new NotFoundError("plugin", input.name, `No plugin named "${input.name}" is loaded.`, {
            details: ["Run 'sous plugin show' to see every loaded plugin."],
        });
    }

    return done(found);
}

/** `timings.show`: every timing so far, slowest total first. */
export function timingsShow(input: TimingsShowInput, ctx: Context): IntentOutputs<TimingsShowResult> {
    const timings: TimingEntry[] = ctx.engine.timings
        .entries()
        .filter((entry) => (input.overBudget !== true || entry.overBudget > 0) && (input.category === undefined || entry.category === input.category))
        .sort((a, b) => b.totalMs - a.totalMs);

    return new IntentOutputs([timingsShowOutput(timings)]).withData({ timings });
}
