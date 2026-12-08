/**
 * A project's `name`, read before any config exists: env overrides load before the config is
 * built, so their name targets are matched against the `name` written as a plain value in the
 * project's main config file and its `conf.d` data files.
 */

import fs from "node:fs";
import path from "node:path";
import { parseDocument } from "@sous-io/sous-lib-documents";
import type { ProjectInfo } from "@sous-io/sous-plugin-api";
import { listConfdFiles } from "@sous-io/sous-plugin-confd";
import { formatOf, MAIN_CONFIG_FILE_NAMES } from "@sous-io/sous-plugin-config-files";
import { compareBytewise } from "@sous-io/sous-plugin-host";

/** The project's name as its files write it, or why it cannot be read without building the config. */
export interface PlainProjectName {
    readonly name?: string;
    /** Set when the name is written as an expression, or may be set by a `.js` or `.ts` file. */
    readonly unknown?: string;
}

/**
 * Reads `name` from the main config file, then each `conf.d` file in apply order; the last one
 * that sets it wins, as in the built config. A name that is not plain text (a config expression),
 * or a `.js` or `.ts` config file that mentions `name`, makes the name unknown.
 *
 * ```ts
 * readPlainProjectName(project);   // { name: "Sous" }
 * ```
 */
export function readPlainProjectName(project: Pick<ProjectInfo, "sousDir" | "configPath" | "confDir">): PlainProjectName {
    let result: PlainProjectName = {};

    for (const file of configFiles(project)) {
        const format = formatOf(path.basename(file));
        let text: string;

        try {
            text = fs.readFileSync(file, "utf8");
        } catch {
            continue;
        }

        if (format === "js" || format === "ts") {
            if (/\bname\b/.test(text)) {
                result = { unknown: `the config file ${file} is code and may set the project's name, which env overrides cannot read before the config is built` };
            }

            continue;
        }

        if (format !== "json" && format !== "jsonc" && format !== "yaml") {
            continue;
        }

        let data: unknown;

        try {
            data = parseDocument(text, format).value();
        } catch {
            continue;
        }

        if (typeof data !== "object" || data === null || Array.isArray(data) || !("name" in data)) {
            continue;
        }

        const name = (data as Record<string, unknown>).name;

        result = typeof name === "string" ? { name } : { unknown: `the project's name in ${file} is not plain text, so env overrides cannot read it before the config is built` };
    }

    return result;
}

/** The main config file, then the `conf.d` files in apply order. */
function configFiles(project: Pick<ProjectInfo, "sousDir" | "configPath" | "confDir">): string[] {
    const main = project.configPath ?? MAIN_CONFIG_FILE_NAMES.map((name) => path.join(project.sousDir, name)).find((file) => fs.existsSync(file));

    return [...(main === undefined ? [] : [main]), ...listConfdFiles(project.confDir, { formatOf }, compareBytewise).map((file) => file.path)];
}
