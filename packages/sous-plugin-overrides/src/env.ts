/**
 * Env overrides: the env files `envOverrides` lists that apply to a project, read before any
 * plugin is loaded (the environment is fixed when the engine starts). The bin passes the values to
 * `projectEnvironment`, which places them between `.sous/.env.local` and `.sous/.env`; the plugin
 * reads them again, the same way, to report where an answer came from.
 */

import fs from "node:fs";
import path from "node:path";
import type { Environment, ProjectInfo } from "@sous-io/sous-plugin-api";
import { parseEnv, projectEnvironment } from "@sous-io/sous-plugin-config-files";
import { findCheckout } from "@sous-io/sous-plugin-git";
import { homeDirectory } from "@sous-io/sous-plugin-host";
import { globalConfigPath, readGlobalOverrides } from "./global-file.js";
import { matchEntries } from "./match.js";
import { readPlainProjectName } from "./project-name.js";
import { reservedWarning } from "./reserved.js";
import type { OverrideMatch, OverrideSubject, ReservedOverrideKeyEntity } from "./types.js";

/** What reading the env overrides of a project gave. */
export interface EnvOverrides {
    /** The values, merged: a later entry wins over an earlier one, a later file over an earlier one. */
    readonly values: Readonly<Record<string, string>>;
    /** The files read, in order. */
    readonly files: readonly string[];
    /** Every env entry, matched against the project. */
    readonly matches: readonly OverrideMatch[];
    /** Warnings: reserved keys ignored, name targets skipped. */
    readonly warnings: readonly string[];
}

/** What {@link readEnvOverrides} needs. */
export interface EnvOverridesOptions {
    readonly project: ProjectInfo | undefined;
    /** The environment sous was started with (the shell). */
    readonly env: Environment;
    /** The env keys an override file cannot set. */
    readonly reserved: readonly ReservedOverrideKeyEntity[];
}

const NONE: EnvOverrides = { values: {}, files: [], matches: [], warnings: [] };

/**
 * The env override values for a project. `SOUS_HOME`, which says where `global.config.jsonc` is,
 * comes from the shell and the project's own env files. A `global.config.jsonc` that cannot be
 * read gives nothing here; the config build reports it.
 *
 * ```ts
 * const overrides = readEnvOverrides({ project, env: process.env, reserved });
 * const env = projectEnvironment(project, process.env, overrides.values);
 * ```
 */
export function readEnvOverrides(options: EnvOverridesOptions): EnvOverrides {
    const { project } = options;

    if (project === undefined) {
        return NONE;
    }

    const base = projectEnvironment(project, options.env);
    const file = globalConfigPath(base);
    let entries;

    try {
        entries = readGlobalOverrides(file).env;
    } catch {
        return NONE;
    }

    if (entries.length === 0) {
        return NONE;
    }

    const matches = matchEntries(entries, envSubject(project), { home: homeDirectory(base), base: path.dirname(file) });
    const reserved = new Map(options.reserved.filter((key) => key.kind === "env" && typeof key.key === "string").map((key) => [key.key as string, key]));
    const values: Record<string, string> = {};
    const files: string[] = [];
    const warnings: string[] = [];

    for (const match of matches) {
        if (!match.applies) {
            const skipped = match.targets.find((target) => target.target.type === "name" && target.reason.startsWith("Skipped"));

            if (skipped !== undefined) {
                warnings.push(`The env override ${match.entry.load} was not applied: ${skipped.reason.slice("Skipped: ".length).replace(/\.$/, "")}.`);
            }

            continue;
        }

        for (const layer of match.files) {
            files.push(layer.path);

            for (const [key, value] of Object.entries(readEnvFile(layer.path))) {
                const held = reserved.get(key);

                if (held !== undefined) {
                    warnings.push(reservedWarning(layer.path, key, held.reason, base, "line"));
                    continue;
                }

                values[key] = value;
            }
        }
    }

    return { values, files, matches, warnings };
}

/** The project as env entries see it: its folder, its checkout, and its name as its files write it. */
export function envSubject(project: ProjectInfo): OverrideSubject {
    const checkout = findCheckout(project.root);
    const name = readPlainProjectName(project);

    return {
        root: project.root,
        ...(checkout === undefined ? {} : { checkout }),
        ...(name.name === undefined ? {} : { name: name.name }),
        ...(name.unknown === undefined ? {} : { nameUnknown: name.unknown }),
    };
}

function readEnvFile(file: string): Record<string, string> {
    try {
        return parseEnv(fs.readFileSync(file, "utf8"));
    } catch {
        return {};
    }
}
