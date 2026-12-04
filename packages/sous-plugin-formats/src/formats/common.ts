/**
 * Shared building blocks for every Repositories on-disk format.
 *
 * Each format module (repo manifest, recipe manifest, index file, lockfile,
 * store entry marker, links map) composes the primitives defined here, so a
 * namespace name, a content hash or a timestamp means exactly the same thing
 * everywhere. This module also holds the canonical file names and the shared
 * `parseFormat` helper that turns a zod failure into a readable ConfigError.
 */

import { z } from "zod";
import semver from "semver";
import { ConfigError } from "@sous-io/sous-plugin-api";
import {
  CONTENT_HASH_PATTERN,
  ENV_VAR_NAME_PATTERN,
  ISO_TIMESTAMP_PATTERN,
  KEBAB_NAME_PATTERN,
  NAMESPACE_NAME_PATTERN,
  RECIPE_KEY_PATTERN,
  RECIPE_NAME_PATTERN,
  REF_KEY_PATTERN,
  REPO_IDENTITY_PATTERN,
  REPO_NAME_PATTERN,
  VARIABLE_NAME_PATTERN,
} from "./patterns.js";

export {
  CONTENT_HASH_PATTERN,
  ENV_VAR_NAME_PATTERN,
  ISO_TIMESTAMP_PATTERN,
  KEBAB_NAME_PATTERN,
  NAMESPACE_NAME_PATTERN,
  RECIPE_KEY_PATTERN,
  RECIPE_NAME_PATTERN,
  REF_KEY_PATTERN,
  REPO_IDENTITY_PATTERN,
  REPO_NAME_PATTERN,
  VARIABLE_NAME_PATTERN,
};

// --- Format version -----------------------------------------------------------------------------

/**
 * The only on-disk format version this sous understands. Every manifest, index,
 * lockfile, store entry marker and links map carries it as `formatVersion`, so
 * a future incompatible change can be detected instead of misread.
 */
export const SUPPORTED_FORMAT_VERSION = 1;

/** The `formatVersion` field, present in every Repositories format. */
export const formatVersionSchema = z.literal(SUPPORTED_FORMAT_VERSION, {
  message:
    `must be ${SUPPORTED_FORMAT_VERSION}; this version of sous understands no other ` +
    `on-disk format version`,
});

// --- Canonical file names -----------------------------------------------------------------------

/** Base name (without extension) of the repo manifest, at a repo's root. */
export const REPO_MANIFEST_BASENAME = "sous.repo";

/** Base name (without extension) of a recipe manifest, in each recipe folder. */
export const RECIPE_MANIFEST_BASENAME = "sous.recipe";

/** Base name (without extension) of a namespace manifest, which describes one namespace. */
export const NAMESPACE_MANIFEST_BASENAME = "sous.namespace";

/** File name of the machine-written repo index, beside the repo manifest. */
export const INDEX_FILENAME = "sous.index.json";

/**
 * Directory, at a repository root, that holds sous's own files. A repository
 * manifest is looked for at the root first, then in this directory.
 */
export const SOUS_DIRNAME = ".sous";

/** File name of the project lockfile, inside the project's `.sous/` directory. */
export const LOCKFILE_FILENAME = "sous.lock.json";

/** File name of the marker written beside every store entry. */
export const STORE_ENTRY_FILENAME = ".sous.entry.json";

/**
 * Directory, inside the store root, that cached repository indexes live in. It
 * is named here rather than in the index cache so the store can skip it while
 * walking its own entries without depending on the provider layer.
 */
export const INDEX_CACHE_DIRNAME = "_indexes";

/** File name of the links map, in a project's `.sous/` directory or in `$SOUS_HOME`. */
export const LINKS_FILENAME = "sous.links.json";

/**
 * Extensions a hand-written manifest may use, in the order they are tried when
 * discovering one. Both `.json` and `.jsonc` are parsed permissively (comments
 * and trailing commas are allowed); see `load-manifest.ts`.
 */
export const MANIFEST_EXTENSIONS = [".yaml", ".yml", ".json", ".jsonc"] as const;

// --- Name primitives ----------------------------------------------------------------------------

/** Builds a kebab-case name schema with a message naming what is being named. */
function kebabName(label: string, example: string) {
  return z
    .string()
    .regex(
      KEBAB_NAME_PATTERN,
      `a ${label} must be lowercase kebab-case: a letter, then letters, digits or ` +
        `hyphens (for example '${example}')`
    );
}

/** A repo's short name, as used by the `repo:` qualifier on a ref. */
export const repoNameSchema = kebabName("repo name", "sous-recipes");

/**
 * A repository's canonical identity, `<host>/<owner path>/<name>`. Everything
 * shared between projects (the machine-wide store, the index cache, a
 * lockfile's record of where a recipe came from) keys by this rather than by a
 * short name, because a short name is one project's private label.
 */
export const repoIdentitySchema = z
  .string()
  .regex(
    REPO_IDENTITY_PATTERN,
    "a repository identity must be its host followed by the path it lives at, all " +
      "lowercase (for example 'github.com/sous-io/sous-recipes')"
  );

/** A namespace name. */
export const namespaceNameSchema = kebabName("namespace name", "tool-usage");

/** A recipe name, unique within its namespace. */
export const recipeNameSchema = kebabName("recipe name", "task-files");

/** A camelCase variable name, as declared by a recipe variable definition. */
export const variableNameSchema = z
  .string()
  .regex(
    VARIABLE_NAME_PATTERN,
    "a variable name must be camelCase: a lowercase letter, then letters or digits " +
      "(for example 'apiBaseUrl')"
  );

/** An explicit environment variable name for a variable definition. */
export const envVarNameSchema = z
  .string()
  .regex(
    ENV_VAR_NAME_PATTERN,
    "an environment variable name must be upper snake case: a capital letter, then " +
      "capitals, digits or underscores (for example 'GITHUB_TOKEN')"
  );

/** A ref key: a bare namespace, or `namespace/recipe`. Never repo-qualified or ranged. */
export const refKeySchema = z
  .string()
  .regex(
    REF_KEY_PATTERN,
    "a ref key must be a namespace ('workflow') or a namespace and recipe " +
      "('workflow/task-files'), with no repo qualifier and no version range"
  );

/** A recipe key: always `namespace/recipe`. */
export const recipeKeySchema = z
  .string()
  .regex(
    RECIPE_KEY_PATTERN,
    "a recipe key must be a namespace and recipe joined by a slash " +
      "(for example 'workflow/task-files')"
  );

/**
 * The most characters of a recommendation's `reason` sous shows. `sous repo release` warns about a
 * longer one and publishes it as written; display code shortens it to this length.
 */
export const RECOMMENDATION_REASON_MAX_LENGTH = 280;

/**
 * The two ways one recipe can bring in another, named after the manifest lists
 * that declare them: `subscribes` is a co-subscription, whose files land in the
 * project and whose questions are asked; `depends` is a build dependency, a
 * library whose files never reach the project's output.
 */
export const DEPENDENCY_KINDS = ["subscribes", "depends"] as const;

/** A co-subscription or a build dependency. */
export const dependencyKindSchema = z.enum(DEPENDENCY_KINDS);

/** A co-subscription or a build dependency. */
export type DependencyKind = (typeof DEPENDENCY_KINDS)[number];

// --- Value primitives ---------------------------------------------------------------------------

/** An exact semantic version, as published by a recipe. */
export const semverVersionSchema = z
  .string()
  .refine((value) => semver.valid(value) !== null, {
    message:
      "must be an exact semantic version, such as '1.4.0' or '2.0.0-beta.1'",
  });

/** A semantic version range, resolved with the same rules npm uses. */
export const semverRangeSchema = z
  .string()
  .refine((value) => semver.validRange(value) !== null, {
    message:
      "must be a semantic version range, such as '^1.2.0', '~2.1', '>=1.0.0 <2.0.0' or '*'",
  });

/** A content hash over a recipe's files, written as `sha256-` plus lowercase hex. */
export const contentHashSchema = z
  .string()
  .regex(
    CONTENT_HASH_PATTERN,
    "a content hash must be written as 'sha256-' followed by 64 lowercase hexadecimal characters"
  );

/** An ISO 8601 timestamp with an explicit offset. */
export const isoTimestampSchema = z
  .string()
  .regex(
    ISO_TIMESTAMP_PATTERN,
    "must be an ISO 8601 timestamp with an offset, such as '2026-09-09T14:03:11.482Z'"
  );

/** A byte count: a whole number, never negative. */
export const byteCountSchema = z
  .number()
  .int("must be a whole number of bytes")
  .min(0, "must not be negative");

/**
 * The scp-like SSH address git accepts and hosts offer to copy: `git@gitlab.com:acme/recipes.git`.
 * A user is required, so a Windows path such as `C:/recipes` never matches.
 */
const SCP_SSH_URL_PATTERN = /^[^@\s/:]+@[^@\s/:]+:[^\s]+$/;

/**
 * Where a repository lives. A hosted repository is named by a URL, including an
 * SSH one in either spelling (`ssh://git@host/owner/name.git`, which is already
 * a URL, or `git@host:owner/name.git`); a repository on this machine, which the
 * `local` provider reads, is named by an absolute path or by the same path in
 * `file:///...` form (which is already a URL).
 */
export const repoUrlSchema = z.union([
  z.url(),
  z
    .string()
    .min(1, "must not be empty")
    .refine(
      (value) => value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value) || SCP_SSH_URL_PATTERN.test(value),
      {
        message: "must be a repository URL, or an absolute path to one on this machine",
      }
    ),
]);

/** An absolute filesystem path. */
export const absolutePathSchema = z
  .string()
  .min(1, "must not be empty")
  .refine((value) => value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value), {
    message: "must be an absolute path",
  });

/**
 * Builds a schema for a path that stays inside the directory holding the file
 * that declares it. Rejects absolute paths, backslashes, `.` and `..` segments,
 * empty segments and trailing slashes, so a manifest can never reach outside
 * its own repo or recipe.
 *
 * @param label - What the path names, used in error messages.
 * @param allowGlobs - When true, `*`, `?`, `[...]`, `{...}` and a `**` segment are allowed.
 */
export function relativePathSchema(label: string, allowGlobs = false) {
  return z.string().superRefine((value, ctx) => {
    const fail = (message: string) => {
      ctx.addIssue({ code: "custom", message: `${label} ${message}` });
    };

    if (value.length === 0) {
      fail("must not be empty");
      return;
    }
    if (value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value)) {
      fail("must be relative, not absolute");
      return;
    }
    if (value.includes("\\")) {
      fail("must use forward slashes, never backslashes");
      return;
    }
    if (value.endsWith("/")) {
      fail("must not end with a slash");
      return;
    }
    if (!allowGlobs && /[*?[\]{}]/.test(value)) {
      fail("must be a plain path, with no glob characters");
      return;
    }

    for (const segment of value.split("/")) {
      if (segment.length === 0) {
        fail("must not contain an empty path segment");
        return;
      }
      if (segment === "." || segment === "..") {
        fail("must not contain a '.' or '..' segment");
        return;
      }
    }
  });
}

// --- Object helpers -----------------------------------------------------------------------------

/** True when the value is a plain object (not null, not an array). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Drops keys in the reserved `x-` extension namespace from a plain object.
 * Anything that is not a plain object passes through untouched, so the wrapped
 * object schema still reports "expected object" for a string or an array.
 */
function stripExtensionKeys(value: unknown): unknown {
  if (!isPlainObject(value)) return value;
  let found = false;
  for (const key of Object.keys(value)) {
    if (key.startsWith("x-")) {
      found = true;
      break;
    }
  }
  if (!found) return value;

  const copy: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!key.startsWith("x-")) copy[key] = entry;
  }
  return copy;
}

/**
 * Builds a strict object schema for a HAND-WRITTEN format: unknown keys are
 * rejected so typos surface immediately, except keys in the reserved `x-`
 * extension namespace, which are accepted and ignored. A format read with
 * `parseFormat`'s `unknownKeys: "warn"` (the recipe manifest) drops an unknown
 * key with a warning instead. Machine-written formats use `z.strictObject` or
 * `forwardCompatibleObject` instead; nothing writes extension keys into them.
 */
export function extensibleObject<Shape extends z.ZodRawShape>(shape: Shape) {
  return z.preprocess(stripExtensionKeys, z.strictObject(shape));
}

/**
 * Builds an object schema for a machine-written format that other versions of
 * sous publish and this one reads: the repo index. Every known key is validated
 * exactly as strictly as `z.strictObject` would, and a key this version does not
 * define is kept, unread, rather than refused.
 *
 * A later sous adds fields to the index, and a repository published by it is
 * read by every older sous a project happens to pin; refusing the whole index
 * over a field it cannot use would break those projects for nothing. The key is
 * kept rather than dropped, so a release carrying a published version forward
 * writes it back byte for byte, whichever sous runs the release.
 */
export function forwardCompatibleObject<Shape extends z.ZodRawShape>(shape: Shape) {
  return z.looseObject(shape);
}

/**
 * The `submissions` block a repo manifest and a recipe manifest may both carry:
 * whether the recipes it covers take proposed changes, and where to send a
 * change instead when they do not. On a repo manifest it covers every recipe;
 * on a recipe manifest it covers that recipe, and wins over the repository's.
 *
 *     submissions:
 *       allowed: false
 *       instead: Propose changes in the team repository, under recipes/tools/review/.
 */
export const submissionsSchema = extensibleObject({
  /** Whether a proposed change to the covered recipes is accepted. Defaults to true. */
  allowed: z.boolean().default(true),
  /** Where a change should go instead, printed when one is proposed anyway. */
  instead: z.string().min(1, "must not be empty").optional(),
});

/** A validated `submissions` block. */
export type Submissions = z.infer<typeof submissionsSchema>;

// --- Error reporting ----------------------------------------------------------------------------

/** Renders a zod issue path (`["variables",0,"name"]`) as `variables[0].name`. */
export function formatIssuePath(parts: ReadonlyArray<PropertyKey>): string {
  let out = "";
  for (const part of parts) {
    if (typeof part === "number") out += `[${part}]`;
    else out += out.length > 0 ? `.${String(part)}` : String(part);
  }
  return out;
}

/**
 * How a format treats a key it does not know (one outside its schema and outside the `x-`
 * extension namespace).
 *
 * - `refuse` (the default): the key is an error, reported as a likely typo.
 * - `warn`: the key is dropped from the result and each one is reported through `onWarning`,
 *   so a manifest written for a newer sous still reads here. Every other problem is still an
 *   error.
 */
export interface ParseFormatOptions {
  unknownKeys?: "refuse" | "warn";
  /** Receives one plain-language warning per unknown key dropped in `warn` mode. */
  onWarning?: (message: string) => void;
}

/**
 * Validates a value against a format schema, returning it typed. Throws a
 * ConfigError (never a raw ZodError) naming the format, the file it came from
 * and the path of every bad field.
 *
 * @param schema - The zod schema for the format.
 * @param value - The already-parsed file contents.
 * @param sourceLabel - The file path (or other label) named in error messages.
 * @param formatLabel - Plain-language name of the format, such as "recipe manifest".
 * @param options - How unknown keys are treated; see `ParseFormatOptions`.
 */
export function parseFormat<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
  sourceLabel: string,
  formatLabel: string,
  options: ParseFormatOptions = {}
): z.output<Schema> {
  const result = safeParseWith(schema, value, sourceLabel, formatLabel, options);
  if (result.success) return result.data;

  throw new ConfigError(
    [`Invalid ${formatLabel} at ${sourceLabel}:`, ...describeIssues(result.error)].join("\n")
  );
}

/**
 * Checks a value against a schema, returning the readable problems instead of
 * throwing. In `warn` mode a successful result also carries the warnings.
 */
export function checkFormat<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
  options: { unknownKeys?: "refuse" | "warn"; sourceLabel?: string; formatLabel?: string } = {}
):
  | { value: z.output<Schema>; issues?: undefined; warnings?: string[] }
  | { value?: undefined; issues: string[]; warnings?: undefined } {
  const warnings: string[] = [];
  const result = safeParseWith(schema, value, options.sourceLabel ?? "(input)", options.formatLabel ?? "file", {
    unknownKeys: options.unknownKeys ?? "refuse",
    onWarning: (message) => warnings.push(message),
  });
  if (!result.success) return { issues: describeIssues(result.error) };
  return warnings.length > 0 ? { value: result.data, warnings } : { value: result.data };
}

/** Runs the schema; in `warn` mode, drops each unknown key and runs it again. */
function safeParseWith<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
  sourceLabel: string,
  formatLabel: string,
  options: ParseFormatOptions
): z.ZodSafeParseResult<z.output<Schema>> {
  let current = value;
  let copied = false;

  // Each pass drops the unknown keys zod reported; a key inside an object zod
  // only reaches once an outer problem is gone shows up on a later pass. A
  // value is finite, so the passes end; the cap only guards against a schema
  // that reports a key it then keeps reporting.
  for (let pass = 0; pass < 32; pass++) {
    const result = schema.safeParse(current);
    if (result.success || options.unknownKeys !== "warn") return result;

    const unknown = unknownKeysIn(result.error.issues, []);
    if (unknown.length === 0) return result;

    if (!copied) {
      current = structuredClone(current);
      copied = true;
    }

    for (const found of unknown) {
      const holder = valueAt(current, found.path);
      if (!isPlainObject(holder)) return result;
      for (const key of found.keys) {
        delete holder[key];
        options.onWarning?.(unknownKeyWarning(formatLabel, sourceLabel, found.path, key));
      }
    }
  }

  /* c8 ignore next: the passes end once no unknown key is left */
  return schema.safeParse(current);
}

/** Where an unknown key sits, and the keys found there. */
interface UnknownKeys {
  path: PropertyKey[];
  keys: string[];
}

/**
 * Every unknown key zod reported, with its full path. Inside a union, only a
 * branch whose every problem is an unknown key counts, so the value is read as
 * that branch.
 */
function unknownKeysIn(issues: readonly z.core.$ZodIssue[], prefix: PropertyKey[]): UnknownKeys[] {
  const found: UnknownKeys[] = [];
  for (const issue of issues) {
    const path = [...prefix, ...issue.path];
    if (issue.code === "unrecognized_keys") {
      found.push({ path, keys: issue.keys });
    } else if (issue.code === "invalid_union") {
      for (const branch of issue.errors) {
        if (!branch.every((inner) => inner.code === "unrecognized_keys" || inner.code === "invalid_union")) continue;
        const inBranch = unknownKeysIn(branch, path);
        if (inBranch.length > 0) {
          found.push(...inBranch);
          break;
        }
      }
    }
  }
  return found;
}

/** The value at a path inside a parsed file, or `undefined`. */
function valueAt(value: unknown, path: readonly PropertyKey[]): unknown {
  let current = value;
  for (const part of path) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<PropertyKey, unknown>)[part];
  }
  return current;
}

/** The warning for one unknown key dropped in `warn` mode. */
function unknownKeyWarning(formatLabel: string, sourceLabel: string, path: PropertyKey[], key: string): string {
  const where = formatIssuePath(path);
  const location = where.length > 0 ? `under '${where}'` : "at the top level";
  return (
    `The ${formatLabel} at ${sourceLabel} has the key '${key}' ${location}, which this version ` +
    `of sous does not know, so it was ignored. Check its spelling, or update sous if the key ` +
    `is newer than this version.`
  );
}

/** One readable line per problem zod found. */
function describeIssues(error: z.ZodError): string[] {
  const lines: string[] = [];
  for (const issue of error.issues) {
    const where = formatIssuePath(issue.path);
    if (issue.code === "unrecognized_keys") {
      const keys = issue.keys.map((key) => `'${key}'`).join(", ");
      const location = where.length > 0 ? `under '${where}'` : "at the top level";
      lines.push(
        `  - unknown key ${keys} ${location}. This is likely a typo; sous ignores ` +
          `only keys that start with 'x-'.`
      );
    } else if (issue.code === "invalid_key") {
      // zod reports a bad record KEY as a generic "Invalid key in record" and
      // hides the real reason in a nested issue list. Surface the reason, since
      // it is the part that tells the author how to fix the key.
      const reasons = issue.issues.map((inner) => inner.message).join("; ");
      lines.push(`  - ${where}: invalid key; ${reasons}`);
    } else {
      lines.push(`  - ${where.length > 0 ? where : "(root)"}: ${issue.message}`);
    }
  }

  return lines;
}

/**
 * Serializes a value as pretty-printed JSON with every object key sorted, so a
 * machine-written file produces a stable, minimal diff between runs.
 */
export function stableJsonStringify(value: unknown): string {
  return JSON.stringify(sortKeysDeep(value), null, 2) + "\n";
}

/** Recursively rebuilds plain objects with their keys in sorted order. */
export function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (!isPlainObject(value)) return value;

  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    sorted[key] = sortKeysDeep(value[key]);
  }
  return sorted;
}
