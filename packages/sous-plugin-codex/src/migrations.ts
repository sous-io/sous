/**
 * The migration for the version that made Codex on only when `tools.codex.enabled` is true. Before
 * it, Codex was on when the project wrote this plugin's options (even `{}`) or `tools.codex`; a
 * project like that gets `tools.codex.enabled: true`, so Codex stays on.
 */

import path from "node:path";
import type { Context } from "@sous-io/sous-plugin-api";
import { writeToolSetting } from "@sous-io/sous-plugin-harnesses";
import type { MigrationDefinition, MigrationOutcome } from "@sous-io/sous-plugin-migrations/types";
import { HARNESS_ID } from "./harness.js";

/** The version of sous this migration belongs to. */
export const MIGRATIONS_VERSION = "1.7.0";

/** This plugin's name, and its name before sous 1.1.0, as `plugins.options` may key its options. */
const PLUGIN_NAMES = ["@sous-io/sous-plugin-codex", "@sous-io/plugin-codex"];

function isObject(value: unknown): boolean {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Whether Codex was on under the old rule, and the project has not set `tools.codex.enabled`
 * itself.
 *
 * ```jsonc
 * { "plugins": { "options": { "@sous-io/sous-plugin-codex": {} } } }   // true
 * { "tools": { "codex": { "args": ["--full-auto"] } } }                // true
 * { "tools": { "codex": { "enabled": false } } }                       // false
 * {}                                                                   // false
 * ```
 */
export function hadCodexOn(ctx: Pick<Context, "config">): boolean {
    const options = PLUGIN_NAMES.some((name) => isObject(ctx.config.get(["plugins", "options", name])));
    const tool = ctx.config.get<Record<string, unknown>>(["tools", HARNESS_ID]);

    return (options || isObject(tool)) && tool?.enabled === undefined;
}

/** Writes `tools.codex.enabled: true` when Codex was on, through the same writer as `sous tool enable`. */
export async function migrateCodexOn(ctx: Pick<Context, "config" | "services" | "project">): Promise<MigrationOutcome> {
    if (!hadCodexOn(ctx)) {
        return { summary: "Codex was not on in this project, so nothing changed." };
    }

    const written = await writeToolSetting(ctx, "everyone", { path: ["tools", HARNESS_ID, "enabled"], apply: (node) => node.set(true) });
    const file = ctx.project === undefined ? written.file : path.relative(ctx.project.root, written.file);

    return {
        summary: "Codex stays on: it is now on only when tools.codex.enabled is true, so that is set.",
        details: [`${file}: tools.codex.enabled set to true.`],
    };
}

/** The migration. */
export function codexEnabledMigration(version: string = MIGRATIONS_VERSION): MigrationDefinition {
    return {
        version,
        id: "codex/enabled",
        description: "Keep Codex on where it was on, by setting tools.codex.enabled to true.",
        up: (ctx) => migrateCodexOn(ctx),
    };
}
