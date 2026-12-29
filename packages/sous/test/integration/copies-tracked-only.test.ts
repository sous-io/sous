/**
 * A copy takes only files git tracks: an untracked file and a gitignored file under the copied
 * folder are not copied by a build from a working copy, and are not part of a release (not in the
 * store, not in the copies hash). Proven for every way a project uses a recipe (see
 * `test/utils/copies-ways.ts`).
 */

import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { hashFiles } from "@sous-io/sous-plugin-formats";
import { CopiesWorld, INSTALLED_WAYS, WAYS, describeWay, readTree, releasedHashes, skillDir, storeEntry, writeAt, type RepoSpec } from "../utils/copies-ways.js";

/** Per-test budget: each one boots the real CLI up to six times. */
const CLI_TIMEOUT = 180_000;

const world = new CopiesWorld("sous-copies-tracked-");

afterAll(() => {
  world.cleanup();
});

/** `docs/guide.md` is tracked; `docs/ignored.md` is gitignored; `docs/untracked.md` is written after the commit. */
const SPEC: RepoSpec = {
  files: { "docs/guide.md": "The guide.\n", ".gitignore": "docs/ignored.md\n" },
  recipes: [{ name: "example", manifest: { copies: [{ include: ["docs/**/*"], destination: "skills/example/references" }] }, files: { "skills/example/SKILL.md": "# Example\n" } }],
  beforeCommit: (root) => writeAt(root, "docs/ignored.md", "Ignored.\n"),
  afterCommit: (root) => writeAt(root, "docs/untracked.md", "Untracked.\n"),
};

describe("only tracked files are copied", () => {
  /**
   * The project gets the tracked file alone.
   *
   * docs/guide.md (tracked), docs/ignored.md (gitignored), docs/untracked.md (untracked)
   * // -> references/guide.md only
   */
  it.each(WAYS)(
    "should copy neither an untracked nor a gitignored file (%s)",
    (way) => {
      const setup = world.setUp(way, SPEC);

      expect(Object.keys(readTree(path.join(skillDir(setup.project, "example"), "references"))), describeWay(way)).toEqual(["guide.md"]);
    },
    CLI_TIMEOUT
  );

  /**
   * A release made with both files on disk leaves them out of the store and the copies hash.
   *
   * 1.0.0+copies/docs holds guide.md alone; copies hash === hashFiles([docs/guide.md])
   */
  it.each(INSTALLED_WAYS)(
    "should leave an untracked and a gitignored file out of the release (%s)",
    async (way) => {
      const setup = world.setUp(way, SPEC);

      expect(Object.keys(readTree(storeEntry(setup.home, setup.project, "tooling/example", "1.0.0+copies"))).filter((file) => !file.startsWith(".sous."))).toEqual([
        "docs/guide.md",
      ]);
      expect(releasedHashes(setup.repo, "tooling/example", "1.0.0").copies).toBe(
        await hashFiles([{ path: "docs/guide.md", file: path.join(setup.repo, "docs/guide.md") }])
      );
    },
    CLI_TIMEOUT
  );
});
