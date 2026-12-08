/**
 * Keys an override file cannot set. Each plugin that owns such a key adds an
 * `override-reserved-key` entity; sous ignores the value and warns.
 */

import path from "node:path";
import type { Environment, JsonObject } from "@sous-io/sous-plugin-api";
import { CONFIG_FILES_RESERVED_OVERRIDE_KEYS } from "@sous-io/sous-plugin-config-files";
import { HOST_RESERVED_OVERRIDE_KEYS, homeDirectory } from "@sous-io/sous-plugin-host";
import type { ReservedOverrideKeyEntity } from "./types.js";

/** The plugin's own name, which an override cannot turn off. */
export const PLUGIN_NAME = "@sous-io/sous-plugin-overrides";

/** The keys this plugin reserves itself: turning itself off from an override, and the entries it adds. */
export const OWN_RESERVED_KEYS: readonly ReservedOverrideKeyEntity[] = [
    {
        id: "config:plugins.overrides.enabled",
        kind: "config",
        key: ["plugins", PLUGIN_NAME, "enabled"],
        reason: "the overrides plugin applies the override files, so an override that turns it off would undo itself",
    },
    {
        id: "config:overrides",
        kind: "config",
        key: ["overrides"],
        reason: "it holds the overrides listed in global.config.jsonc, which decide which override files apply",
    },
];

/**
 * The keys the plugins below this one own and an override cannot set, which each of them exports.
 * This plugin adds them as entities, since those plugins load without it; the bin hands them to
 * the env override loader, which runs before any plugin is loaded.
 */
export const BUILT_IN_RESERVED_KEYS: readonly ReservedOverrideKeyEntity[] = [...HOST_RESERVED_OVERRIDE_KEYS, ...CONFIG_FILES_RESERVED_OVERRIDE_KEYS];

/**
 * The warning for one reserved key an override file set.
 *
 * ```ts
 * reservedWarning("/home/ada/.sous/overrides/everywhere/.env", "SOUS_HOME", "SOUS_HOME decides where the overrides are listed", { HOME: "/home/ada" }, "line");
 * // "The override file ~/.sous/overrides/everywhere/.env sets SOUS_HOME, which an override cannot set, because SOUS_HOME decides where the overrides are listed. The line was ignored."
 * ```
 */
export function reservedWarning(file: string, key: string, reason: string, env: Environment, ignored: "line" | "value"): string {
    return `The override file ${shownPath(file, env)} sets ${key}, which an override cannot set, because ${reason}. The ${ignored} was ignored.`;
}

/** A path with the home directory written as `~`. */
export function shownPath(file: string, env: Environment): string {
    const home = homeDirectory(env);
    const relative = path.relative(home, file);

    return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative) ? `~/${relative.split(path.sep).join("/")}` : file;
}

/** A config path as one dotted name, for messages: `plugins.@sous-io/sous-plugin-overrides.enabled`. */
export function keyName(key: string | readonly string[]): string {
    return typeof key === "string" ? key : key.join(".");
}

/**
 * Removes the reserved config paths from a data file's values, returning the paths it held. The
 * data is not changed; a copy without them is returned.
 *
 * ```ts
 * withoutReserved({ name: "x", a: 1 }, [["name"]]);   // { data: { a: 1 }, removed: [["name"]] }
 * ```
 */
export function withoutReserved(data: JsonObject, paths: readonly (readonly string[])[]): { data: JsonObject; removed: (readonly string[])[] } {
    let copy: JsonObject = data;
    const removed: (readonly string[])[] = [];

    for (const at of paths) {
        if (at.length === 0 || !holds(copy, at)) {
            continue;
        }

        copy = structuredClone(copy);
        removeAt(copy, at);
        removed.push(at);
    }

    return { data: copy, removed };
}

function holds(data: unknown, at: readonly string[]): boolean {
    let current: unknown = data;

    for (const key of at) {
        if (typeof current !== "object" || current === null || Array.isArray(current) || !(key in current)) {
            return false;
        }

        current = (current as Record<string, unknown>)[key];
    }

    return true;
}

function removeAt(data: JsonObject, at: readonly string[]): void {
    let current = data as Record<string, unknown>;

    for (const key of at.slice(0, -1)) {
        current = current[key] as Record<string, unknown>;
    }

    delete current[at[at.length - 1]!];
}
