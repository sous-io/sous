/**
 * Saying what the parsers left out, once a command has run, by who can fix the file:
 *
 * - `project`: a file the user wrote (a manifest of one of the project's own recipes, in the
 *   project or in a linked folder, or the machine-wide `$SOUS_HOME/global.config.jsonc`): a
 *   warning, on every command that read it.
 * - `publisher`: a file someone else published (a subscribed recipe's manifest in the store, a
 *   repository's manifest or index): one debug line, since the user cannot change it.
 * - `sous`: a file Sous writes itself (a lockfile, a store entry marker, a links map): one debug
 *   line.
 *
 * The project config and its `conf.d` layers are not read by these parsers; the engine warns about
 * their unknown keys itself. Nothing here prints: it reports through the reporter it is given.
 */

import fs from "node:fs";
import path from "node:path";
import type { Context, Reporter } from "@sous-io/sous-plugin-api";
import { LINKS_MAP_FORMAT } from "./formats/links-map.js";
import { LOCKFILE_FORMAT } from "./formats/lockfile.js";
import { REPO_MANIFEST_FORMAT } from "./formats/repo-manifest.js";
import { STORE_ENTRY_FILENAME } from "./formats/common.js";
import { STORE_ENTRY_FORMAT } from "./formats/store-entry.js";
import { INDEX_FORMAT } from "./formats/index-file.js";
import { describeIgnored } from "./ignored.js";
import type { IgnoredInFile } from "./types.js";

/** Who can fix a file something was left out of: the user (`project`), its publisher, or Sous. */
export type IgnoredFixedBy = "project" | "publisher" | "sous";

/** The formats only Sous writes. */
const WRITTEN_BY_SOUS: ReadonlySet<string> = new Set([LOCKFILE_FORMAT.label, LINKS_MAP_FORMAT.label, STORE_ENTRY_FORMAT.label]);

/** Whether `file` is `directory` or below it. */
function isInside(file: string, directory: string): boolean {
    const relative = path.relative(directory, file);

    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/**
 * Who can fix the file an item was left out of. `root` is the project root (or, outside a project,
 * the working directory).
 *
 * - The lockfile, the links map and the store entry markers are Sous's own.
 * - An index is always someone else's.
 * - A manifest read from a git commit (its file is a label such as `1a2b3c:sous.repo.yaml`, not an
 *   absolute path) or from a recipe store entry (a folder holding a store entry marker) is its
 *   publisher's.
 * - A repository manifest is the user's only inside `root`; any other file on disk (a recipe in
 *   the project, a linked folder, the machine-wide `$SOUS_HOME/global.config.jsonc`) is the user's.
 *
 * ```ts
 * ignoredFixedBy({ file: "/work/app/.sous/recipes/lint/sous.recipe.yaml", format: "recipe manifest", ... }, "/work/app");
 * // -> "project"
 * ```
 */
export function ignoredFixedBy(item: IgnoredInFile, root: string): IgnoredFixedBy {
    if (WRITTEN_BY_SOUS.has(item.format)) {
        return "sous";
    }

    if (item.format === INDEX_FORMAT.label || !path.isAbsolute(item.file)) {
        return "publisher";
    }

    if (fs.existsSync(path.join(path.dirname(item.file), STORE_ENTRY_FILENAME))) {
        return "publisher";
    }

    if (item.format === REPO_MANIFEST_FORMAT.label) {
        return isInside(item.file, root) ? "project" : "publisher";
    }

    return "project";
}

/** Where reporting finds the running version and the root files are named from. */
export interface ReportIgnoredOptions {
    /** The running version of Sous, named in every message. */
    readonly sousVersion: string;
    /** The project root, or the working directory outside a project; files inside it are named relative to it. */
    readonly root: string;
}

/**
 * Reports each item through `reporter`: a warning for a file the user wrote in this project, one
 * debug line for any other (see {@link ignoredFixedBy}).
 *
 * ```ts
 * reportIgnored(ctx.services.get("formats.ignored").takeNew(), ctx.reporter, { sousVersion: "1.8.3", root: "/work/app" });
 * // warning: The recipe manifest at .sous/recipes/lint/sous.recipe.yaml has the key "exlude" in contents[0], ...
 * ```
 */
export function reportIgnored(items: readonly IgnoredInFile[], reporter: Reporter, options: ReportIgnoredOptions): void {
    for (const item of items) {
        const file = path.isAbsolute(item.file) && isInside(item.file, options.root) ? path.relative(options.root, item.file).split(path.sep).join("/") : item.file;
        const message = describeIgnored({ ...item, file }, options.sousVersion);

        if (ignoredFixedBy(item, options.root) === "project") {
            reporter.warning(message);
        } else {
            reporter.debug(message);
        }
    }
}

/**
 * The listener for `*.after` and `*.error`: once the intent a chain was started with (the command)
 * has finished, reports what was left out since the last report, so each item is reported once per
 * process. Intents the command ran inside it report nothing of their own.
 */
export function reportIgnoredAfterCommand(): (event: { readonly name: string; readonly intent?: string }, ctx: Context) => void {
    return (event, ctx) => {
        if (event.intent === undefined || ctx.chain === undefined || ctx.chain.intent !== event.intent || !ctx.services.has("formats.ignored")) {
            return;
        }

        reportIgnored(ctx.services.get("formats.ignored").takeNew(), ctx.reporter, {
            sousVersion: ctx.engine.app.version,
            root: ctx.project?.root ?? ctx.cwd,
        });
    };
}
