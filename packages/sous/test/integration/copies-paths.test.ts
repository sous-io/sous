/**
 * Where a copied file lands: `relativeTo: recipe` with a leading `..` pattern, a file of the
 * recipe itself placed at a second path, the default landing rule (the path kept from the include
 * pattern's static base), each form of `modifyPath`, and the refusal of a `modifyPath` result that
 * leaves the destination. Proven for every way a project uses a recipe (see
 * `test/utils/copies-ways.ts`).
 */

import { afterAll, describe, expect, it } from "vitest";
import { CopiesWorld, INSTALLED_WAYS, WAYS, WORKING_COPY_WAYS, describeWay, readTextTree, skillDir, writeRecipe, type RepoSpec } from "../utils/copies-ways.js";

/** Per-test budget: each one boots the real CLI up to six times. */
const CLI_TIMEOUT = 180_000;

const world = new CopiesWorld("sous-copies-paths-");

afterAll(() => {
  world.cleanup();
});

const DOCS = {
  "docs/guide.md": "guide\n",
  "docs/guides/install.md": "install\n",
  "docs/guides/a-draft-draft.md": "draft\n",
  "docs/guides/docs/inner.md": "inner\n",
};

/** One verbatim copy into `skills/example/<folder>`. */
const copy = (folder: string, fields: Record<string, unknown>) => ({ destination: `skills/example/${folder}`, verbatim: true, ...fields });

/** A recipe with one copy per landing rule. */
const SPEC: RepoSpec = {
  files: DOCS,
  recipes: [
    {
      name: "example",
      manifest: {
        copies: [
          copy("references", { relativeTo: "recipe", include: ["../../../docs/guide.md"] }),
          { relativeTo: "recipe", include: ["skills/example/SKILL.md"], destination: "skills/second" },
          copy("default", { include: ["docs/guides/**/*"] }),
          copy("string", { include: ["docs/**/*.md"], modifyPath: "docs/" }),
          copy("regex", { include: ["docs/guides/a-draft-draft.md"], modifyPath: "/-draft/" }),
          copy("regex-g", { include: ["docs/guides/a-draft-draft.md"], modifyPath: "/-draft/g" }),
          copy("object", { include: ["docs/guides/install.md"], modifyPath: { find: "/^docs\\/(\\w+)\\//", replace: "$1-" } }),
          copy("array", { include: ["docs/guides/install.md"], modifyPath: ["docs/", { find: "guides/", replace: "g/" }] }),
        ],
      },
      files: { "skills/example/SKILL.md": "# Example\n" },
    },
  ],
};

describe("where copied files land", () => {
  /**
   * Every landing rule, read from the project's installed skills.
   *
   * relativeTo: recipe, ../../../docs/guide.md      -> references/guide.md
   * relativeTo: recipe, skills/example/SKILL.md     -> the skill "second"
   * docs/guides/**\/* (no modifyPath)               -> default/install.md (static base removed)
   * modifyPath "docs/"                              -> string/guides/docs/inner.md (only the start)
   * modifyPath "/-draft/"                           -> regex/docs/guides/a-draft.md (first match)
   * modifyPath "/-draft/g"                          -> regex-g/docs/guides/a.md (every match)
   * { find: "/^docs\/(\w+)\//", replace: "$1-" }    -> object/guides-install.md
   * ["docs/", { find: "guides/", replace: "g/" }]   -> array/g/install.md
   */
  it.each(WAYS)(
    "should land each copied file where relativeTo and modifyPath say (%s)",
    (way) => {
      const setup = world.setUp(way, SPEC);

      expect(readTextTree(skillDir(setup.project, "example")), describeWay(way)).toEqual({
        "SKILL.md": "# Example\n",
        "references/guide.md": "guide\n",
        "default/install.md": "install\n",
        "default/a-draft-draft.md": "draft\n",
        "default/docs/inner.md": "inner\n",
        "string/guide.md": "guide\n",
        "string/guides/install.md": "install\n",
        "string/guides/a-draft-draft.md": "draft\n",
        "string/guides/docs/inner.md": "inner\n",
        "regex/docs/guides/a-draft.md": "draft\n",
        "regex-g/docs/guides/a.md": "draft\n",
        "object/guides-install.md": "install\n",
        "array/g/install.md": "install\n",
      });
      expect(readTextTree(skillDir(setup.project, "second"))).toEqual({ "SKILL.md": "# Example\n" });
    },
    CLI_TIMEOUT
  );

  /** A `modifyPath` whose result climbs out of the destination. */
  const climbing: RepoSpec = {
    files: DOCS,
    recipes: [
      {
        name: "example",
        manifest: { copies: [copy("references", { include: ["docs/guide.md"], modifyPath: { find: "docs/", replace: "../" } })] },
        files: { "skills/example/SKILL.md": "# Example\n" },
      },
    ],
  };

  /**
   * A build from a working copy refuses a `modifyPath` result with a `..` segment, naming the file.
   *
   * modifyPath { find: "docs/", replace: "../" } on docs/guide.md
   * // -> sous build fails, naming tooling/example and docs/guide.md
   */
  it.each(WORKING_COPY_WAYS)(
    "should refuse a modifyPath result that climbs out at build (%s)",
    (way) => {
      // A linked recipe is released and subscribed to before its author edits the checkout.
      const { project, home } =
        way === "project"
          ? world.prepare(way, climbing)
          : world.prepare(way, { ...climbing, recipes: [{ ...climbing.recipes[0]!, manifest: {} }] }, (repo) => writeRecipe(repo, climbing.recipes[0]!));

      const built = world.sous(project, home, "build");

      expect(built.status, built.output).not.toBe(0);
      expect(built.output).toContain("tooling/example");
      expect(built.output).toContain("docs/guide.md");
    },
    CLI_TIMEOUT
  );

  /**
   * A release refuses the same manifest, naming the recipe and the file.
   *
   * sous repo release --yes
   * // -> fails, naming tooling/example and docs/guide.md
   */
  it.each(INSTALLED_WAYS)(
    "should refuse a modifyPath result that climbs out at release (%s)",
    (way) => {
      const home = world.dir("home");
      const repo = world.repository(climbing, way === "installed-tags" ? "tags" : "sous.index.json");

      const released = world.sous(repo, home, "repo", "release", "--yes");

      expect(released.status, released.output).not.toBe(0);
      expect(released.output).toContain("tooling/example");
      expect(released.output).toContain("docs/guide.md");
    },
    CLI_TIMEOUT
  );
});
