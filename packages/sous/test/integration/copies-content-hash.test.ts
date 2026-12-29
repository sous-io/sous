/**
 * The content hashes a release records: a recipe without `copies` gets exactly the index entry and
 * tag message Sous 1.7.1 wrote for it (the values below were produced by `sous repo release` of
 * Sous 1.7.1 from the same files), and a recipe with copies keeps the hash of its folder alone,
 * the copied files being covered by the separate copies hash. Proven for a repository with an index
 * file and for a tags-only one; the hashes are what a subscriber's lockfile pins.
 */

import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { hashDirectory, hashFiles } from "@sous-io/sous-plugin-formats";
import { CopiesWorld, INSTALLED_WAYS, readIndex, readLockfile, recipePath, releasedHashes, tagMessage, type RepoSpec } from "../utils/copies-ways.js";

/** Per-test budget: each one boots the real CLI up to five times. */
const CLI_TIMEOUT = 180_000;

const world = new CopiesWorld("sous-copies-hash-");

afterAll(() => {
  world.cleanup();
});

/** A recipe without copies, beside one with copies. */
const SPEC: RepoSpec = {
  files: { "docs/guide.md": "The guide.\n" },
  recipes: [
    { name: "plain", manifest: { description: "A recipe without copies." }, files: { "skills/plain/SKILL.md": "# Plain\n\nNo copies here.\n" } },
    { name: "copying", manifest: { copies: [{ include: ["docs/**/*"], destination: "skills/copying/references" }] }, files: { "skills/copying/SKILL.md": "# Copying\n" } },
  ],
};

/** The recipe folder hash Sous 1.7.1 recorded for tooling/plain. */
const PLAIN_HASH = "sha256-adadb7a228b105adc7a299e3902a48524b36d5c5147be9ae14171fb43cb4537f";

/** The index entry Sous 1.7.1 wrote for tooling/plain 1.0.0, without `releasedAt`. */
const PLAIN_ENTRY = {
  contents: [{ hash: "sha256-63dc049e590e43b22d8e34aac18f613cd9d4db078fda617651ea4bc5eaddb627", kind: "skills", name: "plain" }],
  dependencies: {},
  depends: [],
  hash: PLAIN_HASH,
  prerelease: false,
  recommends: [],
  subscribes: [],
  tag: "tooling/plain@1.0.0",
  variables: [],
};

/** The tag message Sous 1.7.1 wrote for tooling/plain 1.0.0. */
const PLAIN_TAG = `Release tooling/plain version 1.0.0\n\nSous-Hash: ${PLAIN_HASH}`;

describe("the content hashes of a release", () => {
  /**
   * A recipe that does not use copies is released exactly as before: the same index entry, with
   * no `copies` key, and the same tag message, with no `Sous-Copies-Hash:` line.
   *
   * sous repo release --yes
   * // -> tooling/plain@1.0.0: "Release tooling/plain version 1.0.0\n\nSous-Hash: sha256-adad..."
   */
  it.each(INSTALLED_WAYS)(
    "should release a recipe without copies exactly as Sous 1.7.1 did (%s)",
    (way) => {
      const setup = world.setUp(way, SPEC);

      expect(tagMessage(setup.repo, "tooling/plain@1.0.0")).toBe(PLAIN_TAG);
      if (way === "installed-index") {
        const { releasedAt: _releasedAt, ...entry } = readIndex(setup.repo).recipes["tooling/plain"]!.versions["1.0.0"]!;
        expect(entry).toEqual(PLAIN_ENTRY);
      }
      expect(readLockfile(setup.project).recipes["tooling/plain"]!.hash).toBe(PLAIN_HASH);
    },
    CLI_TIMEOUT
  );

  /**
   * A recipe with copies records the hash of its folder alone, which the subscriber's lockfile
   * pins, and a separate copies hash of the copied files at their repository paths.
   *
   * hash        === hashDirectory(recipes/tooling/copying)
   * copies hash === hashFiles([docs/guide.md])
   */
  it.each(INSTALLED_WAYS)(
    "should record the folder hash alone, and the copied files in the copies hash (%s)",
    async (way) => {
      const setup = world.setUp(way, SPEC);
      const folder = await hashDirectory(path.join(setup.repo, recipePath("copying")));

      expect(releasedHashes(setup.repo, "tooling/copying", "1.0.0")).toEqual({
        hash: folder,
        copies: await hashFiles([{ path: "docs/guide.md", file: path.join(setup.repo, "docs/guide.md") }]),
      });
      expect(readLockfile(setup.project).recipes["tooling/copying"]!.hash).toBe(folder);
    },
    CLI_TIMEOUT
  );
});
