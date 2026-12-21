/**
 * The namespace manifest: `sous.namespace.yaml` (or `.yml`, `.json`, `.jsonc`)
 * in a folder under a project's recipe paths. It is HAND-WRITTEN, and
 * describes one namespace without a repository manifest having to declare it.
 *
 *     name: tooling
 *     description: Helpers for the team's own tools.
 *
 * Every field is optional; `formatVersion`, when written, says which version
 * of the format the file is. `name` names the namespace the file describes; a
 * recipe below the file whose own manifest names no namespace belongs to it.
 */

import { z } from "zod";
import { formatObject, formatVersionField, namespaceNameSchema, parseFormat, type FormatInfo, type IgnoredItem } from "./common.js";

/** The newest namespace manifest format version this Sous reads. */
export const NAMESPACE_MANIFEST_FORMAT_VERSION = 1;

/** The namespace manifest's name in messages, and its version. */
export const NAMESPACE_MANIFEST_FORMAT: FormatInfo = { label: "namespace manifest", version: NAMESPACE_MANIFEST_FORMAT_VERSION };

/** The namespace manifest schema. */
export const namespaceManifestSchema = formatObject({
  /** The format version; absent means 1. */
  formatVersion: formatVersionField(NAMESPACE_MANIFEST_FORMAT_VERSION).optional(),
  /** The namespace's name, lowercase kebab-case. */
  name: namespaceNameSchema.optional(),
  /** One-line, plain-language summary of what the namespace holds. */
  description: z.string().optional(),
});

/** A validated namespace manifest. */
export type NamespaceManifest = z.infer<typeof namespaceManifestSchema>;

/**
 * Validates a parsed namespace manifest, throwing a ConfigError that names the
 * file and the path of every bad field.
 *
 * @param value - The parsed contents of the manifest file.
 * @param sourceLabel - The manifest's file path, named in error messages.
 * @param onIgnored - Receives each key and entry left out because this Sous does not know it.
 */
export function parseNamespaceManifest(value: unknown, sourceLabel: string, onIgnored?: (item: IgnoredItem) => void): NamespaceManifest {
  return parseFormat(namespaceManifestSchema, value, sourceLabel, NAMESPACE_MANIFEST_FORMAT, onIgnored);
}
