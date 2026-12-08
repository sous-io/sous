/**
 * The override lockfile: the pins of the subscriptions and repositories that only override files
 * set, kept outside the project so the committed `.sous/sous.lock.json` never names them. Every
 * reader sees one lockfile, the two merged; every write splits the lockfile back into its two
 * files. Nothing here reads or writes a file.
 */

import { createHash } from "node:crypto";
import path from "node:path";
import type { BuiltConfig, JsonValue, Patch } from "@sous-io/sous-plugin-api";
import type { LockedRecipe, Lockfile } from "@sous-io/sous-plugin-formats/types";
import { isOverrideContributor, OVERRIDES_DIR_NAME } from "@sous-io/sous-plugin-overrides/types";
import { PROJECT_HOLDER } from "../constants.js";
import { sortKeys } from "../support.js";
import { emptyLockfile, keysHeldBySubscription, lockedClosure, sortRecipes, withHolders } from "./lockfile-ops.js";

/**
 * Where the override lockfile of one project lives: `$SOUS_HOME/overrides/locks/<key>.lock.json`,
 * the key being the first 16 hex digits of the SHA-256 of the project root. It sits beside the
 * override files, under `$SOUS_HOME/overrides/`, and there is one per project root rather than one
 * per override file because several override files (for every project, for this project, for this
 * checkout) can apply to one project at once, and each checkout or worktree resolves and pins on
 * its own. The file also records the root (`project`), so a stale one can be traced to its project.
 *
 * ```ts
 * overrideLockfilePath("/home/ada/.sous", "/home/ada/work/widget");
 * // "/home/ada/.sous/overrides/locks/3f1c9a0b5d2e7f41.lock.json"
 * ```
 */
export function overrideLockfilePath(sousHome: string, projectRoot: string): string {
    const key = createHash("sha256").update(path.resolve(projectRoot)).digest("hex").slice(0, 16);

    return path.join(sousHome, OVERRIDES_DIR_NAME, "locks", `${key}.lock.json`);
}

/**
 * Whether only override files set `<top>.<key>` (`subscriptions.<key>` or `repos.<name>`): at least
 * one layer sets it, and every layer that does comes from an override contributor. A layer that
 * deletes it, or sets `<top>` whole without it, does not count.
 *
 * ```ts
 * setOnlyByOverrides(ctx.config, "subscriptions", "workflow/task-files"); // true when only an override subscribes
 * ```
 */
export function setOnlyByOverrides(config: Pick<BuiltConfig, "layers">, top: string, key: string): boolean {
    const setters = config.layers([top, key]).filter((layer) => setsKey(layer.patch, top, key));

    return setters.length > 0 && setters.every((layer) => isOverrideContributor(layer.contributor));
}

/** Whether a patch `layers([top, key])` returned sets something at or under `<top>.<key>`. */
function setsKey(patch: Patch, top: string, key: string): boolean {
    if (patch.op === "deleteKey" || patch.op === "removeIndex") {
        return false;
    }

    // A patch on the root sets `top` whole: it sets the key only when the value holds it.
    if (patch.path === "") {
        return patch.op === "setKey" && patch.key === top && holdsKey(patch.value, key);
    }

    return true;
}

/** Whether a value is an object with the key. */
function holdsKey(value: JsonValue, key: string): boolean {
    return typeof value === "object" && value !== null && !Array.isArray(value) && Object.hasOwn(value, key);
}

/** Which side of the config set each subscription and repository a lockfile pins. */
export interface LockSides {
    /** The stored keys (`namespace` or `namespace/recipe`) of subscriptions a project file sets, switched on or off. */
    readonly projectSubscriptions: readonly string[];
    /** The stored keys of subscriptions only override files set. */
    readonly overrideSubscriptions: readonly string[];
    /** The repositories only override files set. */
    readonly overrideRepos: readonly string[];
    /** The keys of the project's own recipes, which hold what they depend on as the project does. */
    readonly projectRecipes: readonly string[];
}

/** A lockfile split into what the project file pins and what the override lockfile pins. */
export interface SplitLockfile {
    readonly project: Lockfile;
    readonly override: Lockfile;
}

/**
 * Splits a lockfile into the project's part and the override part. A recipe goes to the project
 * lockfile when a project subscription, or one of the project's own recipes, reaches it through a
 * repository the project sets; it goes whole to the override lockfile when only override
 * subscriptions or override repositories reach it. A project entry that an override-only holder
 * also holds lists that holder in the override lockfile instead, so the committed file reads the
 * same on every machine. Anything the config does not account for stays where `previous` had it.
 *
 * ```ts
 * splitLockfile(lock, { projectSubscriptions: ["workflow/a"], overrideSubscriptions: ["tools/b"], overrideRepos: [], projectRecipes: [] }, previous);
 * // { project: { recipes: { "workflow/a": ... } }, override: { recipes: { "tools/b": ... } } }
 * ```
 */
export function splitLockfile(lock: Lockfile, sides: LockSides, previous: SplitLockfile): SplitLockfile {
    const { migratedVersion } = lock;

    if (sides.overrideSubscriptions.length === 0 && sides.overrideRepos.length === 0 && Object.keys(previous.override.recipes).length === 0) {
        return { project: withoutOverrideRoot(lock), override: emptyLockfile() };
    }

    const overrideRepos = new Set(sides.overrideRepos);
    const projectRecipes = new Set(sides.projectRecipes);
    const throughProjectRepo = (key: string): boolean => !overrideRepos.has(lock.recipes[key].repo);
    const directProject = new Set(sides.projectSubscriptions.flatMap((subscription) => keysHeldBySubscription(lock, subscription)));
    const directOverride = new Set(sides.overrideSubscriptions.flatMap((subscription) => keysHeldBySubscription(lock, subscription)));
    const heldByProjectRecipes = Object.keys(lock.recipes).filter((key) => lock.recipes[key].requestedBy.some((holder) => projectRecipes.has(holder)));
    const projectKeys = closureThrough(lock, [...directProject, ...heldByProjectRecipes].filter(throughProjectRepo), throughProjectRepo);
    const overrideKeys = new Set(lockedClosure(lock, [...directOverride, ...Object.keys(lock.recipes).filter((key) => !throughProjectRepo(key))]));
    const onlyInPreviousOverride = (key: string, holder?: string): boolean => {
        const inOverride = previous.override.recipes[key];
        const inProject = previous.project.recipes[key];

        return holder === undefined
            ? inOverride !== undefined && inProject === undefined
            : inOverride?.requestedBy.includes(holder) === true && inProject?.requestedBy.includes(holder) !== true;
    };
    const wholeOverride = new Set(Object.keys(lock.recipes).filter((key) => !projectKeys.has(key) && (overrideKeys.has(key) || onlyInPreviousOverride(key))));

    const holderInOverride = (key: string, holder: string): boolean => {
        if (holder === PROJECT_HOLDER && directProject.has(key)) {
            return false;
        }

        if (holder === PROJECT_HOLDER && directOverride.has(key)) {
            return true;
        }

        if (holder !== PROJECT_HOLDER && Object.hasOwn(lock.recipes, holder)) {
            return wholeOverride.has(holder);
        }

        if (projectRecipes.has(holder)) {
            return false;
        }

        // Nothing in the config says who this holder is: it stays where it was.
        return onlyInPreviousOverride(key, holder);
    };

    const projectRecipesOut: Record<string, LockedRecipe> = {};
    const overrideRecipesOut: Record<string, LockedRecipe> = {};

    for (const [key, entry] of Object.entries(lock.recipes)) {
        if (wholeOverride.has(key)) {
            overrideRecipesOut[key] = entry;
            continue;
        }

        if (!projectKeys.has(key)) {
            projectRecipesOut[key] = entry;
            continue;
        }

        const toOverride = entry.requestedBy.filter((holder) => holderInOverride(key, holder));

        projectRecipesOut[key] = withHolders(entry, sortKeys(entry.requestedBy.filter((holder) => !toOverride.includes(holder))));

        if (toOverride.length > 0) {
            overrideRecipesOut[key] = withHolders(entry, sortKeys(toOverride));
        }
    }

    return {
        project: { ...withRepos(lock, projectRecipesOut), ...(migratedVersion === undefined ? {} : { migratedVersion }) },
        override: withRepos(lock, overrideRecipesOut),
    };
}

/**
 * The one lockfile every reader sees: the project's, with the override lockfile's pins added. An
 * entry in both keeps the project's version and lists every holder of both, with each one's pins.
 *
 * ```ts
 * mergeLockfiles(projectLock, overrideLock).recipes["tools/b"]; // the override's pin
 * ```
 */
export function mergeLockfiles(project: Lockfile, override: Lockfile): Lockfile {
    if (Object.keys(override.recipes).length === 0) {
        return project;
    }

    const recipes: Record<string, LockedRecipe> = { ...override.recipes };

    for (const [key, entry] of Object.entries(project.recipes)) {
        const other = override.recipes[key];

        if (other === undefined) {
            recipes[key] = entry;
            continue;
        }

        const pins = { ...other.pins, ...entry.pins };

        recipes[key] = {
            ...entry,
            requestedBy: sortKeys(new Set([...entry.requestedBy, ...other.requestedBy])),
            kind: entry.kind === "subscribes" || other.kind === "subscribes" ? "subscribes" : "depends",
            ...(Object.keys(pins).length === 0 ? {} : { pins: Object.fromEntries(sortKeys(Object.keys(pins)).map((holder) => [holder, pins[holder]!])) }),
        };
    }

    const { project: _root, ...rest } = project;

    return { ...rest, repos: { ...override.repos, ...project.repos }, recipes: sortRecipes(recipes) };
}

/** Every key reached from the roots through holder lists, walking only keys `through` allows. */
function closureThrough(lock: Lockfile, roots: readonly string[], through: (key: string) => boolean): Set<string> {
    const reached = new Set(roots);
    const queue = [...reached];

    while (queue.length > 0) {
        const holder = queue.shift() as string;

        for (const [key, entry] of Object.entries(lock.recipes)) {
            if (!reached.has(key) && through(key) && entry.requestedBy.includes(holder)) {
                reached.add(key);
                queue.push(key);
            }
        }
    }

    return reached;
}

/** A lockfile of some recipes, with the repositories they use. */
function withRepos(lock: Lockfile, recipes: Record<string, LockedRecipe>): Lockfile {
    const repos: Lockfile["repos"] = {};

    for (const name of sortKeys(new Set(Object.values(recipes).map((entry) => entry.repo)))) {
        if (lock.repos[name] !== undefined) {
            repos[name] = lock.repos[name];
        }
    }

    return { formatVersion: 1, repos, recipes: sortRecipes(recipes) };
}

/** A lockfile without the `project` root an override lockfile records. */
function withoutOverrideRoot(lock: Lockfile): Lockfile {
    const { project: _root, ...rest } = lock;

    return rest;
}
