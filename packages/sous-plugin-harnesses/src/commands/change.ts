/**
 * What the `tool`, `plugin` and `launch-config` commands share: writing one setting through
 * {@link writeToolSetting}, rebuilding the config, building when asked, and saying what happened.
 */

import path from "node:path";
import { IntentOutputs, type Context, type PathInput } from "@sous-io/sous-plugin-api";
import type {} from "@sous-io/sous-plugin-build/types";
import type {} from "@sous-io/sous-plugin-confd/types";
import { overrideFileOf } from "@sous-io/sous-plugin-overrides/types";
import type { SettingChangeResult } from "../types.js";
import { writeToolSetting, type SettingEdit, type SettingTarget } from "../write.js";

/** The contributor that applies the project's main config file. */
const MAIN_CONTRIBUTOR = "config-files.main";

/** One change a command makes, and how to say it. */
export interface ChangeRequest extends SettingEdit {
    /** Where it is written. */
    readonly target: SettingTarget;
    /** What changes, as the end of a sentence: `tools.codex.enabled set to true`. */
    readonly description: string;
    readonly dryRun?: boolean;
    /** Builds the project afterwards, unless `noBuild`. */
    readonly build?: boolean;
    readonly noBuild?: boolean;
    /** Runs once the config is rebuilt with the change, before any build: to warn when it did not take. */
    readonly afterRefresh?: (ctx: Context, file: string) => void;
}

/**
 * A file as messages name it: from the project root when it is inside it, else in full.
 *
 * ```ts
 * shownPath(ctx, "/work/app/.sous/conf.d/540-tools.jsonc");   // -> ".sous/conf.d/540-tools.jsonc"
 * ```
 */
export function shownPath(ctx: Pick<Context, "project">, file: string): string {
    const root = ctx.project?.root;
    const relative = root === undefined ? file : path.relative(root, file);

    return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative) ? relative : file;
}

/**
 * Who set a config value last: the config file that set it (from the project root), or the plugin
 * whose contributor did; `undefined` when nothing set it.
 *
 * ```ts
 * setterOf(ctx, ["tools", "codex", "enabled"]);   // -> ".sous/conf.d/540-tools.jsonc"
 * setterOf(ctx, ["launch", "claude-code"]);       // -> "@sous-io/sous-plugin-claude-code"
 * ```
 */
export function setterOf(ctx: Pick<Context, "config" | "services" | "project">, at: PathInput): string | undefined {
    const layer = ctx.config.layers(at).at(-1);

    if (layer === undefined) {
        return undefined;
    }

    const override = overrideFileOf(layer.contributor);

    if (override !== undefined) {
        return override;
    }

    const confd = ctx.services.has("confd.files") ? ctx.services.get("confd.files").list().find((file) => file.contributor === layer.contributor) : undefined;

    if (confd !== undefined) {
        return shownPath(ctx, confd.path);
    }

    if (layer.contributor === MAIN_CONTRIBUTOR && ctx.project?.configPath !== undefined) {
        return shownPath(ctx, ctx.project.configPath);
    }

    return layer.plugin;
}

/**
 * Writes the change, then rebuilds the config so the rest of the run sees it, and builds the
 * project when the change asks for it. A dry run writes nothing and says what would change.
 */
export async function applyChange(ctx: Context, change: ChangeRequest): Promise<IntentOutputs<SettingChangeResult>> {
    const dryRun = change.dryRun === true;
    const written = await writeToolSetting(ctx, change.target, change, { dryRun });
    const file = shownPath(ctx, written.file);
    const base = { file: written.file, path: change.path.join("."), changed: written.changed, dryRun };

    if (!written.changed) {
        return IntentOutputs.of<SettingChangeResult>(base, { summary: `${file} already has that setting, so nothing changed.` });
    }

    if (dryRun) {
        return IntentOutputs.of<SettingChangeResult>(base, { summary: `Would change ${file}: ${change.description}.` });
    }

    ctx.configChanged();

    if (ctx.chain !== undefined && !ctx.chain.parallel) {
        await ctx.refreshConfig();
    }

    change.afterRefresh?.(ctx, written.file);

    const build = change.build === true && change.noBuild !== true;

    if (build) {
        await ctx.run("build", {});
    }

    return IntentOutputs.of<SettingChangeResult>({ ...base, built: build }, { summary: `Changed ${file}: ${change.description}.` });
}

/**
 * Warns when a file applied after the managed file still decides a value, so the change written
 * does not take effect.
 *
 * ```text
 * Warning: .sous/sous.config.jsonc also sets tools.codex.enabled and is applied after .sous/conf.d/540-tools.jsonc, so its value still wins.
 * ```
 */
export function warnIfOverruled(ctx: Context, at: readonly string[], wanted: unknown, actual: unknown, written: string): void {
    if (actual === wanted) {
        return;
    }

    const setter = setterOf(ctx, [...at]);

    if (setter !== undefined && setter !== shownPath(ctx, written)) {
        ctx.reporter.warning(`${setter} also sets ${at.join(".")} and is applied after ${shownPath(ctx, written)}, so its value still wins.`);
    }
}
