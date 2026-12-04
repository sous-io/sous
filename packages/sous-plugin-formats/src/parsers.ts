/**
 * The format parsers as services: each wraps one zod schema from `./formats/` in the
 * `FormatParser` shape the contract names.
 */

import type { z } from "zod";
import { checkFormat, parseFormat, stableJsonStringify } from "./formats/common.js";
import { indexFileSchema } from "./formats/index-file.js";
import { linksMapSchema, createEmptyLinksMap } from "./formats/links-map.js";
import { createEmptyLockfile, lockfileSchema } from "./formats/lockfile.js";
import {
  createRecipeManifestSchema,
  RECIPE_MANIFEST_LABEL,
  type DependencyRefChecker,
} from "./formats/recipe-manifest.js";
import { embeddedIndexOf, repoManifestSchema, stringifyRepoManifest } from "./formats/repo-manifest.js";
import { namespaceManifestSchema } from "./formats/namespace-manifest.js";
import { storeEntrySchema } from "./formats/store-entry.js";
import { variableDefinitionSchema } from "./formats/variable-definition.js";
import {
  INDEX_FILENAME,
  LINKS_FILENAME,
  LOCKFILE_FILENAME,
  STORE_ENTRY_FILENAME,
} from "./formats/common.js";
import type {
  FormatParser,
  IndexFile,
  LinksMap,
  Lockfile,
  NamespaceManifest,
  RecipeManifest,
  RepoManifest,
  RepoManifestFormat,
  StoreEntry,
  VariableDefinition,
  WritableFormatParser,
} from "./types.js";

/**
 * Wraps a schema as a `FormatParser`; `T` is the contract type the schema's output is read as.
 * `unknownKeys` says how a key outside the schema is treated (`ParseFormatOptions`).
 */
function readOnly<T>(
  label: string,
  schema: z.ZodType,
  fileName?: string,
  unknownKeys: "refuse" | "warn" = "refuse"
): FormatParser<T> {
  return {
    label,
    ...(fileName === undefined ? {} : { fileName }),
    parse: (value, sourceLabel, onWarning) =>
      parseFormat(schema, value, sourceLabel, label, {
        unknownKeys,
        ...(onWarning === undefined ? {} : { onWarning }),
      }) as T,
    check: (value, sourceLabel) => {
      const result = checkFormat(schema, value, { unknownKeys, sourceLabel, formatLabel: label });
      if (result.issues !== undefined) return { issues: [`Invalid ${label} at ${sourceLabel}:`, ...result.issues] };
      return result.warnings === undefined
        ? { value: result.value as T }
        : { value: result.value as T, warnings: result.warnings };
    },
  };
}

/** Wraps a schema as a `WritableFormatParser`: stable JSON out, sorted keys and a trailing newline. */
function writable<T>(label: string, schema: z.ZodType, fileName: string, empty: () => T): WritableFormatParser<T> {
  return { ...readOnly<T>(label, schema, fileName), stringify: stableJsonStringify, empty };
}

/** `formats.lockfile`. */
export const lockfileFormat = writable<Lockfile>(
  "lockfile",
  lockfileSchema,
  LOCKFILE_FILENAME,
  createEmptyLockfile as () => Lockfile
);

/** `formats.links-map`. */
export const linksMapFormat = writable<LinksMap>(
  "links map",
  linksMapSchema,
  LINKS_FILENAME,
  createEmptyLinksMap as () => LinksMap
);

/** `formats.index-file`. An empty index has no name or generator; it is a starting point to fill in. */
export const indexFileFormat = writable<IndexFile>("index file", indexFileSchema, INDEX_FILENAME, () => ({
  formatVersion: 1,
  name: "",
  generatedAt: new Date(0).toISOString(),
  generator: "",
  namespaces: {},
  recipes: {},
}));

/** `formats.store-entry`. An empty entry holds blank fields to fill in. */
export const storeEntryFormat = writable<StoreEntry>("store entry", storeEntrySchema, STORE_ENTRY_FILENAME, () => ({
  formatVersion: 1,
  repo: "",
  namespace: "",
  name: "",
  version: "",
  hash: `sha256-${"0".repeat(64)}`,
  fetchedAt: new Date(0).toISOString(),
  lastAccessAt: new Date(0).toISOString(),
  sizeBytes: 0,
}));

/** `formats.repo-manifest`: read as any parser is, written whole as YAML. */
export const repoManifestFormat: RepoManifestFormat = {
  ...readOnly<RepoManifest>("repo manifest", repoManifestSchema),
  stringify: (manifest) => stringifyRepoManifest(manifest as never),
  embeddedIndex: (manifest, fallbackName) =>
    embeddedIndexOf(manifest as never, fallbackName) as IndexFile | undefined,
};

/** `formats.namespace-manifest`. */
export const namespaceManifestFormat = readOnly<NamespaceManifest>("namespace manifest", namespaceManifestSchema);

/** `formats.variable-definition`. */
export const variableDefinitionFormat = readOnly<VariableDefinition>(
  "variable definition",
  variableDefinitionSchema
);

/**
 * `formats.recipe-manifest`, with the given check for the refs in `depends`, `subscribes` and
 * `recommends` (`refs.resolver`'s manifest parse, when the plugin has it). A key the format does
 * not know is dropped with a warning, never refused.
 */
export function createRecipeManifestFormat(checkRef?: DependencyRefChecker): FormatParser<RecipeManifest> {
  return readOnly<RecipeManifest>(RECIPE_MANIFEST_LABEL, createRecipeManifestSchema(checkRef), undefined, "warn");
}
