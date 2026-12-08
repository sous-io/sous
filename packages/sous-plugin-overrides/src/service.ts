/** The `overrides` service: where the overrides live, and which apply to this project. */

import fs from "node:fs";
import path from "node:path";
import { ConfigError, type ConfigReader, type EntityReader, type Environment, type ProjectInfo, type ServiceReader } from "@sous-io/sous-plugin-api";
import type {} from "@sous-io/sous-plugin-confd/types";
import type {} from "@sous-io/sous-plugin-git/types";
import { homeDirectory } from "@sous-io/sous-plugin-host";
import { envSubject, readEnvOverrides } from "./env.js";
import { globalConfigPath, overridesRoot } from "./global-file.js";
import { matchEntries } from "./match.js";
import { readPlainProjectName } from "./project-name.js";
import type { ListedOverride, OverrideKind, OverrideMatch, Overrides, OverrideSubject } from "./types.js";
import { createWriteTarget, recordedProjects, removeGlobalEntries, staleManagedEntries } from "./write-target.js";

/** What the service reads. */
export interface OverridesServiceInputs {
    readonly config: ConfigReader;
    readonly env: Environment;
    readonly project: ProjectInfo | undefined;
    readonly services: ServiceReader;
    readonly entities: EntityReader;
}

/**
 * The project as config entries see it: its folder, its checkout, and its `name` as the config
 * holds it. `undefined` outside a project.
 */
export function configSubject(project: ProjectInfo | undefined, name: unknown, services: ServiceReader): OverrideSubject | undefined {
    if (project === undefined) {
        return undefined;
    }

    const checkout = services.get("git.checkouts").find(project.root);

    return {
        root: project.root,
        ...(checkout === undefined ? {} : { checkout }),
        ...(typeof name === "string" && name !== "" ? { name } : {}),
    };
}

/** Makes the service over one built config. */
export function createOverridesService(inputs: OverridesServiceInputs): Overrides {
    const entries = (kind: OverrideKind): ListedOverride[] => [...(inputs.config.get<ListedOverride[]>(["overrides", kind]) ?? [])];
    const subject = (kind: OverrideKind): OverrideSubject | undefined => {
        if (inputs.project === undefined) {
            return undefined;
        }

        return kind === "env" ? envSubject(inputs.project) : configSubject(inputs.project, inputs.config.get("name"), inputs.services);
    };
    const describe = (kind: OverrideKind, listAll: boolean): OverrideMatch[] => {
        const found = subject(kind);
        const listed = entries(kind);

        if (found === undefined || listed.length === 0) {
            return [];
        }

        const source = inputs.config.get<string>(["overrides", "source"]) ?? globalConfigPath(inputs.env);

        return matchEntries(listed, found, { home: homeDirectory(inputs.env), base: path.dirname(source), listAll });
    };

    return {
        globalConfigPath: (env) => globalConfigPath(env ?? inputs.env),
        root: (env) => overridesRoot(env ?? inputs.env),
        entries,
        subject,
        describe: (kind) => describe(kind, false),
        matchingEntries: (kind) => describe(kind, false).filter((match) => match.applies),
        envValues: () => {
            const read = readEnvOverrides({ project: inputs.project, env: inputs.env, reserved: inputs.entities.list("override-reserved-key") });

            return { values: read.values, files: read.files };
        },
        writeTarget: (scope) => {
            const found = subject("config");

            if (found === undefined) {
                throw new ConfigError("There is no sous project here, so there is no override to write for it.", { details: ["Run sous init in the project root first."] });
            }

            return createWriteTarget(scope, {
                globalFile: globalConfigPath(inputs.env),
                root: overridesRoot(inputs.env),
                home: homeDirectory(inputs.env),
                subject: found,
                managedIn: (directory) => inputs.services.get("confd.managed").in(directory),
            });
        },
        staleEntries: () => {
            const current = subject("config");
            const others = recordedProjects(overridesRoot(inputs.env))
                .filter((root) => root !== current?.root && fs.existsSync(root))
                .map((root) => recordedSubject(root, inputs.services));

            return staleManagedEntries([...entries("config"), ...entries("env")], [...(current === undefined ? [] : [current]), ...others], homeDirectory(inputs.env));
        },
        removeEntries: async (doomed) => removeGlobalEntries(globalConfigPath(inputs.env), doomed),
    };
}

/** A project sous wrote overrides for, other than this one, with its name as its files write it. */
function recordedSubject(root: string, services: ServiceReader): OverrideSubject {
    const sousDir = path.join(root, ".sous");
    const plain = readPlainProjectName({ sousDir, configPath: undefined, confDir: path.join(sousDir, "conf.d") });
    const checkout = services.get("git.checkouts").find(root);

    return {
        root,
        ...(checkout === undefined ? {} : { checkout }),
        ...(plain.name === undefined || plain.name === "" ? {} : { name: plain.name }),
        ...(plain.unknown === undefined ? {} : { nameUnknown: plain.unknown }),
    };
}
