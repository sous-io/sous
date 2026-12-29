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
import { ConfigError, NeedsNewerSousError } from "@sous-io/sous-plugin-api";
import packageJson from "../../package.json" with { type: "json" };
import type { IgnoredItem } from "../types.js";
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

// --- Format versions --------------------------------------------------------------------------

/**
 * What a schema-checked format is called and which versions of it this Sous reads.
 *
 * `version` is the newest version of the format this Sous reads; it reads every version from 1 up
 * to it. A format without a version of its own (a part read inside another format, such as a
 * variable definition) leaves it out.
 *
 * Raise a format's version only when an older Sous must refuse a file instead of reading it: when
 * dropping what it does not know (see `formatObject`) would leave it doing something wrong. An
 * older Sous then stops with `NeedsNewerSousError` instead of misreading the file.
 */
export interface FormatInfo {
  /** The format's name in messages, lowercase: `recipe manifest`, `lockfile`. */
  readonly label: string;
  /** The newest version of the format this Sous reads; absent for a format with no version. */
  readonly version?: number;
}

/** The running Sous's version, which every package of Sous shares. */
export const RUNNING_SOUS_VERSION: string = packageJson.version;

/**
 * The `formatVersion` field of a format whose newest version is `newest`: a whole number from 1.
 * A number above `newest` never reaches it: `checkFormatVersion` refuses the file first.
 */
export function formatVersionField(newest: number) {
  return z
    .number({ error: "must be a format version: a whole number, 1 or more" })
    .int("must be a format version: a whole number, 1 or more")
    .min(1, "must be a format version: a whole number, 1 or more")
    .max(newest, `must be at most ${newest}`);
}

/** A format's label as the proper noun messages name it by: `recipe manifest` gives `Recipe Manifest`. */
export function formatTitle(format: FormatInfo): string {
  return format.label.replace(/(^|\s)([a-z])/g, (_match, space: string, letter: string) => space + letter.toUpperCase());
}

/**
 * Throws `NeedsNewerSousError` when a file's numeric `formatVersion` is newer than this Sous reads.
 * Runs before anything else in the schema, so the newer version is the only problem reported.
 *
 * @param value - The file's parsed contents.
 * @param sourceLabel - The file path (or other label) the error names.
 * @param format - The format, with its newest version.
 */
export function checkFormatVersion(value: unknown, sourceLabel: string, format: FormatInfo): void {
  if (format.version === undefined || !isPlainObject(value)) return;
  const found = value.formatVersion;
  if (typeof found !== "number" || !Number.isFinite(found) || found <= format.version) return;

  throw new NeedsNewerSousError({
    file: sourceLabel,
    format: formatTitle(format),
    found,
    newest: format.version,
    running: RUNNING_SOUS_VERSION,
  });
}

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
export const repoNameSchema = kebabName("repo name", "the-pantry");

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
      "lowercase (for example 'github.com/sous-io/the-pantry')"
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
 * With `leadingParents`, the path may start with `..` segments (`../../docs/**`), and only start
 * with them: a `..` after any other segment is still refused, so the path can be turned into one
 * relative to a parent folder exactly. Something must follow them.
 *
 * @param label - What the path names, used in error messages.
 * @param allowGlobs - When true, `*`, `?`, `[...]`, `{...}` and a `**` segment are allowed.
 * @param options - `leadingParents`: allow `..` as the leading segments. Default `false`.
 */
export function relativePathSchema(label: string, allowGlobs = false, options: { readonly leadingParents?: boolean } = {}) {
  return z.string().superRefine((value, ctx) => {
    const problem = relativePathProblem(value, allowGlobs, options);

    if (problem !== undefined) {
      ctx.addIssue({ code: "custom", message: `${label} ${problem}` });
    }
  });
}

/**
 * What is wrong with a path that must stay inside the folder it is relative to, as the end of a
 * sentence about it, or `undefined` when nothing is: the one rule `relativePathSchema` checks,
 * for a path that comes from somewhere other than a manifest (a path `modifyPath` made). Refuses
 * an empty path, an absolute one or one with a drive prefix, a backslash, a NUL, a trailing
 * slash, an empty segment, and a `.` or `..` segment.
 *
 * ```ts
 * relativePathProblem("guides/install.md");       // -> undefined
 * relativePathProblem("x\\..\\guide.md");        // -> "must use forward slashes, never backslashes"
 * relativePathProblem("../guide.md");             // -> "must not contain a '.' or '..' segment"
 * ```
 *
 * @param allowGlobs - When true, `*`, `?`, `[...]` and `{...}` are allowed.
 * @param options - `leadingParents`: allow `..` as the leading segments. Default `false`.
 */
export function relativePathProblem(value: string, allowGlobs = false, options: { readonly leadingParents?: boolean } = {}): string | undefined {
  if (value.length === 0) {
    return "must not be empty";
  }
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value)) {
    return "must be relative, not absolute";
  }
  if (value.includes("\\")) {
    return "must use forward slashes, never backslashes";
  }
  if (value.includes("\0")) {
    return "must not contain a NUL character";
  }
  if (value.endsWith("/")) {
    return "must not end with a slash";
  }
  if (!allowGlobs && /[*?[\]{}]/.test(value)) {
    return "must be a plain path, with no glob characters";
  }

  const segments = value.split("/");
  const leading = options.leadingParents === true ? leadingParentCount(segments) : 0;

  if (leading > 0 && leading === segments.length) {
    return "must name something after its leading '..' segments";
  }

  for (const segment of segments.slice(leading)) {
    if (segment.length === 0) {
      return "must not contain an empty path segment";
    }
    if (segment === ".." && options.leadingParents === true) {
      return "may hold '..' only as its leading segments, as in '../../docs/**'";
    }
    if (segment === "." || segment === "..") {
      return "must not contain a '.' or '..' segment";
    }
  }

  return undefined;
}

/** How many `..` segments a path starts with: `["..", "..", "docs"]` gives 2. */
export function leadingParentCount(segments: readonly string[]): number {
  const index = segments.findIndex((segment) => segment !== "..");
  return index === -1 ? segments.length : index;
}

// --- Object helpers -----------------------------------------------------------------------------

/** True when the value is a plain object (not null, not an array). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Builds the object schema every format uses. Each key in `shape` is checked in full. A key the
 * shape does not name is not an error: reading drops it, at any depth, and lists it among what was
 * ignored (`IgnoredItem`, kind `key`), so a file written for a newer Sous still reads here. A key
 * starting `x-` is a reserved extension key: it is dropped the same way but never listed. A writer
 * that passes the file it read to `stringify` puts both kinds back (`restoreIgnored`).
 *
 * The rule for whoever adds a key to a format:
 *
 * - In a file a person writes (a manifest), an older Sous drops the new key. Add it only when the
 *   file still does the right thing without it: dropping it must remove the whole new feature and
 *   nothing else. If it would change what the keys beside it mean, or remove a restriction (an
 *   exclusion, a refusal), raise the format's version (`FormatInfo.version`) instead.
 * - In a file Sous writes back (the lockfile, the index, a store entry marker, the links map), an
 *   older Sous keeps the new key unchanged while it changes the keys beside it. Add it only when it
 *   is still correct after such a rewrite; otherwise raise the format's version.
 *
 * A test of a new key shows both: `expectOlderOutcome` in `test/support/forward-compat.ts` removes
 * the new content and checks that the file reads with nothing ignored and gives the older result.
 *
 * ```ts
 * formatObject({ name: z.string() });
 * // reads { name: "a", later: 1, "x-note": "n" } as { name: "a" }, ignoring the key 'later'
 * ```
 */
export function formatObject<Shape extends z.ZodRawShape>(shape: Shape) {
  return z.strictObject(shape);
}

/** Marks an entry of a droppable collection that reading left out, so its neighbours keep their places. */
const DROPPED_ENTRY: object = Object.freeze({});

/** The `params` marker of the issue a droppable collection adds for an entry it cannot read. */
const DROPPABLE_ENTRY_PARAM = "sousDroppableEntry";

/** The issue a droppable collection adds for one entry that failed its schema. */
function addDroppableIssue(ctx: z.RefinementCtx, path: PropertyKey[], issues: readonly z.core.$ZodIssue[]): void {
  ctx.addIssue({
    code: "custom",
    path,
    message: "is an entry this version of Sous cannot read",
    params: { [DROPPABLE_ENTRY_PARAM]: true, issues },
  });
}

/**
 * Marks a list whose entries may be left out one at a time. An entry that fails `entry` for any
 * reason (an unknown value, a missing field, a key the entry's schema refuses) is left out whole
 * and listed among what was ignored (`IgnoredItem`, kind `entry`); an unknown key inside an entry
 * is only dropped, as anywhere else. Outside a collection marked this way, a value this Sous does
 * not recognize makes the whole file unreadable.
 *
 * Mark a collection droppable only when leaving one entry out removes exactly that entry's effect
 * and never widens what the rest allows. A list of things to install may be droppable; a list of
 * exclusions or refusals never is, because dropping one would let through what it stopped.
 *
 * ```ts
 * droppableList(z.strictObject({ kind: z.enum(["a", "b"]) }));
 * // reads [{ kind: "a" }, { kind: "later" }] as [{ kind: "a" }], ignoring the entry [1]
 * ```
 */
export function droppableList<Entry extends z.ZodType>(entry: Entry) {
  return z.array(z.unknown()).transform((items, ctx) => {
    const kept: z.output<Entry>[] = [];
    items.forEach((item, index) => {
      if (item === DROPPED_ENTRY) return;
      const result = entry.safeParse(item);
      if (result.success) kept.push(result.data);
      else addDroppableIssue(ctx, [index], result.error.issues);
    });
    return kept;
  });
}

/**
 * Marks a map whose entries may be left out one at a time: an entry whose key fails `key`, or whose
 * value fails `entry`, is left out whole and listed among what was ignored. The rule for marking
 * one is `droppableList`'s.
 *
 * ```ts
 * droppableMap(z.string(), z.strictObject({ size: z.number() }));
 * // reads { a: { size: 1 }, b: { size: "big" } } as { a: { size: 1 } }, ignoring the entry 'b'
 * ```
 */
export function droppableMap<Key extends z.ZodType<string>, Entry extends z.ZodType>(key: Key, entry: Entry) {
  return z.record(z.string(), z.unknown()).transform((entries, ctx) => {
    const kept: Record<z.output<Key> & string, z.output<Entry>> = {} as Record<z.output<Key> & string, z.output<Entry>>;
    for (const [name, value] of Object.entries(entries)) {
      const keyResult = key.safeParse(name);
      const valueResult = entry.safeParse(value);
      if (keyResult.success && valueResult.success) {
        kept[name as z.output<Key> & string] = valueResult.data;
        continue;
      }
      const keyIssues = keyResult.success ? [] : keyResult.error.issues.map((issue) => ({ ...issue, message: `the key '${name}': ${issue.message}` }));
      addDroppableIssue(ctx, [name], [...keyIssues, ...(valueResult.success ? [] : valueResult.error.issues)]);
    }
    return kept;
  });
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
export const submissionsSchema = formatObject({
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

// --- Reading ------------------------------------------------------------------------------------

/** One thing reading a file left out; the contract's type (`types.ts`). */
export type { IgnoredItem };

/** What reading found to leave out, with the path as segments, so a writer can put it back. */
interface FoundItem extends IgnoredItem {
  readonly segments: readonly PropertyKey[];
  /** A reserved `x-` key: dropped and put back, never listed. */
  readonly extension: boolean;
}

/** A file read: its value with what it held that this Sous does not know left out, and what that was. */
export interface FormatRead<T> {
  readonly value: T;
  /** Every key and entry left out, in the order found; `[]` when there was none. */
  readonly ignored: IgnoredItem[];
}

/**
 * Reads a value as a format: checks its format version first (`checkFormatVersion`), then the
 * schema, leaving out every unknown key and every droppable entry that fails, and listing them.
 * Throws a ConfigError (never a raw ZodError) naming the format, the file and the path of every
 * remaining problem, or `NeedsNewerSousError` for a newer format version.
 *
 * @param schema - The zod schema for the format.
 * @param value - The already-parsed file contents.
 * @param sourceLabel - The file path (or other label) named in error messages.
 * @param format - The format's label and version.
 */
export function readFormat<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
  sourceLabel: string,
  format: FormatInfo
): FormatRead<z.output<Schema>> {
  checkFormatVersion(value, sourceLabel, format);
  const read = readLeniently(schema, value);
  if (!read.success) {
    throw new ConfigError([`Invalid ${format.label} at ${sourceLabel}:`, ...describeFailure(read)].join("\n"));
  }
  return { value: read.value, ignored: listed(read.found) };
}

/**
 * The same as `readFormat`, returning only the value; each item left out goes to `onIgnored`.
 */
export function parseFormat<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
  sourceLabel: string,
  format: FormatInfo,
  onIgnored?: (item: IgnoredItem) => void
): z.output<Schema> {
  const read = readFormat(schema, value, sourceLabel, format);
  if (onIgnored !== undefined) read.ignored.forEach((item) => onIgnored(item));
  return read.value;
}

/**
 * Checks a value against a format, returning the readable problems instead of throwing them. A
 * newer format version is not a problem with the file, so it still throws `NeedsNewerSousError`.
 */
export function checkFormat<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
  sourceLabel: string,
  format: FormatInfo
):
  | { value: z.output<Schema>; ignored: IgnoredItem[]; issues?: undefined }
  | { value?: undefined; ignored?: undefined; issues: string[] } {
  checkFormatVersion(value, sourceLabel, format);
  const read = readLeniently(schema, value);
  if (!read.success) return { issues: describeFailure(read) };
  return { value: read.value, ignored: listed(read.found) };
}

/**
 * Puts back into `value`, a file's new contents, what reading `previous` (the file as it was read,
 * already parsed) left out, so a rewrite by this Sous keeps what a newer one wrote. An item goes
 * back where its parent still exists and its key is free; inside a list, only when the list's known
 * content is unchanged, so an entry never lands beside different neighbours. `x-` keys go back too.
 *
 * Throws `NeedsNewerSousError` when `previous` is in a newer format version: no writer replaces a
 * file this Sous cannot read. A `previous` that does not read as the format at all gives nothing
 * back.
 *
 * @param schema - The zod schema for the format.
 * @param value - The new contents, as the writer built them.
 * @param previous - The file's contents as they were read, parsed but unchecked.
 * @param sourceLabel - The file path (or other label) the error names.
 * @param format - The format's label and version.
 */
export function restoreIgnored<T>(schema: z.ZodType, value: T, previous: unknown, sourceLabel: string, format: FormatInfo): T {
  checkFormatVersion(previous, sourceLabel, format);
  const read = readLeniently(schema, previous);
  if (!read.success || read.found.length === 0) return value;

  const dropped = read.found.filter((item) => item.kind === "entry");
  const restorer = new Restorer(previous, read.value, value, dropped);

  // An entry put back brings everything inside it.
  return restorer.restore(read.found.filter((item) => !dropped.some((entry) => isInside(item.segments, entry.segments))));
}

/**
 * The lines for a file that did not read: each problem, then each entry left out on the way, since
 * leaving one out can be why a check across the file fails (a recipe naming a repository whose
 * entry was left out).
 */
function describeFailure(read: Extract<LenientRead, { success: false }>): string[] {
  const dropped = read.found.filter((item) => item.kind === "entry").map((item) => `  - ${item.path}: was left out, because ${item.reason}`);
  return [...describeIssues(read.issues), ...dropped];
}

/**
 * The items a caller is shown: every one but the `x-` keys, and but the keys inside an entry left
 * out, which the entry stands for. An entry inside one left out is still shown: it says why the
 * outer one failed.
 */
function listed(found: readonly FoundItem[]): IgnoredItem[] {
  const dropped = found.filter((item) => item.kind === "entry");
  return found
    .filter((item) => !item.extension && !(item.kind === "key" && dropped.some((entry) => isInside(item.segments, entry.segments))))
    .map(({ path, kind, reason }) => ({ path, kind, reason }));
}

/** Whether `inner` lies strictly below `outer`. */
function isInside(inner: readonly PropertyKey[], outer: readonly PropertyKey[]): boolean {
  return inner.length > outer.length && outer.every((segment, index) => inner[index] === segment);
}

/** The outcome of `readLeniently`. */
type LenientRead =
  | { success: true; value: any; found: FoundItem[] }
  | { success: false; issues: z.core.$ZodIssue[]; found: FoundItem[] };

/**
 * Runs the schema, and while it fails only on what may be left out, leaves that out and runs it
 * again: first every unknown key (an outer failure can hide keys further in), then the innermost
 * failing droppable entries. A list entry is replaced by `DROPPED_ENTRY` rather than removed, so
 * every path found stays a path into the file as written. A value is finite, so the passes end;
 * the cap only guards against a schema that keeps reporting what was already removed.
 */
function readLeniently(schema: z.ZodType, value: unknown): LenientRead {
  let current = value;
  let copied = false;
  const found: FoundItem[] = [];

  for (let pass = 0; pass < 64; pass++) {
    const result = schema.safeParse(current);
    if (result.success) return { success: true, value: result.data, found };

    const keys = unknownKeysIn(result.error.issues, []);
    const entries = keys.length > 0 ? [] : droppedEntriesIn(result.error.issues, []);
    if (keys.length === 0 && entries.length === 0) return { success: false, issues: result.error.issues, found };

    if (!copied) {
      current = structuredClone(current);
      copied = true;
    }

    for (const key of keys) {
      const holder = valueAt(current, key.path);
      if (!isPlainObject(holder)) return { success: false, issues: result.error.issues, found };
      delete holder[key.key];
      found.push(keyItem(key.path, key.key));
    }

    for (const entry of entries) {
      const holder = valueAt(current, entry.path.slice(0, -1));
      const last = entry.path[entry.path.length - 1]!;
      if (Array.isArray(holder)) holder[last as number] = DROPPED_ENTRY;
      else if (isPlainObject(holder)) delete holder[last as string];
      else return { success: false, issues: result.error.issues, found };
      found.push({ segments: entry.path, path: formatIssuePath(entry.path), kind: "entry", reason: entry.reason, extension: false });
    }
  }

  /* c8 ignore next: the passes end once nothing is left to leave out */
  return { success: false, issues: schema.safeParse(current).error?.issues ?? [], found };
}

/** The item for one unknown key. */
function keyItem(holderPath: readonly PropertyKey[], key: string): FoundItem {
  const segments = [...holderPath, key];
  return {
    segments,
    path: formatIssuePath(segments),
    kind: "key",
    reason: `this version of Sous does not know the key '${key}'`,
    extension: key.startsWith("x-"),
  };
}

/** One unknown key zod reported, with the path of the object holding it. */
interface UnknownKey {
  path: PropertyKey[];
  key: string;
}

/** The issues a droppable collection recorded for one entry, or `undefined` for any other issue. */
function droppableIssues(issue: z.core.$ZodIssue): readonly z.core.$ZodIssue[] | undefined {
  if (issue.code !== "custom") return undefined;
  const params = (issue as { params?: Record<string, unknown> }).params;
  return params?.[DROPPABLE_ENTRY_PARAM] === true ? (params.issues as z.core.$ZodIssue[]) : undefined;
}

/**
 * Every unknown key zod reported, with its full path, including those inside a droppable entry.
 * Inside a union, only a branch whose every problem is an unknown key counts, so the value is
 * read as that branch.
 */
function unknownKeysIn(issues: readonly z.core.$ZodIssue[], prefix: readonly PropertyKey[]): UnknownKey[] {
  const found: UnknownKey[] = [];
  for (const issue of issues) {
    const path = [...prefix, ...issue.path];
    const inEntry = droppableIssues(issue);
    if (inEntry !== undefined) {
      found.push(...unknownKeysIn(inEntry, path));
    } else if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) found.push({ path, key });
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

/** One droppable entry to leave out: its full path, and why. */
interface DroppedEntry {
  path: PropertyKey[];
  reason: string;
}

/**
 * The droppable entries to leave out: for each failing one, the failing droppable entries inside
 * it when it has any (the innermost go first; the outer one goes on a later pass if it still
 * fails), otherwise the entry itself.
 */
function droppedEntriesIn(issues: readonly z.core.$ZodIssue[], prefix: readonly PropertyKey[]): DroppedEntry[] {
  const found: DroppedEntry[] = [];
  for (const issue of issues) {
    const inEntry = droppableIssues(issue);
    if (inEntry === undefined) continue;
    const path = [...prefix, ...issue.path];
    const inner = droppedEntriesIn(inEntry, path);
    if (inner.length > 0) found.push(...inner);
    else found.push({ path, reason: describeIssues(inEntry).map((line) => line.replace(/^\s*-\s*(?:\(root\): )?/, "")).join("; ") });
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

/**
 * Puts what reading left out back into new contents (`restoreIgnored`). Paths found while reading
 * are paths into the file as written; `toClean` turns one into a path into the value read, where
 * the list entries left out are gone, which is also a path into the new contents wherever the
 * lists are unchanged.
 */
class Restorer {
  constructor(
    private readonly previous: unknown,
    private readonly previousValue: unknown,
    private readonly value: unknown,
    private readonly dropped: readonly FoundItem[]
  ) {}

  /** The new contents with every item that has somewhere to go put back. */
  restore<T>(items: readonly FoundItem[]): T {
    const out = structuredClone(this.value) as T;
    const listEntries: FoundItem[] = [];

    for (const item of items) {
      if (!this.listsUnchanged(item.segments)) continue;
      if (item.kind === "entry" && Array.isArray(valueAt(this.previous, item.segments.slice(0, -1)))) {
        listEntries.push(item);
        continue;
      }
      const holder = valueAt(out, this.toClean(item.segments.slice(0, -1)));
      const key = item.segments[item.segments.length - 1] as string;
      if (isPlainObject(holder) && !Object.hasOwn(holder, key)) {
        holder[key] = structuredClone(valueAt(this.previous, item.segments));
      }
    }

    // The deepest lists first, so putting entries into an outer list never moves an inner one.
    const byDepth = [...listEntries].sort((left, right) => right.segments.length - left.segments.length || compareIndex(left, right));
    for (const item of byDepth) {
      const list = valueAt(out, this.toClean(item.segments.slice(0, -1)));
      const index = item.segments[item.segments.length - 1] as number;
      if (Array.isArray(list) && index <= list.length) list.splice(index, 0, structuredClone(valueAt(this.previous, item.segments)));
    }

    return out;
  }

  /** Whether every list on the way to `segments` holds the same known content in the new contents. */
  private listsUnchanged(segments: readonly PropertyKey[]): boolean {
    for (let length = 0; length < segments.length; length++) {
      const prefix = segments.slice(0, length);
      if (!Array.isArray(valueAt(this.previous, prefix))) continue;
      const clean = this.toClean(prefix);
      if (stableJsonStringify(valueAt(this.previousValue, clean)) !== stableJsonStringify(valueAt(this.value, clean))) return false;
    }
    return true;
  }

  /** A path into the file as written, as a path into the value read. */
  private toClean(segments: readonly PropertyKey[]): PropertyKey[] {
    return segments.map((segment, index) => {
      if (typeof segment !== "number") return segment;
      const list = segments.slice(0, index);
      const before = this.dropped.filter(
        (entry) => entry.segments.length === index + 1 && typeof entry.segments[index] === "number" && list.every((part, at) => entry.segments[at] === part) && (entry.segments[index] as number) < segment
      ).length;
      return segment - before;
    });
  }
}

/** Orders two list entries of the same depth by their index, lowest first. */
function compareIndex(left: FoundItem, right: FoundItem): number {
  return (left.segments[left.segments.length - 1] as number) - (right.segments[right.segments.length - 1] as number);
}

/** One readable line per problem zod found; `prefix` is the path of the value the issues are about. */
function describeIssues(issues: readonly z.core.$ZodIssue[], prefix: readonly PropertyKey[] = []): string[] {
  const lines: string[] = [];
  for (const issue of issues) {
    const path = [...prefix, ...issue.path];
    const where = formatIssuePath(path);
    const inEntry = droppableIssues(issue);
    if (inEntry !== undefined) {
      lines.push(...describeIssues(inEntry, path));
    } else if (issue.code === "unrecognized_keys") {
      const keys = issue.keys.map((key) => `'${key}'`).join(", ");
      const location = where.length > 0 ? `under '${where}'` : "at the top level";
      lines.push(`  - unknown key ${keys} ${location}.`);
    } else if (issue.code === "invalid_key") {
      // zod reports a bad record KEY as a generic "Invalid key in record" and
      // hides the real reason in a nested issue list. Show the reason, since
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
 * Writes a value of a JSON format sous writes back: stable JSON (`stableJsonStringify`). Given the
 * file's text as it was read, it first puts back what reading it left out (`restoreIgnored`), so
 * a rewrite keeps what a newer Sous wrote, and throws `NeedsNewerSousError` when that text is in a
 * newer format version. Text that is not JSON gives nothing back.
 *
 * @param schema - The zod schema for the format.
 * @param format - The format's label and version.
 * @param value - The new contents.
 * @param previous - The file's text as it was read, when there was a file.
 * @param sourceLabel - The file's path, named by the error; defaults to the format's label.
 */
export function stringifyFormat(schema: z.ZodType, format: FormatInfo, value: unknown, previous?: string, sourceLabel?: string): string {
  if (previous === undefined) return stableJsonStringify(value);

  let parsed: unknown;
  try {
    parsed = JSON.parse(previous);
  } catch {
    return stableJsonStringify(value);
  }

  return stableJsonStringify(restoreIgnored(schema, value, parsed, sourceLabel ?? `the ${format.label} being replaced`, format));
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
