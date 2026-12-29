/**
 * Copied files a recipe uses without publishing them, and copied files of other kinds: a copy no
 * `contents` entry matches is not written into the project, but a template of the recipe includes
 * it by its destination path; one partial shared by two recipes through a copy in each; and a
 * memory supplied through a copy. Proven for every way a project uses a recipe (see
 * `test/utils/copies-ways.ts`).
 */

import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CopiesWorld, WAYS, describeWay, readTextTree, skillDir, type RepoSpec, type Setup, type Way } from "../utils/copies-ways.js";

/** Per-test budget: each one boots the real CLI up to eight times. */
const CLI_TIMEOUT = 180_000;

const world = new CopiesWorld("sous-copies-includes-");

afterAll(() => {
  world.cleanup();
});

/** A recipe whose skill includes the partial its copy brings into `_partials/`, which nothing publishes. */
const sharing = (name: string) => ({
  name,
  manifest: { copies: [{ include: ["shared/partial.md"], destination: "_partials" }] },
  files: { [`skills/${name}/SKILL.md`]: `# ${name}\n\n@~tooling/${name}/_partials/partial.md\n` },
});

/**
 * Two recipes sharing `shared/partial.md`, and a recipe whose only content is a memory it copies
 * from `docs/rule.md`.
 */
const SPEC: RepoSpec = {
  files: { "shared/partial.md": "THE SHARED PARTIAL\n", "docs/rule.md": "THE COPIED MEMORY\n" },
  recipes: [
    sharing("one"),
    sharing("two"),
    {
      name: "notes",
      manifest: { copies: [{ include: ["docs/rule.md"], destination: "memories" }], contents: [{ kind: "memories", include: ["memories/*.md"] }] },
    },
  ],
};

const setups = new Map<Way, Setup>();

beforeAll(() => {
  for (const way of WAYS) {
    setups.set(way, world.setUp(way, SPEC));
  }
}, CLI_TIMEOUT * WAYS.length);

describe("copied files that are included, shared, or memories", () => {
  /**
   * The partial reaches the project only inside each skill that includes it, and no file named
   * after it is written.
   *
   * skills/one/SKILL.md: "@~tooling/one/_partials/partial.md"
   * // -> .claude/skills/one/SKILL.md holds "THE SHARED PARTIAL"; no partial.md under .claude/
   */
  it.each(WAYS)("should include an unpublished copied file in each recipe's template, and not write it (%s)", (way) => {
    const { project } = setups.get(way)!;

    for (const name of ["one", "two"]) {
      expect(readTextTree(skillDir(project, name)), `${describeWay(way)}: ${name}`).toEqual({ "SKILL.md": expect.stringContaining("THE SHARED PARTIAL") });
    }
    expect(Object.keys(readTextTree(path.join(project, ".claude"))).filter((file) => file.includes("partial"))).toEqual([]);
  });

  /**
   * The memory a copy supplies is compiled into Claude Code's memories file, and the build does
   * not call it unincluded.
   *
   * copies: docs/rule.md -> memories/rule.md; contents: memories/*.md
   * // -> .claude/rules/SOUS-MEMORIES.md holds "THE COPIED MEMORY"
   */
  it.each(WAYS)("should compile a memory supplied through a copy (%s)", (way) => {
    const { project, built } = setups.get(way)!;

    expect(fs.readFileSync(path.join(project, ".claude", "rules", "SOUS-MEMORIES.md"), "utf8"), describeWay(way)).toContain("THE COPIED MEMORY");
    expect(built.output).not.toContain("not included in any output");
  });
});
