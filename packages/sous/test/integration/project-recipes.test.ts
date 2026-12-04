/**
 * A project's own recipes, end to end through the real CLI: recipes under `.sous/recipes/` are
 * used live from the working tree on every build, with no lockfile or store entry, their
 * namespaces worked out from where they are, and what they need from other repositories locked
 * with them recorded as the holder.
 *
 * Everything runs against a local fixture repository and a temporary sous home, so nothing here
 * touches the network or the machine's own store.
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeTmpDir, type TmpDir } from "../utils/tmp.js";
import { buildFixtureRepo, writeFixtureFile } from "../utils/fixture-repo.js";

import { binPath } from "../utils/sous-bin.js";

/** Per-test budget: every one of these boots the real CLI several times. */
const CLI_TIMEOUT = 120_000;

type RunResult = { stdout: string; stderr: string; status: number | null; output: string };

let tmp: TmpDir;
let sousHome: string;
let projectRoot: string;
let repo: string;

/** Runs `sous <args...>` through the real bin, with the store in this test's temporary directory. */
function sous(cwd: string, ...args: string[]): RunResult {
  const env: NodeJS.ProcessEnv = { ...process.env, SOUS_HOME: sousHome };
  delete env.SOUS_CONFIG;
  delete env.SOUS_DIR;
  delete env.SOUS_CONFD;
  const result = spawnSync(process.execPath, [binPath, ...args], { cwd, encoding: "utf8", env });
  return { stdout: result.stdout, stderr: result.stderr, status: result.status, output: `${result.stdout}${result.stderr}` };
}

/** The same, failing the test with everything printed unless it succeeded. */
function sousOk(cwd: string, ...args: string[]): RunResult {
  const result = sous(cwd, ...args);
  expect(result.status, result.output).toBe(0);
  return result;
}

/** The project's lockfile, parsed. */
function lockfile(): { recipes: Record<string, { version: string; requestedBy: string[] }> } {
  return JSON.parse(fs.readFileSync(path.join(projectRoot, ".sous", "sous.lock.json"), "utf8")) as never;
}

/** Writes one of the project's own recipes, its manifest naming no namespace. */
function projectRecipe(relative: string, manifest: Record<string, unknown>, files: Record<string, string>): void {
  const dir = path.join(projectRoot, relative);
  writeFixtureFile(path.join(dir, "sous.recipe.json"), JSON.stringify({ formatVersion: 1, contents: [], ...manifest }, null, 2));
  for (const [file, text] of Object.entries(files)) {
    writeFixtureFile(path.join(dir, file), text);
  }
}

/** Every file under a folder, relative to it. */
function filesUnder(dir: string): string[] {
  return fs.existsSync(dir) ? (fs.readdirSync(dir, { recursive: true }) as string[]).map((file) => file.split(path.sep).join("/")) : [];
}

describe("a project's own recipes", () => {
  beforeAll(async () => {
    tmp = makeTmpDir("sous-project-recipes-");
    sousHome = path.join(tmp.path, "sous-home");
    projectRoot = path.join(tmp.path, "project");
    repo = path.join(tmp.path, "fixtures");

    await buildFixtureRepo(repo, "fixtures", [
      {
        namespace: "workflow",
        name: "task-files",
        version: "1.0.0",
        description: "Task files",
        contents: [{ kind: "skills", include: ["skills/**"] }],
        files: { "skills/task-files/SKILL.md": "# Task files\n" },
      },
      {
        namespace: "tooling",
        name: "linting",
        version: "1.0.0",
        description: "The published linting recipe",
        contents: [{ kind: "skills", include: ["skills/**"] }],
        files: { "skills/published-linting/SKILL.md": "# Published linting\n" },
      },
    ]);

    writeFixtureFile(
      path.join(projectRoot, ".sous", "sous.config.js"),
      ["export const config = {", '  name: "Project Recipes Test",', '  repos: { "the-pantry": { enabled: false } }, subscriptions: { core: { enabled: false } },', "};", ""].join("\n"),
    );
    sousOk(projectRoot, "repo", "add", repo, "--name", "fixtures", "--trust");
    sousOk(projectRoot, "subscription", "add", "tooling/linting", "--yes", "--no-build");

    // tooling/review-helpers: its namespace is the folder under .sous/recipes, and it needs a
    // recipe from the fixture repository. tooling/linting replaces the subscribed one.
    projectRecipe(
      ".sous/recipes/tooling/review-helpers",
      {
        name: "review-helpers",
        description: "Our review helpers",
        subscribes: ["workflow/task-files"],
        variables: [{ name: "reviewer", type: "string", prompt: "Who reviews?", description: "The person who reviews changes.", example: "ana", default: "ana" }],
        contents: [{ kind: "skills", include: ["skills/**"] }] },
      { "skills/review-helpers/SKILL.md": "# Review helpers\n" },
    );
    projectRecipe(
      ".sous/recipes/tooling/linting",
      { name: "linting", contents: [{ kind: "skills", include: ["skills/**"] }] },
      { "skills/own-linting/SKILL.md": "# Our linting\n" },
    );
  }, CLI_TIMEOUT);

  afterAll(() => {
    tmp.cleanup();
  });

  /**
   * A build uses the project's own recipes from the working tree, locks what they need from other
   * repositories with the project recipe as the holder, and gives the project recipes themselves
   * no lockfile entry.
   *
   * sous build
   * // lockfile: workflow/task-files requestedBy ["tooling/review-helpers"]; no tooling/review-helpers
   */
  it(
    "should build the project's own recipes and lock what they depend on",
    () => {
      const built = sousOk(projectRoot, "build");

      const lock = lockfile();
      expect(lock.recipes["workflow/task-files"]?.requestedBy).toEqual(["tooling/review-helpers"]);
      expect(Object.keys(lock.recipes)).not.toContain("tooling/review-helpers");

      const written = filesUnder(path.join(projectRoot, ".claude", "skills"));
      expect(written).toContain("review-helpers/SKILL.md");
      expect(written).toContain("task-files/SKILL.md");

      // The subscribed tooling/linting is replaced by the project's own, and the build says so.
      expect(written).toContain("own-linting/SKILL.md");
      expect(written).not.toContain("published-linting/SKILL.md");
      expect(built.output.replace(/\s+/g, " ")).toContain("Skipped the subscribed fixtures:tooling/linting: this project's own recipe project:tooling/linting is used instead.");
    },
    CLI_TIMEOUT,
  );

  /**
   * A change to a project recipe is used by the next build, with no release and no lockfile change.
   *
   * edit .sous/recipes/tooling/review-helpers/skills/review-helpers/SKILL.md; sous build
   * // the compiled skill holds the new text
   */
  it(
    "should read the working tree on every build",
    () => {
      writeFixtureFile(path.join(projectRoot, ".sous", "recipes", "tooling", "review-helpers", "skills", "review-helpers", "SKILL.md"), "# Review helpers, edited\n");
      sousOk(projectRoot, "build");

      const text = fs.readFileSync(path.join(projectRoot, ".claude", "skills", "review-helpers", "SKILL.md"), "utf8");
      expect(text).toContain("edited");
    },
    CLI_TIMEOUT,
  );

  /**
   * `recipe list` shows the project's own recipes under the repository `project`, with where each
   * namespace came from.
   *
   * sous recipe list
   * // tooling/review-helpers  project  working copy  ...  the folder holding it
   */
  it(
    "should list the project's own recipes under the repository project",
    () => {
      const listed = sousOk(projectRoot, "recipe", "list", "--json");
      const recipes = (JSON.parse(listed.stdout) as { recipes: Array<{ key: string; repo: string; origin?: string; namespaceFrom?: string }> }).recipes;
      expect(recipes.find((recipe) => recipe.key === "tooling/review-helpers" && recipe.repo === "project")).toMatchObject({ origin: "project", namespaceFrom: "folder" });

      const shown = sousOk(projectRoot, "recipe", "show", "project:tooling/review-helpers");
      expect(shown.output).toContain("Namespace from");
      expect(shown.output).toContain("the folder holding it");
    },
    CLI_TIMEOUT,
  );

  /**
   * `vars show` names a project recipe's variable as coming from its working copy.
   *
   * sous vars show reviewer // Recipe: tooling/review-helpers, this project's own recipe (its working copy)
   */
  it(
    "should label a project recipe's variables as from its working copy",
    () => {
      const shown = sousOk(projectRoot, "vars", "show", "reviewer");
      expect(shown.output.replace(/\s+/g, " ")).toContain("tooling/review-helpers, this project's own recipe (its working copy)");
    },
    CLI_TIMEOUT,
  );

  /**
   * `projectRecipes.exclude` leaves a project recipe out; an empty `paths` turns them all off,
   * and what they held leaves the lockfile.
   *
   * projectRecipes: { paths: [] }; sous build // -> workflow/task-files no longer locked
   */
  it(
    "should turn the project's own recipes off with an empty paths list",
    () => {
      writeFixtureFile(path.join(projectRoot, ".sous", "conf.d", "600-off.json"), JSON.stringify({ projectRecipes: { paths: [] } }));
      sousOk(projectRoot, "build");

      expect(Object.keys(lockfile().recipes)).not.toContain("workflow/task-files");
      expect(filesUnder(path.join(projectRoot, ".claude", "skills"))).not.toContain("review-helpers/SKILL.md");

      fs.rmSync(path.join(projectRoot, ".sous", "conf.d", "600-off.json"));
    },
    CLI_TIMEOUT,
  );

  /**
   * `repos.project` is refused: the name is reserved, and the error names `projectRecipes`.
   *
   * repos: { project: { url, enabled: false } } // -> an error naming projectRecipes.paths
   */
  it(
    "should refuse the reserved repository name project",
    () => {
      const file = writeFixtureFile(path.join(projectRoot, ".sous", "conf.d", "601-bad.json"), JSON.stringify({ repos: { project: { url: repo, enabled: false } } }));
      const shown = sous(projectRoot, "config", "show");
      fs.rmSync(file);

      expect(shown.status).not.toBe(0);
      expect(shown.output).toContain("projectRecipes.paths");
    },
    CLI_TIMEOUT,
  );
});
