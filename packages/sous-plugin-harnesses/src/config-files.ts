/**
 * The project's own config files, as a migration that rewrites settings by hand needs them: which
 * files there are, and which of them sous can edit key by key.
 */

import path from "node:path";
import type { Context } from "@sous-io/sous-plugin-api";
import type {} from "@sous-io/sous-plugin-confd/types";
import type {} from "@sous-io/sous-plugin-config-files/types";

/**
 * The format sous edits a config file as, or `undefined` for one it cannot edit (code, or a patch
 * file).
 *
 * ```ts
 * editableConfigFormat("610-mac.jsonc");      // -> "jsonc"
 * editableConfigFormat("sous.config.ts");     // -> undefined
 * editableConfigFormat("700-x.patch.json");   // -> undefined
 * ```
 */
export function editableConfigFormat(file: string): "json" | "jsonc" | "yaml" | undefined {
    const name = path.basename(file);

    if (name.endsWith(".patch.json") || name.endsWith(".patch.jsonl")) {
        return undefined;
    }

    if (name.endsWith(".jsonc")) return "jsonc";
    if (name.endsWith(".json")) return "json";
    if (name.endsWith(".yaml") || name.endsWith(".yml")) return "yaml";

    return undefined;
}

/** The project's config files: the main `sous.config.*` and every `conf.d` file, in that order. */
export function projectConfigFiles(ctx: Pick<Context, "project" | "services">): string[] {
    const project = ctx.project;

    if (project === undefined) {
        return [];
    }

    const files: string[] = [];
    const main = ctx.services.has("config-files.loader") ? ctx.services.get("config-files.loader").findMain(project.sousDir) : project.configPath;

    if (main !== undefined) {
        files.push(main);
    }

    if (ctx.services.has("confd.files")) {
        files.push(...ctx.services.get("confd.files").list().map((entry) => entry.path));
    }

    return files;
}
