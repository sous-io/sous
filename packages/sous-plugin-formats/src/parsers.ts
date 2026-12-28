/**
 * The format parsers as services: each wraps one zod schema from `./formats/` in the
 * `FormatParser` shape the contract names. Every format reads the same way (`readFormat`).
 */

import type { z } from "zod";
import { checkFormat, parseFormat, type FormatInfo } from "./formats/common.js";
import { INDEX_FORMAT, indexFileSchema, stringifyIndexFile } from "./formats/index-file.js";
import { LINKS_MAP_FORMAT, linksMapSchema, createEmptyLinksMap, stringifyLinksMap } from "./formats/links-map.js";
import { createEmptyLockfile, LOCKFILE_FORMAT, lockfileSchema, stringifyLockfile } from "./formats/lockfile.js";
import { createRecipeManifestSchema, RECIPE_MANIFEST_FORMAT, type DependencyRefChecker } from "./formats/recipe-manifest.js";
import { embeddedIndexOf, REPO_MANIFEST_FORMAT, repoManifestSchema, stringifyRepoManifest } from "./formats/repo-manifest.js";
import { NAMESPACE_MANIFEST_FORMAT, namespaceManifestSchema } from "./formats/namespace-manifest.js";
import { STORE_ENTRY_FORMAT, storeEntrySchema, stringifyStoreEntry } from "./formats/store-entry.js";
import { VARIABLE_DEFINITION_FORMAT, variableDefinitionSchema } from "./formats/variable-definition.js";
import { INDEX_FILENAME, LINKS_FILENAME, LOCKFILE_FILENAME, STORE_ENTRY_FILENAME } from "./formats/common.js";
import { parseManifestText } from "./manifests.js";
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

/** Wraps a schema as a `FormatParser`; `T` is the contract type the schema's output is read as. */
function readOnly<T>(format: FormatInfo, schema: z.ZodType, fileName?: string): FormatParser<T> {
  return {
    label: format.label,
    ...(format.version === undefined ? {} : { version: format.version }),
    ...(fileName === undefined ? {} : { fileName }),
    parse: (value, sourceLabel, onIgnored) => parseFormat(schema, value, sourceLabel, format, onIgnored) as T,
    check: (value, sourceLabel) => {
      const result = checkFormat(schema, value, sourceLabel, format);
      if (result.issues !== undefined) return { issues: [`Invalid ${format.label} at ${sourceLabel}:`, ...result.issues] };
      return { value: result.value as T, ignored: result.ignored };
    },
  };
}

/** Wraps a schema as a `WritableFormatParser`, written by the format module's own `stringify`. */
function writable<T>(
  format: FormatInfo,
  schema: z.ZodType,
  fileName: string,
  stringify: (value: T, previous?: string, sourceLabel?: string) => string,
  empty: () => T
): WritableFormatParser<T> {
  return { ...readOnly<T>(format, schema, fileName), stringify, empty };
}

/** `formats.lockfile`. */
export const lockfileFormat = writable<Lockfile>(
  LOCKFILE_FORMAT,
  lockfileSchema,
  LOCKFILE_FILENAME,
  stringifyLockfile as (value: Lockfile, previous?: string, sourceLabel?: string) => string,
  createEmptyLockfile as () => Lockfile
);

/** `formats.links-map`. */
export const linksMapFormat = writable<LinksMap>(
  LINKS_MAP_FORMAT,
  linksMapSchema,
  LINKS_FILENAME,
  stringifyLinksMap as (value: LinksMap, previous?: string, sourceLabel?: string) => string,
  createEmptyLinksMap as () => LinksMap
);

/** `formats.index-file`. An empty index has no name or generator; it is a starting point to fill in. */
export const indexFileFormat = writable<IndexFile>(
  INDEX_FORMAT,
  indexFileSchema,
  INDEX_FILENAME,
  stringifyIndexFile as (value: IndexFile, previous?: string, sourceLabel?: string) => string,
  () => ({
    formatVersion: INDEX_FORMAT.version!,
    name: "",
    generatedAt: new Date(0).toISOString(),
    generator: "",
    namespaces: {},
    recipes: {},
  })
);

/** `formats.store-entry`. An empty entry holds blank fields to fill in. */
export const storeEntryFormat = writable<StoreEntry>(
  STORE_ENTRY_FORMAT,
  storeEntrySchema,
  STORE_ENTRY_FILENAME,
  stringifyStoreEntry as (value: StoreEntry, previous?: string, sourceLabel?: string) => string,
  () => ({
    formatVersion: STORE_ENTRY_FORMAT.version!,
    repo: "",
    namespace: "",
    name: "",
    version: "",
    hash: `sha256-${"0".repeat(64)}`,
    fetchedAt: new Date(0).toISOString(),
    lastAccessAt: new Date(0).toISOString(),
    sizeBytes: 0,
  })
);

/**
 * `formats.repo-manifest`: read as any parser is, written whole as YAML. A previous text is read by
 * the extension of `sourceLabel`, as YAML when it has none; text that does not parse gives nothing
 * back.
 */
export const repoManifestFormat: RepoManifestFormat = {
  ...readOnly<RepoManifest>(REPO_MANIFEST_FORMAT, repoManifestSchema),
  stringify: (manifest, previous, sourceLabel) => stringifyRepoManifest(manifest as never, previousManifest(previous, sourceLabel), sourceLabel),
  embeddedIndex: (manifest, fallbackName) => embeddedIndexOf(manifest as never, fallbackName) as IndexFile | undefined,
};

/** A previous manifest's text, parsed by its file's extension (YAML when it has none), or `undefined`. */
function previousManifest(previous: string | undefined, sourceLabel: string | undefined): unknown {
  if (previous === undefined) return undefined;
  const fileName = sourceLabel !== undefined && /\.(?:ya?ml|jsonc?)$/i.test(sourceLabel) ? sourceLabel : "sous.repo.yaml";
  try {
    return parseManifestText(previous, fileName);
  } catch {
    return undefined;
  }
}

/** `formats.namespace-manifest`. */
export const namespaceManifestFormat = readOnly<NamespaceManifest>(NAMESPACE_MANIFEST_FORMAT, namespaceManifestSchema);

/** `formats.variable-definition`. */
export const variableDefinitionFormat = readOnly<VariableDefinition>(VARIABLE_DEFINITION_FORMAT, variableDefinitionSchema);

/**
 * `formats.recipe-manifest`, with the given check for the refs in `depends`, `subscribes` and
 * `recommends` (`refs.resolver`'s manifest parse, when the plugin has it).
 */
export function createRecipeManifestFormat(checkRef?: DependencyRefChecker): FormatParser<RecipeManifest> {
  return readOnly<RecipeManifest>(RECIPE_MANIFEST_FORMAT, createRecipeManifestSchema(checkRef));
}
