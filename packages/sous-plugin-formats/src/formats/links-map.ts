/**
 * The links map: `sous.links.json`.
 *
 * A link redirects a repo's resolution away from the store and at a real
 * working copy on disk, which is how a maintainer edits recipes: edits happen
 * in a checkout, never in the store. `sous repo link` writes an entry;
 * `sous repo unlink` removes it and leaves the checkout in place unless asked
 * to delete one sous cloned.
 *
 * Two maps are read: the project's `.sous/sous.links.json` and the machine-wide
 * `$SOUS_HOME/sous.links.json`, with the project map winning on conflict. The
 * file is MACHINE-WRITTEN and machine-local; it is never committed, because a
 * link bypasses versions, the lockfile and freshness checks, and those bypasses
 * belong to one person's machine rather than to the team.
 */

import { z } from "zod";
import {
  absolutePathSchema,
  droppableMap,
  formatObject,
  formatVersionField,
  isoTimestampSchema,
  parseFormat,
  repoNameSchema,
  stringifyFormat,
  type FormatInfo,
  type IgnoredItem,
} from "./common.js";

/** The newest links map format version this Sous reads. */
export const LINKS_MAP_FORMAT_VERSION = 1;

/** The links map's name in messages, and its version. */
export const LINKS_MAP_FORMAT: FormatInfo = { label: "links map", version: LINKS_MAP_FORMAT_VERSION };

/** How the linked working copy came to exist. */
export const LINK_ORIGINS = ["clone", "path"] as const;

/** One linked repo. */
export const repoLinkSchema = formatObject({
  /** Absolute path to the working copy sous reads instead of the store. */
  path: absolutePathSchema,
  /** When the link was created. */
  linkedAt: isoTimestampSchema,
  /**
   * Whether sous cloned the working copy itself ('clone') or was pointed at an
   * existing checkout ('path'). Unlinking leaves either in place unless
   * `--remove` is passed, and even then only a 'clone' is ever deleted: a
   * 'path' checkout belongs to whoever linked it.
   */
  origin: z.enum(LINK_ORIGINS),
});

/** The links map schema. */
export const linksMapSchema = formatObject({
  formatVersion: formatVersionField(LINKS_MAP_FORMAT_VERSION),
  /** Every linked repo, keyed by the repo's configured short name. */
  links: droppableMap(repoNameSchema, repoLinkSchema),
});

/** A validated links map. */
export type LinksMap = z.infer<typeof linksMapSchema>;

/** One validated link entry. */
export type RepoLink = z.infer<typeof repoLinkSchema>;

/** How the linked working copy came to exist. */
export type LinkOrigin = (typeof LINK_ORIGINS)[number];

/**
 * Validates a parsed links map, throwing a ConfigError that names the file and
 * the path of every bad field.
 *
 * @param value - The parsed contents of the links file.
 * @param sourceLabel - The links file's path, named in error messages.
 * @param onIgnored - Receives each key and entry left out because this Sous does not know it.
 */
export function parseLinksMap(value: unknown, sourceLabel: string, onIgnored?: (item: IgnoredItem) => void): LinksMap {
  return parseFormat(linksMapSchema, value, sourceLabel, LINKS_MAP_FORMAT, onIgnored);
}

/** An empty links map, for a project or machine with nothing linked. */
export function createEmptyLinksMap(): LinksMap {
  return { formatVersion: LINKS_MAP_FORMAT_VERSION, links: {} };
}

/**
 * Serializes a links map for writing, with keys sorted. Given the map's text as
 * it was read, it keeps what that file held that this Sous does not know
 * (`stringifyFormat`).
 *
 * @param map - The links map to write.
 * @param previous - The file's text as it was read, when there was one.
 * @param sourceLabel - Its path, named in errors.
 */
export function stringifyLinksMap(map: LinksMap, previous?: string, sourceLabel?: string): string {
  return stringifyFormat(linksMapSchema, LINKS_MAP_FORMAT, map, previous, sourceLabel);
}

/**
 * Merges a machine-wide links map with a project's, with the project's entries
 * winning, which is the precedence `sous repo link` documents.
 *
 * @param global - The machine-wide map, or undefined when there is none.
 * @param project - The project's map, or undefined when there is none.
 */
export function mergeLinksMaps(
  global: LinksMap | undefined,
  project: LinksMap | undefined
): Record<string, RepoLink> {
  return { ...(global?.links ?? {}), ...(project?.links ?? {}) };
}
