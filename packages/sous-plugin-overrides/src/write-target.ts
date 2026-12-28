/**
 * Where the commands write overrides: the folder under `$SOUS_HOME/overrides` for each scope, the
 * entry in `global.config.jsonc` that applies it (marked `"managedBy": "sous"`, edited key by key
 * so the user's own text survives), and the record of the projects sous wrote overrides for, which
 * `sous doctor` reads to find entries left behind.
 */

import fs from "node:fs";
import path from "node:path";
import { isJsonObject, parseDocument } from "@sous-io/sous-lib-documents";
import { ConfigError, type DocumentNode } from "@sous-io/sous-plugin-api";
import type { ConfdManaged, ManagedEditOptions, ManagedEditResult, ManagedLayerName } from "@sous-io/sous-plugin-confd/types";
import { expandHome, toPosix } from "@sous-io/sous-plugin-host";
import { LIST_KEYS, readGlobalOverrides } from "./global-file.js";
import { entryApplies } from "./match.js";
import { shownPath } from "./reserved.js";
import { MANAGED_BY_SOUS } from "./names.js";
import type { ListedOverride, OverrideKind, OverrideSubject, OverrideTarget, OverrideWriteScope, OverrideWriteTarget } from "./types.js";

/** The file recording the project folders sous wrote overrides for, inside `$SOUS_HOME/overrides`. */
export const PROJECTS_RECORD_NAME = "projects.json";

/** The header a new `global.config.jsonc` opens with. */
const GLOBAL_HEADER = [
    "// Machine-wide sous settings. Sous adds and edits only the override entries marked",
    '// "managedBy": "sous"; your own entries, comments and key order are kept.',
].join("\n");

/** What a write target is worked out from. */
export interface WriteTargetInputs {
    /** `$SOUS_HOME/global.config.jsonc`. */
    readonly globalFile: string;
    /** `$SOUS_HOME/overrides`. */
    readonly root: string;
    /** The home directory, for writing paths with `~`. */
    readonly home: string;
    /** The project, as entries are matched against it. */
    readonly subject: OverrideSubject;
    /** Managed files in a folder (`confd.managed.in`). */
    readonly managedIn: (directory: string) => ConfdManaged;
}

/** The folder and target a scope writes to, before any name collision is settled. */
interface Placement {
    readonly folder: string;
    readonly applyTo: OverrideTarget;
    readonly notice?: string;
}

/**
 * A folder path as nested folder names: the root (`/`, or a drive such as `C:\`) dropped.
 *
 * ```ts
 * pathAsFolders("/home/ada/Projects/sous");   // "home/ada/Projects/sous"
 * pathAsFolders("C:\\Users\\ada\\sous");      // "C/Users/ada/sous"
 * ```
 */
export function pathAsFolders(folder: string): string {
    const parsed = path.parse(path.resolve(folder));
    const drive = parsed.root.replace(/[:\\/]/g, "");
    const rest = path.resolve(folder).slice(parsed.root.length).split(/[\\/]+/).filter((part) => part !== "");

    return [...(drive === "" ? [] : [drive]), ...rest].join("/");
}

/**
 * A project name as one folder name: anything but letters, digits, `.`, `_` and `-` becomes `-`.
 *
 * ```ts
 * nameAsFolder("Sous");          // "Sous"
 * nameAsFolder("acme/web app");  // "acme-web-app"
 * ```
 */
export function nameAsFolder(name: string): string {
    const safe = name.replace(/[^A-Za-z0-9._-]+/g, "-");

    return safe === "" || safe === "." || safe === ".." ? "-" : safe;
}

/** A name or path written so a glob matches it literally. */
export function literalGlob(text: string): string {
    return text.replace(/[*?[\]{}()!+@\\]/g, (character) => `\\${character}`);
}

/** A path written with `~` for the home directory, as sous writes paths into `global.config.jsonc`. */
function homePath(file: string, home: string): string {
    return toPosix(shownPath(file, { HOME: home, USERPROFILE: home }));
}

/** Where a scope writes for this project, before collisions are settled. */
export function placementFor(scope: OverrideWriteScope, inputs: Pick<WriteTargetInputs, "root" | "home" | "subject">): Placement {
    const { root, home, subject } = inputs;

    switch (scope) {
        case "me-everywhere":
            return { folder: path.join(root, "everywhere"), applyTo: { type: "path", target: "**" } };
        case "this-checkout":
            return {
                folder: path.join(root, "paths", pathAsFolders(subject.root)),
                applyTo: { type: "path", target: literalGlob(homePath(path.resolve(subject.root), home)), includeWorktrees: false },
            };
        case "me": {
            if (subject.name !== undefined) {
                return { folder: path.join(root, "projects", nameAsFolder(subject.name)), applyTo: { type: "name", target: literalGlob(subject.name) } };
            }

            // Without a name, "this project" is its main checkout and every worktree of it. The
            // folder is apart from `--for-this-checkout`'s, which leaves the worktrees out.
            const main = subject.checkout?.isWorktree === true ? subject.checkout.mainPath : path.resolve(subject.root);

            return {
                folder: path.join(root, "paths", pathAsFolders(main), "with-worktrees"),
                applyTo: { type: "path", target: literalGlob(homePath(main, home)), includeWorktrees: true },
                notice: `This project has no name, so the override applies to ${main} and its worktrees.`,
            };
        }
    }
}

/** The `load` of the entry for a folder, by kind. */
function loadFor(folder: string, kind: OverrideKind, home: string): string {
    return homePath(kind === "config" ? path.join(folder, "conf.d", "*") : path.join(folder, ".env"), home);
}

/** Whether two targets are the same. */
function sameTarget(one: OverrideTarget, other: OverrideTarget): boolean {
    return one.type === other.type && one.target === other.target && (one.type === "path" ? one.includeWorktrees : undefined) === (other.type === "path" ? other.includeWorktrees : undefined);
}

/** The entry sous wrote whose `load` names the same file as `load`, if any. */
function managedEntryLoading(entries: readonly ListedOverride[], load: string, home: string, base: string): ListedOverride | undefined {
    const wanted = path.resolve(base, expandHome(load, home));

    return entries.find((entry) => entry.managedBy === MANAGED_BY_SOUS && path.resolve(base, expandHome(entry.load, home)) === wanted);
}

/**
 * The folder a scope writes to, settled against the entries already listed: a folder whose entry
 * applies to something else (two names that make the same folder name) gets `-2`, `-3`, ...
 */
function settledPlacement(placement: Placement, inputs: Pick<WriteTargetInputs, "globalFile" | "home">): Placement {
    const read = readGlobalOverrides(inputs.globalFile);
    const entries = [...read.config, ...read.env];
    const base = path.dirname(inputs.globalFile);

    for (let attempt = 1; ; attempt++) {
        const folder = attempt === 1 ? placement.folder : `${placement.folder}-${attempt}`;
        const taken = (["config", "env"] as const)
            .map((kind) => managedEntryLoading(entries, loadFor(folder, kind, inputs.home), inputs.home, base))
            .some((entry) => entry !== undefined && !entry.applyTo.every((target) => sameTarget(target, placement.applyTo)));

        if (!taken) {
            return { ...placement, folder };
        }
    }
}

/**
 * Adds an entry sous manages to `global.config.jsonc` when none loads the same file, creating the
 * file with a header when it does not exist. The rest of the file is edited key by key, so the
 * user's comments, order and other keys stay. Returns whether the file changed.
 */
export function ensureGlobalEntry(globalFile: string, kind: OverrideKind, entry: { readonly load: string; readonly applyTo: OverrideTarget }, home: string, dryRun = false): boolean {
    const read = readGlobalOverrides(globalFile);
    const existing = managedEntryLoading(kind === "config" ? read.config : read.env, entry.load, home, path.dirname(globalFile));

    if (existing !== undefined) {
        return false;
    }

    if (!dryRun) {
        editGlobalFile(globalFile, (root) => {
            const list = root.atPath([LIST_KEYS[kind]]);

            if (!list.exists()) {
                list.set([]);
            }

            list.append({ load: entry.load, applyTo: entry.applyTo, managedBy: MANAGED_BY_SOUS });
        });
    }

    return true;
}

/**
 * Removes entries from `global.config.jsonc` by kind and index, only those marked as sous's. Returns
 * how many went.
 */
export function removeGlobalEntries(globalFile: string, entries: readonly Pick<ListedOverride, "kind" | "index">[]): number {
    const read = readGlobalOverrides(globalFile);
    // An entry's index is its place in the file as written; an entry left out unread is not in the list read.
    const doomed = entries.filter((entry) => (entry.kind === "config" ? read.config : read.env).find((listed) => listed.index === entry.index)?.managedBy === MANAGED_BY_SOUS);

    if (doomed.length === 0) {
        return 0;
    }

    editGlobalFile(globalFile, (root) => {
        // Highest index first, so the indexes still to remove stay where they were.
        for (const entry of [...doomed].sort((one, other) => other.index - one.index)) {
            root.atPath([LIST_KEYS[entry.kind]]).removeAt(entry.index);
        }
    });

    return doomed.length;
}

/** Edits `global.config.jsonc` through a document node at its root, creating the file when missing. */
function editGlobalFile(globalFile: string, edit: (root: DocumentNode) => void): void {
    const original = fs.existsSync(globalFile) ? fs.readFileSync(globalFile, "utf8") : `${GLOBAL_HEADER}\n{}\n`;
    let document;

    try {
        document = parseDocument(original, "jsonc");
    } catch (error) {
        throw new ConfigError(`Sous could not read ${globalFile}: ${error instanceof Error ? error.message : String(error)}`);
    }

    if (!isJsonObject(document.value() ?? {})) {
        throw new ConfigError(`The file ${globalFile} must hold an object at its top level.`);
    }

    edit(document.root());

    let text = document.toString();

    if (!text.endsWith("\n")) {
        text += "\n";
    }

    fs.mkdirSync(path.dirname(globalFile), { recursive: true });
    fs.writeFileSync(globalFile, text, "utf8");
}

/** The project folders sous wrote overrides for, from the record in `$SOUS_HOME/overrides`. */
export function recordedProjects(root: string): string[] {
    try {
        const data = JSON.parse(fs.readFileSync(path.join(root, PROJECTS_RECORD_NAME), "utf8")) as { projects?: unknown };

        return Array.isArray(data.projects) ? data.projects.filter((entry): entry is string => typeof entry === "string") : [];
    } catch {
        return [];
    }
}

/** Adds a project folder to the record, once. */
export function recordProject(root: string, project: string): void {
    const known = recordedProjects(root);
    const folder = path.resolve(project);

    if (known.includes(folder)) {
        return;
    }

    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, PROJECTS_RECORD_NAME), `${JSON.stringify({ projects: [...known, folder].sort() }, null, 4)}\n`, "utf8");
}

/**
 * The entries sous wrote that match none of the subjects given: entries a renamed, moved or removed
 * project left behind. A name target is never judged against a subject whose name cannot be read.
 */
export function staleManagedEntries(entries: readonly ListedOverride[], subjects: readonly OverrideSubject[], home: string): ListedOverride[] {
    return entries.filter(
        (entry) =>
            entry.managedBy === MANAGED_BY_SOUS &&
            !subjects.some((subject) => entryApplies(entry, subject, home) || (subject.nameUnknown !== undefined && entry.applyTo.some((target) => target.type === "name"))),
    );
}

/** Makes the write target for a scope. */
export function createWriteTarget(scope: OverrideWriteScope, inputs: WriteTargetInputs): OverrideWriteTarget {
    const placement = settledPlacement(placementFor(scope, inputs), inputs);
    const confDir = path.join(placement.folder, "conf.d");
    const ensureEntry = async (kind: OverrideKind, options: { readonly dryRun?: boolean } = {}): Promise<boolean> => {
        const changed = ensureGlobalEntry(inputs.globalFile, kind, { load: loadFor(placement.folder, kind, inputs.home), applyTo: placement.applyTo }, inputs.home, options.dryRun === true);

        if (options.dryRun !== true) {
            recordProject(inputs.root, inputs.subject.root);
        }

        return changed;
    };

    return {
        scope,
        folder: placement.folder,
        confDir,
        envFile: path.join(placement.folder, ".env"),
        applyTo: placement.applyTo,
        ...(placement.notice === undefined ? {} : { notice: placement.notice }),
        managed: listingManaged(inputs.managedIn(confDir), ensureEntry),
        ensureEntry,
    };
}

/**
 * Managed files in an override folder: the same edits, and a write that changes a file (not a dry
 * run) lists the folder in `global.config.jsonc` too, so what was written applies.
 */
function listingManaged(inner: ConfdManaged, ensureEntry: OverrideWriteTarget["ensureEntry"]): ConfdManaged {
    const listed = async (result: ManagedEditResult, options: ManagedEditOptions | undefined): Promise<ManagedEditResult> => {
        if (result.changed && options?.dryRun !== true) {
            await ensureEntry("config");
        }

        return result;
    };

    return {
        path: (name: ManagedLayerName) => inner.path(name),
        read: (name: ManagedLayerName) => inner.read(name),
        header: (name, description) => inner.header(name, description),
        in: (directory) => inner.in(directory),
        edit: async (name, edit, options) => listed(await inner.edit(name, edit, options), options),
        set: async (name, keyPath, value, options) => listed(await inner.set(name, keyPath, value, options), options),
        delete: async (name, keyPath, options) => listed(await inner.delete(name, keyPath, options), options),
    };
}
