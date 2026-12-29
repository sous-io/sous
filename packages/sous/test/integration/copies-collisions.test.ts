/**
 * Two files at one path inside a recipe: a copied file replaces the recipe's own file, and of two
 * copies the one listed later wins. A build from a working copy warns with both sources, a build of
 * an installed recipe does not, and `sous repo release --check` lists the path with both sources. Proven for every way a project
 * uses a recipe (see `test/utils/copies-ways.ts`).
 */

import { afterAll, describe, expect, it } from "vitest";
import { CopiesWorld, INSTALLED_WAYS, WAYS, WORKING_COPY_WAYS, describeWay, flat, readTextTree, skillDir, type RepoSpec } from "../utils/copies-ways.js";

/** Per-test budget: each one boots the real CLI up to six times. */
const CLI_TIMEOUT = 180_000;

const world = new CopiesWorld("sous-copies-collisions-");

afterAll(() => {
  world.cleanup();
});

/** The recipe's own `install.md`, and two copies that both land a file at `skills/example/install.md`. */
const SPEC: RepoSpec = {
  files: { "docs/install.md": "from docs\n", "notes/install.md": "from notes\n" },
  recipes: [
    {
      name: "example",
      manifest: {
        copies: [
          { include: ["docs/install.md"], destination: "skills/example" },
          { include: ["notes/install.md"], destination: "skills/example" },
        ],
      },
      files: { "skills/example/SKILL.md": "# Example\n", "skills/example/install.md": "the recipe's own\n" },
    },
  ],
};

const OVER_OWN = "In the recipe tooling/example, the copied file 'notes/install.md' (copies[1]) replaces the recipe's own file 'skills/example/install.md'.";
const LATER_COPY =
  "In the recipe tooling/example, two copied files land at 'skills/example/install.md': 'notes/install.md' (copies[1]) replaces 'docs/install.md' (copies[0]).";

describe("two files landing at one path", () => {
  /**
   * The later copy's file is the one built, over the earlier copy's and the recipe's own.
   *
   * own skills/example/install.md, copies[0] docs/install.md, copies[1] notes/install.md
   * // -> .claude/skills/example/install.md: "from notes"
   */
  it.each(WAYS)(
    "should build the file of the copy listed last (%s)",
    (way) => {
      const setup = world.setUp(way, SPEC);

      expect(readTextTree(skillDir(setup.project, "example"))["install.md"], describeWay(way)).toBe("from notes\n");
    },
    CLI_TIMEOUT
  );

  /**
   * A build from a working copy warns about each replaced file, naming both sources.
   *
   * sous build
   * // -> warning: ... the copied file 'notes/install.md' (copies[1]) replaces the recipe's own file ...
   */
  it.each(WORKING_COPY_WAYS)(
    "should warn about each path where two files land (%s)",
    (way) => {
      const setup = world.setUp(way, SPEC);

      expect(flat(setup.built.stderr)).toContain(OVER_OWN);
      expect(flat(setup.built.stderr)).toContain(LATER_COPY);
    },
    CLI_TIMEOUT
  );

  /**
   * A subscriber's build of an installed recipe says nothing about its collisions: they are the
   * recipe author's to fix, and `sous repo release --check` listed them.
   *
   * sous build   (the recipe installed from a repository)
   * // -> no "replaces" line on stderr
   */
  it.each(INSTALLED_WAYS)(
    "should not warn about paths where two files land in an installed recipe (%s)",
    (way) => {
      const setup = world.setUp(way, SPEC);

      expect(flat(setup.built.stderr)).not.toContain(OVER_OWN);
      expect(flat(setup.built.stderr)).not.toContain(LATER_COPY);
    },
    CLI_TIMEOUT
  );

  /**
   * `sous repo release --check` lists the path with both sources, on stdout.
   *
   * sous repo release --check
   * // -> In tooling/example, two files land at the same path. The file that replaces the other is the one shipped:
   */
  it.each(INSTALLED_WAYS)(
    "should list each path where two files land in release --check (%s)",
    (way) => {
      const home = world.dir("home");
      const repo = world.repository(SPEC, way === "installed-tags" ? "tags" : "sous.index.json");

      const checked = world.sousOk(repo, home, "repo", "release", "--check");

      const stdout = flat(checked.stdout);

      expect(stdout).toContain("In tooling/example, two files land at the same path. The file that replaces the other is the one shipped:");
      expect(stdout).toContain(OVER_OWN);
      expect(stdout).toContain(LATER_COPY);
    },
    CLI_TIMEOUT
  );
});
