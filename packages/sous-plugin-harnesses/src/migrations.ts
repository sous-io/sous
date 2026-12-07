/**
 * The migration for the version that made plugins switch on and off by `enabled`:
 * `plugins.disabled: ["x"]` becomes `plugins.x.enabled: false`, in the file that held it. (Each
 * tool's plugin migrates its own on rule; Codex's is in sous-plugin-codex.)
 *
 * Files sous can edit (JSON, JSONC and YAML) are edited key by key, so comments and formatting
 * stay; a file that is code or a patch file is named, with what to change by hand.
 *
 * ```jsonc
 * // before                                     // after
 * "plugins": { "disabled": ["sous-plugin-x"] }    "plugins": { "sous-plugin-x": { "enabled": false } }
 * ```
 */

import fs from "node:fs";
import path from "node:path";
import { parseDocument } from "@sous-io/sous-lib-documents";
import type { Context, PluginInfo } from "@sous-io/sous-plugin-api";
import type { MigrationDefinition, MigrationOutcome } from "@sous-io/sous-plugin-migrations/types";
import { pluginNamed } from "./commands/plugin-commands.js";
import { editableConfigFormat, projectConfigFiles } from "./config-files.js";

/** The version of sous this migration belongs to: the release that replaced `plugins.disabled`. */
export const MIGRATIONS_VERSION = "1.6.6";

/** What the `plugins.disabled` migration did in one file. */
export interface DisabledFileResult {
    readonly file: string;
    /** `moved`: done, with the plugin names; `report`: a file sous cannot edit that seems to set the key. */
    readonly result: "moved" | "report";
    readonly plugins?: readonly string[];
}

/**
 * Moves `plugins.disabled` in one file to `plugins.<name>.enabled: false`, or says why it did not.
 * A plugin's former name (`@sous-io/plugin-codex`) becomes its current one when that plugin is
 * loaded. Returns `undefined` when the file does not set the key.
 *
 * ```ts
 * moveDisabledInFile(".sous/sous.config.jsonc", plugins);
 * // -> { file: ".sous/sous.config.jsonc", result: "moved", plugins: ["sous-plugin-x"] }
 * ```
 */
export function moveDisabledInFile(file: string, plugins: readonly Pick<PluginInfo, "name">[], options: { dryRun?: boolean } = {}): DisabledFileResult | undefined {
    let text: string;

    try {
        text = fs.readFileSync(file, "utf8");
    } catch {
        return undefined;
    }

    const format = editableConfigFormat(file);

    if (format === undefined) {
        return /disabled["']?\s*:|plugins[./]disabled/.test(text) ? { file, result: "report" } : undefined;
    }

    const document = parseDocument(text, format);
    const disabled = document.atPath(["plugins", "disabled"]);

    if (!disabled.exists()) {
        return undefined;
    }

    const value = disabled.get();
    const written = Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
    const names = [...new Set(written.map((name) => pluginNamed(name, plugins).name))];

    disabled.delete();

    for (const name of names) {
        const enabled = document.atPath(["plugins", name, "enabled"]);

        if (!enabled.exists()) {
            enabled.set(false);
        }
    }

    if (options.dryRun !== true) {
        fs.writeFileSync(file, document.toString());
    }

    return { file, result: "moved", plugins: names };
}

/** Runs the `plugins.disabled` migration over every project config file. */
export function migrateDisabledPlugins(ctx: Pick<Context, "project" | "services" | "engine">): MigrationOutcome {
    const plugins = ctx.engine.plugins();
    const results = projectConfigFiles(ctx)
        .map((file) => moveDisabledInFile(file, plugins))
        .filter((result): result is DisabledFileResult => result !== undefined);

    if (results.length === 0) {
        return { summary: "No config file sets plugins.disabled, so nothing changed." };
    }

    const label = (file: string) => (ctx.project === undefined ? file : path.relative(ctx.project.root, file));
    const details = results.map((entry) =>
        entry.result === "moved"
            ? `${label(entry.file)}: plugins.disabled became plugins.<name>.enabled: false for ${entry.plugins!.join(", ") || "no plugin (the list was empty)"}.`
            : `${label(entry.file)}: sous cannot edit this file, and it seems to set plugins.disabled. Write plugins."<name>".enabled: false for each plugin in it by hand, then remove it.`,
    );
    const moved = results.every((entry) => entry.result === "moved");

    return {
        summary: moved
            ? "The plugins this project turned off are now turned off with plugins.<name>.enabled: false."
            : "Some config files still set plugins.disabled and must be changed by hand: a plugin is now turned off with plugins.<name>.enabled: false.",
        details,
    };
}

/** The migration. */
export function pluginsEnabledMigration(version: string = MIGRATIONS_VERSION): MigrationDefinition {
    return {
        version,
        order: 300,
        id: "harnesses/plugins-enabled",
        description: "Turn the plugins listed under plugins.disabled off with plugins.<name>.enabled: false instead.",
        up: (ctx) => migrateDisabledPlugins(ctx),
    };
}
