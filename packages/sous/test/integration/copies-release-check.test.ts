/**
 * What `sous repo release --check` says about a recipe with copies, through the real CLI: on
 * stdout, the files each copy ships with their count and total size, the copies no `contents`
 * entry publishes, and one note (no warning) for a recipe whose `requires.sous` admits Sous
 * versions before 1.8.0; the same as data with `--json`; and no note once `requires.sous` is
 * ">=1.8.0". Proven for a repository with an index file and a tags-only one.
 */

import { afterAll, describe, expect, it } from "vitest";
import { CopiesWorld, INSTALLED_WAYS, flat, type RepoSpec, type Way } from "../utils/copies-ways.js";

/** Per-test budget: each one boots the real CLI once or twice. */
const CLI_TIMEOUT = 120_000;

const world = new CopiesWorld("sous-copies-check-");

afterAll(() => {
  world.cleanup();
});

/** A recipe copying two docs into its skill, and a partial no `contents` entry publishes. */
const spec = (requires?: string): RepoSpec => ({
  files: { "docs/guides/usage.md": "# Usage\n", "docs/install.md": "# Install\n", "shared/partial.md": "Shared.\n" },
  recipes: [
    {
      name: "example",
      manifest: {
        ...(requires === undefined ? {} : { requires: { sous: requires } }),
        copies: [
          { include: ["docs/**/*"], destination: "skills/example/references" },
          { include: ["shared/partial.md"], destination: "partials" },
        ],
      },
      files: { "skills/example/SKILL.md": "# Example\n\n@~tooling/example/partials/partial.md\n" },
    },
  ],
});

const NOTE =
  "tooling/example uses 'copies', and its requires.sous does not limit it to Sous 1.8.0 or later. Sous versions before 1.8.0 drop 'copies' and build this recipe without the copied files. If the recipe needs them, require Sous 1.8.0 in its manifest with requires: { sous: \">=1.8.0\" }.";

/** Runs `sous repo release --check` and more flags in a new repository of the spec. */
function check(way: Way, repoSpec: RepoSpec, ...flags: string[]) {
  const repo = world.repository(repoSpec, way === "installed-tags" ? "tags" : "sous.index.json");
  return world.sousOk(repo, world.dir("home"), "repo", "release", "--check", ...flags);
}

describe("release --check for a recipe with copies", () => {
  /**
   * Each copy's files with their count and size, the unpublished copy, and the note, on stdout;
   * stderr names copies nowhere, so there is no second message about older Sous versions.
   *
   * sous repo release --check
   * // -> "The copy copies[0] of tooling/example ships 2 files (18 bytes) into skills/example/references:" ...
   */
  it.each(INSTALLED_WAYS)(
    "should list each copy's files, the unpublished copy and one note on stdout (%s)",
    (way) => {
      const checked = check(way, spec());
      const stdout = flat(checked.stdout);

      expect(stdout).toContain("The copy copies[0] of tooling/example ships 2 files (18 bytes) into skills/example/references:");
      expect(stdout).toContain("docs/guides/usage.md, landing at skills/example/references/guides/usage.md");
      expect(stdout).toContain("docs/install.md, landing at skills/example/references/install.md");
      expect(stdout).toContain("The copy copies[1] of tooling/example ships 1 file (8 bytes) into partials:");
      expect(stdout).toContain(
        "No contents entry of tooling/example publishes these copied files. They are still fetched with the recipe, and its templates can include them: • copies[1]: partials/partial.md (its only file)"
      );
      expect(stdout).toContain(NOTE);
      expect(stdout.split(NOTE)).toHaveLength(2);
      expect(checked.stderr).not.toMatch(/copies/);
    },
    CLI_TIMEOUT
  );

  /**
   * `--json` gives the same as data, under `copies`.
   *
   * sous repo release --check --json
   * // -> { ..., "copies": [{ "recipe": "tooling/example", "copies": [...], "requiresCopiesSupport": false, ... }] }
   */
  it.each(INSTALLED_WAYS)(
    "should give the copies report as data with --json (%s)",
    (way) => {
      const checked = check(way, spec(), "--json");
      const result = JSON.parse(checked.stdout) as { copies: unknown };

      expect(result.copies).toEqual([
        {
          recipe: "tooling/example",
          copies: [
            {
              index: 0,
              destination: "skills/example/references",
              files: [
                { repoPath: "docs/guides/usage.md", path: "skills/example/references/guides/usage.md", size: 8 },
                { repoPath: "docs/install.md", path: "skills/example/references/install.md", size: 10 },
              ],
              size: 18,
              unpublished: false,
              unpublishedFiles: [],
            },
            {
              index: 1,
              destination: "partials",
              files: [{ repoPath: "shared/partial.md", path: "partials/partial.md", size: 8 }],
              size: 8,
              unpublished: true,
              unpublishedFiles: ["partials/partial.md"],
            },
          ],
          collisions: [],
          requiresCopiesSupport: false,
        },
      ]);
    },
    CLI_TIMEOUT
  );

  /**
   * With `requires.sous: ">=1.8.0"` the note is gone, and the listings stay.
   *
   * requires: { sous: ">=1.8.0" }; sous repo release --check
   * // -> no "uses 'copies', and its requires.sous does not limit it"
   */
  it.each(INSTALLED_WAYS)(
    "should leave the note out when requires.sous is >=1.8.0 (%s)",
    (way) => {
      const stdout = flat(check(way, spec(">=1.8.0")).stdout);

      expect(stdout).toContain("The copy copies[0] of tooling/example ships 2 files");
      expect(stdout).not.toContain("uses 'copies'");
    },
    CLI_TIMEOUT
  );
});
