/**
 * How an installed recipe's copied files are restored and kept: a fresh clone of the subscribing
 * project (its config and lockfile, an empty `SOUS_HOME`) builds with the copied files; a second
 * build downloads nothing; with the recipe in the store but its `+copies` entry deleted, the next
 * build downloads only the copies; with everything cached and the repository gone, a build still
 * has them; and `sous repo gc` keeps the `+copies` entry of a pinned version. Proven for a
 * repository with an index file and for a tags-only one, and for a tags-only version tagged by hand.
 */

import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { CopiesWorld, INSTALLED_WAYS, flat, readTextTree, skillDir, storeEntry, tagMessage, type RepoSpec } from "../utils/copies-ways.js";
import { git } from "../utils/git-repo.js";

/** Per-test budget: each one boots the real CLI up to ten times. */
const CLI_TIMEOUT = 240_000;

const world = new CopiesWorld("sous-copies-restore-");

afterAll(() => {
  world.cleanup();
});

const SPEC: RepoSpec = {
  files: { "docs/guide.md": "The guide.\n" },
  recipes: [{ name: "example", manifest: { copies: [{ include: ["docs/**/*"], destination: "skills/example/references" }] }, files: { "skills/example/SKILL.md": "# Example\n" } }],
};

/** What the project built: the skill, its copied reference included. */
const BUILT = { "SKILL.md": "# Example\n", "references/guide.md": "The guide.\n" };

/** When a store entry was downloaded, from its marker. */
function fetchedAt(entry: string): string {
  return (JSON.parse(fs.readFileSync(path.join(entry, ".sous.entry.json"), "utf8")) as { fetchedAt: string }).fetchedAt;
}

/** A clone of a project as git would give it: its config, its conf.d layers and its lockfile, nothing built. */
function freshClone(project: string): string {
  const clone = world.dir("clone");
  for (const file of ["sous.config.js", "conf.d", "sous.lock.json"]) {
    fs.cpSync(path.join(project, ".sous", file), path.join(clone, ".sous", file), { recursive: true });
  }
  return clone;
}

describe("restoring an installed recipe's copied files", () => {
  /**
   * The store is filled from the lockfile alone, the copies included; a build that finds both
   * entries in the store downloads neither again.
   *
   * fresh clone, empty SOUS_HOME: sous build   // -> references/guide.md
   * sous build again                           // -> both markers' fetchedAt unchanged
   */
  it.each(INSTALLED_WAYS)(
    "should build a fresh clone with the copied files, and download nothing the second time (%s)",
    (way) => {
      const setup = world.setUp(way, SPEC);
      const clone = freshClone(setup.project);
      const home = world.dir("home");

      world.sousOk(clone, home, "build");
      expect(readTextTree(skillDir(clone, "example"))).toEqual(BUILT);

      const recipe = storeEntry(home, clone, "tooling/example", "1.0.0");
      const copies = storeEntry(home, clone, "tooling/example", "1.0.0+copies");
      const before = [fetchedAt(recipe), fetchedAt(copies)];

      world.sousOk(clone, home, "build", "--rebuild");
      expect([fetchedAt(recipe), fetchedAt(copies)]).toEqual(before);
    },
    CLI_TIMEOUT
  );

  /**
   * With the `+copies` entry deleted, the next build downloads it again and leaves the recipe's own
   * entry as it was.
   *
   * rm -r 1.0.0+copies; sous build
   * // -> 1.0.0+copies is back; 1.0.0's fetchedAt unchanged
   */
  it.each(INSTALLED_WAYS)(
    "should download only the copies when their store entry is missing (%s)",
    (way) => {
      const setup = world.setUp(way, SPEC);
      const recipe = storeEntry(setup.home, setup.project, "tooling/example", "1.0.0");
      const copies = storeEntry(setup.home, setup.project, "tooling/example", "1.0.0+copies");
      const recipeFetched = fetchedAt(recipe);

      fs.rmSync(copies, { recursive: true });
      fs.rmSync(path.join(setup.project, ".claude"), { recursive: true });
      world.sousOk(setup.project, setup.home, "build");

      expect(fetchedAt(recipe)).toBe(recipeFetched);
      expect(fs.existsSync(path.join(copies, "docs", "guide.md"))).toBe(true);
      expect(readTextTree(skillDir(setup.project, "example"))).toEqual(BUILT);
    },
    CLI_TIMEOUT
  );

  /**
   * With everything cached, a build needs no repository: the copied files come from the store.
   *
   * mv repo repo-gone; rm -r .claude; sous build --rebuild
   * // -> references/guide.md
   */
  it.each(INSTALLED_WAYS)(
    "should build from the store with the repository gone (%s)",
    (way) => {
      const setup = world.setUp(way, SPEC);

      fs.renameSync(setup.repo, `${setup.repo}-gone`);
      fs.rmSync(path.join(setup.project, ".claude"), { recursive: true });
      world.sousOk(setup.project, setup.home, "build", "--rebuild");

      expect(readTextTree(skillDir(setup.project, "example"))).toEqual(BUILT);
    },
    CLI_TIMEOUT
  );

  /**
   * A tag made by hand carries neither `Sous-Hash:` nor `Sous-Copies-Hash:`. A fresh clone's first
   * build reads the tags while its config is built, hashes the copies from a checkout of the tag,
   * and builds the recipe with them, warning nothing.
   *
   * git tag -f -a tooling/example@1.0.0 -m "Release tooling/example 1.0.0"
   * fresh clone, empty SOUS_HOME: sous build   // -> references/guide.md, no "built without them"
   */
  it(
    "should build a fresh clone of a tags-only version tagged by hand with its copied files",
    () => {
      const home = world.dir("home");
      const repo = world.repository(SPEC, "tags");
      world.sousOk(repo, home, "repo", "release", "--yes");

      const tag = "tooling/example@1.0.0";
      git(repo, "tag", "--force", "--annotate", tag, "--message", "Release tooling/example 1.0.0", `${tag}^{commit}`);
      expect(tagMessage(repo, tag)).not.toContain("Sous-");

      const project = world.subscriber(repo, home, ["tooling/example"], false);
      world.sousOk(project, home, "build");
      const clone = freshClone(project);

      const built = world.sousOk(clone, world.dir("home"), "build");

      expect(readTextTree(skillDir(clone, "example"))).toEqual(BUILT);
      expect(flat(built.stderr)).not.toContain("built without them");
    },
    CLI_TIMEOUT
  );

  /**
   * Collecting the store down to one byte keeps the pinned version and its copies.
   *
   * sous repo gc --max-bytes 1
   * // -> 1.0.0 and 1.0.0+copies are still in the store
   */
  it.each(INSTALLED_WAYS)(
    "should keep the copies entry of a pinned version when collecting the store (%s)",
    (way) => {
      const setup = world.setUp(way, SPEC);

      world.sousOk(setup.project, setup.home, "repo", "gc", "--max-bytes", "1");

      expect(fs.existsSync(path.join(storeEntry(setup.home, setup.project, "tooling/example", "1.0.0"), "skills", "example", "SKILL.md"))).toBe(true);
      expect(fs.existsSync(path.join(storeEntry(setup.home, setup.project, "tooling/example", "1.0.0+copies"), "docs", "guide.md"))).toBe(true);
    },
    CLI_TIMEOUT
  );
});
