/**
 * The repo manifest: `sous.repo.yaml` (or `.yml`, `.json`, `.jsonc`) in a
 * repository. It is HAND-WRITTEN by the repo's maintainers and is the entry
 * point sous reads to learn what a repo publishes: where its recipe folders
 * live, and, optionally, what its namespaces are for and where its published
 * data is. It sits at the repository root, or in `.sous/` (`repo-location.ts`).
 *
 * Only `recipes` is required. Sous may also write the file whole
 * (`stringifyRepoManifest`), adding the `published:` block that embeds the
 * repository's index; comments are not kept when it does.
 *
 * The manifest is deliberately declarative and executable-free: it is data, so
 * sous can read, validate and browse it before the repository is trusted, in a
 * dry run and in `repo release --check` without executing anything. So
 * manifests are YAML or JSON only.
 */

import { z } from "zod";
import YAML from "yaml";
import {
  formatObject,
  formatVersionField,
  namespaceNameSchema,
  parseFormat,
  recipeKeySchema,
  relativePathSchema,
  repoNameSchema,
  restoreIgnored,
  sortKeysDeep,
  submissionsSchema,
  type FormatInfo,
  type IgnoredItem,
} from "./common.js";
import { INDEX_FORMAT_VERSION, publishedIndexSchema, type IndexFile } from "./index-file.js";

/** The newest repo manifest format version this Sous reads. */
export const REPO_MANIFEST_FORMAT_VERSION = 1;

/** The repo manifest's name in messages, and its version. */
export const REPO_MANIFEST_FORMAT: FormatInfo = { label: "repo manifest", version: REPO_MANIFEST_FORMAT_VERSION };

/** A namespace declaration. Namespaces group recipes and are not versioned. */
export const repoNamespaceSchema = formatObject({
  /** One-line, plain-language summary of what the namespace holds. */
  description: z.string().optional(),
});

/**
 * What the manifest says about one recipe the repository retired. The release
 * keeps every published version of a recipe no longer listed under `recipes`
 * in the index, marked retired, whether or not it has an entry here; an entry
 * names the recipes subscribers are offered in its place.
 *
 *     retired:
 *       acme/widget:
 *         replacements:
 *           - acme/gadget
 *           - https://github.com/other/recipes/tools/widget
 */
export const repoRetirementSchema = formatObject({
  /**
   * Zero or more recipes to offer in its place, each written as a `depends`
   * entry is: `namespace/recipe` in this repository, or a locator naming a
   * recipe in another repository. A recipe that moved to another repository
   * names its new home here.
   */
  replacements: z.array(z.string().trim().min(1, "must not be empty")).optional(),
});

/**
 * A recipe folder, or a glob pattern matching recipe folders, relative to the
 * repo root.
 */
const recipePathSchema = relativePathSchema("a recipe path", true);

/** The `recipes` list: one path or pattern, or a list of them, read as a list. */
const recipesSchema = z.preprocess(
  (value) => (typeof value === "string" ? [value] : value),
  z.array(recipePathSchema).superRefine((paths, ctx) => {
    const seen = new Set<string>();
    paths.forEach((entry, index) => {
      if (seen.has(entry)) {
        ctx.addIssue({
          code: "custom",
          path: [index],
          message: `the recipe path '${entry}' is listed more than once`,
        });
      }
      seen.add(entry);
    });
  })
);

/** The `index` value that says the published data is embedded under `published:`. */
export const INDEX_EMBEDDED = "embedded";

/** The `index` value that says the published data is read from the repository's tags alone. */
export const INDEX_TAGS = "tags";

/**
 * Where the repository's published data lives: `embedded`, `tags`, or the
 * path of a `.json` file relative to the repo root.
 */
export const repoIndexSettingSchema = z.union([
  z.literal(INDEX_EMBEDDED),
  z.literal(INDEX_TAGS),
  relativePathSchema("the index path").refine((value) => value.endsWith(".json"), {
    message:
      "must be 'embedded', 'tags', or the path of a '.json' file relative to the repository root",
  }),
]);

/**
 * The repo manifest schema. Only `recipes` is required.
 *
 * `name` is only a SUGGESTED short name. The short name a project actually uses
 * is recorded in its own config by `sous repo add`, which defaults to the last
 * URL segment and can be overridden, so two repos suggesting the same name
 * never collide in a project.
 */
export const repoManifestSchema = formatObject({
  formatVersion: formatVersionField(REPO_MANIFEST_FORMAT_VERSION).optional(),
  /** Suggested short name for the repo. */
  name: repoNameSchema.optional(),
  /** One-paragraph summary of the repo, shown by `sous repo list` and `sous repo search`. */
  description: z.string().optional(),
  /**
   * Where to send a contribution: a URL, or free text describing the process.
   * Surfaced when a provider does not support `sous repo submit`, so a
   * contributor is never left without a route.
   */
  contribute: z.string().min(1, "must not be empty").optional(),
  /**
   * Whether the repository's recipes take proposed changes. A recipe's own
   * `submissions` block wins over this one. `sous repo submit` warns before
   * proposing a change to a recipe that does not, and `sous repo release
   * --check` fails a pull request that changes one.
   */
  submissions: submissionsSchema.optional(),
  /**
   * Where the published data lives. Only needed for `tags` or a path; see
   * `publishedDataOf` in `repo-location.ts` for how an absent value is read.
   */
  index: repoIndexSettingSchema.optional(),
  /** Descriptions of the namespaces the repo publishes, keyed by namespace name. */
  namespaces: z.record(namespaceNameSchema, repoNamespaceSchema).optional(),
  /**
   * The recipe folders the repo publishes, each a path or a glob pattern
   * relative to the repo root; a single string is read as a list of one. Each
   * folder holds a recipe manifest (`sous.recipe.yaml` or a supported
   * variant).
   */
  recipes: recipesSchema,
  /**
   * The recipes this repository retired, keyed `namespace/recipe`, each with
   * the replacements subscribers are offered. See `repoRetirementSchema`.
   */
  retired: z.record(recipeKeySchema, repoRetirementSchema).optional(),
  /**
   * WRITTEN BY SOUS: the published data, the same as `sous.index.json` holds
   * apart from `formatVersion` and `name`. Its presence means the index is
   * embedded here.
   */
  published: publishedIndexSchema.optional(),
}).superRefine((manifest, ctx) => {
  if (manifest.published === undefined || manifest.index === undefined || manifest.index === INDEX_EMBEDDED) {
    return;
  }
  ctx.addIssue({
    code: "custom",
    path: ["published"],
    message:
      `holds published data, but 'index' says it lives ${manifest.index === INDEX_TAGS ? "in the repository's tags" : `in '${manifest.index}'`}. ` +
      `Remove the 'published' block, or remove the 'index' setting to keep the data here`,
  });
});

/** A validated repo manifest. */
export type RepoManifest = z.infer<typeof repoManifestSchema>;

/** What a validated repo manifest says about one retired recipe. */
export type RepoRetirement = z.infer<typeof repoRetirementSchema>;

/** A validated namespace declaration from a repo manifest. */
export type RepoNamespace = z.infer<typeof repoNamespaceSchema>;

/**
 * Validates a parsed repo manifest, throwing a ConfigError that names the file
 * and the path of every bad field.
 *
 * @param value - The parsed contents of the manifest file.
 * @param sourceLabel - The manifest's file path, named in error messages.
 * @param onIgnored - Receives each key and entry left out because this Sous does not know it.
 */
export function parseRepoManifest(value: unknown, sourceLabel: string, onIgnored?: (item: IgnoredItem) => void): RepoManifest {
  return parseFormat(repoManifestSchema, value, sourceLabel, REPO_MANIFEST_FORMAT, onIgnored);
}

// --- Writing ------------------------------------------------------------------------------------

/** The first line of every repo manifest sous writes. */
export const REPO_MANIFEST_HEADER = "# Note: Comments are systematically removed from this file.";

/** The line sous writes between the hand-edited fields and the `published:` block. */
export const REPO_MANIFEST_GENERATED_MARKER =
  "# Everything below is written by Sous when it publishes recipes. Do not edit it by hand.";

/** The hand-edited fields, in the order sous writes them. */
export const REPO_MANIFEST_FIELD_ORDER = [
  "formatVersion",
  "name",
  "description",
  "contribute",
  "submissions",
  "index",
  "namespaces",
  "recipes",
  "retired",
] as const;

/**
 * Writes a repo manifest whole, as YAML: the header line, the hand-edited
 * fields in `REPO_MANIFEST_FIELD_ORDER`, then any other key (an extension key
 * `x-...`, or one this Sous does not know) in the order it is given, then, when
 * there is published data, the generated marker and the `published:` block
 * with its keys sorted. Any comment the file held is not kept, which the header
 * says.
 *
 * Given the manifest as it was read (`previous`, parsed but unchecked), it
 * first puts back what reading it left out (`restoreIgnored`): extension keys,
 * keys a newer Sous added, and published entries this Sous cannot read. It
 * throws `NeedsNewerSousError` when `previous` is in a newer format version.
 *
 *     # Note: Comments are systematically removed from this file.
 *     name: team-recipes
 *     recipes:
 *       - recipes/*
 *     # Everything below is written by Sous when it publishes recipes. Do not edit it by hand.
 *     published:
 *       generatedAt: ...
 *
 * @param manifest - The manifest to write.
 */
export function stringifyRepoManifest(
  written: RepoManifest & Record<`x-${string}`, unknown>,
  previous?: unknown,
  sourceLabel = `the ${REPO_MANIFEST_FORMAT.label} being replaced`
): string {
  const manifest: Record<string, unknown> & RepoManifest =
    previous === undefined ? written : restoreIgnored(repoManifestSchema, written, previous, sourceLabel, REPO_MANIFEST_FORMAT);
  const ordered = REPO_MANIFEST_FIELD_ORDER as readonly string[];
  const handEdited: Record<string, unknown> = {};
  for (const field of REPO_MANIFEST_FIELD_ORDER) {
    if (manifest[field] !== undefined) handEdited[field] = manifest[field];
  }
  for (const [key, value] of Object.entries(manifest)) {
    if (!ordered.includes(key) && key !== "published" && value !== undefined) handEdited[key] = value;
  }

  const lines = [REPO_MANIFEST_HEADER, YAML.stringify(handEdited, YAML_OPTIONS).trimEnd()];

  if (manifest.published !== undefined) {
    lines.push(
      REPO_MANIFEST_GENERATED_MARKER,
      YAML.stringify({ published: sortKeysDeep(manifest.published) }, YAML_OPTIONS).trimEnd()
    );
  }

  return lines.join("\n") + "\n";
}

/** Long strings stay on one line, so a rewrite never refolds a description. */
const YAML_OPTIONS = { lineWidth: 0 } as const;

/**
 * The embedded index of a repo manifest as a whole index file, or `undefined`
 * when the manifest holds no `published:` block.
 *
 * @param manifest - A validated repo manifest.
 * @param fallbackName - The name to use when the manifest names none.
 */
export function embeddedIndexOf(manifest: RepoManifest, fallbackName: string): IndexFile | undefined {
  if (manifest.published === undefined) return undefined;
  return {
    formatVersion: INDEX_FORMAT_VERSION,
    name: manifest.name ?? fallbackName,
    ...manifest.published,
  } as IndexFile;
}
