/**
 * sous-plugin-overrides: config and env files outside a project, listed in
 * `$SOUS_HOME/global.config.jsonc`, applied on top of the project's committed config.
 *
 * The contract other plugins code against is `./types.ts`.
 */

import path from "node:path";
import {
    type ConfigBuilder,
    type ContributorDefinition,
    definePlugin,
    type JsonObject,
    jsonSchema,
    type PluginDefinition,
    type ServiceReader,
    type Sous,
} from "@sous-io/sous-plugin-api";
import type {} from "@sous-io/sous-plugin-config-files/types";
import type {} from "@sous-io/sous-plugin-git/types";
import type {} from "@sous-io/sous-plugin-formats/types";
import { homeDirectory } from "@sous-io/sous-plugin-host";
import { readEnvOverrides } from "./env.js";
import { globalConfigPath, readGlobalOverrides } from "./global-file.js";
import { entryApplies, matchEntries } from "./match.js";
import { BUILT_IN_RESERVED_KEYS, keyName, OWN_RESERVED_KEYS, PLUGIN_NAME, reservedWarning, shownPath, withoutReserved } from "./reserved.js";
import { staleEntriesCheck } from "./doctor-check.js";
import { createOverridesService, configSubject } from "./service.js";
import { overrideContributorId } from "./names.js";
import type { ListedOverride, OverridesConfig, ReservedOverrideKeyEntity } from "./types.js";
import "./types.js";
import packageJson from "../package.json" with { type: "json" };

export { BUILT_IN_RESERVED_KEYS, PLUGIN_NAME } from "./reserved.js";

/** The contributor that adds the entries of `global.config.jsonc` to the config, under `overrides`. */
export const ENTRIES_CONTRIBUTOR = "overrides.entries";

/** The contributor that adds one contributor for each config override file that applies. */
export const FILES_CONTRIBUTOR = "overrides.files";

/** The config key holding the entries. */
export const OVERRIDES_KEY = "overrides";

const targetSchema = {
    type: "object",
    properties: {
        type: { enum: ["path", "name"] },
        target: { type: "string" },
        includeWorktrees: { type: "boolean" },
    },
    required: ["type", "target"],
} as const;

const entrySchema = {
    type: "object",
    properties: {
        kind: { enum: ["config", "env"] },
        index: { type: "integer" },
        load: { type: "string" },
        applyTo: { type: "array", items: targetSchema },
        managedBy: { type: "string" },
    },
    required: ["kind", "index", "load", "applyTo"],
} as const;

/** The plugin. */
export const overridesPlugin: PluginDefinition = definePlugin({
    name: PLUGIN_NAME,
    version: packageJson.version,
    description: "Overrides: config and env files outside a project, listed in $SOUS_HOME/global.config.jsonc, applied on top of the project's committed config.",
    dependsOn: {
        "@sous-io/sous-plugin-host": `^${packageJson.version}`,
        "@sous-io/sous-plugin-git": `^${packageJson.version}`,
        "@sous-io/sous-plugin-config-files": `^${packageJson.version}`,
        "@sous-io/sous-plugin-confd": `^${packageJson.version}`,
        "@sous-io/sous-plugin-doctor": `^${packageJson.version}`,
    },

    register(sous) {
        const warned = new Set<string>();
        // Reported through the engine's reporter, not the contributor's, which would put the
        // contributor's id (a file path, for an override file) in front of a message that names
        // the file already.
        const warnOnce = (_config: ConfigBuilder, message: string): void => {
            if (!warned.has(message)) {
                warned.add(message);
                sous.reporter.warning(message);
            }
        };

        sous.entities.define(
            "override-reserved-key",
            jsonSchema({
                type: "object",
                properties: {
                    id: { type: "string" },
                    kind: { enum: ["config", "env"] },
                    key: { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
                    reason: { type: "string" },
                },
                required: ["id", "kind", "key", "reason"],
            }),
            { description: "A key an override file cannot set, added by the plugin that owns it." },
        );

        for (const key of [...OWN_RESERVED_KEYS, ...BUILT_IN_RESERVED_KEYS]) {
            sous.entities.add("override-reserved-key", key);
        }

        sous.entities.add("config-key", {
            id: OVERRIDES_KEY,
            description: "The overrides $SOUS_HOME/global.config.jsonc lists, added by the overrides plugin. Change them in that file.",
            schema: jsonSchema({
                type: "object",
                properties: { source: { type: "string" }, config: { type: "array", items: entrySchema }, env: { type: "array", items: entrySchema } },
                additionalProperties: false,
            }),
        });

        sous.entities.add("doctor-check", staleEntriesCheck);

        sous.config.contribute(entriesContributor(sous, warnOnce));
        sous.config.contribute(filesContributor(sous, warnOnce));

        sous.services.add("overrides", (config, ctx) => createOverridesService({ config, env: ctx.env, project: ctx.project, services: ctx.services, entities: ctx.entities }), {
            lifetime: "config",
        });

        sous.intents.add({
            intent: "override.list",
            summary: "List the overrides that apply to this project, and why each one matched",
            input: jsonSchema({
                type: "object",
                properties: { all: { type: "boolean", description: "Also list the overrides that do not apply to this project" } },
                additionalProperties: false,
            }),
            requiresProject: true,
            cli: { examples: ["sous override list", "sous override list --all"] },
            agent: { usage: "Call this to see which config and env files outside the project change its config, and why each one applies." },
            load: async () => (await import("./list.js")).overrideList,
        });
    },
});

/**
 * `overrides.entries`: reads `global.config.jsonc` and adds its entries to the config under
 * `overrides` (law L8), so everything that acts on them reads the config. What reading the file left
 * out (an unknown key, an entry this Sous cannot read) goes to `formats.ignored`, which says so
 * after the command as for any file the user wrote. In the first run of the build with no harness
 * it also reports what reading the env overrides warned about.
 */
function entriesContributor(sous: Sous, warnOnce: (config: ConfigBuilder, message: string) => void): ContributorDefinition {
    return {
        id: ENTRIES_CONTRIBUTOR,
        contribute(config) {
            if (config.project === undefined) {
                return;
            }

            const read = readGlobalOverrides(globalConfigPath(config.env));

            if (read.ignored.length > 0 && sous.services.has("formats.ignored")) {
                sous.services.get("formats.ignored").record(read.ignored);
            }

            if (read.config.length > 0 || read.env.length > 0) {
                const value: OverridesConfig = { source: read.file, config: [...read.config], env: [...read.env] };

                config.atPath(OVERRIDES_KEY).set(value as unknown as JsonObject);
            }

            if (read.env.length > 0 && config.contributor.run === 1 && config.harness.id === "") {
                const reserved = config.entities("override-reserved-key");

                for (const warning of readEnvOverrides({ project: config.project, env: config.env, reserved }).warnings) {
                    warnOnce(config, warning);
                }
            }
        },
    };
}

/**
 * `overrides.files`: adds one contributor for each file of each config override that applies,
 * the first time it applies. Each file contributor checks again, on every run, whether an entry
 * that loads it still applies, so a file that stops applying contributes nothing.
 */
function filesContributor(sous: Sous, warnOnce: (config: ConfigBuilder, message: string) => void): ContributorDefinition {
    // The `load` of every entry that has loaded each file, by contributor id.
    const added = new Map<string, Set<string>>();
    let previous: string | undefined;

    return {
        id: FILES_CONTRIBUTOR,
        contribute(config) {
            const subject = configSubject(config.project, config.atPath("name").get(), sous.services);
            const entries = config.atPath([OVERRIDES_KEY, "config"]).get<ListedOverride[]>() ?? [];

            if (subject === undefined || entries.length === 0) {
                return;
            }

            const source = config.atPath([OVERRIDES_KEY, "source"]).get<string>() ?? globalConfigPath(config.env);
            const where = { home: homeDirectory(config.env), base: path.dirname(source) };

            for (const match of matchEntries(entries, subject, where)) {
                for (const file of match.files) {
                    const id = overrideContributorId(file.path);
                    const loads = added.get(id);

                    if (loads !== undefined) {
                        loads.add(match.entry.load);
                        continue;
                    }

                    added.set(id, new Set([match.entry.load]));
                    sous.config.contribute(fileContributor(sous, { file: file.path, loads: added.get(id)!, previous }, warnOnce));
                    previous = id;
                }
            }
        },
    };
}

/**
 * One config override file as a contributor (`overrides/<path>`). It applies after every other
 * contributor, and after the override file added before it, so overrides win over every project
 * layer and apply in the order they are listed. Reserved keys are dropped with a warning.
 */
function fileContributor(
    sous: Sous,
    { file, loads, previous }: { readonly file: string; readonly loads: ReadonlySet<string>; readonly previous: string | undefined },
    warnOnce: (config: ConfigBuilder, message: string) => void,
): ContributorDefinition {
    const isPatch = /\.patch\.jsonl?$/i.test(file);

    return {
        id: overrideContributorId(file),
        source: file,
        applyOrder: 99999,
        after: ["*", ...(previous === undefined ? [] : [previous])],
        ...(isPatch ? { monitors: [""] } : {}),
        async contribute(config) {
            if (!stillApplies(config, sous.services, loads)) {
                return;
            }

            const loader = sous.services.get("config-files.loader");

            if (config.contributor.run === 1) {
                loader.forget(file);
            }

            let loaded;

            try {
                loaded = await loader.load(file);
            } catch (error) {
                if (isMissing(error)) {
                    return;
                }

                throw error;
            }

            const reserved = config.entities("override-reserved-key").filter((key) => key.kind === "config");
            const label = shownPath(file, config.env);

            if (loaded.kind === "data" && typeof loaded.data === "object" && loaded.data !== null && !Array.isArray(loaded.data)) {
                const { data, removed } = withoutReserved(loaded.data as JsonObject, reserved.map(pathOf));

                for (const at of removed) {
                    warnOnce(config, warningFor(reserved, at, file, config));
                }

                await loader.contribute({ ...loaded, data }, config, { label });

                return;
            }

            // Code and patch files cannot be read ahead: a reserved value they change is put back.
            const before = reserved.map((key) => config.atPath(pathOf(key)).get());

            await loader.contribute(loaded, config, { label });

            reserved.forEach((key, at) => {
                const node = config.atPath(pathOf(key));
                const after = node.get();

                if (JSON.stringify(after) !== JSON.stringify(before[at])) {
                    if (before[at] === undefined) {
                        node.delete();
                    } else {
                        node.set(before[at]);
                    }

                    warnOnce(config, reservedWarning(file, keyName(key.key), key.reason, config.env, "value"));
                }
            });
        },
    };
}

/** Whether an entry that loaded the file (by its `load`) still applies to the project. */
function stillApplies(config: ConfigBuilder, services: ServiceReader, loads: ReadonlySet<string>): boolean {
    const subject = configSubject(config.project, config.atPath("name").get(), services);
    const entries = config.atPath([OVERRIDES_KEY, "config"]).get<ListedOverride[]>() ?? [];

    if (subject === undefined) {
        return false;
    }

    const home = homeDirectory(config.env);

    return entries.some((entry) => loads.has(entry.load) && entryApplies(entry, subject, home));
}

function pathOf(key: ReservedOverrideKeyEntity): string[] {
    return typeof key.key === "string" ? [key.key] : [...key.key];
}

function warningFor(reserved: readonly ReservedOverrideKeyEntity[], at: readonly string[], file: string, config: ConfigBuilder): string {
    const key = reserved.find((candidate) => keyName(pathOf(candidate)) === keyName(at))!;

    return reservedWarning(file, keyName(at), key.reason, config.env, "value");
}

function isMissing(error: unknown): boolean {
    return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "ENOENT";
}

export default overridesPlugin;

export { readEnvOverrides, type EnvOverrides, type EnvOverridesOptions } from "./env.js";
export { globalConfigPath, overridesRoot, readGlobalOverrides } from "./global-file.js";
export { listOverrideFiles, matchEntries, matchTarget } from "./match.js";
export { ensureGlobalEntry, nameAsFolder, pathAsFolders, placementFor, recordedProjects, removeGlobalEntries, staleManagedEntries } from "./write-target.js";

export * from "./names.js";
export type * from "./types.js";
