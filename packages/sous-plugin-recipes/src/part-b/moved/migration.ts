/**
 * The migration that moves a project off `sous-recipes`, which stopped being built in when its
 * recipes moved to `the-pantry` and `core` moved to `sous` (the table in `moved.ts`).
 *
 * The lockfile:
 *
 * - each entry pinned from `sous-recipes` is pinned again from `the-pantry`, under the same key, at
 *   the newest version `the-pantry` publishes (the one after the latest `sous-recipes` published),
 *   with its hash;
 * - the `core/sous-skills` entry is dropped; the next build pins it from `sous` at the running
 *   version.
 *
 * Every config file written as data, in `.sous/` and `.sous/conf.d/` (edited surgically, so
 * comments and layout stay):
 *
 * - `repos.sous-recipes.enabled: false` stays, and `repos.the-pantry.enabled: false` is added
 *   beside it, so a project that had switched the official repository off keeps it off;
 * - `repos.sous.enabled: false` is removed: the sous repository cannot be switched off;
 * - a `varMappings` target naming `sous-recipes:` names `the-pantry:` (`sous:` for the core recipe);
 * - a subscription to a recipe that was pinned from `sous-recipes`, whose range allows no version
 *   `the-pantry` publishes (an exact pin such as `1.2.0`), is raised to the new version (`1.2.1`).
 *   A range that still allows it (`^1.2.0`) is left alone.
 *
 * Reading `the-pantry`'s published data needs the network, once; offline the migration fails and
 * says so, and the command it ran before fails with it (or, under `--skip-failed-migrations`, runs
 * without it, and tries again next time). A project with nothing from `sous-recipes` reads nothing.
 * Running it again finds nothing to change.
 */

import fs from "node:fs";
import path from "node:path";
import { isJsonObject, parseDocument, type DocumentFormat, type JsonObject } from "@sous-io/sous-lib-documents";
import { SousError, type Context } from "@sous-io/sous-plugin-api";
import type { IndexFile, Lockfile } from "@sous-io/sous-plugin-formats/types";
import type { MigrationDefinition, MigrationOutcome } from "@sous-io/sous-plugin-migrations/types";
import type { RepoEntry } from "../../types.js";
import { PANTRY_REPO_IDENTITY, PANTRY_REPO_NAME, PANTRY_REPO_URL, RETIRED_OFFICIAL_REPO_NAME, SOUS_REPO_NAME } from "../constants.js";
import { messageOf } from "../support.js";
import { MOVED_REPOSITORIES, movedLockRepos, movedMappingTarget, movedTo, moveLockfile, raisedRange } from "./moved.js";

/** The version of sous that stopped building in `sous-recipes`, whose migrations a project upgraded past it runs. */
export const MOVE_MIGRATION_VERSION = "1.3.0";

/** The config file endings this migration can edit, and the format each is parsed in. */
const DATA_ENDINGS: ReadonlyArray<readonly [string, DocumentFormat]> = [
    [".jsonc", "jsonc"],
    [".json", "json"],
    [".yaml", "yaml"],
    [".yml", "yaml"],
];

/** One config file this migration may edit. */
interface DataFile {
    readonly path: string;
    readonly format: DocumentFormat;
}

/** The project's config files written as data: the main `sous.config.*`, then each `conf.d` file, bytewise. */
function dataConfigFiles(ctx: Context): DataFile[] {
    const project = ctx.project!;
    const loader = ctx.services.has("config-files.loader") ? ctx.services.get("config-files.loader") : undefined;
    const main = loader?.findMain(project.sousDir);
    const layers = ctx.services.has("confd.files") ? ctx.services.get("confd.files").list().map((file) => file.path) : [];

    return [...(main === undefined ? [] : [main]), ...layers].flatMap((file) => {
        const ending = DATA_ENDINGS.find(([suffix]) => file.toLowerCase().endsWith(suffix));

        return ending === undefined || file.includes(".patch.") ? [] : [{ path: file, format: ending[1] }];
    });
}

/** The edits one pass over the config files would make, before anything is written. */
interface ConfigEdits {
    readonly changed: Array<{ file: DataFile; text: string }>;
    readonly details: string[];
}

/** Where `the-pantry` is read from: the config's entry (a project may point it elsewhere), else its home. */
function pantryTarget(ctx: Context): { name: string; url: string; identity: string; provider?: string } {
    const entry = ctx.config.get<RepoEntry>(`repos.${PANTRY_REPO_NAME}`);
    const url = typeof entry?.url === "string" ? entry.url : PANTRY_REPO_URL;
    let identity = PANTRY_REPO_IDENTITY;

    try {
        identity = ctx.services.get("refs.locations").identity(url) ?? identity;
    } catch {
        // A URL no host reads keeps the built-in identity; reading it then says what is wrong.
    }

    const provider = entry?.provider;

    return { name: PANTRY_REPO_NAME, url, identity, ...(provider === undefined ? {} : { provider }) };
}

/** Reads `the-pantry`'s published data upstream, or fails saying the migration needs it. */
async function readPantry(ctx: Context, target: ReturnType<typeof pantryTarget>): Promise<IndexFile> {
    try {
        return await ctx.services.get("recipes.index-cache").fetchUpstream(target);
    } catch (error) {
        // The migrations plugin reports a failed migration's message alone, so the reason is in it.
        throw new SousError(
            `Sous could not read the recipe repository '${PANTRY_REPO_NAME}' (${target.url}), which replaces '${RETIRED_OFFICIAL_REPO_NAME}', ` +
                `and moving this project's pins needs it once. ${sentenceOf(messageOf(error))} Run 'sous migrate' again once it can be reached.`,
        );
    }
}

/** Ends a message with a period, so the text after it reads as its own sentence. */
function sentenceOf(text: string): string {
    const trimmed = text.trim();

    return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * Works out the config edits: each file is parsed, edited in memory and kept only when its text
 * changed. `versions` gives the new version of each moved recipe, by key.
 */
function configEdits(files: readonly DataFile[], versions: Readonly<Record<string, string>>): ConfigEdits {
    const changed: ConfigEdits["changed"] = [];
    const details: string[] = [];
    const retiredOff = files.some((file) => switchedOff(file, RETIRED_OFFICIAL_REPO_NAME));
    const pantryOffAnywhere = files.some((file) => switchedOff(file, PANTRY_REPO_NAME));
    let pantryOffWritten = false;

    for (const file of files) {
        const text = fs.readFileSync(file.path, "utf8");
        const doc = parseDocument(text, file.format);
        const root = doc.root();
        const label = path.basename(file.path);

        // repos.sous.enabled: false: the sous repository cannot be switched off.
        const sous = root.atPath(["repos", SOUS_REPO_NAME]);

        if (sous.atPath(["enabled"]).get() === false) {
            sous.atPath(["enabled"]).delete();

            if (sous.keys().length === 0) {
                sous.delete();
            }

            details.push(`${label}: removed repos.${SOUS_REPO_NAME}.enabled: false; the sous repository cannot be switched off (to drop the core recipe, set subscriptions.core.enabled to false).`);
        }

        // repos.sous-recipes.enabled: false keeps the official repository off: the-pantry too, beside it.
        if (retiredOff && !pantryOffAnywhere && !pantryOffWritten && root.atPath(["repos", RETIRED_OFFICIAL_REPO_NAME, "enabled"]).get() === false) {
            root.atPath(["repos", PANTRY_REPO_NAME, "enabled"]).set(false);
            pantryOffWritten = true;
            details.push(`${label}: added repos.${PANTRY_REPO_NAME}.enabled: false beside repos.${RETIRED_OFFICIAL_REPO_NAME}.enabled: false, so the official recipe repository stays switched off.`);
        }

        // varMappings targets naming the old repository.
        const mappings = root.atPath(["varMappings"]);

        for (const name of mappings.keys()) {
            const target = mappings.atPath([name]).get();
            const moved = typeof target === "string" ? movedMappingTarget(target) : undefined;

            if (moved !== undefined) {
                mappings.atPath([name]).set(moved);
                details.push(`${label}: varMappings.${name} now names ${moved}.`);
            }
        }

        // An exact pin (or any range) that allows no version the new repository publishes.
        const subscriptions = root.atPath(["subscriptions"]);

        for (const key of subscriptions.keys()) {
            const version = versions[key];
            const entry = subscriptions.atPath([key]).get();

            if (version === undefined || !isJsonObject(entry) || typeof entry.range !== "string") {
                continue;
            }

            const raised = raisedRange(entry.range, version, entry.prerelease === true);

            if (raised !== undefined) {
                subscriptions.atPath([key, "range"]).set(raised);
                details.push(`${label}: subscriptions.${key}.range ${entry.range} became ${raised}, the version ${PANTRY_REPO_NAME} publishes.`);
            }
        }

        const after = doc.toString();

        if (after !== text) {
            changed.push({ file, text: after });
        }
    }

    return { changed, details };
}

/** Whether a file switches a repository off. */
function switchedOff(file: DataFile, name: string): boolean {
    try {
        const value = parseDocument(fs.readFileSync(file.path, "utf8"), file.format).value() as JsonObject | undefined;
        const repos = isJsonObject(value) ? value.repos : undefined;
        const entry = isJsonObject(repos) ? repos[name] : undefined;

        return isJsonObject(entry) && entry.enabled === false;
    } catch {
        return false;
    }
}

/** Whether a config file names the old repository anywhere this migration rewrites. */
function mentionsMoved(files: readonly DataFile[]): boolean {
    return files.some((file) => {
        const text = fs.readFileSync(file.path, "utf8");

        return MOVED_REPOSITORIES.some((moved) => text.includes(moved.from.name)) || text.includes(`"${SOUS_REPO_NAME}"`) || /\bsous\s*:/.test(text);
    });
}

/** Moves the project off the retired repository: the lockfile, then the config files. */
export async function moveOffRetiredRepositories(ctx: Context): Promise<MigrationOutcome> {
    if (ctx.project === undefined) {
        return { summary: "There is no project here." };
    }

    const lock = ctx.services.get("recipes.lock");
    const lockfile: Lockfile | undefined = lock.exists() ? lock.read() : undefined;
    const fromLock = lockfile === undefined ? new Map() : movedLockRepos(lockfile);
    const files = dataConfigFiles(ctx);

    if (fromLock.size === 0 && !mentionsMoved(files)) {
        return { summary: `Nothing in this project names '${RETIRED_OFFICIAL_REPO_NAME}'.` };
    }

    // The new home's published data is read only when a pin has to move there.
    const needsPantry =
        lockfile !== undefined &&
        Object.entries(lockfile.recipes).some(([key, entry]) => {
            const moved = fromLock.get(entry.repo);

            return moved !== undefined && movedTo(moved, key).name === PANTRY_REPO_NAME;
        });
    const pantry = pantryTarget(ctx);
    const indexes: Record<string, IndexFile | undefined> = needsPantry ? { [PANTRY_REPO_NAME]: await readPantry(ctx, pantry) } : {};
    const movedLock = lockfile === undefined ? undefined : moveLockfile(lockfile, indexes, { [PANTRY_REPO_NAME]: pantry });
    const edits = configEdits(files, movedLock?.versions ?? {});

    for (const { file, text } of edits.changed) {
        fs.writeFileSync(file.path, text, "utf8");
    }

    if (movedLock !== undefined && (movedLock.moved.length > 0 || movedLock.leftAlone.length > 0)) {
        await lock.write(movedLock.lockfile);
    }

    const details = [...(movedLock?.moved ?? []), ...(movedLock?.leftAlone ?? []), ...edits.details];

    if (details.length === 0) {
        return { summary: `Nothing in this project needed moving off '${RETIRED_OFFICIAL_REPO_NAME}'.` };
    }

    return {
        summary: `Moved this project off '${RETIRED_OFFICIAL_REPO_NAME}': its recipes now come from '${PANTRY_REPO_NAME}', and the core recipe from '${SOUS_REPO_NAME}'.`,
        details,
    };
}

/** The migration, as `sous.migrations.add` takes it. */
export const moveMigration: MigrationDefinition = {
    version: MOVE_MIGRATION_VERSION,
    id: "recipes/move-off-sous-recipes",
    description: `Move the project off '${RETIRED_OFFICIAL_REPO_NAME}': its recipes to '${PANTRY_REPO_NAME}', and the core recipe to '${SOUS_REPO_NAME}'`,
    up: (ctx) => moveOffRetiredRepositories(ctx),
};
