/**
 * An edit to only a copied file changes the recipe: `sous repo release` refuses it until the
 * version is raised and then releases it, the check on a pull request (`sous repo release --check`)
 * and `sous repo submit` treat it as a change to a recipe that takes no proposals, and the
 * subscriber's next version (or, from a working copy, its next build) has the new text and no
 * longer has a file removed from the source folder. Proven for every way a project uses a recipe
 * (see `test/utils/copies-ways.ts`).
 */

import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { commitAll, git } from "../utils/git-repo.js";
import { fakeCommandEnv, writeFakeCommand } from "../utils/fake-command.js";
import {
  CopiesWorld,
  INSTALLED_WAYS,
  WORKING_COPY_WAYS,
  describeWay,
  flat,
  readTextTree,
  skillDir,
  writeAt,
  writeRecipe,
  type RecipeSpec,
  type RepoSpec,
} from "../utils/copies-ways.js";

/** Per-test budget: each one boots the real CLI up to nine times. */
const CLI_TIMEOUT = 180_000;

const world = new CopiesWorld("sous-copies-changed-");

afterAll(() => {
  world.cleanup();
});

/** The recipe, at a version, with `extra` manifest keys. */
const recipe = (version: string, extra: Record<string, unknown> = {}): RecipeSpec => ({
  name: "example",
  manifest: { version, copies: [{ include: ["docs/**/*"], destination: "skills/example/references" }], ...extra },
  files: { "skills/example/SKILL.md": "# Example\n" },
});

/** The manifest keys of a recipe that takes no proposals. */
const NO_PROPOSALS = { submissions: { allowed: false, instead: "Ask upstream." } };

const spec = (extra: Record<string, unknown> = {}): RepoSpec => ({
  files: { "docs/guide.md": "the first guide\n", "docs/old.md": "an old page\n" },
  recipes: [recipe("1.0.0", extra)],
});

/** Changes only copied files, in the working copy: the guide's text, and the old page removed. */
function editCopiedFiles(repo: string): void {
  writeAt(repo, "docs/guide.md", "the second guide\n");
  git(repo, "rm", "--quiet", "docs/old.md");
}

/** The project's copied references, by path. */
const references = (project: string) => readTextTree(path.join(skillDir(project, "example"), "references"));

describe("an edit to only a copied file", () => {
  /**
   * A release refuses the edit until the version is raised, then releases it; the subscriber's
   * update and build get the new text, and the removed page is gone from the project.
   *
   * edit docs/guide.md, remove docs/old.md; sous repo release --ci
   * // -> refused: "... or the files its copies bring in from elsewhere in this repository, have changed since it."
   * sous repo release   // -> "tooling/example: 1.0.0 becomes 1.0.1."
   * sous update; sous build
   * // -> references/guide.md: "the second guide"; references/old.md removed
   */
  it.each(INSTALLED_WAYS)(
    "should need a version raise, and reach the subscriber with the next version (%s)",
    (way) => {
      const setup = world.setUp(way, spec());
      expect(references(setup.project)).toEqual({ "guide.md": "the first guide\n", "old.md": "an old page\n" });

      editCopiedFiles(setup.repo);
      commitAll(setup.repo, "edit the docs only");

      // In continuous integration a release refuses the unraised version; a maintainer's release raises it.
      const refused = world.sous(setup.repo, setup.home, "repo", "release", "--ci", "--yes");
      expect(refused.status, refused.output).not.toBe(0);
      expect(flat(refused.output)).toContain(
        "version 1.0.0 is already published as the tag 'tooling/example@1.0.0', and this recipe's files, or the files its copies bring in from elsewhere in this repository, have changed since it."
      );

      const released = world.sousOk(setup.repo, setup.home, "repo", "release", "--yes");
      expect(released.output).toContain("tooling/example: 1.0.0 becomes 1.0.1.");

      world.sousOk(setup.project, setup.home, "update", "--yes", "--no-build");
      world.sousOk(setup.project, setup.home, "build");

      expect(references(setup.project), describeWay(way)).toEqual({ "guide.md": "the second guide\n" });
    },
    CLI_TIMEOUT
  );

  /**
   * From a working copy the next build has the edit and drops the removed page, with nothing
   * committed or released.
   *
   * edit docs/guide.md, git rm docs/old.md; sous build
   * // -> references/guide.md: "the second guide"; references/old.md removed
   */
  it.each(WORKING_COPY_WAYS)(
    "should build an edited and a removed copied file at the next build (%s)",
    (way) => {
      const setup = world.setUp(way, spec());

      editCopiedFiles(setup.repo);
      world.sousOk(setup.project, setup.home, "build");

      expect(references(setup.project), describeWay(way)).toEqual({ "guide.md": "the second guide\n" });
    },
    CLI_TIMEOUT
  );

  /**
   * A pull request that changes only a copied file of a recipe that takes no proposals fails
   * `sous repo release --check`, naming the recipe.
   *
   * submissions: { allowed: false }; commit an edit to docs/guide.md; sous repo release --check
   * // -> exit 1: "this change touches 'tooling/example', which does not take proposed changes"
   */
  it(
    "should fail release --check for an edit to only a copied file of a recipe that takes no proposals",
    () => {
      const home = world.dir("home");
      const repo = world.repository(spec(NO_PROPOSALS), "sous.index.json");
      world.sousOk(repo, home, "repo", "release", "--yes");
      // The default branch already raised the version, so the pull request changes only the copied file.
      writeRecipe(repo, recipe("1.0.1", NO_PROPOSALS));
      commitAll(repo, "raise the version");
      git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");

      editCopiedFiles(repo);
      commitAll(repo, "edit the docs only");

      const checked = world.sous(repo, home, "repo", "release", "--check");

      expect(checked.status, checked.output).toBe(1);
      expect(flat(checked.output)).toContain("this change touches 'tooling/example', which does not take proposed changes");
    },
    CLI_TIMEOUT
  );

  /**
   * `sous repo submit` sees the same: the change touches a recipe that takes no proposals, so with
   * no terminal to confirm on it proposes nothing.
   *
   * submissions: { allowed: false }; commit an edit to docs/guide.md; sous repo submit --dry-run
   * // -> "This change touches a recipe that does not take proposed changes: • tooling/example ..."
   */
  it(
    "should report an edit to only a copied file of a recipe that takes no proposals when submitting",
    () => {
      const home = world.dir("home");
      const bin = world.dir("bin");
      const remote = world.dir("remote.git");
      const repo = world.repository(spec(NO_PROPOSALS), "sous.index.json");
      world.sousOk(repo, home, "repo", "release", "--yes");

      // A GitHub origin whose pushes go to a local bare repository, and a stand-in GitHub CLI.
      fs.mkdirSync(remote, { recursive: true });
      git(remote, "init", "--quiet", "--bare", "--initial-branch", "main");
      git(repo, "remote", "add", "origin", "https://github.com/owner/recipes.git");
      git(repo, "remote", "set-url", "--push", "origin", remote);
      git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
      writeFakeCommand(bin, "gh", "direct", [
        "const [first, second] = process.argv.slice(2);",
        "const say = (text) => require('node:fs').writeSync(1, text);",
        'if (first === "api" && second === "user") say("contributor\\n");',
        'else if (first === "pr" && second === "list") say("[]");',
        'else if (first !== "auth") say("true\\n");',
        "",
      ].join("\n"));

      editCopiedFiles(repo);
      commitAll(repo, "edit the docs only");

      const env = { ...fakeCommandEnv(bin), PATH: `${bin}${path.delimiter}${process.env.PATH}` } as Record<string, string>;
      const submitted = world.sousWith(env, repo, home, "repo", "submit", "--dry-run", "--title", "Docs", "--body", "Edit the docs.", "--non-interactive");

      expect(flat(submitted.output)).toContain("This change touches a recipe that does not take proposed changes: • tooling/example (recipes/tooling/example), as its own manifest says.");
      expect(submitted.status, submitted.output).not.toBe(0);
    },
    CLI_TIMEOUT
  );
});
