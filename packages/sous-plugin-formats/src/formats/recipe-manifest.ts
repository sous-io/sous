/**
 * The recipe manifest: `sous.recipe.yaml` (or `.yml`, or `.json`) in each
 * recipe folder. It is HAND-WRITTEN and is the complete, executable-free
 * description of one publishable unit: what it is called, what version it is,
 * what it depends on, what files it contributes, and what variables it needs
 * answered.
 *
 * Two dependency lists exist, and they mean different things:
 *
 * - `depends` is a build dependency. The target is fetched, pinned and trust
 *   gated, and is addressable from this recipe's own files, but its files do
 *   NOT enter the subscribing project's output.
 * - `subscribes` is a co-subscription. Subscribing to this recipe subscribes
 *   the project to the target too, with full semantics: its questions run and
 *   its files DO enter the output. A curated bundle is simply a recipe made
 *   mostly of `subscribes` entries.
 *
 * A third list, `recommends`, is not a dependency: it names recipes the
 * project is OFFERED when it subscribes here, which it may accept or decline.
 * An entry is a ref, or `{ ref, reason }` to say why it is recommended;
 * `recommendationsOf` reads both forms as one shape.
 *
 * All three lists name their targets BY LOCATION:
 *
 *     workflow/sat                                  a sibling in this repository
 *     github://sous-io/the-pantry/workflow/sat      a recipe in another one
 *
 * Every other location form works too (an HTTPS or SSH URL, a browser URL); a
 * short name such as `the-pantry:` is a consuming project's own label, so it
 * never appears in a published manifest. See `RefResolverService.parse` with
 * `RefSource.Manifest`.
 */

import { z } from "zod";
import { ConfigError } from "@sous-io/sous-plugin-api";
import { compileRegexSpelling } from "@sous-io/sous-plugin-host";
import {
  droppableList,
  formatObject,
  formatVersionField,
  namespaceNameSchema,
  parseFormat,
  type FormatInfo,
  type IgnoredItem,
  recipeNameSchema,
  relativePathSchema,
  semverVersionSchema,
  submissionsSchema,
} from "./common.js";
import { variableDefinitionSchema } from "./variable-definition.js";
import { recipeHandlersSchema } from "./recipe-handlers.js";
import { requirementsSchema } from "./requirements.js";
import type { InlineContent, PathModification, RecipeCopy } from "../types.js";

// Variable definitions live in their own module, so the index can read them
// without importing the ref parser this manifest needs; they are re-exported
// here because a definition is part of the manifest.
export * from "./variable-definition.js";

// --- Dependency refs ----------------------------------------------------------------------------

/**
 * Checks one dependency ref as a manifest may write it; throws an error whose
 * message says what is wrong. `sous-plugin-formats` hands in `refs.resolver`'s
 * manifest parse, so a manifest and the rest of sous never disagree about what
 * a dependency means.
 */
export type DependencyRefChecker = (ref: string) => void;

/** A dependency in `depends` or `subscribes`, checked with the given checker. */
function dependencyRefSchema(check: DependencyRefChecker) {
  return z.string().superRefine((value, ctx) => {
    try {
      check(value);
    } catch (error) {
      ctx.addIssue({ code: "custom", message: (error as Error).message });
    }
  });
}

/** Builds a list-of-refs schema that also rejects the same target listed twice. */
function refListSchema(label: string, check: DependencyRefChecker) {
  return z.array(dependencyRefSchema(check)).superRefine((refs, ctx) => {
    const seen = new Set<string>();
    refs.forEach((entry, index) => {
      const trimmed = entry.trim();
      if (seen.has(trimmed)) {
        ctx.addIssue({
          code: "custom",
          path: [index],
          message: `'${trimmed}' is listed more than once in ${label}`,
        });
      }
      seen.add(trimmed);
    });
  });
}

// --- Recommendations ---------------------------------------------------------------------------

/** A `recommends` entry written as an object: the ref, and why it is recommended. */
function recommendationObjectSchema(check: DependencyRefChecker) {
  return formatObject({
    /** The recommended recipe or namespace, written as a `subscribes` entry would be. */
    ref: dependencyRefSchema(check),
    /** Why it is recommended, shown when the project is offered it. */
    reason: z.string().optional(),
  });
}

/**
 * One `recommends` entry as a manifest may write it: a ref, or an object with
 * the ref and an optional reason.
 */
function recommendationSchema(check: DependencyRefChecker) {
  return z.union([dependencyRefSchema(check), recommendationObjectSchema(check)], {
    error: "must be a ref, or an object with a 'ref' and an optional 'reason'",
  });
}

/**
 * The `recommends` list: the same target listed twice, in either form, is rejected. An entry this
 * Sous cannot read is left out: a recommendation is only an offer, so leaving one out removes that
 * offer and nothing else.
 */
function recommendationListSchema(check: DependencyRefChecker) {
  return droppableList(recommendationSchema(check)).superRefine((entries, ctx) => {
    const seen = new Set<string>();
    entries.forEach((entry, index) => {
      const ref = (typeof entry === "string" ? entry : entry.ref).trim();
      if (seen.has(ref)) {
        ctx.addIssue({
          code: "custom",
          path: [index],
          message: `'${ref}' is listed more than once in 'recommends'`,
        });
      }
      seen.add(ref);
    });
  });
}

/** One `recommends` entry, read as one shape whichever form the manifest wrote. */
export interface RecommendationEntry {
  /** The ref exactly as the manifest wrote it, trimmed. */
  ref: string;
  /** Why it is recommended, as written; absent when the manifest gave none. */
  reason?: string;
}

/**
 * A manifest's `recommends` list, each entry read as `{ ref, reason? }`; an
 * empty list when it has none.
 *
 * ```ts
 * recommendationsOf({ recommends: ["workflow/sat", { ref: "review", reason: "Pairs well." }] });
 * // -> [{ ref: "workflow/sat" }, { ref: "review", reason: "Pairs well." }]
 * ```
 */
export function recommendationsOf(manifest: { recommends?: ReadonlyArray<string | RecommendationEntry> | undefined }): RecommendationEntry[] {
  return (manifest.recommends ?? []).map((entry) => {
    if (typeof entry === "string") return { ref: entry.trim() };
    return entry.reason === undefined ? { ref: entry.ref.trim() } : { ref: entry.ref.trim(), reason: entry.reason };
  });
}

// --- Contents -----------------------------------------------------------------------------------

/**
 * The content kinds sous itself registers. `skills`, `memories` and `prompts`
 * are compiled or copied into the subscribing project's agent directories;
 * `config` entries name config layer files that are merged into the
 * subscriber's config.
 *
 * Kinds are OPEN: a plugin adds one with a `content-kind` entity, so the
 * schema accepts any kind name, and whether anything registered it is judged
 * once a subscriber's config is built (and, more loosely, at release).
 */
export const CONTENT_KINDS = ["skills", "memories", "prompts", "config"] as const;

/**
 * The keys that make an object a config expression (`$expr`, `$if`, `$elseif`,
 * `$else`, each optionally qualified) or a value read from a file (`$file`).
 * The exact list lives in sous-plugin-expressions; this copy only
 * lets a manifest carry them, since the manifest is evaluated as config.
 */
const EXPRESSION_KEY = /^\$(?:(?:expr|if|elseif)(?::.*)?|else|file)$/s;

/** Whether a value is an object holding at least one expression key: it is evaluated as config, later. */
export function isManifestExpression(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).some((key) => EXPRESSION_KEY.test(key))
  );
}

/** An expression object, accepted as it is wherever a manifest's `contents` takes a value. */
const expressionSchema = z.custom<ManifestExpression>(isManifestExpression, {
  message: "must be a value, or an expression object ($if, $expr, $file and the others)",
});

/** A value, or an expression that gives one when the subscriber's config is built. */
function expressible<T extends z.ZodTypeAny>(schema: T) {
  return z.union([expressionSchema, schema]);
}

/**
 * Content written in place of a file: `{ $inline: "...", path: "skills/x/SKILL.md" }`.
 * `path` is required, and is the path the content is treated as having.
 */
export const inlineContentSchema = z.strictObject({
  $inline: z.string(),
  path: relativePathSchema("the path of inline content"),
});

/** A kind name: lowercase words joined by hyphens (`skills`, `claude-code-plugin`). */
const contentKindSchema = z
  .string()
  .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/, "must be a kind name: lowercase letters, digits and hyphens");

/**
 * One group of files this recipe contributes, all of the same kind, after its
 * expressions are evaluated: what a subscriber's config holds under
 * `recipes.contents`.
 */
export const recipeContentGroupSchema = formatObject({
  /** What the files are; the plugin that registered the kind decides where they land. */
  kind: contentKindSchema,
  /** Glob patterns, relative to the recipe folder, or inline content, naming the files to contribute. */
  include: z
    .array(z.union([relativePathSchema("an include pattern", true), inlineContentSchema]))
    .min(1, "must list at least one include pattern"),
  /** Glob patterns, relative to the recipe folder, removed from the include set. */
  exclude: z.array(relativePathSchema("an exclude pattern", true)).optional(),
});

/**
 * One group as a manifest may write it: the group itself, or any of its
 * values, may be an expression, evaluated when a subscriber's config is built.
 */
export const recipeContentSchema = expressible(
  formatObject({
    kind: expressible(contentKindSchema),
    include: z
      .array(expressible(z.union([relativePathSchema("an include pattern", true), inlineContentSchema])))
      .min(1, "must list at least one include pattern"),
    exclude: expressible(z.array(expressible(relativePathSchema("an exclude pattern", true)))).optional(),
  })
);

// --- Copies -------------------------------------------------------------------------------------

/** Where a copy's `include` and `exclude` patterns start: the repository's root, or the recipe's own folder. */
export const COPY_RELATIVE_TO = ["repo", "recipe"] as const;

/**
 * A copy's `include` or `exclude` pattern: a relative glob. It may start with `..` segments, which
 * only `relativeTo: recipe` accepts (the copy's own check says so).
 */
function copyPatternSchema(label: string) {
  return relativePathSchema(label, true, { leadingParents: true });
}

/**
 * What `modifyPath` looks for: a plain string, matched only at the start of the path, or a regular
 * expression written between slashes with optional flags (`/-draft/g`). An expression that does not
 * compile is refused, naming the value.
 */
const pathFindSchema = z
  .string({ error: "must be a string, or a regular expression written between slashes, such as '/^docs\\//'" })
  .min(1, "must not be empty")
  .superRefine((value, ctx) => {
    try {
      compileRegexSpelling(value);
    } catch (error) {
      ctx.addIssue({
        code: "custom",
        message: `${JSON.stringify(value)} is written as a regular expression, but it is not a valid one: ${(error as Error).message}`,
      });
    }
  });

/**
 * The error of a union whose value failed in a branch of its own type: that branch's problem (a
 * regular expression that does not compile) rather than the union's general message. When every
 * branch refused the value's type, the general message.
 */
function unionError(general: string) {
  return (issue: { errors?: readonly (readonly UnionBranchIssue[])[] }): string => {
    const specific = (issue.errors ?? []).filter((branch) => !refusesType(branch));
    return specific.length === 1 && specific[0]!.length > 0 ? specific[0]![0]!.message : general;
  };
}

/** The part of a zod issue `unionError` reads. */
interface UnionBranchIssue {
  readonly code: string;
  readonly message: string;
  readonly path?: readonly PropertyKey[];
  readonly errors?: readonly (readonly UnionBranchIssue[])[];
}

/**
 * Whether a union branch refused the value's type itself (zod may add more problems beside that
 * one, such as a list's length checked on a string): an `invalid_type` at the value, or a union
 * there whose every branch refused it.
 */
function refusesType(branch: readonly UnionBranchIssue[]): boolean {
  return branch.some(
    (issue) =>
      (issue.path ?? []).length === 0 &&
      (issue.code === "invalid_type" || (issue.code === "invalid_union" && (issue.errors ?? []).every(refusesType)))
  );
}

/** One `modifyPath` step written as an object: what to find, and what goes in its place (default `""`). */
const pathModificationObjectSchema = formatObject({
  /** A string matched at the start of the path, or a regular expression between slashes. */
  find: pathFindSchema,
  /** What replaces the match; with a regular expression it may use captured groups (`$1`). */
  replace: z.string({ error: "must be a string" }).default(""),
});

/** One `modifyPath` step as a manifest may write it: a string, a regular expression string, or `{ find, replace? }`. */
const pathModificationStepSchema = z
  .union([pathFindSchema, pathModificationObjectSchema], {
    error: unionError("must be a string, a regular expression written between slashes, or an object with 'find' and an optional 'replace'"),
  })
  .transform((step): PathModification => (typeof step === "string" ? { find: step, replace: "" } : { find: step.find, replace: step.replace }));

/**
 * `modifyPath` as a manifest may write it: one step, or a list of steps applied in order. Read as
 * the list of `{ find, replace }` steps, whichever form was written.
 */
const modifyPathSchema = z
  .union([pathModificationStepSchema, z.array(pathModificationStepSchema).min(1, "must list at least one step")], {
    error: unionError("must be a string, a regular expression written between slashes, an object with 'find' and an optional 'replace', or a list of those"),
  })
  .transform((value): PathModification[] => (Array.isArray(value) ? value : [value]));

/**
 * One copy: files from elsewhere in the recipe's repository, brought into the recipe at
 * `destination` and treated from then on as the recipe's own files. Plain values only; the
 * manifest's `copies` refuses expressions (see `refuseCopyExpressions`).
 */
export const recipeCopySchema = formatObject({
  /** Where `include` and `exclude` start: `repo` (the repository's root, the default) or `recipe` (the recipe's folder). */
  relativeTo: z.enum(COPY_RELATIVE_TO, { error: "must be 'repo' or 'recipe'" }).default("repo"),
  /** Glob patterns naming the files to copy. */
  include: z.array(copyPatternSchema("an include pattern")).min(1, "must list at least one include pattern"),
  /** Glob patterns left out of the copy. A plain list: leaving one out would copy more. */
  exclude: z.array(copyPatternSchema("an exclude pattern")).optional(),
  /** The folder inside the recipe the files land in: a plain relative path. */
  destination: relativePathSchema("the destination"),
  /** `true` writes the files byte for byte under their own names; `false` (the default) processes them like the recipe's own files. */
  verbatim: z.boolean({ error: "must be true or false" }).default(false),
  /** Changes each file's path before it lands under `destination`, replacing the default rule. */
  modifyPath: modifyPathSchema.optional(),
}).superRefine((copy, ctx) => {
  if (copy.relativeTo === "recipe") return;

  const refuseParents = (patterns: readonly string[] | undefined, key: "include" | "exclude") => {
    patterns?.forEach((pattern, index) => {
      if (pattern === ".." || pattern.startsWith("../")) {
        ctx.addIssue({
          code: "custom",
          path: [key, index],
          message: `the pattern '${pattern}' starts with '..', which only a copy with 'relativeTo: recipe' accepts`,
        });
      }
    });
  };

  refuseParents(copy.include, "include");
  refuseParents(copy.exclude, "exclude");
});

/**
 * Refuses an expression anywhere inside `copies`: every subscriber must fetch the same files, so a
 * copy holds plain values only. The issue names where the expression is.
 */
function refuseCopyExpressions(value: unknown, ctx: z.RefinementCtx): void {
  const visit = (node: unknown, path: PropertyKey[]): void => {
    if (isManifestExpression(node)) {
      const keys = Object.keys(node).filter((key) => EXPRESSION_KEY.test(key)).map((key) => `'${key}'`).join(", ");
      ctx.addIssue({
        code: "custom",
        path,
        message:
          `holds an expression (${keys}); 'copies' takes plain values only, because every ` +
          "subscriber must fetch the same files",
      });
      return;
    }
    if (Array.isArray(node)) node.forEach((item, index) => visit(item, [...path, index]));
    else if (typeof node === "object" && node !== null) Object.entries(node).forEach(([key, item]) => visit(item, [...path, key]));
  };

  visit(value, []);
}

/**
 * The manifest's `copies` list. An expression anywhere in it refuses the manifest. Otherwise each
 * copy that fails is left out alone: it removes only the files it would bring.
 */
const recipeCopiesSchema = z.unknown().superRefine(refuseCopyExpressions).pipe(droppableList(recipeCopySchema));

// --- Edits --------------------------------------------------------------------------------------

/**
 * One declared edit to a document file, which becomes an entry of `editor.edits`: `file` and one or
 * more operation keys, or a file-less operation such as
 * `ensureDirectoryExists`. Only the outer shape is checked here; the editor
 * plugin checks the operations. An entry may be an expression.
 */
export const recipeEditSchema = expressible(
  z.record(z.string(), z.unknown()).superRefine((entry, ctx) => {
    if (entry.file !== undefined && (typeof entry.file !== "string" || entry.file.length === 0)) {
      if (!isManifestExpression(entry.file)) {
        ctx.addIssue({ code: "custom", path: ["file"], message: "must be a file path" });
      }
    }

    if (Object.keys(entry).filter((key) => key !== "file").length === 0) {
      ctx.addIssue({ code: "custom", message: "names no operation; an edit holds 'file' and at least one operation" });
    }
  })
);

// --- Recipe plugins and requirements -----------------------------------------------------------

/** The plugin a recipe ships: one bundled file, and optionally its types, loaded while the config is built. */
export const recipePluginSchema = formatObject({
  /** The bundle, relative to the recipe folder: `plugin/index.js`. */
  bundle: relativePathSchema("the plugin bundle"),
  /** Its `.d.ts`, relative to the recipe folder, copied to `.sous/types/`. */
  types: relativePathSchema("the plugin types file").optional(),
});

// --- The manifest -------------------------------------------------------------------------------

/** The newest recipe manifest format version this Sous reads. */
export const RECIPE_MANIFEST_FORMAT_VERSION = 1;

/** The recipe manifest's name in messages, and its version. */
export const RECIPE_MANIFEST_FORMAT: FormatInfo = { label: "recipe manifest", version: RECIPE_MANIFEST_FORMAT_VERSION };

/** The recipe manifest's name in messages. */
export const RECIPE_MANIFEST_LABEL = RECIPE_MANIFEST_FORMAT.label;

/**
 * Builds the recipe manifest schema around a dependency ref checker. The
 * default checker accepts any non-empty ref.
 */
export function createRecipeManifestSchema(check: DependencyRefChecker = acceptAnyRef) {
  return formatObject({
  formatVersion: formatVersionField(RECIPE_MANIFEST_FORMAT_VERSION),
  /**
   * The namespace this recipe belongs to. Optional: a recipe that names none
   * gets one from where it lives, and a published recipe always has one.
   */
  namespace: namespaceNameSchema.optional(),
  /** The recipe's name, unique within its namespace. */
  name: recipeNameSchema,
  /**
   * The published version. Recipe metadata is the source of truth for versions;
   * a git tag of the shape `namespace/recipe@1.2.3` is a convenience ref that
   * `sous repo release` keeps consistent with this field. Optional until the
   * recipe is published.
   */
  version: semverVersionSchema.optional(),
  /** One-paragraph summary, shown by `sous repo search` and `sous repo list`. */
  description: z.string().optional(),
  /**
   * Whether this recipe takes proposed changes, winning over the repository's
   * own `submissions` block. A recipe whose files are copied in from somewhere
   * else sets `allowed: false` and says where to go instead.
   */
  submissions: submissionsSchema.optional(),
  /**
   * Build dependencies: fetched and addressable here, but not added to the
   * project. Each entry is a bare ref naming a sibling recipe in this same
   * repository, or a locator URL naming a recipe in another one.
   */
  depends: refListSchema("'depends'", check).optional(),
  /** Co-subscriptions: subscribing here subscribes the project to these too. */
  subscribes: refListSchema("'subscribes'", check).optional(),
  /**
   * Recommendations: recipes or namespaces the project is offered when it
   * subscribes here, never added without its consent. Each entry is a ref, or
   * `{ ref, reason }`.
   */
  recommends: recommendationListSchema(check).optional(),
  /**
   * Files from elsewhere in the recipe's repository, each copy brought into the recipe at its
   * `destination`. Plain values only: an expression is refused. A copy this Sous cannot read is
   * left out: it removes only the files it would bring.
   */
  copies: recipeCopiesSchema.optional(),
  /**
   * The files this recipe contributes. A curated bundle contributes no files of
   * its own, so this may be omitted; it then defaults to an empty list. A group
   * this Sous cannot read is left out: it removes only the files it would add.
   */
  contents: droppableList(recipeContentSchema).default([]),
  /** Variable definitions this recipe publishes. */
  variables: z
    .array(variableDefinitionSchema)
    .superRefine((definitions, ctx) => {
      const seenNames = new Set<string>();
      const seenEnv = new Map<string, number>();
      definitions.forEach((definition, index) => {
        if (seenNames.has(definition.name)) {
          ctx.addIssue({
            code: "custom",
            path: [index, "name"],
            message: `the variable '${definition.name}' is defined more than once`,
          });
        }
        seenNames.add(definition.name);

        if (definition.env !== undefined) {
          const first = seenEnv.get(definition.env);
          if (first !== undefined) {
            ctx.addIssue({
              code: "custom",
              path: [index, "env"],
              message:
                `the environment variable '${definition.env}' is already claimed by ` +
                `variables[${first}]; two definitions cannot share one environment variable`,
            });
          } else {
            seenEnv.set(definition.env, index);
          }
        }
      });
    })
    .optional(),
  /** The plugin this recipe ships, loaded while the config is built. */
  plugin: recipePluginSchema.optional(),
  /** What this recipe needs that is not a recipe: a range of Sous versions, and npm plugins. */
  requires: requirementsSchema.optional(),
  /** Each purpose's handlers: exported functions in the recipe's own files, run in the order listed. */
  handlers: recipeHandlersSchema.optional(),
  /** Declared edits to document files, appended to the subscriber's `editor.edits`. */
  edits: z.array(recipeEditSchema).optional(),
  });
}

function acceptAnyRef(ref: string): void {
  if (ref.trim().length === 0) throw new Error("a ref must not be empty");
}

/** The recipe manifest schema, with the default dependency checker. */
export const recipeManifestSchema = createRecipeManifestSchema();

/** A validated recipe manifest. */
export type RecipeManifest = z.infer<typeof recipeManifestSchema>;

/** One validated content group from a recipe manifest, as written (it may hold expressions). */
export type RecipeContent = z.infer<typeof recipeContentSchema>;

/** One content group after its expressions are evaluated. */
export type RecipeContentGroup = z.infer<typeof recipeContentGroupSchema>;

/** An object holding a config expression key, evaluated when a subscriber's config is built. */
export type ManifestExpression = { readonly [key: `$${string}`]: unknown };

/** What a content group contributes: a built-in kind, or one a plugin registers. */
export type ContentKind = (typeof CONTENT_KINDS)[number] | (string & {});

/**
 * Checks one evaluated content group, throwing a ConfigError that names the
 * label and the path of every bad field.
 *
 * @param value - The group after its expressions were evaluated.
 * @param sourceLabel - Where it came from: `acme/widget contents[0]`.
 */
export function parseRecipeContentGroup(value: unknown, sourceLabel: string): RecipeContentGroup {
  return parseFormat(recipeContentGroupSchema, value, sourceLabel, { label: "content group" });
}

/**
 * Checks one copy as the config holds it, throwing a ConfigError that names the label and the path
 * of every bad field.
 *
 * ```ts
 * parseRecipeCopy({ include: ["docs/**"], destination: "references", modifyPath: "docs/" }, "acme/widget copies[0]");
 * // -> { relativeTo: "repo", include: ["docs/**"], destination: "references", verbatim: false,
 * //      modifyPath: [{ find: "docs/", replace: "" }] }
 * ```
 *
 * @param value - The copy as the manifest or the config holds it.
 * @param sourceLabel - Where it came from: `acme/widget copies[0]`.
 */
export function parseRecipeCopy(value: unknown, sourceLabel: string): RecipeCopy {
  return parseFormat(z.unknown().superRefine(refuseCopyExpressions).pipe(recipeCopySchema), value, sourceLabel, { label: "copy" });
}

/**
 * Whether this version of Sous reads every copy of a recipe manifest whole: `true` when the
 * manifest has no `copies`, or when no copy and no key of one is left out; `false` when a copy or
 * a key in one was left out, as a copy written for a newer Sous is (a `modifyPath` form, a
 * `relativeTo` value or a key this Sous does not know). The copies this Sous reads are then fewer
 * than the ones the recipe's release hashed. A `copies` this Sous refuses outright (an expression)
 * counts as read: the manifest is refused when it is read for the build.
 *
 * ```ts
 * readsEveryCopy({ copies: [{ include: ["docs/**"], destination: "references" }] });             // -> true
 * readsEveryCopy({ copies: [{ include: ["docs/**"], destination: "references", later: true }] }); // -> false
 * ```
 *
 * @param manifest - The manifest as parsed from its file, unchecked.
 */
export function readsEveryCopy(manifest: unknown): boolean {
  const copies = typeof manifest === "object" && manifest !== null ? (manifest as Record<string, unknown>).copies : undefined;

  if (copies === undefined) {
    return true;
  }

  let whole = true;

  try {
    parseFormat(recipeCopiesSchema, copies, "copies", { label: "copies" }, () => {
      whole = false;
    });
  } catch {
    return true;
  }

  return whole;
}

/**
 * Every kind a manifest's `contents` may give, as written: each literal kind,
 * and each kind inside an expression's branches. Used where the manifest
 * cannot be evaluated (a release), so every branch counts.
 *
 * ```ts
 * possibleContentKinds([{ kind: "skills", include: ["a"] }, { $if: { expr: "x", then: { kind: "notes", include: ["b"] } } }]);
 * // -> ["skills", "notes"]
 * ```
 */
export function possibleContentKinds(contents: readonly unknown[]): string[] {
  const found = new Set<string>();
  const kindsOf = (value: unknown): void => {
    if (typeof value === "string") {
      found.add(value);
    } else if (isManifestExpression(value)) {
      branchValues(value).forEach(kindsOf);
    }
  };
  const groupsOf = (value: unknown): void => {
    if (isManifestExpression(value)) {
      branchValues(value).forEach(groupsOf);
    } else if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      kindsOf((value as Record<string, unknown>).kind);
    }
  };

  contents.forEach(groupsOf);

  return [...found];
}

/** One content group as a release reads it: every value any branch could give. */
export interface PossibleContentGroup {
  readonly kind: string;
  readonly include: ReadonlyArray<string | InlineContent>;
  readonly exclude: readonly string[];
}

/**
 * Every content group a manifest's `contents` may give, as written: each literal group, and each
 * group inside an expression's branches, with every pattern any branch of its `include` and
 * `exclude` could give. Used where the manifest cannot be evaluated (a release), so every branch
 * counts. A group whose kind only an expression evaluated at build time could give is left out.
 *
 * ```ts
 * possibleContentGroups([{ kind: "skills", include: ["skills/**", { $if: { expr: "x", then: "extra/**" } }] }]);
 * // -> [{ kind: "skills", include: ["skills/**", "extra/**"], exclude: [] }]
 * ```
 */
export function possibleContentGroups(contents: readonly unknown[]): PossibleContentGroup[] {
  const groups: PossibleContentGroup[] = [];
  const valuesOf = (value: unknown): unknown[] => (isManifestExpression(value) && !isInlineContent(value) ? branchValues(value).flatMap(valuesOf) : [value]);
  const listOf = (value: unknown): unknown[] => valuesOf(value).flatMap((one) => (Array.isArray(one) ? one.flatMap(valuesOf) : [one]));
  const groupsOf = (value: unknown): void => {
    if (isManifestExpression(value)) {
      branchValues(value).forEach(groupsOf);
      return;
    }

    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return;
    }

    const group = value as Record<string, unknown>;
    const include = listOf(group.include).filter((one): one is string | InlineContent => typeof one === "string" || isInlineContent(one));
    const exclude = listOf(group.exclude).filter((one): one is string => typeof one === "string");

    for (const kind of valuesOf(group.kind)) {
      if (typeof kind === "string") {
        groups.push({ kind, include, exclude });
      }
    }
  };

  contents.forEach(groupsOf);

  return groups;
}

/** Whether a value is inline content: text written in place of a file. */
function isInlineContent(value: unknown): value is InlineContent {
  const inline = value as InlineContent;

  return typeof value === "object" && value !== null && typeof inline.$inline === "string" && typeof inline.path === "string";
}

/**
 * Every value an expression object could give, as written: each branch's
 * `then` and the `$else`. A `$expr` or a `$file` gives nothing knowable here.
 */
export function branchValues(expression: Record<string, unknown>): unknown[] {
  const values: unknown[] = [];
  const branch = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(branch);
    } else if (typeof value === "object" && value !== null) {
      const block = value as Record<string, unknown>;

      if ("then" in block) values.push(block.then);
      if ("$then" in block) values.push(block.$then);
    }
  };

  for (const [key, value] of Object.entries(expression)) {
    if (/^\$(?:if|elseif)(?::.*)?$/s.test(key)) {
      branch(value);
    } else if (key === "$else") {
      values.push(value);
    }
  }

  return values;
}

/**
 * Validates a parsed recipe manifest, throwing a ConfigError that names the
 * file and the path of every bad field. What the manifest holds that this Sous
 * does not know is not an error: it is left out, and each item goes to
 * `onIgnored`, so a manifest written for a newer Sous still reads here.
 *
 * @param value - The parsed contents of the manifest file.
 * @param sourceLabel - The manifest's file path, named in error messages.
 * @param check - Checks each ref in `depends`, `subscribes` and `recommends`.
 * @param onIgnored - Receives each key and entry left out.
 */
export function parseRecipeManifest(
  value: unknown,
  sourceLabel: string,
  check?: DependencyRefChecker,
  onIgnored?: (item: IgnoredItem) => void
): RecipeManifest {
  const schema = check === undefined ? recipeManifestSchema : createRecipeManifestSchema(check);
  return parseFormat(schema, value, sourceLabel, RECIPE_MANIFEST_FORMAT, onIgnored);
}

/**
 * The recipe's key (`namespace/name`), which is how it is stored in an index,
 * a lockfile and a project's subscriptions.
 *
 * @param manifest - A validated recipe manifest.
 */
export function recipeManifestKey(manifest: RecipeManifest): string {
  if (manifest.namespace === undefined) {
    throw new ConfigError(
      `The recipe manifest of '${manifest.name}' names no namespace, so it has no key yet.\n` +
        `  Add a 'namespace' to the manifest.`
    );
  }
  return `${manifest.namespace}/${manifest.name}`;
}
