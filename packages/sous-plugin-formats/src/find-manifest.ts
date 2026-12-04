/**
 * Finding one manifest in one directory, by its base name and every extension
 * a manifest may have.
 */

import fs from "node:fs";
import path from "node:path";
import { ConfigError } from "@sous-io/sous-plugin-api";
import { MANIFEST_EXTENSIONS } from "./formats/common.js";

/** Whether a path is a file. Defaults to the filesystem; a caller reading another tree (a git commit) hands in its own. */
export type FileProbe = (file: string) => boolean;

/** True when the path exists and is a regular file. */
export function isFileOnDisk(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

/**
 * Finds the one manifest with the given base name in a directory, trying each
 * supported extension. Returns undefined when there is none.
 *
 * Two manifests in one directory is a hard error rather than a first-match-win,
 * mirroring how sous treats two primary configs in one `.sous/` directory: a
 * silent winner would make the repo's behavior depend on an implementation
 * detail.
 *
 * @param directory - The directory to look in.
 * @param baseName - The manifest base name, without an extension.
 * @param label - Plain-language name of the manifest, used in error messages.
 * @param isFile - Whether a path is a file; the filesystem unless another tree is read.
 */
export function findManifest(
  directory: string,
  baseName: string,
  label: string,
  isFile: FileProbe = isFileOnDisk
): string | undefined {
  const found: string[] = [];
  for (const extension of MANIFEST_EXTENSIONS) {
    const candidate = path.join(directory, `${baseName}${extension}`);
    if (isFile(candidate)) found.push(candidate);
  }

  if (found.length > 1) {
    const names = found.map((entry) => path.basename(entry)).join(", ");
    throw new ConfigError(
      `Found more than one ${label} in ${directory}: ${names}.\n` +
        `  A directory holds exactly one ${label}. Remove the copies you do not want, ` +
        `so it is never ambiguous which one sous reads.`
    );
  }

  return found[0];
}

