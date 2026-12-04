/**
 * Where a repository's manifest is, and where its published data is. This
 * module is the one owner of both answers; nothing else lists the places a
 * `sous.repo.yaml` may be.
 *
 * The manifest is looked for at the repository root first, then in `.sous/`.
 * The published data is wherever the manifest says (`publishedDataOf`).
 */

import fs from "node:fs";
import path from "node:path";
import { INDEX_FILENAME, MANIFEST_EXTENSIONS, REPO_MANIFEST_BASENAME, SOUS_DIRNAME } from "./formats/common.js";
import { INDEX_EMBEDDED, INDEX_TAGS } from "./formats/repo-manifest.js";
import { findManifest, isFileOnDisk, type FileProbe } from "./find-manifest.js";
import type { PublishedDataLocation, RepoManifest, RepoManifestLocation } from "./types.js";

/**
 * The directories a repository manifest may sit in, relative to the
 * repository root, in the order they are looked in: the root itself, then
 * `.sous/`.
 */
export const REPO_MANIFEST_DIRECTORIES: readonly string[] = [".", SOUS_DIRNAME];

/**
 * Every path a repository manifest may have, relative to the repository root,
 * with forward slashes, in the order `locateRepoManifest` looks: each
 * directory of `REPO_MANIFEST_DIRECTORIES`, each manifest extension in turn.
 * A client reading a repository it cannot list (over HTTP) tries them in
 * this order, and the first one found is the manifest.
 *
 * ```ts
 * repoManifestCandidates();
 * // -> ["sous.repo.yaml", "sous.repo.yml", "sous.repo.json", "sous.repo.jsonc",
 * //     ".sous/sous.repo.yaml", ".sous/sous.repo.yml", ".sous/sous.repo.json", ".sous/sous.repo.jsonc"]
 * ```
 */
export function repoManifestCandidates(): string[] {
  return REPO_MANIFEST_DIRECTORIES.flatMap((directory) =>
    MANIFEST_EXTENSIONS.map((extension) => path.posix.join(directory, `${REPO_MANIFEST_BASENAME}${extension}`))
  );
}

/**
 * Finds the repository manifest of the repository at `root`: the first of
 * `REPO_MANIFEST_DIRECTORIES` that holds one. When both hold one, the one at
 * the root is used.
 *
 * ```ts
 * locateRepoManifest("/work/widget");
 * // -> { path: "/work/widget/.sous/sous.repo.yaml", directory: "/work/widget/.sous", root: "/work/widget" }
 * ```
 *
 * @param root - The repository root.
 * @param isFile - Whether a path is a file; the filesystem unless another tree (a git commit) is read.
 * @throws ConfigError when one directory holds two manifests (`sous.repo.yaml` and `sous.repo.json`).
 */
export function locateRepoManifest(root: string, isFile: FileProbe = isFileOnDisk): RepoManifestLocation | undefined {
  const resolvedRoot = path.resolve(root);

  for (const relative of REPO_MANIFEST_DIRECTORIES) {
    const directory = path.join(resolvedRoot, relative);
    const found = findManifest(directory, REPO_MANIFEST_BASENAME, "repo manifest", isFile);

    if (found !== undefined) {
      return { path: found, directory, root: resolvedRoot };
    }
  }

  return undefined;
}

/**
 * Where a repository's published data lives, by the manifest's `index`
 * setting and what sits beside the manifest:
 *
 * - `index: tags`: the repository's tags alone (`{ kind: "tags" }`);
 * - `index: <path>.json`: a file at that path, relative to the repository root;
 * - `index: embedded`, or a `published:` block: the manifest itself;
 * - otherwise, a `sous.index.json` beside the manifest;
 * - otherwise nothing is published yet (`{ kind: "none" }`).
 *
 * @param manifest - The validated manifest.
 * @param location - Where it was found.
 * @param exists - Whether a file exists; `fs.existsSync` unless a test hands in its own.
 */
export function publishedDataOf(
  manifest: RepoManifest,
  location: RepoManifestLocation,
  exists: (file: string) => boolean = fs.existsSync
): PublishedDataLocation {
  if (manifest.index === INDEX_TAGS) {
    return { kind: "tags" };
  }

  if (manifest.index !== undefined && manifest.index !== INDEX_EMBEDDED) {
    return { kind: "file", path: path.join(location.root, manifest.index) };
  }

  if (manifest.index === INDEX_EMBEDDED || manifest.published !== undefined) {
    return { kind: "embedded" };
  }

  const beside = path.join(location.directory, INDEX_FILENAME);

  return exists(beside) ? { kind: "file", path: beside } : { kind: "none" };
}
