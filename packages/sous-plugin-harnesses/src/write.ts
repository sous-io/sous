/**
 * Where the `tool`, `plugin` and `launch-config` commands write: one function every one of their
 * config writes goes through, so a later choice of where to write (the project's committed
 * config, or a file outside it) is added in one place.
 */

import type { Context, DocumentNode } from "@sous-io/sous-plugin-api";
import type {} from "@sous-io/sous-plugin-confd/types";

/** The managed `conf.d` file these commands write in the project. */
export const TOOLS_LAYER = "540-tools.jsonc";

/**
 * Where a setting is written. Today the only place is `"project"`: the project's committed config,
 * in `.sous/conf.d/540-tools.jsonc`. A new place is a new member here, handled in
 * {@link writeToolSetting}.
 */
export type SettingTarget = "project";

/** One change: the config path it makes and what it does at the node there. */
export interface SettingEdit {
    /** The path, as segments, so a plugin name with `/` or `.` in it stays one key. */
    readonly path: readonly string[];
    /** Changes the node at the path (sets it, deletes it, edits an array). */
    readonly apply: (node: DocumentNode) => void;
}

/** What one write did. */
export interface SettingWrite {
    /** The file written, or that would be. */
    readonly file: string;
    /** Whether its text changed. */
    readonly changed: boolean;
}

/**
 * Writes one setting for the `tool`, `plugin` and `launch-config` commands. Every config write of
 * those commands goes through here; `target` says where, and today it is always `"project"`
 * (the managed file `.sous/conf.d/540-tools.jsonc`, edited key by key so comments and formatting
 * survive). Writes nothing on a dry run, and still says what would change.
 *
 * ```ts
 * await writeToolSetting(ctx, "project", { path: ["tools", "codex", "enabled"], apply: (node) => node.set(true) });
 * // -> { file: "/work/app/.sous/conf.d/540-tools.jsonc", changed: true }
 * ```
 */
export async function writeToolSetting(
    ctx: Pick<Context, "services">,
    target: SettingTarget,
    edit: SettingEdit,
    options: { dryRun?: boolean } = {},
): Promise<SettingWrite> {
    switch (target) {
        case "project": {
            const result = await ctx.services.get("confd.managed").edit(TOOLS_LAYER, (root) => edit.apply(root.atPath([...edit.path])), {
                ...(options.dryRun === true ? { dryRun: true } : {}),
            });

            return { file: result.file, changed: result.changed };
        }
    }
}
