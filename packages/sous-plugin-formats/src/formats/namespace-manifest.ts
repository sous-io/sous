/**
 * The namespace manifest: `sous.namespace.yaml` (or `.yml`, `.json`, `.jsonc`)
 * in a folder under a project's recipe paths. It is HAND-WRITTEN, and
 * describes one namespace without a repository manifest having to declare it.
 *
 *     name: tooling
 *     description: Helpers for the team's own tools.
 *
 * Both fields are optional. `name` names the namespace the file describes; a
 * recipe below the file whose own manifest names no namespace belongs to it.
 */

import { z } from "zod";
import { extensibleObject, namespaceNameSchema, parseFormat } from "./common.js";

/** The namespace manifest schema. */
export const namespaceManifestSchema = extensibleObject({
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
 */
export function parseNamespaceManifest(value: unknown, sourceLabel: string): NamespaceManifest {
  return parseFormat(namespaceManifestSchema, value, sourceLabel, "namespace manifest");
}
