/**
 * Copies never reach outside the repository or through a symbolic link: a pattern that climbs
 * above the repository's root (`relativeTo: recipe` with too many `..`), a folder that is a link
 * to somewhere outside, and a link among the matched files are each refused with an error naming
 * the recipe and the path, at release (an installed recipe's repository) and at build (a working
 * copy). A link inside the recipe's own folder is still refused by a release. Proven for every way
 * a project uses a recipe (see `test/utils/copies-ways.ts`).
 */

import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { git } from "../utils/git-repo.js";
import { CopiesWorld, INSTALLED_WAYS, WAYS, flat, writeRecipe, type RecipeSpec, type RepoSpec, type Way } from "../utils/copies-ways.js";

/** Per-test budget: each one boots the real CLI up to six times. */
const CLI_TIMEOUT = 180_000;

const world = new CopiesWorld("sous-copies-refusals-");

afterAll(() => {
  world.cleanup();
});

/** The recipe, with the copies given. */
const recipe = (copies: unknown[]): RecipeSpec => ({ name: "example", manifest: { copies }, files: { "skills/example/SKILL.md": "# Example\n" } });

/** One way a copy could leave the repository or follow a link, and what the error names. */
interface Case {
  readonly title: string;
  readonly copies: unknown[];
  /** Makes the links, inside the repository at `root`. */
  readonly links?: (root: string) => void;
  /** The error, naming the recipe and the path. */
  readonly message: string;
}

const CASES: readonly Case[] = [
  {
    title: "a relativeTo recipe pattern that climbs above the repository",
    copies: [{ relativeTo: "recipe", include: ["../../../../outside/*.md"], destination: "skills/example/references" }],
    message:
      "The pattern '../../../../outside/*.md' of tooling/example copies[0] climbs above the repository's root: it goes up 4 folders from 'recipes/tooling/example'. A copy can only take files inside its own repository.",
  },
  {
    title: "a folder that is a symbolic link to a folder outside the repository",
    copies: [{ include: ["docs/**/*"], destination: "skills/example/references" }],
    links: (root) => {
      const outside = world.dir("outside");
      fs.mkdirSync(outside, { recursive: true });
      fs.writeFileSync(path.join(outside, "secret.md"), "outside the repository\n");
      fs.symlinkSync(outside, path.join(root, "docs", "elsewhere"));
    },
    message: "The recipe tooling/example copies 'docs/elsewhere', which is a symbolic link. A copy takes only real files; copy the file the link points at instead.",
  },
  {
    title: "a symbolic link among the matched files",
    copies: [{ include: ["docs/**/*"], destination: "skills/example/references" }],
    links: (root) => fs.symlinkSync("guide.md", path.join(root, "docs", "link.md")),
    message: "The recipe tooling/example copies 'docs/link.md', which is a symbolic link. A copy takes only real files; copy the file the link points at instead.",
  },
];

/** A repository holding the copies of a case, its links made before the first commit. */
const specOf = (entry: Case): RepoSpec => ({ files: { "docs/guide.md": "The guide.\n" }, recipes: [recipe(entry.copies)], beforeCommit: entry.links });

/**
 * Runs the command that refuses a case for a way: the release of an installed recipe's repository,
 * or the build of a working copy. A linked recipe is released and subscribed to first; its author
 * then makes the change in the checkout, staged but not committed, which the build reads.
 */
function refusal(way: Way, entry: Case): { status: number | null; output: string } {
  if (INSTALLED_WAYS.includes(way)) {
    const repo = world.repository(specOf(entry), way === "installed-tags" ? "tags" : "sous.index.json");
    return world.sous(repo, world.dir("home"), "repo", "release", "--yes");
  }
  const { project, home } =
    way === "project"
      ? world.prepare(way, specOf(entry))
      : world.prepare(way, { files: { "docs/guide.md": "The guide.\n" }, recipes: [recipe([])] }, (repo) => {
          entry.links?.(repo);
          writeRecipe(repo, recipe(entry.copies));
          // Only files git tracks are copied, so the author stages the links.
          git(repo, "add", "--all");
        });
  return world.sous(project, home, "build");
}

describe("copies that leave the repository or follow a link", () => {
  for (const entry of CASES) {
    /**
     * Refused with an error naming the recipe and the path; release for an installed recipe,
     * build for a working copy.
     *
     * relativeTo: recipe, include: ../../../../outside/*.md
     * // -> fails: "The pattern '../../../../outside/*.md' of tooling/example copies[0] climbs above the repository's root: ..."
     */
    it.each(WAYS)(
      `should refuse ${entry.title} (%s)`,
      (way) => {
        const result = refusal(way, entry);

        expect(result.status, result.output).not.toBe(0);
        expect(flat(result.output)).toContain(entry.message);
      },
      CLI_TIMEOUT
    );
  }

  /**
   * A link inside the recipe's own folder is refused by a release, as before copies existed.
   *
   * recipes/tooling/example/skills/example/LINK.md -> SKILL.md; sous repo release
   * // -> "this is a symbolic link, and a recipe may not publish one."
   */
  it.each(INSTALLED_WAYS)(
    "should still refuse a symbolic link inside the recipe folder at release (%s)",
    (way) => {
      const repo = world.repository(
        {
          files: { "docs/guide.md": "The guide.\n" },
          recipes: [recipe([{ include: ["docs/**/*"], destination: "skills/example/references" }])],
          beforeCommit: (root) => fs.symlinkSync("SKILL.md", path.join(root, "recipes/tooling/example/skills/example/LINK.md")),
        },
        way === "installed-tags" ? "tags" : "sous.index.json"
      );

      const released = world.sous(repo, world.dir("home"), "repo", "release", "--yes");

      expect(released.status, released.output).not.toBe(0);
      expect(flat(released.output)).toContain("this is a symbolic link, and a recipe may not publish one.");
    },
    CLI_TIMEOUT
  );
});
