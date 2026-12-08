/**
 * Matching override entries against a project, and listing the files an entry loads. Pure
 * functions, shared by the config side (in the engine) and the env side (in the bin, before any
 * plugin is loaded).
 */

import path from "node:path";
import { orderLayerFiles } from "@sous-io/sous-plugin-confd";
import type { LayerFile } from "@sous-io/sous-plugin-confd/types";
import { formatOf } from "@sous-io/sous-plugin-config-files";
import { compareBytewise, expandHome, hostGlobs, staticBase, toPosix } from "@sous-io/sous-plugin-host";
import type { ListedOverride, OverrideKind, OverrideMatch, OverrideSubject, OverrideTarget, TargetMatch } from "./types.js";

/**
 * Whether one target matches the project, and why, in a sentence.
 *
 * ```ts
 * matchTarget({ type: "path", target: "~/Projects/sous" }, subject, "/home/ada");
 * // { matched: true, reason: "Matched through the main checkout /home/ada/Projects/sous." }
 * ```
 */
export function matchTarget(target: OverrideTarget, subject: OverrideSubject, home: string): TargetMatch {
    if (target.type === "name") {
        return matchName(target, subject);
    }

    // Tested against absolute folders as written: `**` matches every folder, `~/work/**` those under ~/work.
    const pattern = toPosix(expandHome(target.target, home));
    const root = path.resolve(subject.root);

    if (isPathMatch(root, pattern)) {
        return { target, matched: true, reason: `Matched the project folder ${root}.` };
    }

    const mainPath = subject.checkout?.isWorktree === true ? subject.checkout.mainPath : undefined;

    if (mainPath === undefined) {
        return { target, matched: false, reason: `The project folder ${root} does not match ${target.target}.` };
    }

    if (target.includeWorktrees === false) {
        return { target, matched: false, reason: `The project folder ${root} does not match ${target.target}, and the entry leaves out worktrees.` };
    }

    if (isPathMatch(mainPath, pattern)) {
        return { target, matched: true, reason: `Matched through the main checkout ${mainPath}.` };
    }

    return { target, matched: false, reason: `Neither the project folder ${root} nor its main checkout ${mainPath} matches ${target.target}.` };
}

function matchName(target: OverrideTarget, subject: OverrideSubject): TargetMatch {
    if (subject.nameUnknown !== undefined) {
        return { target, matched: false, reason: `Skipped: ${subject.nameUnknown}.` };
    }

    if (subject.name === undefined) {
        return { target, matched: false, reason: "The project has no name." };
    }

    return hostGlobs.isMatch(subject.name, target.target, { dot: true })
        ? { target, matched: true, reason: `Matched the project name ${subject.name}.` }
        : { target, matched: false, reason: `The project name ${subject.name} does not match ${target.target}.` };
}

/** A folder matches a pattern naming it, and a pattern ending in `/**` matches the folder it starts from too. */
function isPathMatch(folder: string, pattern: string): boolean {
    const posix = toPosix(folder);

    return hostGlobs.isMatch(posix, pattern, { dot: true }) || (pattern.endsWith("/**") && hostGlobs.isMatch(posix, pattern.slice(0, -3), { dot: true }));
}

/**
 * Lists the files an entry loads, in the order they apply. `load` is `~` expanded and, when
 * relative, read from the folder holding `global.config.jsonc`. A glob's matches, and a folder
 * (its files), are ordered and filtered as `conf.d` is; for env overrides every file is kept,
 * whatever its name.
 *
 * ```ts
 * listOverrideFiles("~/.sous/overrides/everywhere/conf.d/*", "config", { home: "/home/ada", base: "/home/ada/.sous" });
 * // [{ name: "540-tools.jsonc", path: "/home/ada/.sous/overrides/everywhere/conf.d/540-tools.jsonc", ... }]
 * ```
 */
export function listOverrideFiles(load: string, kind: OverrideKind, where: { readonly home: string; readonly base: string }): LayerFile[] {
    const absolute = path.resolve(where.base, expandHome(load, where.home));
    const pattern = toPosix(absolute);
    const paths = hostGlobs.hasGlob(pattern) ? hostGlobs.matchSync(pattern, { cwd: staticBase(pattern), absolute: true, dot: true, onlyFiles: false }) : [absolute];

    return orderLayerFiles(paths, kind === "env" ? ANY_FILE : { formatOf }, compareBytewise);
}

/** For env overrides: every file counts. Its format is not read. */
const ANY_FILE = { formatOf: () => "jsonc" as const };

/** Whether any target of an entry matches the project. */
export function entryApplies(entry: ListedOverride, subject: OverrideSubject, home: string): boolean {
    return entry.applyTo.some((target) => matchTarget(target, subject, home).matched);
}

/**
 * Every entry matched against the project, with the files each loads (listed only for an entry
 * that applies, unless `listAll`).
 */
export function matchEntries(
    entries: readonly ListedOverride[],
    subject: OverrideSubject,
    where: { readonly home: string; readonly base: string; readonly listAll?: boolean },
): OverrideMatch[] {
    return entries.map((entry) => {
        const targets = entry.applyTo.map((target) => matchTarget(target, subject, where.home));
        const applies = targets.some((target) => target.matched);
        const files = applies || where.listAll === true ? listOverrideFiles(entry.load, entry.kind, where) : [];

        return { entry, applies, targets, files };
    });
}
