/**
 * Finding the `conf.d` files: every file sous reads directly inside `conf.d` (not in folders inside
 * it), listed in the order they apply: by the number their names start with (`confdApplyOrder`),
 * then bytewise by name, the same on every machine. `orderLayerFiles` does the same for any set of
 * files and folders, so other layers that work like `conf.d` share it.
 */

import fs from "node:fs";
import path from "node:path";
import type { ConfigFilesLoader } from "@sous-io/sous-plugin-config-files/types";
import type { ConfdFile, ConfdFiles, LayerFile } from "./types.js";

/** The prefix of each file's contributor id: `confd/610-mac.jsonc`. */
export const CONTRIBUTOR_PREFIX = "confd/";

/** A managed file's name: `5xx-…`. */
const MANAGED_NAME = /^5\d\d-/;

/** Whether sous manages a file: the 5xx range. */
export function isManagedName(name: string): boolean {
    return MANAGED_NAME.test(name);
}

/** The contributor id of a `conf.d` file. */
export function contributorId(name: string): string {
    return `${CONTRIBUTOR_PREFIX}${name}`;
}

/** The apply order a `conf.d` file adds the number its name starts with to. `sous.config.*` applies just before it. */
export const USER_FILES_APPLY_ORDER = 90000;

/** The largest number at the start of a `conf.d` file name that counts (so the highest apply order is 99999). */
export const MAX_FILE_NUMBER = 9999;

/** The apply order of a `conf.d` file whose name does not start with a number. */
const UNNUMBERED_APPLY_ORDER = 90500;

/**
 * The number a `conf.d` file name starts with, and the number that counts: the one read, held at
 * 9999. `undefined` for a name that starts with none.
 *
 * ```ts
 * leadingFileNumber("610-mac.jsonc");      // { read: 610, used: 610 }
 * leadingFileNumber("12345-big.jsonc");    // { read: 12345, used: 9999 }
 * leadingFileNumber("local.jsonc");        // undefined
 * ```
 */
export function leadingFileNumber(name: string): { read: number; used: number } | undefined {
    const leading = /^\d+/.exec(name)?.[0];

    return leading === undefined ? undefined : { read: Number(leading), used: Math.min(MAX_FILE_NUMBER, Number(leading)) };
}

/**
 * The apply order of a `conf.d` file: 90000 plus the number its name starts with
 * (`610-browser.jsonc` applies at 90610), or 90500 when it starts with none. A number above 9999
 * counts as 9999, so no file applies after 99999. Every plugin's contributor uses a lower number,
 * and `sous.config.*` applies at 89900, so the user's files apply after them and win; files with
 * the same number apply in bytewise order of their names.
 *
 * ```ts
 * confdApplyOrder("500-repos.jsonc");   // 90500
 * confdApplyOrder("local.jsonc");       // 90500
 * confdApplyOrder("12345-big.jsonc");   // 99999
 * ```
 */
export function confdApplyOrder(name: string): number {
    const number = leadingFileNumber(name);

    return number === undefined ? UNNUMBERED_APPLY_ORDER : USER_FILES_APPLY_ORDER + number.used;
}

/**
 * Lists, filters and orders config layer files the way `conf.d` does. A path that is a folder
 * stands for the files directly inside it (not in folders inside it); a missing path gives
 * nothing. A file whose format sous does not read is skipped, and so is anything that is not a
 * file; patch files (`*.patch.json`, `*.patch.jsonl`) are kept. The result is in apply order: by
 * `confdApplyOrder` of the name, then bytewise by name, then by path. A file named twice is listed
 * once.
 *
 * ```ts
 * orderLayerFiles(["/o/conf.d", "/o/extra.jsonc"], loader, compare).map((file) => file.name);
 * // ["2-late.json", "10-early.json", "extra.jsonc", "720-x.patch.json"]
 * ```
 */
export function orderLayerFiles(
    paths: Iterable<string>,
    loader: Pick<ConfigFilesLoader, "formatOf">,
    compare: (left: string, right: string) => number,
): LayerFile[] {
    const seen = new Set<string>();
    const files: LayerFile[] = [];

    for (const candidate of [...paths].flatMap(filesAt)) {
        const name = path.basename(candidate);
        const format = loader.formatOf(name);

        if (format === undefined || seen.has(candidate) || !isFile(candidate)) {
            continue;
        }

        seen.add(candidate);
        files.push({ name, path: candidate, format, applyOrder: confdApplyOrder(name) });
    }

    return files.sort((left, right) => left.applyOrder - right.applyOrder || compare(left.name, right.name) || compare(left.path, right.path));
}

/**
 * Lists the `conf.d` files sous reads, in apply order. A missing directory has none.
 *
 * ```ts
 * listConfdFiles("/work/app/.sous/conf.d", loader, compare).map((file) => file.name);
 * // ["2-late.json", "10-early.json", "500-repos.jsonc", "720-x.patch.json"]
 * ```
 */
export function listConfdFiles(
    confDir: string | undefined,
    loader: Pick<ConfigFilesLoader, "formatOf">,
    compare: (left: string, right: string) => number,
): ConfdFile[] {
    if (confDir === undefined) {
        return [];
    }

    return orderLayerFiles([confDir], loader, compare).map((file) => ({ ...file, contributor: contributorId(file.name), managed: isManagedName(file.name) }));
}

/**
 * Names that collide once the final extension is dropped (`500-repos.json` and
 * `500-repos.jsonc`): such files merge in an order that depends on their extensions, which is
 * never what was meant. The build stops and names them.
 */
export function duplicateBaseNames(names: readonly string[]): string[][] {
    const byBase = new Map<string, string[]>();

    for (const name of names) {
        const dot = name.lastIndexOf(".");
        const base = dot <= 0 ? name : name.slice(0, dot);

        byBase.set(base, [...(byBase.get(base) ?? []), name]);
    }

    return [...byBase.values()].filter((group) => group.length > 1);
}

/** `confd.files`. */
export class ConfdFilesImpl implements ConfdFiles {
    constructor(
        private readonly confDir: string | undefined,
        private readonly loader: Pick<ConfigFilesLoader, "formatOf">,
        private readonly compare: (left: string, right: string) => number,
    ) {}

    directory(): string | undefined {
        return this.confDir;
    }

    list(): ConfdFile[] {
        return listConfdFiles(this.confDir, this.loader, this.compare);
    }

    order(paths: Iterable<string>): LayerFile[] {
        return orderLayerFiles(paths, this.loader, this.compare);
    }
}

/** The path itself, or, for a folder, the files directly inside it; nothing for a missing path. */
function filesAt(candidate: string): string[] {
    const absolute = path.resolve(candidate);

    try {
        if (!fs.statSync(absolute).isDirectory()) {
            return [absolute];
        }

        return fs.readdirSync(absolute).map((name) => path.join(absolute, name));
    } catch {
        return [];
    }
}

function isFile(file: string): boolean {
    try {
        return fs.statSync(file).isFile();
    } catch {
        return false;
    }
}
