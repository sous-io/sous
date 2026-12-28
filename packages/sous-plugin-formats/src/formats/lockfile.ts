/**
 * The project lockfile: `.sous/sous.lock.json`, committed to the project.
 *
 * The lockfile is MACHINE-WRITTEN and records the exact version and content
 * hash of everything a project currently uses, so a fresh clone restores
 * deterministically with no prompts and no version drift. Together with repo
 * trust it is the supply-chain defense: nothing new enters a project except
 * through an explicit, visible change to these files.
 *
 * A repository appears twice over: the project's own short name is the key of
 * the `repos` map and is what every recipe entry and every message names, while
 * the entry's `identity` is what the machine-wide store is keyed by.
 *
 * `requestedBy` is what makes removal safe. Every entry lists who holds it, the
 * literal string `project` for something the project subscribed to directly and
 * a recipe key for something pulled in as a dependency. Unsubscribing removes
 * one holder; the entry itself goes only when the last holder does.
 *
 * `pins` holds the versions pinned for one holder alone (ADR 0023, decision 4).
 * A recipe a holder reaches only through `depends` adds no files to the project,
 * so a holder whose range does not allow the shared `version` gets a version of
 * its own, keyed by the holder's recipe key. Every holder in `pins` is also in
 * `requestedBy`; a holder not in `pins` uses `version`. An entry without
 * per-holder pins has no `pins` key at all, so such a lockfile reads the same as
 * before.
 *
 * `migratedVersion` is the version of sous whose migrations the project last
 * ran. It lives here because the lockfile is committed, so a migration runs once
 * for the project, not once per developer.
 *
 * A key this Sous does not know is left out when the file is read, and an entry
 * of `repos`, `recipes` or `pins` it cannot read is left out alone; a rewrite
 * that passes the file it read to `stringify` puts both back.
 */

import { z } from "zod";
import {
  contentHashSchema,
  droppableMap,
  formatObject,
  formatVersionField,
  parseFormat,
  recipeKeySchema,
  repoIdentitySchema,
  repoNameSchema,
  repoUrlSchema,
  semverVersionSchema,
  stringifyFormat,
  type FormatInfo,
  type IgnoredItem,
  DEPENDENCY_KINDS,
  type DependencyKind,
} from "./common.js";

/** The newest lockfile format version this Sous reads. */
export const LOCKFILE_FORMAT_VERSION = 1;

/** The lockfile's name in messages, and its version. */
export const LOCKFILE_FORMAT: FormatInfo = { label: "lockfile", version: LOCKFILE_FORMAT_VERSION };

/** The literal `requestedBy` holder meaning "the project subscribed to this directly". */
export const PROJECT_HOLDER = "project";

/** How a locked recipe entered the project: the dependency kinds every format shares. */
export const LOCK_KINDS = DEPENDENCY_KINDS;

/**
 * One repository the lockfile describes. An older file may lack `identity`; the
 * parser leaves it missing, and `recipes.lock` fills it in after parsing, so
 * this module never needs a provider.
 */
export const lockedRepoSchema = formatObject({
  url: repoUrlSchema,
  identity: repoIdentitySchema.optional(),
  indexHash: contentHashSchema.optional(),
});

/** A version of a recipe pinned for one holder alone. */
export const lockedPinSchema = formatObject({
  /** The exact version pinned for the holder. */
  version: semverVersionSchema,
  /** Content hash of that version, verified against the store after every fetch. */
  hash: contentHashSchema,
});

/** One locked recipe. */
export const lockedRecipeSchema = formatObject({
  /** The short name of the repo it came from; must appear under `repos`. */
  repo: repoNameSchema,
  /** The exact version resolved. */
  version: semverVersionSchema,
  /** Content hash of that version, verified against the store after every fetch. */
  hash: contentHashSchema,
  /**
   * Who holds this entry: `project` for a direct subscription, or the ref key of
   * a recipe that requires it. Used to refcount removal.
   */
  requestedBy: z
    .array(z.string().min(1, "must not be empty"))
    .min(1, "must name at least one holder"),
  /** Whether the holder relationship is a co-subscription or a build dependency. */
  kind: z.enum(LOCK_KINDS),
  /**
   * Versions pinned for one holder alone, keyed by the holder's recipe key: a
   * holder whose range does not allow `version`, of a recipe it reaches only
   * through `depends`.
   */
  pins: droppableMap(recipeKeySchema, lockedPinSchema).optional(),
});

/** The lockfile schema. */
export const lockfileSchema = formatObject({
    formatVersion: formatVersionField(LOCKFILE_FORMAT_VERSION),
    /** Every repo the locked recipes came from, keyed by short name. */
    repos: droppableMap(repoNameSchema, lockedRepoSchema),
    /** Every locked recipe, keyed `namespace/recipe`. */
    recipes: droppableMap(recipeKeySchema, lockedRecipeSchema),
    /**
     * The version of sous whose migrations this project last ran (`sous doctor`, `sous upgrade`).
     * Every migration of a later version is pending. Missing from a lockfile written before
     * migrations existed, whose project therefore has every migration pending.
     */
    migratedVersion: semverVersionSchema.optional(),
    /**
     * Only in an override lockfile, which pins what only override files subscribe to and lives
     * outside the project: the project root whose pins it holds.
     */
    project: z.string().min(1, "must not be empty").optional(),
  })
  .superRefine((lock, ctx) => {
    // A recipe pointing at a repo the lockfile does not describe cannot be
    // restored, so name the pair rather than failing later at fetch time.
    for (const [key, entry] of Object.entries(lock.recipes)) {
      if (!Object.hasOwn(lock.repos, entry.repo)) {
        ctx.addIssue({
          code: "custom",
          path: ["recipes", key, "repo"],
          message:
            `names the repo '${entry.repo}', which this lockfile does not describe ` +
            `under 'repos'`,
        });
      }

      // A pin for a holder that does not hold the entry would outlive it.
      for (const holder of Object.keys(entry.pins ?? {})) {
        if (!entry.requestedBy.includes(holder)) {
          ctx.addIssue({
            code: "custom",
            path: ["recipes", key, "pins", holder],
            message: `pins a version for '${holder}', which is not listed in 'requestedBy'`,
          });
        }
      }
    }
  });

/** A validated lockfile. */
export type Lockfile = z.infer<typeof lockfileSchema>;

/** One locked repo entry. */
export type LockedRepo = z.infer<typeof lockedRepoSchema>;

/** One locked recipe entry. */
export type LockedRecipe = z.infer<typeof lockedRecipeSchema>;

/** A version pinned for one holder alone. */
export type LockedPin = z.infer<typeof lockedPinSchema>;

/** How a locked recipe entered the project. */
export type LockKind = DependencyKind;

/**
 * Validates a parsed lockfile, throwing a ConfigError that names the file and
 * the path of every bad field.
 *
 * @param value - The parsed contents of the lockfile.
 * @param sourceLabel - The lockfile's path, named in error messages.
 * @param onIgnored - Receives each key and entry left out because this Sous does not know it.
 */
export function parseLockfile(value: unknown, sourceLabel: string, onIgnored?: (item: IgnoredItem) => void): Lockfile {
  return parseFormat(lockfileSchema, value, sourceLabel, LOCKFILE_FORMAT, onIgnored);
}

/** An empty lockfile, for a project that has locked nothing yet. */
export function createEmptyLockfile(): Lockfile {
  return { formatVersion: LOCKFILE_FORMAT_VERSION, repos: {}, recipes: {} };
}

/**
 * Serializes a lockfile for writing, with every object key sorted so the
 * committed file changes only when its content genuinely does. Given the
 * lockfile's text as it was read, it keeps what that file held that this Sous
 * does not know (`stringifyFormat`).
 *
 * @param lockfile - The lockfile to write.
 * @param previous - The lockfile's text as it was read, when there was one.
 * @param sourceLabel - Its path, named in errors.
 */
export function stringifyLockfile(lockfile: Lockfile, previous?: string, sourceLabel?: string): string {
  return stringifyFormat(lockfileSchema, LOCKFILE_FORMAT, lockfile, previous, sourceLabel);
}
