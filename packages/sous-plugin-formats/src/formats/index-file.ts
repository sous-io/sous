/**
 * The repo index: `sous.index.json` at a repo's root.
 *
 * The index is MACHINE-WRITTEN by `sous repo release` and committed alongside
 * the recipes it describes. It is the portable contract across providers: every
 * provider, whatever its API looks like, can hand back this one file, and it is
 * all sous needs to resolve a ref, enumerate published versions and check
 * whether a cached copy is current.
 *
 * Adding a repo fetches only this file. Nothing else is downloaded until a
 * project subscribes to something inside it.
 *
 * A key a later Sous adds is left out when it is read (`formatObject`), and an
 * entry this Sous cannot read (a namespace, a recipe, a retired recipe, a
 * version, a content item, a recommendation) is left out alone
 * (`droppableMap`, `droppableList`), so an index published by a newer Sous
 * still reads here. A release that rewrites the index passes the file it read
 * to `stringify`, which puts both back.
 *
 * A repository manifest may hold the same data itself, under `published:`
 * (`publishedIndexSchema`, read by `repo-manifest.ts`).
 */

import { z } from "zod";
import {
  contentHashSchema,
  dependencyKindSchema,
  droppableList,
  droppableMap,
  formatObject,
  formatVersionField,
  isoTimestampSchema,
  namespaceNameSchema,
  parseFormat,
  recipeKeySchema,
  refKeySchema,
  relativePathSchema,
  repoIdentitySchema,
  repoNameSchema,
  semverRangeSchema,
  semverVersionSchema,
  stringifyFormat,
  type FormatInfo,
  type IgnoredItem,
} from "./common.js";
import { requirementsSchema } from "./requirements.js";
import { variableDefinitionSchema } from "./variable-definition.js";

/** The newest repo index format version this Sous reads. */
export const INDEX_FORMAT_VERSION = 1;

/** The repo index's name in messages, and its version. */
export const INDEX_FORMAT: FormatInfo = { label: "repo index", version: INDEX_FORMAT_VERSION };

/** The namespace of a stored recipe key (`workflow/task-files` gives `workflow`). */
function namespaceOfKey(key: string): string {
  const slash = key.indexOf("/");
  return slash === -1 ? key : key.slice(0, slash);
}

/**
 * One dependency of one published version, as the release recorded it (ADR 0023).
 *
 * The entry records the range the dependency may take, never an exact version:
 * the consuming project's lockfile is the only lock. A SIBLING (a recipe in this
 * same repository) named with a range records that range; one named with no
 * range records `^<its version at release>`, the same major. A
 * CROSS-REPOSITORY dependency also carries the identity of the repository it
 * lives in, which is what a consumer needs in order to add that repository and
 * find the recipe in the store.
 *
 * An entry written before ADR 0023 records `version` instead, the exact version
 * that release resolved. A consumer reads it as `^<version>`, further limited by
 * the range in `declared` when that entry holds one.
 */
export const indexDependencySchema = formatObject({
  /**
   * The exact version an older release resolved this dependency to. Written
   * only before ADR 0023, and read as `^<version>`.
   */
  version: semverVersionSchema.optional(),
  /**
   * The range this dependency may take: the declared range, or
   * `^<the sibling's version at release>` for a sibling named with no range.
   */
  range: semverRangeSchema.optional(),
  /**
   * The canonical identity of the repository publishing it
   * (`github.com/sous-io/the-pantry`). Omitted for a sibling, which lives in
   * this same repository.
   */
  repo: repoIdentitySchema.optional(),
  /**
   * The entry of the version's manifest that brings this dependency in, exactly
   * as it was written: a recipe (`workflow/task-files`, with its range when it
   * has one), a whole namespace of this repository (`workflow`), or a locator
   * naming a recipe in another repository. When several entries cover the same
   * recipe, the one naming it wins over a namespace. Absent on an entry recorded
   * before sous described recipes in the index (ADR 0010).
   */
  declared: z.string().min(1, "must not be empty").optional(),
  /**
   * Whether that brings it in as a co-subscription (`subscribes`: its files
   * land in the project and its questions are asked) or as a build dependency
   * (`depends`: a library only); `subscribes` when any entry covering it is a
   * co-subscription. Recorded alongside `declared`.
   */
  kind: dependencyKindSchema.optional(),
}).refine((entry) => entry.version !== undefined || entry.range !== undefined, {
  message:
    "must record the range this dependency may take, or the exact version an older " +
    "release resolved it to",
});

/**
 * One recommendation of one published version, as the release settled it from
 * the manifest's `recommends` list. It is NOT a dependency, so it never sits
 * under `dependencies`: nothing fetches, resolves or pins it until a project
 * accepts it, and then it becomes that project's own subscription.
 *
 * Shaped like a retired recipe's replacement (`indexReplacementSchema`), plus
 * the range and the reason. A whole namespace is recommended by its bare name
 * as `key` (`workflow`), the same as a manifest's `subscribes` names one, and
 * carries no range.
 */
export const indexRecommendationSchema = formatObject({
  /** The recommended recipe (`namespace/recipe`) or whole namespace (`namespace`). */
  key: refKeySchema,
  /**
   * The canonical identity of the repository publishing it
   * (`github.com/acme/recipes`). Omitted for this same repository.
   */
  repo: repoIdentitySchema.optional(),
  /**
   * The entry's ref exactly as the manifest wrote it. A consumer subscribes
   * with it when the project has not added that repository yet.
   */
  declared: z.string().min(1, "must not be empty"),
  /**
   * The range a recommended recipe may take, settled the way a dependency's is:
   * the declared range, or `^<its version at release>` for a sibling named
   * with none. Absent for a namespace.
   */
  range: semverRangeSchema.optional(),
  /**
   * Why it is recommended, exactly as the manifest wrote it. A consumer trims
   * it and removes control characters before showing it.
   */
  reason: z.string().optional(),
});

/**
 * One item a published version installs into a subscriber: a skill, a memory, a prompt, a config
 * file, or an item of a kind a plugin adds. A release records one per item, so a consumer can say
 * what an update adds, changes and removes without fetching either version (ADR 0052).
 *
 * The kind is kept as a plain string, so a kind a later sous or a plugin adds never breaks this
 * reader.
 */
export const indexContentItemSchema = formatObject({
  /** The manifest's `kind` for the group it came from: `skills`, `memories`, `prompts`, `config`, or a plugin's. */
  kind: z.string().min(1, "must not be empty"),
  /**
   * The item's name: a skill's folder (or a lone file's name without its extensions), a memory's or
   * a prompt's path under its pattern's folder without its extensions, any other file's path under
   * its pattern's folder with `.tpl.` removed.
   */
  name: z.string().min(1, "must not be empty"),
  /**
   * A hash over the item's files (each one's path inside the item and its git object id), so two
   * versions' items can be told apart without their files: equal hashes mean the same files.
   */
  hash: contentHashSchema,
});

/**
 * The patterns of one copy, as a release settled them: repository-relative, any leading `..` of a
 * `relativeTo: recipe` copy already resolved. A consumer downloads what they name.
 */
export const indexCopySourceSchema = formatObject({
  /** Glob patterns naming the files, relative to the repository's root. */
  include: z.array(relativePathSchema("an include pattern", true)).min(1, "must list at least one include pattern"),
  /** Glob patterns left out, relative to the repository's root. */
  exclude: z.array(relativePathSchema("an exclude pattern", true)).optional(),
});

/**
 * The files a version's copies bring in, as a release recorded them: their hash, and the patterns
 * that name them. `sources` is a plain list, never one whose entries are left out one at a time:
 * a source left out would make the files downloaded differ from the files hashed.
 */
export const indexCopiesSchema = formatObject({
  /** The content hash of the copied files at their repository paths (the record format of `hash`). */
  hash: contentHashSchema,
  /** One entry per copy, in manifest order. */
  sources: z.array(indexCopySourceSchema).min(1, "must list at least one source"),
});

/** One published version of one recipe. */
export const indexVersionSchema = formatObject({
  /** Content hash of the recipe folder at this version, verified after every fetch. */
  hash: contentHashSchema,
  /**
   * The git tag carrying this version, shaped `namespace/recipe@version`. The
   * index's `superRefine` checks it against the key and version it sits under,
   * so a version can never point at a branch or at another recipe's tag.
   */
  tag: z.string().min(1, "must not be empty"),
  /** True when the version is a prerelease, which ranges skip unless opted in. */
  prerelease: z.boolean(),
  /**
   * True when this version is not one the repository published, but the copy of
   * the recipe that ships inside the installed sous package, folded into the
   * index in memory so it can be resolved like anything else.
   *
   * Sous never writes this onto a copy of an index it fetched; a cached index
   * stays exactly what upstream served. The field exists so that a listing can
   * say the version came packaged with sous rather than from the repository, and
   * so a reader of the stand-in index sous writes for itself can tell.
   */
  seeded: z.boolean().optional(),
  /** When the version was released. */
  releasedAt: isoTimestampSchema.optional(),
  /**
   * What this exact version depends on, recorded at release time and keyed
   * `namespace/recipe`: the repository each dependency comes from, how it was
   * declared, and the range it may take. A consumer resolves those ranges
   * together with every other holder's, and its own lockfile pins the result
   * (ADR 0023). The entry itself is frozen once published (ADR 0007).
   *
   * The field is additive: an index written before it existed still parses, and
   * a consumer that finds no entry falls back to the manifest's ranges. A
   * version described in full (ADR 0010) carries this field even when it is
   * empty, so "depends on nothing" and "not recorded" read differently.
   */
  dependencies: z.record(recipeKeySchema, indexDependencySchema).optional(),
  /**
   * The variable definitions this version's manifest publishes, in manifest
   * order: the questions subscribing to it asks. An empty list means it asks
   * none; an absent field means the release that recorded the version did not
   * record them (a release made before ADR 0010), and only the recipe's own
   * files can say.
   */
  variables: z.array(variableDefinitionSchema).optional(),
  /**
   * The version's manifest `depends` and `subscribes` lists, exactly as
   * written, so a consumer walks a recipe whose files it has not fetched the
   * same way it walks its manifest: a namespace still expands to what the
   * namespace holds, including a namespace of another repository, which no
   * key of `dependencies` can record. Written, even when empty, beside
   * `variables`; absent on a version recorded before ADR 0010. Kept as plain
   * strings, so a ref form a later sous accepts never breaks this reader.
   */
  depends: z.array(z.string().min(1, "must not be empty")).optional(),
  subscribes: z.array(z.string().min(1, "must not be empty")).optional(),
  /**
   * The recipes and namespaces this version recommends, settled at release, in
   * manifest order; see `indexRecommendationSchema`. Written, even when empty,
   * beside `depends` and `subscribes`, so "recommends nothing" and "not
   * recorded" read differently; absent on a version released by a sous that
   * predates recommendations.
   */
  recommends: droppableList(indexRecommendationSchema).optional(),
  /**
   * What this version installs into a subscriber, one entry per item, ordered by kind then name;
   * see `indexContentItemSchema`. An empty list means it installs nothing; an absent field means
   * the release that recorded the version predates contents (sous 1.6.0), so an update to or from
   * it cannot say which items changed.
   */
  contents: droppableList(indexContentItemSchema).optional(),
  /**
   * The format version of this version's manifest (its `formatVersion`). Absent means 1; a
   * release writes it only when it is more than 1. A consumer that reads an older Recipe Manifest
   * Format leaves a version with a newer one out of what it chooses from, without downloading it.
   */
  manifestFormatVersion: z
    .number({ error: "must be a format version: a whole number, 1 or more" })
    .int("must be a format version: a whole number, 1 or more")
    .min(1, "must be a format version: a whole number, 1 or more")
    .optional(),
  /**
   * The version's manifest `requires` block, unchanged: the Sous versions and the Sous plugins it
   * needs. Absent when the manifest states none. A consumer whose Sous is outside `requires.sous`
   * leaves the version out of what it chooses from.
   */
  requires: requirementsSchema.optional(),
  /**
   * The files the version's manifest `copies` bring in from elsewhere in the repository; see
   * `indexCopiesSchema`. Absent when the manifest has no copies, and on a version released by a
   * Sous that predates copies (1.8.0), which a consumer builds without the copied files. `hash`
   * above stays the hash of the recipe folder alone.
   */
  copies: indexCopiesSchema.optional(),
});

/** One recipe, with every version the repo publishes of it. */
export const indexRecipeSchema = formatObject({
  /** The recipe folder, relative to the repo root. */
  path: relativePathSchema("a recipe path"),
  /** One-paragraph summary, copied from the recipe manifest at release time. */
  description: z.string().optional(),
  /** Every published version, keyed by the exact version string. */
  versions: droppableMap(semverVersionSchema, indexVersionSchema)
    .refine((versions) => Object.keys(versions).length > 0, {
      message: "must list at least one published version",
    }),
});

/**
 * One replacement a repository suggests for a recipe it retired, as the
 * release settled it from the `retired` block of `sous.repo.yaml`.
 */
export const indexReplacementSchema = formatObject({
  /** The replacement's stored key, `namespace/recipe`. */
  key: recipeKeySchema,
  /**
   * The canonical identity of the repository publishing it
   * (`github.com/acme/recipes`). Omitted for a recipe in this same repository.
   */
  repo: repoIdentitySchema.optional(),
  /**
   * The entry exactly as `sous.repo.yaml` wrote it: a recipe of this
   * repository (`acme/gadget`), or a locator naming a recipe in another one.
   * A consumer subscribes with it when the project has not added that
   * repository yet.
   */
  declared: z.string().min(1, "must not be empty"),
});

/**
 * A recipe the repository no longer publishes. Every version it published is
 * kept, exactly as it was, so a project whose lockfile pins one still restores
 * on a fresh machine (the tags are never deleted). It sits under the index's
 * own `retired` key, never under `recipes`, so nothing resolves a namespace or
 * a new subscription to it, and a sous that predates `retired` ignores it.
 */
export const indexRetiredRecipeSchema = formatObject({
  /** The recipe folder at its last published version, relative to the repo root. */
  path: relativePathSchema("a recipe path"),
  /** Its summary, as the last release that published it recorded it. */
  description: z.string().optional(),
  /**
   * The recipes the repository suggests in its place, in the order
   * `sous.repo.yaml` lists them. Absent or empty when it suggests none. A
   * recipe that moved to another repository is a retired recipe whose
   * replacement lives there.
   */
  replacements: z.array(indexReplacementSchema).optional(),
  /** Every version it published, keyed by the exact version string. */
  versions: droppableMap(semverVersionSchema, indexVersionSchema)
    .refine((versions) => Object.keys(versions).length > 0, {
      message: "must list at least one published version",
    }),
});

/** One namespace declaration, copied from the repo manifest at release time. */
export const indexNamespaceSchema = formatObject({
  description: z.string().optional(),
});

/**
 * The fields of an index that say what a repository published. A separate
 * `sous.index.json` holds them beside its own `formatVersion` and `name`; a
 * repository manifest that embeds its index holds them under `published:`.
 */
const publishedShape = {
  /** When this index was generated. */
  generatedAt: isoTimestampSchema,
  /** The version of sous that generated it. */
  generator: semverVersionSchema,
  /** Every namespace the repo publishes. */
  namespaces: droppableMap(namespaceNameSchema, indexNamespaceSchema),
  /** Every recipe the repo publishes, keyed `namespace/recipe`. */
  recipes: droppableMap(recipeKeySchema, indexRecipeSchema),
  /**
   * Every recipe the repo published once and no longer does, keyed
   * `namespace/recipe`. Absent when it retired none. A key is never under both
   * `recipes` and `retired`.
   */
  retired: droppableMap(recipeKeySchema, indexRetiredRecipeSchema).optional(),
};

/** What `checkPublishedEntries` reads of an index or a `published:` block. */
interface PublishedEntries {
  namespaces: Record<string, unknown>;
  recipes: Record<string, { versions: Record<string, { tag: string }> }>;
  retired?: Record<string, { versions: Record<string, { tag: string }> }> | undefined;
}

/** The checks across fields that every index, separate or embedded, must pass. */
function checkPublishedEntries(index: PublishedEntries, ctx: z.RefinementCtx): void {
  // A recipe whose namespace is not declared could never be resolved, so a
  // release that produced one is broken; say which recipe and which namespace.
  for (const key of Object.keys(index.recipes)) {
    const namespace = namespaceOfKey(key);
    if (!Object.hasOwn(index.namespaces, namespace)) {
      ctx.addIssue({
        code: "custom",
        path: ["recipes", key],
        message:
          `belongs to the namespace '${namespace}', which this index does not ` +
          `declare under 'namespaces'`,
      });
    }
  }

  // A version's tag is what the provider fetches, so a tag that does not
  // name this exact recipe and version is a version pointing somewhere else.
  // Nothing on the consumer side could otherwise tell: an index publishing
  // `1.0.0` with `tag: "main"` would hand `git clone --branch main` a moving
  // target, whose content changes on every push and whose pinned hash then
  // simply starts failing. Sous writes these tags itself, so requiring the
  // shape it writes costs a correct index nothing.
  const sections = [
    ["recipes", index.recipes],
    ["retired", index.retired ?? {}],
  ] as const;
  for (const [section, entries] of sections) {
    for (const [key, recipe] of Object.entries(entries)) {
      for (const [version, published] of Object.entries(recipe.versions)) {
        const expected = `${key}@${version}`;
        if (published.tag === expected) continue;
        ctx.addIssue({
          code: "custom",
          path: [section, key, "versions", version, "tag"],
          message:
            `is '${published.tag}', but a published version's tag names the recipe and ` +
            `the version it carries, so this one must be '${expected}'`,
        });
      }
    }
  }

  // A recipe is published or retired, never both: a consumer would not know
  // which entry answers for it.
  for (const key of Object.keys(index.retired ?? {})) {
    if (!Object.hasOwn(index.recipes, key)) continue;
    ctx.addIssue({
      code: "custom",
      path: ["retired", key],
      message: `is also listed under 'recipes'; a recipe is either published or retired`,
    });
  }
}

/** The repo index schema. */
export const indexFileSchema = formatObject({
  /**
   * A plain-language note about where this copy of the index came from. JSON
   * has no comment syntax and an index is machine-written, so this is the one
   * place a writer can say something to whoever opens the file. Sous ignores
   * the value everywhere except one place: the seed index it writes for its
   * own built-in repository carries `SEED_INDEX_COMMENT`, which is how a
   * later run recognizes its own placeholder and is willing to replace it.
   */
  $comment: z.string().optional(),
  formatVersion: formatVersionField(INDEX_FORMAT_VERSION),
  /** The repo's suggested short name, copied from its manifest. */
  name: repoNameSchema,
  ...publishedShape,
}).superRefine(checkPublishedEntries);

/**
 * The `published:` block of a repository manifest that embeds its index: the
 * same data as `sous.index.json`, without `formatVersion` and `name`, which
 * the manifest itself holds.
 */
export const publishedIndexSchema = formatObject(publishedShape).superRefine(checkPublishedEntries);

/** A validated `published:` block. */
export type PublishedIndex = z.infer<typeof publishedIndexSchema>;

/** A validated repo index. */
export type IndexFile = z.infer<typeof indexFileSchema>;

/** One recipe entry in a repo index. */
export type IndexRecipe = z.infer<typeof indexRecipeSchema>;

/** One published version entry in a repo index. */
export type IndexVersion = z.infer<typeof indexVersionSchema>;

/** One resolved dependency of one published version. */
export type IndexDependency = z.infer<typeof indexDependencySchema>;

/** One item a published version installs. */
export type IndexContentItem = z.infer<typeof indexContentItemSchema>;

/** One recommendation of one published version. */
export type IndexRecommendation = z.infer<typeof indexRecommendationSchema>;

/** One retired recipe in a repo index. */
export type IndexRetiredRecipe = z.infer<typeof indexRetiredRecipeSchema>;

/** One suggested replacement of a retired recipe. */
export type IndexReplacement = z.infer<typeof indexReplacementSchema>;

/** One namespace entry in a repo index. */
export type IndexNamespace = z.infer<typeof indexNamespaceSchema>;

/**
 * Validates a parsed repo index, throwing a ConfigError that names the file and
 * the path of every bad field.
 *
 * @param value - The parsed contents of the index file.
 * @param sourceLabel - The index's file path or URL, named in error messages.
 * @param onIgnored - Receives each key and entry left out because this Sous does not know it.
 */
export function parseIndexFile(value: unknown, sourceLabel: string, onIgnored?: (item: IgnoredItem) => void): IndexFile {
  return parseFormat(indexFileSchema, value, sourceLabel, INDEX_FORMAT, onIgnored);
}

/**
 * Serializes a repo index for writing, with every object key sorted so a
 * regenerated index produces a minimal diff. Given the index's text as it was
 * read, it keeps what that index held that this Sous does not know
 * (`stringifyFormat`).
 *
 * @param index - The index to write.
 * @param previous - The index file's text as it was read, when there was one.
 * @param sourceLabel - Its path, named in errors.
 */
export function stringifyIndexFile(index: IndexFile, previous?: string, sourceLabel?: string): string {
  return stringifyFormat(indexFileSchema, INDEX_FORMAT, index, previous, sourceLabel);
}
