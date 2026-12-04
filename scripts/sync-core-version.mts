/**
 * Holds every workspace package and the core recipe at the sous package's own
 * version.
 *
 * The version comes from `packages/sous/package.json`, the package published
 * as `@sous-io/sous`. Every other `packages/<name>/package.json` shares that
 * one version, because they are released together: `@sous-io/sous-plugin-api` is
 * published beside `@sous-io/sous`, and `pnpm publish` turns the `workspace:*`
 * range `@sous-io/sous` depends on it with into the version sous-plugin-api's own
 * package.json declares at that moment. A sous-plugin-api left behind would make
 * the published sous ask for an older sous-plugin-api. So the script writes the
 * version into each of them.
 *
 * VERSION PARITY is a hard rule of the repositories design: every project's
 * implicit `core` subscription asks for exactly the running sous version, so
 * `.sous/recipes/core/sous-skills/sous.recipe.yaml` must declare exactly that
 * version too. The script writes it there, leaving the rest of the
 * hand-written manifest as it was. This repository publishes that recipe itself
 * (tags only), and uses it live as one of its own recipes, so its lockfile pins
 * no core entry and has nothing to move.
 *
 * The release workflow (`.github/workflows/publish.yml`) runs it right after it
 * settles on the version a merge publishes, so the packages and the recipe are
 * bumped in the same release commit. Run it by hand the same way after editing
 * the version in `packages/sous/package.json` in a pull request:
 *
 *     pnpm version:sync
 *
 * It is idempotent. A file already at the package version is left untouched,
 * byte for byte, and the script reports that it had nothing to do.
 *
 * It reads the workspace packages from their TypeScript source, so nothing has
 * to be built first (see `lib/from-source.mts`).
 *
 * @param argv[2] - Optional repository root; defaults to the repository this
 *   script lives in. Only the tests pass it.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runFromSource } from "./lib/from-source.mts";

/** The published package, whose package.json holds the version everything follows. */
const SOUS_PACKAGE_DIR = path.join("packages", "sous");

/** Where the core recipe lives, relative to the repository root. */
const CORE_RECIPE_PATH = path.join(".sous", "recipes", "core", "sous-skills");

/** What one synchronization did to one workspace package's package.json. */
export type PackageSyncResult = {
  /** The package.json that was inspected. */
  packageJsonPath: string;
  /** The version it declared before. */
  from: string;
  /** Whether it had to be rewritten. */
  changed: boolean;
};

/** What one synchronization did. */
export type SyncResult = {
  /** The manifest that was inspected. */
  manifestPath: string;
  /** The version the sous package declares. */
  version: string;
  /** The version the recipe declared before. */
  from: string;
  /** Whether the recipe had to be rewritten. */
  changed: boolean;
  /** Every other workspace package, in directory order. */
  packages: PackageSyncResult[];
};

/** Reads the version `packages/sous/package.json` declares, or says why there is none. */
function readSousVersion(repoRoot: string): string {
  const packageJsonPath = path.join(repoRoot, SOUS_PACKAGE_DIR, "package.json");
  if (!fs.existsSync(packageJsonPath)) {
    throw new Error(
      `There is no package.json at ${packageJsonPath}.\n` +
        `  This script reads the sous package's version from there, so it has to be run ` +
        `against a sous repository.`
    );
  }

  const parsed = JSON.parse(fs.readFileSync(packageJsonPath, "utf8")) as { version?: unknown };
  if (typeof parsed.version !== "string" || parsed.version.trim() === "") {
    throw new Error(
      `The package.json at ${packageJsonPath} declares no version.\n` +
        `  Every workspace package and the core recipe take their version from that field, ` +
        `so there is nothing to copy.`
    );
  }
  return parsed.version.trim();
}

/**
 * Writes the version into every `packages/<name>/package.json` other than the
 * sous package's own, editing only the `version` value so the rest of each
 * file keeps its layout.
 */
async function syncPackageVersions(repoRoot: string, version: string): Promise<PackageSyncResult[]> {
  const { parseDocument } = await import("../packages/sous-lib-documents/src/index.js");
  const packagesDir = path.join(repoRoot, "packages");
  if (!fs.existsSync(packagesDir)) return [];

  const results: PackageSyncResult[] = [];
  const names = fs
    .readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && path.join("packages", entry.name) !== SOUS_PACKAGE_DIR)
    .map((entry) => entry.name)
    .sort();

  for (const name of names) {
    const packageJsonPath = path.join(packagesDir, name, "package.json");
    if (!fs.existsSync(packageJsonPath)) continue;

    const text = fs.readFileSync(packageJsonPath, "utf8");
    const document = parseDocument(text, "json");
    const value = document.value() as { version?: unknown } | null;
    const from = typeof value?.version === "string" ? value.version : "(none)";
    const changed = from !== version;

    if (changed) {
      document.atPath(["version"]).set(version);
      fs.writeFileSync(packageJsonPath, document.toString(), "utf8");
    }
    results.push({ packageJsonPath, from, changed });
  }
  return results;
}

/**
 * Reads the sous package's version and writes it into every other workspace
 * package and into the core recipe.
 *
 * @param repoRoot - The root of the sous repository to work on.
 */
export async function syncCoreVersion(repoRoot: string): Promise<SyncResult> {
  const { findRecipeManifest } = await import("../packages/sous-plugin-formats/src/manifests.js");
  const { setRecipeVersion } = await import("../packages/sous-plugin-authoring/src/release/bump.js");

  const version = readSousVersion(repoRoot);

  const recipeDir = path.join(repoRoot, CORE_RECIPE_PATH);
  const manifestPath = findRecipeManifest(recipeDir);
  if (manifestPath === undefined) {
    throw new Error(
      `There is no core recipe manifest in ${recipeDir}.\n` +
        `  The core recipe is the offline seed every install ships; restore it, ` +
        `then run this script again.`
    );
  }

  const written = setRecipeVersion(manifestPath, version);
  const packages = await syncPackageVersions(repoRoot, version);

  return {
    manifestPath,
    version,
    from: written.from,
    changed: written.from !== written.to,
    packages,
  };
}

/**
 * The command line around `syncCoreVersion`: resolve the repository root, do
 * the work, and say in plain language what happened.
 */
async function main(): Promise<void> {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(process.argv[2] ?? path.join(scriptDir, ".."));
  const shown = (file: string): string => path.relative(repoRoot, file) || file;

  let result: SyncResult;
  try {
    result = await syncCoreVersion(repoRoot);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    return;
  }

  const moved = result.packages.filter((entry) => entry.changed);
  if (moved.length > 0) {
    console.log(`Set ${moved.length} workspace package${moved.length === 1 ? "" : "s"} to version ${result.version}:`);
    for (const entry of moved) console.log(`  ${shown(entry.packageJsonPath)}, from ${entry.from}`);
  } else if (result.packages.length > 0) {
    console.log(`Every workspace package already declares version ${result.version}.`);
  }

  if (result.changed) {
    console.log(
      `Set the core recipe in ${shown(result.manifestPath)} to version ${result.version}, from ${result.from}.`
    );
  } else {
    console.log(`The core recipe in ${shown(result.manifestPath)} already declares version ${result.version}.`);
  }
}

// Run as a command (the workflow, `pnpm version:sync`, the tests); importing
// the file only defines `syncCoreVersion`.
const entryPoint = process.argv[1];
if (entryPoint !== undefined && import.meta.url === pathToFileURL(entryPoint).href) {
  runFromSource(import.meta.url);
  await main();
}
