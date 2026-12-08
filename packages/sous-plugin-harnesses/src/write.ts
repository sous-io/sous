/**
 * Where the `tool`, `plugin` and `launch-config` commands write: one function every one of their
 * config writes goes through, choosing between the project's committed config and an override
 * folder.
 */

import type { Context, DocumentNode } from "@sous-io/sous-plugin-api";
import type {} from "@sous-io/sous-plugin-confd/types";
import { type OverrideScope, writeTargetFor } from "@sous-io/sous-plugin-overrides/types";

/** The managed `conf.d` file these commands write, in the project or in an override folder. */
export const TOOLS_LAYER = "540-tools.jsonc";

/**
 * Where a setting is written: `everyone` is the project's committed config
 * (`.sous/conf.d/540-tools.jsonc`); the other scopes write the same file name in an override
 * folder under `$SOUS_HOME/overrides` (see sous-plugin-overrides).
 */
export type SettingTarget = OverrideScope;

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
 * those commands goes through here; `target` says where: the managed file `540-tools.jsonc` in the
 * project's `.sous/conf.d` (`everyone`) or in the scope's override folder, edited key by key so
 * comments and formatting survive. Writes nothing on a dry run, and still says what would change.
 *
 * ```ts
 * await writeToolSetting(ctx, "everyone", { path: ["tools", "codex", "enabled"], apply: (node) => node.set(true) });
 * // -> { file: "/work/app/.sous/conf.d/540-tools.jsonc", changed: true }
 * await writeToolSetting(ctx, "me", { path: ["tools", "codex", "enabled"], apply: (node) => node.set(true) });
 * // -> { file: "/home/ada/.sous/overrides/projects/App/conf.d/540-tools.jsonc", changed: true }
 * ```
 */
export async function writeToolSetting(
    ctx: Pick<Context, "services"> & Partial<Pick<Context, "reporter">>,
    target: SettingTarget,
    edit: SettingEdit,
    options: { dryRun?: boolean } = {},
): Promise<SettingWrite> {
    const { managed } = writeTargetFor(ctx, target);
    const result = await managed.edit(TOOLS_LAYER, (root) => edit.apply(root.atPath([...edit.path])), {
        ...(options.dryRun === true ? { dryRun: true } : {}),
    });

    return { file: result.file, changed: result.changed };
}
