/**
 * Reading Repositories files off disk.
 *
 * Manifests are HAND-WRITTEN, and deliberately never JavaScript: a manifest is
 * data, so sous can read, validate and browse it without executing anything,
 * including before the repository is trusted. So a manifest is YAML (`.yaml`, `.yml`) or
 * JSON (`.json`, `.jsonc`), and the JSON dialect is permissive, allowing line
 * comments, block comments and trailing commas, so a manifest can explain
 * itself.
 *
 * Machine-written files (the index, the lockfile, store entry markers, the
 * links map) are strict JSON; nothing writes a comment into them, so nothing
 * needs to tolerate one.
 *
 * Every function here returns raw, unvalidated data. Pass the result to the
 * matching `parseX` helper in `formats/` to validate it.
 */

import fs from "node:fs";
import fsPromises from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import { parse as parseJsonc, printParseErrorCode, type ParseError } from "jsonc-parser";
import { ConfigError, NotFoundError } from "@sous-io/sous-plugin-api";
import {
  MANIFEST_EXTENSIONS,
  NAMESPACE_MANIFEST_BASENAME,
  RECIPE_MANIFEST_BASENAME,
  REPO_MANIFEST_BASENAME,
  SOUS_DIRNAME,
} from "./formats/common.js";
import type { IgnoredItem } from "./formats/common.js";
import { parseRecipeManifest, RECIPE_MANIFEST_LABEL, type DependencyRefChecker } from "./formats/recipe-manifest.js";
import { parseRepoManifest, REPO_MANIFEST_FORMAT } from "./formats/repo-manifest.js";
import { NAMESPACE_MANIFEST_FORMAT, parseNamespaceManifest } from "./formats/namespace-manifest.js";
import { inFile } from "./ignored.js";
import { findManifest, isFileOnDisk, type FileProbe } from "./find-manifest.js";
import { locateRepoManifest } from "./repo-location.js";
import type {
  FormatsIgnored,
  FormatsManifests,
  FoundManifest,
  ManifestKind,
  NamespaceManifest,
  RecipeManifest,
  RepoManifest,
} from "./types.js";

export { findManifest, isFileOnDisk, type FileProbe } from "./find-manifest.js";

/** Reads a file as UTF-8, raising a ConfigError naming it when that fails. */
function readFileText(filePath: string, label: string): string {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch (error) {
    throw unreadable(filePath, label, error);
  }
}

function unreadable(filePath: string, label: string, error: unknown): ConfigError {
  const reason = (error as NodeJS.ErrnoException).code === "ENOENT" ? "does not exist" : "could not be read";
  return new ConfigError(`The ${label} at ${filePath} ${reason}.\n  ${(error as Error).message}`);
}

/** Turns a jsonc-parser error offset into a `line N, column N` string. */
function describeOffset(text: string, offset: number): string {
  const before = text.slice(0, offset);
  const line = before.split("\n").length;
  const column = offset - before.lastIndexOf("\n");
  return `line ${line}, column ${column}`;
}

/**
 * Parses permissive JSON: standard JSON plus line comments, block comments and
 * trailing commas. Used for hand-written `.json` and `.jsonc` files, and for
 * `.jsonc` config layers.
 *
 * @param text - The file's contents.
 * @param sourceLabel - The file path, named in error messages.
 */
export function parseJsoncText(text: string, sourceLabel: string): unknown {
  const errors: ParseError[] = [];
  const value = parseJsonc(text, errors, {
    allowTrailingComma: true,
    disallowComments: false,
  });

  if (errors.length > 0) {
    const first = errors[0]!;
    throw new ConfigError(
      `Could not parse ${sourceLabel} as JSON:\n` +
        `  ${printParseErrorCode(first.error)} at ${describeOffset(text, first.offset)}.\n` +
        `  Comments and trailing commas are allowed; anything else must be valid JSON.`
    );
  }

  return value;
}

/**
 * Parses YAML, raising a ConfigError that carries the parser's own message.
 *
 * @param text - The file's contents.
 * @param sourceLabel - The file path, named in error messages.
 */
export function parseYamlText(text: string, sourceLabel: string): unknown {
  try {
    return YAML.parse(text);
  } catch (error) {
    throw new ConfigError(
      `Could not parse ${sourceLabel} as YAML:\n  ${(error as Error).message}`
    );
  }
}

/**
 * Loads a hand-written manifest, picking the parser by extension: `.yaml` and
 * `.yml` are YAML, `.json` and `.jsonc` are permissive JSON. Returns raw,
 * unvalidated data.
 *
 * @param filePath - Absolute path to the manifest file.
 */
export function loadManifestFile(filePath: string): unknown {
  const extension = path.extname(filePath).toLowerCase();
  const text = readFileText(filePath, "manifest");

  if (extension === ".yaml" || extension === ".yml") {
    return parseYamlText(text, filePath);
  }
  if (extension === ".json" || extension === ".jsonc") {
    return parseJsoncText(text, filePath);
  }

  throw notAManifestFormat(filePath, extension);
}

function notAManifestFormat(filePath: string, extension: string): ConfigError {
  return new ConfigError(
    `Cannot read the manifest at ${filePath}: '${extension}' is not a manifest format.\n` +
      `  A manifest is written as ${MANIFEST_EXTENSIONS.join(", ")}. Manifests are never ` +
      `JavaScript, because a manifest is data that sous reads, validates and browses ` +
      `without executing anything, including before the repository is trusted.`
  );
}

/**
 * Loads a machine-written JSON file (the index, a lockfile, a store entry
 * marker, a links map) with strict JSON parsing. Returns raw, unvalidated data.
 *
 * @param filePath - Absolute path to the file.
 * @param label - Plain-language name of the file, used in error messages.
 */
export function loadJsonFile(filePath: string, label: string): unknown {
  const text = readFileText(filePath, label);
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new ConfigError(
      `Could not parse the ${label} at ${filePath} as JSON:\n  ${(error as Error).message}\n` +
        `  This file is written by sous; if it has been edited by hand, restoring it from ` +
        `version control is usually the quickest fix.`
    );
  }
}

/**
 * Finds the repo manifest of a repository: at its root, then in `.sous/`
 * (`locateRepoManifest`).
 *
 * @param repoRoot - The repository's root directory.
 * @param isFile - Whether a path is a file; the filesystem unless another tree is read.
 */
export function findRepoManifest(repoRoot: string, isFile: FileProbe = isFileOnDisk): string | undefined {
  return locateRepoManifest(repoRoot, isFile)?.path;
}

/**
 * Finds the namespace manifest in a directory.
 *
 * @param directory - The directory to look in.
 * @param isFile - Whether a path is a file; the filesystem unless another tree is read.
 */
export function findNamespaceManifest(directory: string, isFile: FileProbe = isFileOnDisk): string | undefined {
  return findManifest(directory, NAMESPACE_MANIFEST_BASENAME, "namespace manifest", isFile);
}

/**
 * Finds the recipe manifest in a recipe folder.
 *
 * @param recipeDir - The recipe's directory.
 * @param isFile - Whether a path is a file; the filesystem unless another tree is read.
 */
export function findRecipeManifest(recipeDir: string, isFile: FileProbe = isFileOnDisk): string | undefined {
  return findManifest(recipeDir, RECIPE_MANIFEST_BASENAME, "recipe manifest", isFile);
}

/**
 * Finds the repo manifest and raises a ConfigError naming the directory when
 * there is none, for callers that require one.
 *
 * @param repoRoot - The repository's root directory.
 */
export function requireRepoManifest(repoRoot: string): string {
  const found = findRepoManifest(repoRoot);
  if (found === undefined) throw new ConfigError(missingRepoManifestMessage(repoRoot));
  return found;
}

function missingRepoManifestMessage(repoRoot: string): string {
  return (
    `No repo manifest in ${repoRoot}.\n` +
    `  A sous repository declares itself with a '${REPO_MANIFEST_BASENAME}${MANIFEST_EXTENSIONS[0]}' ` +
    `file at its root, or in its '${SOUS_DIRNAME}' directory.`
  );
}

/**
 * Finds the recipe manifest and raises a ConfigError naming the directory when
 * there is none, for callers that require one.
 *
 * @param recipeDir - The recipe's directory.
 */
export function requireRecipeManifest(recipeDir: string): string {
  const found = findRecipeManifest(recipeDir);
  if (found === undefined) throw new ConfigError(missingRecipeManifestMessage(recipeDir));
  return found;
}

function missingRecipeManifestMessage(recipeDir: string): string {
  return (
    `No recipe manifest in ${recipeDir}.\n` +
    `  Every directory listed under 'recipes' in a repo manifest holds a ` +
    `'${RECIPE_MANIFEST_BASENAME}${MANIFEST_EXTENSIONS[0]}' file.`
  );
}

// --- formats.manifests --------------------------------------------------------------------------

/** Where `createManifests` gets what it cannot do itself. */
export interface ManifestsDeps {
  /** Checks a `depends`, `subscribes` or `recommends` ref; see `DependencyRefChecker`. */
  checkRef?: DependencyRefChecker;
  /** Where what reading a manifest left out is recorded too (`formats.ignored`). */
  ignored?: () => FormatsIgnored;
}

/**
 * Builds `formats.manifests`: finds, reads and checks manifest files on disk.
 *
 * @param deps - The dependency ref checker, when refs are available, and the record of what was left out.
 */
export function createManifests(deps: ManifestsDeps = {}): FormatsManifests {
  const label = (kind: ManifestKind) => `${kind} manifest`;

  const find = (directory: string, kind: ManifestKind, isFile: FileProbe = isFileOnDisk) => {
    if (kind === "repo") return findRepoManifest(directory, isFile);
    if (kind === "namespace") return findNamespaceManifest(directory, isFile);
    return findRecipeManifest(directory, isFile);
  };

  async function read<T>(
    directory: string,
    kind: ManifestKind,
    format: string,
    parse: (value: unknown, source: string, onIgnored: (item: IgnoredItem) => void) => T
  ): Promise<FoundManifest<T> | undefined> {
    const file = find(directory, kind);
    if (file === undefined) return undefined;
    const ignored: ReturnType<typeof inFile>[] = [];
    const manifest = parse(await readManifestFile(file), file, (item) => ignored.push(inFile(item, file, format)));
    if (ignored.length > 0) deps.ignored?.().record(ignored);
    return { path: file, manifest, ignored };
  }

  const readRecipe = (directory: string) =>
    read(directory, "recipe", RECIPE_MANIFEST_LABEL, (value, source, onIgnored) =>
      parseRecipeManifest(value, source, deps.checkRef, onIgnored) as RecipeManifest
    );
  const readRepo = (directory: string) =>
    read(directory, "repo", REPO_MANIFEST_FORMAT.label, (value, source, onIgnored) =>
      parseRepoManifest(value, source, onIgnored) as unknown as RepoManifest
    );
  const readNamespace = (directory: string) =>
    read(directory, "namespace", NAMESPACE_MANIFEST_FORMAT.label, (value, source, onIgnored) =>
      parseNamespaceManifest(value, source, onIgnored) as NamespaceManifest
    );

  async function require_<T>(
    directory: string,
    kind: ManifestKind,
    reader: (directory: string) => Promise<FoundManifest<T> | undefined>
  ): Promise<FoundManifest<T>> {
    const found = await reader(directory);
    if (found !== undefined) return found;
    const message =
      kind === "recipe" ? missingRecipeManifestMessage(directory) : missingRepoManifestMessage(directory);
    throw new NotFoundError(label(kind), directory, message);
  }

  return {
    find,
    readRecipe,
    readRepo,
    readNamespace,
    requireRecipe: (directory) => require_(directory, "recipe", readRecipe),
    requireRepo: (directory) => require_(directory, "repo", readRepo),
    parseText: (text, fileName) => parseManifestText(text, fileName),
    readFile: (filePath) => readManifestFile(filePath),
  };
}

/** Parses YAML, JSON or JSONC text by the extension of `fileName`, unchecked. */
export function parseManifestText(text: string, fileName: string): unknown {
  const extension = path.extname(fileName).toLowerCase();
  if (extension === ".yaml" || extension === ".yml") return parseYamlText(text, fileName);
  if (extension === ".json" || extension === ".jsonc") return parseJsoncText(text, fileName);
  throw notAManifestFormat(fileName, extension);
}

/** Reads and parses a YAML, JSON or JSONC file, unchecked. */
export async function readManifestFile(filePath: string): Promise<unknown> {
  let text: string;
  try {
    text = await fsPromises.readFile(filePath, "utf8");
  } catch (error) {
    throw unreadable(filePath, "manifest", error);
  }
  return parseManifestText(text, filePath);
}
