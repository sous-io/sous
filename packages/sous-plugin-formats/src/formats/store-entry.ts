/**
 * The store entry marker: `.sous.entry.json`, written beside every cached
 * recipe version in the machine-wide store
 * (`$SOUS_HOME/cache/<repository identity>/<namespace>/<recipe>/<version>/`).
 *
 * The marker is MACHINE-WRITTEN and makes an entry self-describing, so the
 * store can be swept without consulting any project: `hash` is checked against
 * the lockfile before the entry is used, `sizeBytes` and `lastAccessAt` drive
 * the size-capped least-recently-used collection that `sous repo gc` performs.
 *
 * The store is disposable by design; everything in it is re-fetchable from the
 * pins in a project's lockfile.
 */

import { z } from "zod";
import {
  byteCountSchema,
  contentHashSchema,
  formatObject,
  formatVersionField,
  isoTimestampSchema,
  namespaceNameSchema,
  parseFormat,
  recipeNameSchema,
  repoIdentitySchema,
  semverVersionSchema,
  stringifyFormat,
  type FormatInfo,
  type IgnoredItem,
} from "./common.js";

/** The newest store entry marker format version this Sous reads. */
export const STORE_ENTRY_FORMAT_VERSION = 1;

/** The store entry marker's name in messages, and its version. */
export const STORE_ENTRY_FORMAT: FormatInfo = { label: "store entry marker", version: STORE_ENTRY_FORMAT_VERSION };

/** The store entry marker schema. */
export const storeEntrySchema = formatObject({
  formatVersion: formatVersionField(STORE_ENTRY_FORMAT_VERSION),
  /**
   * The canonical identity of the repository the recipe came from, such as
   * `github.com/sous-io/the-pantry`. The store is machine-wide, so it records
   * where a recipe really came from rather than what one project calls it.
   */
  repo: repoIdentitySchema,
  /** The recipe's namespace. */
  namespace: namespaceNameSchema,
  /** The recipe's name. */
  name: recipeNameSchema,
  /** The exact version cached here. */
  version: semverVersionSchema,
  /** Content hash of the cached files, verified before the entry is used. */
  hash: contentHashSchema,
  /** When the entry was fetched. */
  fetchedAt: isoTimestampSchema,
  /** When the entry was last read by a build. Drives least-recently-used collection. */
  lastAccessAt: isoTimestampSchema,
  /** Total size of the entry's files, so the store can be capped without a rescan. */
  sizeBytes: byteCountSchema,
  /**
   * A digest of the name, size and modification time of every file in the entry, taken
   * when the content hash last matched. While the files still produce this digest, the
   * entry is not re-hashed on read. Absent until the first verified read.
   */
  statFingerprint: z.string().min(1).optional(),
});

/** A validated store entry marker. */
export type StoreEntry = z.infer<typeof storeEntrySchema>;

/**
 * Validates a parsed store entry marker, throwing a ConfigError that names the
 * file and the path of every bad field.
 *
 * @param value - The parsed contents of the marker file.
 * @param sourceLabel - The marker's path, named in error messages.
 * @param onIgnored - Receives each key and entry left out because this Sous does not know it.
 */
export function parseStoreEntry(value: unknown, sourceLabel: string, onIgnored?: (item: IgnoredItem) => void): StoreEntry {
  return parseFormat(storeEntrySchema, value, sourceLabel, STORE_ENTRY_FORMAT, onIgnored);
}

/**
 * Serializes a store entry marker for writing, with keys sorted. Given the
 * marker's text as it was read, it keeps what that file held that this Sous
 * does not know (`stringifyFormat`).
 *
 * @param entry - The marker to write.
 * @param previous - The marker's text as it was read, when there was one.
 * @param sourceLabel - Its path, named in errors.
 */
export function stringifyStoreEntry(entry: StoreEntry, previous?: string, sourceLabel?: string): string {
  return stringifyFormat(storeEntrySchema, STORE_ENTRY_FORMAT, entry, previous, sourceLabel);
}

/**
 * The recipe key (`namespace/recipe`) a store entry holds.
 *
 * @param entry - A validated store entry marker.
 */
export function storeEntryKey(entry: StoreEntry): string {
  return `${entry.namespace}/${entry.name}`;
}
