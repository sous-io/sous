/**
 * A copy's `exclude` patterns apply everywhere: an excluded file is not written into the
 * subscriber's project, and for an installed recipe it is not in the store and not counted in the
 * copies hash the release recorded. Proven for every way a project uses a recipe (see
 * `test/utils/copies-ways.ts`).
 */

import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { hashFiles } from "@sous-io/sous-plugin-formats";
import { CopiesWorld, INSTALLED_WAYS, WAYS, describeWay, readTree, releasedHashes, skillDir, storeEntry, type RepoSpec } from "../utils/copies-ways.js";

/** Per-test budget: each one boots the real CLI up to six times. */
const CLI_TIMEOUT = 180_000;

const world = new CopiesWorld("sous-copies-exclude-");

afterAll(() => {
  world.cleanup();
});

/** A repository whose recipe copies `docs/`, leaving out `docs/adrs/` and every draft. */
const SPEC: RepoSpec = {
  files: {
    "docs/guide.md": "The guide.\n",
    "docs/install/linux.md": "Linux.\n",
    "docs/adrs/0001-first.md": "An ADR.\n",
    "docs/notes.draft.md": "A draft.\n",
  },
  recipes: [
    {
      name: "example",
      manifest: {
        copies: [{ include: ["docs/**/*"], exclude: ["docs/adrs/**", "**/*.draft.md"], destination: "skills/example/references", verbatim: true }],
      },
      files: { "skills/example/SKILL.md": "# Example\n" },
    },
  ],
};

/** The files the copy keeps, at their repository paths. */
const KEPT = ["docs/guide.md", "docs/install/linux.md"];

describe("a copy's exclude patterns", () => {
  /**
   * An excluded file never reaches the project.
   *
   * exclude: [docs/adrs/**, **\/*.draft.md]
   * // -> references/guide.md and references/install/linux.md only
   */
  it.each(WAYS)(
    "should leave excluded files out of the project (%s)",
    (way) => {
      const setup = world.setUp(way, SPEC);

      expect(Object.keys(readTree(path.join(skillDir(setup.project, "example"), "references"))).sort(), describeWay(way)).toEqual([
        "guide.md",
        "install/linux.md",
      ]);
    },
    CLI_TIMEOUT
  );

  /**
   * For an installed recipe, the store's `+copies` entry holds only the kept files at their
   * repository paths, and the copies hash the release recorded is the hash of those files alone.
   *
   * $SOUS_HOME/cache/localhost/<repo>/tooling/example/1.0.0+copies/docs/{guide.md,install/linux.md}
   * copies hash === hashFiles([docs/guide.md, docs/install/linux.md])
   */
  it.each(INSTALLED_WAYS)(
    "should neither store nor hash excluded files (%s)",
    async (way) => {
      const setup = world.setUp(way, SPEC);
      const entry = storeEntry(setup.home, setup.project, "tooling/example", "1.0.0+copies");

      expect(Object.keys(readTree(entry)).filter((file) => !file.startsWith(".sous.")).sort()).toEqual(KEPT);
      expect(releasedHashes(setup.repo, "tooling/example", "1.0.0").copies).toBe(
        await hashFiles(KEPT.map((file) => ({ path: file, file: path.join(setup.repo, file) })))
      );
    },
    CLI_TIMEOUT
  );
});
