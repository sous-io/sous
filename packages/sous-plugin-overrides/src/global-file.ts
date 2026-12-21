/**
 * `$SOUS_HOME/global.config.jsonc`: where it is, and the override entries it lists, read and
 * checked. Pure functions: the bin reads the env overrides before any plugin is loaded.
 *
 * The file is shared by every Sous on the machine, so it reads as every format does
 * (`@sous-io/sous-plugin-formats`): a key this Sous does not know is dropped and listed, and one
 * override entry it cannot read (a target `type` a newer Sous added, say) is left out alone and
 * listed, while the rest still apply.
 */

import fs from "node:fs";
import path from "node:path";
import { parseDocument } from "@sous-io/sous-lib-documents";
import { ConfigError, type Environment } from "@sous-io/sous-plugin-api";
import { droppableList, formatObject, inFile, readFormat, type FormatInfo } from "@sous-io/sous-plugin-formats";
import type { IgnoredInFile } from "@sous-io/sous-plugin-formats/types";
import { resolveSousHomePaths } from "@sous-io/sous-plugin-host";
import { z } from "zod";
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
    /** Each entry kept, with its place in its list as written (`index`), so a left-out entry moves none of the others. */
    readonly config: readonly ListedOverride[];
    readonly env: readonly ListedOverride[];
    /** What reading the file left out: unknown keys, and entries this Sous cannot read. `[]` when there was none. */
    readonly ignored: readonly IgnoredInFile[];
}

/** The format the file is read as, named in what is said about it. */
export const GLOBAL_CONFIG_FORMAT: FormatInfo = { label: "machine-wide config file" };

/** What a `target` must be, in the words of an error. */
const GLOB = 'must be a glob, such as "**" or "~/work/**"';

/** One `applyTo` target. A `type` this Sous does not know leaves out the entry holding it. */
const targetSchema = formatObject({
    type: z.enum(TARGET_TYPES, { error: `must be one of ${TARGET_TYPES.map((type) => `"${type}"`).join(" and ")}` }),
    target: z.string({ error: GLOB }).refine((value) => value.trim() !== "", GLOB),
    includeWorktrees: z.boolean({ error: "must be true or false" }).optional(),
});

/** What `applyTo` must be, in the words of an error. */
const APPLY_TO = 'must be one target or a list of them, such as { "type": "path", "target": "**" }';

/**
 * Why `applyTo` could not be read: the first problem of the form it was written in (a list, or one
 * target), with where it is inside `applyTo`, rather than zod's "Invalid input" for the union.
 */
function applyToProblem(issue: { readonly input?: unknown; readonly errors?: readonly (readonly z.core.$ZodIssue[])[] }): string {
    const isList = Array.isArray(issue.input);
    const inner = typeof issue.input === "object" && issue.input !== null ? issue.errors?.[isList ? 0 : 1]?.[0] : undefined;

    if (inner === undefined) {
        return APPLY_TO;
    }

    const where = inner.path.map((part) => (typeof part === "number" ? `[${part}]` : `.${String(part)}`)).join("");

    return where === "" ? inner.message : `at ${where.replace(/^\./, "")}, ${inner.message}`;
}

/** One override entry. */
const entrySchema = formatObject({
    load: z.string({ error: "must name a file, a folder or a glob" }).refine((value) => value.trim() !== "", "must name a file, a folder or a glob"),
    applyTo: z.union([z.array(targetSchema).min(1, APPLY_TO), targetSchema], { error: applyToProblem }),
    managedBy: z.string({ error: "must be text" }).optional(),
});

/**
 * The file. Each list is droppable: leaving one entry out removes only what that entry would have
 * loaded, and never widens what another allows.
 */
const globalConfigSchema = formatObject({
    [LIST_KEYS.config]: droppableList(entrySchema).nullish(),
    [LIST_KEYS.env]: droppableList(entrySchema).nullish(),
});

/** An override entry as the schema reads it. */
type ReadEntry = z.output<typeof entrySchema>;

/**
 * Reads and checks the override entries of a `global.config.jsonc`. A missing file has none. A file
 * that cannot be parsed, that does not hold an object, or whose lists are not lists, is a
 * `ConfigError` naming the file. A key this Sous does not know is dropped, and an entry it cannot
 * read is left out alone; both are listed in `ignored`.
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
        return { file, exists: false, config: [], env: [], ignored: [] };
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

    const read = readFormat(globalConfigSchema, data, file, GLOBAL_CONFIG_FORMAT);
    const leftOut = (kind: OverrideKind) => leftOutPlaces(read.ignored, LIST_KEYS[kind]);

    return {
        file,
        exists: true,
        config: listed(read.value[LIST_KEYS.config] ?? [], "config", leftOut("config")),
        env: listed(read.value[LIST_KEYS.env] ?? [], "env", leftOut("env")),
        ignored: read.ignored.map((item) => inFile(item, file, GLOBAL_CONFIG_FORMAT.label)),
    };
}

/** The places in a list (`configOverrides[2]` gives 2) of the entries reading left out. */
function leftOutPlaces(ignored: readonly { readonly kind: string; readonly path: string }[], key: string): ReadonlySet<number> {
    const place = new RegExp(`^${key}\\[(\\d+)\\]$`);

    return new Set(ignored.flatMap((item) => {
        const match = item.kind === "entry" ? place.exec(item.path) : null;

        return match === null ? [] : [Number(match[1])];
    }));
}

/** The entries kept, each with its place in the list as written, skipping the places left out. */
function listed(entries: readonly ReadEntry[], kind: OverrideKind, leftOut: ReadonlySet<number>): ListedOverride[] {
    let place = 0;

    return entries.map((entry) => {
        while (leftOut.has(place)) {
            place++;
        }

        return listedOverride(entry, kind, place++);
    });
}

function listedOverride(entry: ReadEntry, kind: OverrideKind, index: number): ListedOverride {
    const applyTo = (Array.isArray(entry.applyTo) ? entry.applyTo : [entry.applyTo]).map(
        (target): OverrideTarget =>
            target.type === "name"
                ? { type: "name", target: target.target }
                : { type: "path", target: target.target, ...(target.includeWorktrees === undefined ? {} : { includeWorktrees: target.includeWorktrees }) },
    );

    return { kind, index, load: entry.load, applyTo, ...(entry.managedBy === undefined ? {} : { managedBy: entry.managedBy }) };
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
