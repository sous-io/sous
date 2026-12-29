/**
 * The finished config shows every copy: `sous config get recipes.copies` prints one entry per copy
 * of every active recipe, with the folder holding its files at their repository paths (the working
 * copy, or the installed version's `+copies` store entry). Proven for every way a project uses a
 * recipe (see `test/utils/copies-ways.ts`).
 */

import { afterAll, describe, expect, it } from "vitest";
import { CopiesWorld, WAYS, WORKING_COPY_WAYS, recipePath, storeEntry, type RepoSpec } from "../utils/copies-ways.js";

/** Per-test budget: each one boots the real CLI up to six times. */
const CLI_TIMEOUT = 180_000;

const world = new CopiesWorld("sous-copies-config-");

afterAll(() => {
  world.cleanup();
});

const COPY = { include: ["docs/**/*"], exclude: ["docs/adrs/**"], destination: "skills/example/references", verbatim: true };

const SPEC: RepoSpec = {
  files: { "docs/guide.md": "The guide.\n" },
  recipes: [{ name: "example", manifest: { copies: [COPY] }, files: { "skills/example/SKILL.md": "# Example\n" } }],
};

describe("sous config and copies", () => {
  /**
   * One entry for the recipe's copy, as the manifest declares it (`relativeTo` filled in), with
   * where its files are: the working copy, tracked files only; or the store's `+copies` entry.
   *
   * sous config get recipes.copies --json
   * // -> value: [{ recipe: "tooling/example", index: 0, copy: { relativeTo: "repo", ... }, repository: { root, recipePath } }]
   */
  it.each(WAYS)(
    "should show each copy in recipes.copies (%s)",
    (way) => {
      const setup = world.setUp(way, SPEC);

      const printed = world.sousOk(setup.project, setup.home, "config", "get", "recipes.copies", "--json");
      const { value } = JSON.parse(printed.stdout) as { value: Array<Record<string, unknown>> };
      const workingCopy = WORKING_COPY_WAYS.includes(way);

      expect(value).toEqual([
        expect.objectContaining({
          recipe: "tooling/example",
          index: 0,
          copy: { relativeTo: "repo", ...COPY },
          tracked: workingCopy,
          repository: {
            root: workingCopy ? setup.repo : storeEntry(setup.home, setup.project, "tooling/example", "1.0.0+copies"),
            recipePath: recipePath("example"),
          },
        }),
      ]);
    },
    CLI_TIMEOUT
  );
});
