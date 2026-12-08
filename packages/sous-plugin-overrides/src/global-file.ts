/**
 * `$SOUS_HOME/global.config.jsonc`: where it is, and the override entries it lists, read and
 * checked. Pure functions: the bin reads the env overrides before any plugin is loaded.
 */

import fs from "node:fs";
import path from "node:path";
import { parseDocument } from "@sous-io/sous-lib-documents";
import { ConfigError, type Environment } from "@sous-io/sous-plugin-api";
import { resolveSousHomePaths } from "@sous-io/sous-plugin-host";
import { GLOBAL_CONFIG_FILE_NAME, OVERRIDES_DIR_NAME } from "./names.js";
import type { ListedOverride, OverrideKind, OverrideTarget } from "./types.js";

/** The `type` values `applyTo` accepts, in the order error messages list them. */
export const TARGET_TYPES = ["path", "name"] as const;

/** The list each kind of entry is written under. */
export const LIST_KEYS: Readonly<Record<OverrideKind, string>> = { config: "configOverrides", env: "envOverrides" };

/** `$SOUS_HOME/global.config.jsonc` for an environment. */
export function globalConfigPath(env: Environment): string {
    return path.join(resolveSousHomePaths(env).root, GLOBAL_CONFIG_FILE_NAME);
}

/** `$SOUS_HOME/overrides` for an environment. */
export function overridesRoot(env: Environment): string {
    return path.join(resolveSousHomePaths(env).root, OVERRIDES_DIR_NAME);
}

/** The entries of `global.config.jsonc`, by kind. Both lists are empty when the file does not exist. */
export interface GlobalOverrides {
    readonly file: string;
    readonly exists: boolean;
    readonly config: readonly ListedOverride[];
    readonly env: readonly ListedOverride[];
}

/**
 * Reads and checks the override entries of a `global.config.jsonc`. A missing file has none; a
 * file that cannot be parsed, or an entry that is not well formed, is a `ConfigError` naming the
 * file and the entry. Keys other than the two lists are machine-wide settings, left alone here.
 *
 * ```ts
 * readGlobalOverrides("/home/ada/.sous/global.config.jsonc").config[0];
 * // { kind: "config", index: 0, load: "~/.sous/overrides/everywhere/conf.d/*", applyTo: [{ type: "path", target: "**" }] }
 * ```
 */
export function readGlobalOverrides(file: string): GlobalOverrides {
    let text: string;

    try {
        text = fs.readFileSync(file, "utf8");
    } catch {
        return { file, exists: false, config: [], env: [] };
    }

    let data: unknown;

    try {
        data = parseDocument(text, "jsonc").value() ?? {};
    } catch (error) {
        throw new ConfigError(`Sous could not read ${file}: ${error instanceof Error ? error.message : String(error)}`);
    }

    if (!isObject(data)) {
        throw new ConfigError(`The file ${file} must hold an object at its top level.`);
    }

    return { file, exists: true, config: readList(data, "config", file), env: readList(data, "env", file) };
}

function readList(data: Record<string, unknown>, kind: OverrideKind, file: string): ListedOverride[] {
    const key = LIST_KEYS[kind];
    const list = data[key];

    if (list === undefined || list === null) {
        return [];
    }

    if (!Array.isArray(list)) {
        throw new ConfigError(`In ${file}, ${key} must be a list of entries.`);
    }

    return list.map((entry, index) => readEntry(entry, kind, index, `${key}[${index}]`, file));
}

function readEntry(entry: unknown, kind: OverrideKind, index: number, where: string, file: string): ListedOverride {
    if (!isObject(entry)) {
        throw new ConfigError(`In ${file}, ${where} must be an object with "load" and "applyTo".`);
    }

    if (typeof entry.load !== "string" || entry.load.trim() === "") {
        throw new ConfigError(`In ${file}, ${where}.load must name a file, a folder or a glob.`);
    }

    if (entry.managedBy !== undefined && typeof entry.managedBy !== "string") {
        throw new ConfigError(`In ${file}, ${where}.managedBy must be text.`);
    }

    const rawTargets = Array.isArray(entry.applyTo) ? entry.applyTo : [entry.applyTo];

    if (entry.applyTo === undefined || rawTargets.length === 0) {
        throw new ConfigError(`In ${file}, ${where}.applyTo must be one target or a list of them, such as { "type": "path", "target": "**" }.`);
    }

    const applyTo = rawTargets.map((target, at) => readTarget(target, Array.isArray(entry.applyTo) ? `${where}.applyTo[${at}]` : `${where}.applyTo`, file));

    return { kind, index, load: entry.load, applyTo, ...(typeof entry.managedBy === "string" ? { managedBy: entry.managedBy } : {}) };
}

function readTarget(target: unknown, where: string, file: string): OverrideTarget {
    if (!isObject(target)) {
        throw new ConfigError(`In ${file}, ${where} must be an object with "type" and "target".`);
    }

    if (!(TARGET_TYPES as readonly unknown[]).includes(target.type)) {
        throw new ConfigError(`In ${file}, ${where}.type is ${JSON.stringify(target.type)}, which sous does not know. The types are ${TARGET_TYPES.map((type) => `"${type}"`).join(" and ")}.`);
    }

    if (typeof target.target !== "string" || target.target.trim() === "") {
        throw new ConfigError(`In ${file}, ${where}.target must be a glob, such as "**" or "~/work/**".`);
    }

    if (target.type === "name") {
        return { type: "name", target: target.target };
    }

    if (target.includeWorktrees !== undefined && typeof target.includeWorktrees !== "boolean") {
        throw new ConfigError(`In ${file}, ${where}.includeWorktrees must be true or false.`);
    }

    return { type: "path", target: target.target, ...(typeof target.includeWorktrees === "boolean" ? { includeWorktrees: target.includeWorktrees } : {}) };
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
