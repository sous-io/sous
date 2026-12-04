import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeTmpDir, type TmpDir } from "../utils/tmp.js";
import { commitAll, git, initRepo, pinIndexFile, writeFile } from "../utils/git-repo.js";
import { parseIndexFile } from "../../../sous-plugin-formats/src/formats/index-file.js";

import { binPath } from "../utils/sous-bin.js";

/** Per-test timeout: each test boots the real CLI in a subprocess. */
const CLI_TIMEOUT = 60_000;

/**
 * What one run printed. `output` is both streams together: the new CLI reports a
 * command's progress (the plan, each step, what to do next) on standard error,
 * where the old one printed it on standard output.
 */
type RunResult = { stdout: string; stderr: string; output: string; status: number | null };

let tmp: TmpDir;
let recipeRepo: string;
let fakeBin: string;

/**
 * Runs `sous <args...>` through the real published bin, from the recipe
 * repository. Ambient SOUS_* variables are stripped so nothing in the runner's
 * own environment can decide what the child does, and the directory holding the
 * fake provider CLI is put at the front of PATH. The machine-wide sous home
 * is redirected into the temp tree.
 */
function runSous(...args: string[]): RunResult {
  return runSousWith({}, ...args);
}

/**
 * The same run, with extra environment variables layered on top, so a test can
 * describe a continuous integration runner (`CI=true`) rather than the terminal
 * the suite happens to be started from.
 *
 * @param extraEnv - Variables to add to the child's environment.
 * @param args - The command line to run.
 */
function runSousWith(extraEnv: Record<string, string>, ...args: string[]): RunResult {
  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ...extraEnv,
    PATH: `${fakeBin}${path.delimiter}${process.env.PATH}`,
    // The machine-wide sous home goes in the temp tree, so nothing here
    // reads or writes the home directory of whoever runs the suite.
    SOUS_HOME: path.join(tmp.path, "sous-home"),
  };
  delete childEnv.SOUS_CONFIG;
  delete childEnv.SOUS_DIR;
  delete childEnv.SOUS_CONFD;
  const result = spawnSync(process.execPath, [binPath, ...args], {
    cwd: recipeRepo,
    encoding: "utf8",
    env: childEnv,
  });
  return {
    stdout: result.stdout,
    stderr: result.stderr,
    output: result.stdout + result.stderr,
    status: result.status,
  };
}

/** Reads the repository's index back, validated. */
function readIndex() {
  const text = fs.readFileSync(path.join(recipeRepo, "sous.index.json"), "utf8");
  return parseIndexFile(JSON.parse(text), "sous.index.json");
}

/**
 * These tests drive `sous repo release` and `sous repo submit` end to end
 * through the real CLI, against a repository created by `sous repo init` in a
 * temporary directory. Git is real; the provider's CLI is a shell script on
 * PATH, so the submission preflight runs in full without a network.
 */
/** Adds a second recipe to the repository, listed by its repo manifest. */
function addSecondRecipe(): void {
  writeFile(
    recipeRepo,
    "recipes/core/other/sous.recipe.yaml",
    "formatVersion: 1\nnamespace: core\nname: other\nversion: 1.0.0\n" +
      "description: A second recipe.\ncontents:\n  - kind: skills\n    include:\n" +
      "      - skills/**/*.md\n"
  );
  writeFile(recipeRepo, "recipes/core/other/skills/other.md", "second\n");
  addRecipeToRepoManifest("recipes/core/other");
  commitAll(recipeRepo, "add a second recipe");
}

/** Adds a third recipe, which nothing ever publishes, for the sibling rule. */
function addThirdRecipe(): void {
  writeFile(
    recipeRepo,
    "recipes/core/fresh/sous.recipe.yaml",
    "formatVersion: 1\nnamespace: core\nname: fresh\nversion: 1.0.0\n" +
      "description: A recipe nothing has published yet.\ncontents:\n  - kind: skills\n" +
      "    include:\n      - skills/**/*.md\n"
  );
  writeFile(recipeRepo, "recipes/core/fresh/skills/fresh.md", "fresh\n");
  addRecipeToRepoManifest("recipes/core/fresh");
  commitAll(recipeRepo, "add a third recipe");
}

/** Appends one recipe folder to the repository manifest's `recipes` list. */
function addRecipeToRepoManifest(recipePath: string): void {
  const manifestPath = path.join(recipeRepo, "sous.repo.yaml");
  const text = fs.readFileSync(manifestPath, "utf8");
  fs.writeFileSync(manifestPath, `${text.trimEnd()}\n  - ${recipePath}\n`, "utf8");
}

describe("sous repo release and sous repo submit", () => {
  beforeAll(() => {
    tmp = makeTmpDir("sous-release-e2e-");
    recipeRepo = path.join(tmp.path, "recipes");
    fakeBin = path.join(tmp.path, "bin");

    // A stand-in for the GitHub CLI: signed in, with push permission, and a
    // login to fork under. Nothing here can reach the network.
    fs.mkdirSync(fakeBin, { recursive: true });
    const gh = path.join(fakeBin, "gh");
    fs.writeFileSync(
      gh,
      [
        "#!/bin/sh",
        'if [ "$1" = "auth" ]; then exit 0; fi',
        'if [ "$1" = "api" ] && [ "$2" = "user" ]; then echo contributor; exit 0; fi',
        'if [ "$1" = "api" ]; then echo true; exit 0; fi',
        'if [ "$1" = "pr" ] && [ "$2" = "list" ]; then echo "[]"; exit 0; fi',
        'echo "https://github.com/owner/recipes/pull/1"',
        "exit 0",
        "",
      ].join("\n"),
      "utf8"
    );
    fs.chmodSync(gh, 0o755);

    const init = spawnSync(
      process.execPath,
      [binPath, "repo", "init", recipeRepo, "--name", "test-repo", "--namespace", "core"],
      { cwd: tmp.path, encoding: "utf8" }
    );
    if (init.status !== 0) {
      throw new Error(`sous repo init failed: ${init.stderr || init.stdout}`);
    }

    // These tests read the index file; the embedded and tags-only forms are covered in sous-plugin-authoring.
    pinIndexFile(recipeRepo);
    initRepo(recipeRepo);
    git(recipeRepo, "remote", "add", "origin", "https://github.com/owner/recipes.git");
    commitAll(recipeRepo, "scaffold the repository");
  });

  afterAll(() => {
    tmp.cleanup();
  });

  /**
   * A dry run prints the whole plan and stops: no bump, no index, no commit and
   * no tag.
   */
  it(
    "should print the plan and change nothing on a dry run",
    () => {
      const result = runSous("repo", "release", "--dry-run");

      expect(result.status, result.output).toBe(0);
      expect(result.output).toContain("core/example");
      expect(result.output).toContain("core/example@0.1.0");
      expect(result.output).toContain("Nothing was written");
      expect(git(recipeRepo, "tag", "--list")).toBe("");
      // `sous repo init` writes no index, and a dry run writes none either.
      expect(fs.existsSync(path.join(recipeRepo, "sous.index.json"))).toBe(false);
    },
    CLI_TIMEOUT
  );

  /**
   * The confirmation is a real gate: a run with no terminal cannot answer it,
   * so it fails naming the flag that would have.
   */
  it(
    "should refuse to publish with no terminal and no --yes",
    () => {
      const result = runSous("repo", "release");

      expect(result.status).toBe(1);
      expect(result.output).toContain("--yes");
      expect(git(recipeRepo, "tag", "--list")).toBe("");
    },
    CLI_TIMEOUT
  );

  /**
   * `--non-interactive` is a global flag, and the authoring commands carry it
   * too even though they discover no project config. It is accepted rather than
   * rejected as unknown, the run fails naming the flag that would have answered
   * the confirmation, and the command's own help is printed underneath.
   *
   * sous repo release --non-interactive   // -> non-zero, names --yes
   */
  it(
    "should accept --non-interactive and refuse to publish, naming --yes",
    () => {
      const result = runSous("repo", "release", "--non-interactive");
      const output = result.output;

      expect(result.status).toBe(1);
      expect(output).not.toContain("Nonexistent flag");
      expect(output).toContain("--non-interactive");
      expect(output).toContain("--yes");
      // The error names the flag that answers the question; no help follows it.
      expect(result.stderr).not.toContain("USAGE");
      expect(git(recipeRepo, "tag", "--list")).toBe("");
    },
    CLI_TIMEOUT
  );

  /**
   * The default developer run does the whole job: it regenerates the index,
   * commits it, and tags that commit. The recipe has never been tagged, so
   * nothing is bumped; its declared version is the one being published.
   */
  it(
    "should regenerate, commit and tag in one run",
    () => {
      const result = runSous("repo", "release", "--yes");

      expect(result.status, result.output).toBe(0);
      expect(result.output).toContain("Created the tag core/example@0.1.0");
      expect(git(recipeRepo, "tag", "--list")).toContain("core/example@0.1.0");
      expect(git(recipeRepo, "log", "-1", "--format=%s")).toBe(
        "Release core/example@0.1.0"
      );
      expect(git(recipeRepo, "status", "--porcelain")).toBe("");

      const versions = readIndex().recipes["core/example"]!.versions;
      expect(Object.keys(versions)).toEqual(["0.1.0"]);
      expect(versions["0.1.0"]!.tag).toBe("core/example@0.1.0");
      expect(versions["0.1.0"]!.hash).toMatch(/^sha256-[0-9a-f]{64}$/);
    },
    CLI_TIMEOUT
  );

  /**
   * `--check` is what a pull request runs: it reads, reports and succeeds while
   * the committed index is current.
   */
  it(
    "should pass --check while the committed index is current",
    () => {
      const result = runSous("repo", "release", "--check");

      expect(result.status, result.output).toBe(0);
      expect(result.output).toContain("is current");
    },
    CLI_TIMEOUT
  );

  /**
   * The index is the release's output, so drift (an older generator, a
   * description copied from a manifest that has since changed) is reported as
   * a note and the check still passes. A release rewrites the published data
   * whenever it differs, even with nothing new to publish, so the check says
   * the merge rewrites it. The committed index is put back afterwards, for the
   * tests that follow.
   */
  it(
    "should pass --check and report drift that the merge rewrites",
    () => {
      const indexPath = path.join(recipeRepo, "sous.index.json");
      const original = fs.readFileSync(indexPath, "utf8");
      const index = JSON.parse(original);
      index.generator = "0.0.1";
      const firstKey = Object.keys(index.recipes)[0]!;
      index.recipes[firstKey].description = "An outdated description.";
      fs.writeFileSync(indexPath, `${JSON.stringify(index, null, 2)}\n`, "utf8");
      commitAll(recipeRepo, "let the index fall behind");

      try {
        const result = runSous("repo", "release", "--check");

        expect(result.status, result.output).toBe(0);
        expect(result.output).toContain("Merging rewrites sous.index.json");
        expect(result.output).toContain("generated by sous 0.0.1");
        expect(result.output).toContain(`the description of '${firstKey}' has changed`);
      } finally {
        git(recipeRepo, "reset", "--quiet", "--hard", "HEAD~1");
      }
    },
    CLI_TIMEOUT
  );

  /**
   * A published version's dependencies are frozen, so an index recording ones
   * its manifest does not declare is not drift a merge may rewrite: `--check`
   * fails, naming the recipe, the version and the difference. The committed
   * index is put back afterwards, for the tests that follow.
   *
   * sous repo release --check   // -> exit 1, "'core/ghost': ... the manifest does not declare it"
   */
  it(
    "should fail --check when a published version's dependencies disagree with its manifest",
    () => {
      const indexPath = path.join(recipeRepo, "sous.index.json");
      const index = JSON.parse(fs.readFileSync(indexPath, "utf8"));
      index.recipes["core/example"].versions["0.1.0"].dependencies = {
        "core/ghost": { version: "1.0.0" },
      };
      fs.writeFileSync(indexPath, `${JSON.stringify(index, null, 2)}\n`, "utf8");
      commitAll(recipeRepo, "edit a published version's dependencies");

      try {
        const result = runSous("repo", "release", "--check");
        const output = result.output;

        expect(result.status, output).toBe(1);
        expect(output).toContain("version 0.1.0 of 'core/example' is already published");
        expect(output).toContain(
          "'core/ghost': the index records version 1.0.0, and the manifest does not declare it"
        );
        expect(output).toContain("bump the version");
      } finally {
        git(recipeRepo, "reset", "--quiet", "--hard", "HEAD~1");
      }
    },
    CLI_TIMEOUT
  );

  /**
   * A recipe nobody has touched since its tag is not re-released; a published
   * version that says the same thing as the one before it is noise.
   */
  it(
    "should release nothing when nothing has changed",
    () => {
      const result = runSous("repo", "release", "--yes");

      expect(result.status, result.output).toBe(0);
      expect(result.output).toContain("has changed since the tag");
      expect(git(recipeRepo, "tag", "--list")).toBe("core/example@0.1.0");
    },
    CLI_TIMEOUT
  );

  /**
   * A changed recipe whose version still equals its last tag is patch-bumped,
   * committed and tagged.
   */
  it(
    "should patch-bump a changed recipe and publish it",
    () => {
      writeFile(recipeRepo, "recipes/core/example/skills/one.md", "edited once\n");
      commitAll(recipeRepo, "edit the example recipe");

      const result = runSous("repo", "release", "--yes");

      expect(result.status, result.output).toBe(0);
      expect(result.output).toContain("core/example: 0.1.0 becomes 0.1.1");
      expect(git(recipeRepo, "tag", "--list")).toContain("core/example@0.1.1");
      expect(git(recipeRepo, "log", "-1", "--format=%s")).toBe(
        "Release core/example@0.1.1"
      );

      const manifest = fs.readFileSync(
        path.join(recipeRepo, "recipes/core/example/sous.recipe.yaml"),
        "utf8"
      );
      expect(manifest).toContain("version: 0.1.1");
      // The manifest is hand-written and mostly comments, so a bump gives it
      // back looking the way its author left it.
      expect(manifest).toContain("# A recipe manifest: one publishable unit");
    },
    CLI_TIMEOUT
  );

  /**
   * `--bump` says how far to raise a changed recipe, instead of a patch step.
   */
  it(
    "should raise a changed recipe by the level --bump names",
    () => {
      writeFile(recipeRepo, "recipes/core/example/skills/one.md", "edited twice\n");
      commitAll(recipeRepo, "edit the example recipe again");

      const result = runSous("repo", "release", "--yes", "--bump", "minor");

      expect(result.status, result.output).toBe(0);
      expect(result.output).toContain("core/example: 0.1.1 becomes 0.2.0");
      expect(git(recipeRepo, "tag", "--list")).toContain("core/example@0.2.0");
    },
    CLI_TIMEOUT
  );

  /**
   * `--ci` is the preset a merge runs: it raises nothing, and a change nobody
   * raised a version for is an error naming the manifest that has to change.
   */
  it(
    "should fail under --ci when a changed recipe was never bumped",
    () => {
      writeFile(recipeRepo, "recipes/core/example/skills/one.md", "edited a third time\n");
      commitAll(recipeRepo, "edit without raising the version");

      const result = runSous("repo", "release", "--ci");

      expect(result.status).toBe(1);
      expect(result.output).toContain("Raise the version");
      expect(git(recipeRepo, "tag", "--list")).not.toContain("core/example@0.2.1");

      // Put the recipe back where the last release left it.
      git(recipeRepo, "revert", "--no-edit", "HEAD");
    },
    CLI_TIMEOUT
  );

  /**
   * `--ci` accepts the plan it prints. A merge runs with `CI` set and no
   * terminal, so a preset that only refused to ask would fail on the very
   * confirmation it exists to answer; the first automated release of sous
   * itself failed exactly there.
   *
   * CI=true sous repo release --ci   // -> publishes, with no question asked
   */
  it(
    "should publish a pending version under --ci without asking",
    () => {
      writeFile(
        recipeRepo,
        "recipes/core/ci-ready/sous.recipe.yaml",
        "formatVersion: 1\nnamespace: core\nname: ci-ready\nversion: 1.0.0\n" +
          "description: A recipe whose version was raised before the merge.\n" +
          "contents:\n  - kind: skills\n    include:\n      - skills/**/*.md\n"
      );
      writeFile(recipeRepo, "recipes/core/ci-ready/skills/ci-ready.md", "ready\n");
      addRecipeToRepoManifest("recipes/core/ci-ready");
      commitAll(recipeRepo, "add a recipe whose version is already raised");

      const result = runSousWith(
        { CI: "true" },
        "repo",
        "release",
        "--ci",
        "--recipe",
        "core/ci-ready"
      );

      expect(result.status, result.output).toBe(0);
      expect(result.output).not.toContain("not running where it can ask");
      expect(result.output).not.toContain("Publish these versions?");
      expect(result.output).toContain("Created the tag core/ci-ready@1.0.0");
      expect(git(recipeRepo, "tag", "--list")).toContain("core/ci-ready@1.0.0");
    },
    CLI_TIMEOUT
  );

  /**
   * `--include-unchanged` releases everything in scope, whether it changed or
   * not, which is how a repository is re-cut deliberately.
   */
  it(
    "should release an unchanged recipe with --include-unchanged",
    () => {
      const result = runSous("repo", "release", "--yes", "--include-unchanged");

      expect(result.status, result.output).toBe(0);
      expect(result.output).toContain("core/example: 0.2.0 becomes 0.2.1");
      expect(git(recipeRepo, "tag", "--list")).toContain("core/example@0.2.1");
    },
    CLI_TIMEOUT
  );

  /**
   * On a branch other than the default one, a release bumps and commits but
   * cuts no tags: tags are cut on the default branch, by the merge.
   */
  it(
    "should bump and commit but cut no tags on a branch",
    () => {
      // Give the clone an `origin/HEAD`, which is where the default branch name
      // comes from; a repository created locally has none.
      git(recipeRepo, "update-ref", "refs/remotes/origin/main", "HEAD");
      git(recipeRepo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
      git(recipeRepo, "checkout", "--quiet", "-b", "feature");

      writeFile(recipeRepo, "recipes/core/example/skills/one.md", "edited on a branch\n");
      commitAll(recipeRepo, "edit on a branch");

      const before = git(recipeRepo, "tag", "--list");
      const result = runSous("repo", "release", "--yes");

      expect(result.status, result.output).toBe(0);
      expect(result.output).toContain("core/example: 0.2.1 becomes 0.2.2");
      expect(result.output).toContain("tags are cut on the");
      expect(git(recipeRepo, "tag", "--list")).toBe(before);
      expect(git(recipeRepo, "log", "-1", "--format=%s")).toBe(
        "Release core/example@0.2.2"
      );
    },
    CLI_TIMEOUT
  );

  /**
   * `--tag` forces the tags to be cut where the branch rule would have skipped
   * them, which is the escape hatch for a repository with no CI.
   */
  it(
    "should cut the tags on a branch when --tag says so",
    () => {
      const result = runSous("repo", "release", "--yes", "--tag");

      // Nothing changed since the release above, so this run has the version it
      // already committed to publish: its tag is still missing.
      expect(result.status, result.output).toBe(0);
      expect(git(recipeRepo, "tag", "--list")).toContain("core/example@0.2.2");

      git(recipeRepo, "checkout", "--quiet", "main");
      git(recipeRepo, "merge", "--quiet", "--ff-only", "feature");
    },
    CLI_TIMEOUT
  );

  /**
   * Scope: `--recipe` and `--namespace` narrow a run to part of the repository,
   * and everything outside the scope is named as left alone.
   */
  it(
    "should release only what the scope names",
    () => {
      addSecondRecipe();

      const scoped = runSous("repo", "release", "--yes", "--recipe", "core/other");
      expect(scoped.status, scoped.output).toBe(0);
      expect(git(recipeRepo, "tag", "--list")).toContain("core/other@1.0.0");

      writeFile(recipeRepo, "recipes/core/other/skills/other.md", "changed\n");
      writeFile(recipeRepo, "recipes/core/example/skills/one.md", "changed too\n");
      commitAll(recipeRepo, "edit both recipes");

      const byRecipe = runSous("repo", "release", "--yes", "--recipe", "core/other");
      expect(byRecipe.status, byRecipe.output).toBe(0);
      expect(byRecipe.output).toContain("core/other: 1.0.0 becomes 1.0.1");
      expect(byRecipe.output).toContain("core/example: it is outside this release's scope.");
      expect(git(recipeRepo, "tag", "--list")).toContain("core/other@1.0.1");
      expect(git(recipeRepo, "tag", "--list")).not.toContain("core/example@0.2.3");

      const byNamespace = runSous("repo", "release", "--yes", "--namespace", "core");
      expect(byNamespace.status, byNamespace.output).toBe(0);
      expect(git(recipeRepo, "tag", "--list")).toContain("core/example@0.2.3");
    },
    CLI_TIMEOUT
  );

  /**
   * A scope naming something the repository does not publish is a typo, caught
   * before anything runs.
   */
  it(
    "should refuse a scope that names nothing",
    () => {
      const result = runSous("repo", "release", "--recipe", "core/nothing", "--yes");

      expect(result.status).toBe(1);
      expect(result.output).toContain("publishes no recipe called 'core/nothing'");
    },
    CLI_TIMEOUT
  );

  /**
   * Tags are cut dependency-first, so a recipe is never published before
   * something it depends on, and the index records the range the dependency
   * may take: the same major as the version it was released alongside.
   */
  it(
    "should tag dependency-first and record the dependency's range",
    () => {
      // The example recipe now depends on its sibling.
      const manifestPath = path.join(
        recipeRepo,
        "recipes/core/example/sous.recipe.yaml"
      );
      fs.writeFileSync(
        manifestPath,
        `${fs.readFileSync(manifestPath, "utf8")}depends:\n  - core/other\n`,
        "utf8"
      );
      writeFile(recipeRepo, "recipes/core/other/skills/other.md", "changed again\n");
      commitAll(recipeRepo, "declare the dependency and edit the sibling");

      const result = runSous("repo", "release", "--yes");
      expect(result.status, result.output).toBe(0);

      const other = result.output.indexOf("Created the tag core/other@");
      const example = result.output.indexOf("Created the tag core/example@");
      expect(other).toBeGreaterThanOrEqual(0);
      expect(example).toBeGreaterThan(other);

      const index = readIndex();
      const published = Object.keys(index.recipes["core/example"]!.versions).sort();
      const newest = published[published.length - 1]!;
      expect(index.recipes["core/example"]!.versions[newest]!.dependencies).toEqual({
        "core/other": { range: "^1.0.2", declared: "core/other", kind: "depends" },
      });
    },
    CLI_TIMEOUT
  );

  /**
   * A sibling dependency that has never been published cannot be depended on,
   * and the error names the tag that has to be cut.
   */
  it(
    "should refuse to release a recipe whose sibling has never been published",
    () => {
      addThirdRecipe();
      const manifestPath = path.join(
        recipeRepo,
        "recipes/core/example/sous.recipe.yaml"
      );
      const before = fs.readFileSync(manifestPath, "utf8");
      fs.writeFileSync(manifestPath, `${before}  - core/fresh\n`, "utf8");
      commitAll(recipeRepo, "depend on an unpublished sibling");

      const result = runSous("repo", "release", "--yes", "--recipe", "core/example");

      expect(result.status).toBe(1);
      expect(result.output).toContain("has never been published");
      expect(result.output).toContain("core/fresh@1.0.0");

      git(recipeRepo, "revert", "--no-edit", "HEAD");
    },
    CLI_TIMEOUT
  );

  /**
   * A changed sibling outside the scope is not an error: the release goes
   * ahead, depending on the sibling's last published version, and says so with
   * facts a reader can check.
   */
  it(
    "should warn when a changed sibling is outside the scope",
    () => {
      writeFile(recipeRepo, "recipes/core/other/skills/other.md", "changed outside\n");
      writeFile(recipeRepo, "recipes/core/example/skills/one.md", "changed inside\n");
      commitAll(recipeRepo, "edit both, release one");

      const result = runSous("repo", "release", "--yes", "--recipe", "core/example");

      expect(result.status, result.output).toBe(0);
      expect(result.output).toContain(
        "has changes since 'core/other@1.0.2' that are outside this release's scope"
      );

      // Publish what was left behind, so the repository is fully released for
      // the submission tests below.
      expect(runSous("repo", "release", "--yes").status).toBe(0);
    },
    CLI_TIMEOUT
  );

  /**
   * `sous repo submit --dry-run` runs the whole preflight (validation, the
   * index check, the provider, its CLI, and the working tree) and sends
   * nothing. The releases above were made here, so the upstream branch is
   * moved to them first, as a maintainer's push would; the contribution is
   * one new skill on top.
   */
  it(
    "should run the submission preflight and send nothing on a dry run",
    () => {
      git(recipeRepo, "update-ref", "refs/remotes/origin/main", "HEAD");
      fs.writeFileSync(
        path.join(recipeRepo, "recipes/core/example/skills/contributed.md"),
        "contributed\n",
        "utf8"
      );
      git(recipeRepo, "add", "--all");
      git(recipeRepo, "commit", "--quiet", "--message", "contribute a skill");

      const result = runSous(
        "repo",
        "submit",
        "--dry-run",
        "--title",
        "Contribute a skill",
        "--body",
        "Adds a contributed skill."
      );

      expect(result.status, result.output).toBe(0);
      expect(result.output).toContain("Checking that the published data was left alone");
      expect(result.output).toContain("Checking that the GitHub CLI is installed");
      expect(result.output).toContain("Nothing was sent");
      expect(result.output).toContain("owner/recipes");
      expect(git(recipeRepo, "branch", "--list")).not.toContain("sous/submit-");
    },
    CLI_TIMEOUT
  );

  /**
   * A submission is refused while anything is uncommitted, and the message
   * lists exactly what the contributor still has to commit.
   */
  it(
    "should refuse to submit while anything is uncommitted",
    () => {
      const scratch = path.join(recipeRepo, "recipes/core/example/skills/extra.md");
      fs.writeFileSync(scratch, "extra\n", "utf8");

      const result = runSous("repo", "submit");

      expect(result.status).toBe(1);
      expect(result.output).toContain("uncommitted changes");
      expect(result.output).toContain("extra.md");

      fs.rmSync(scratch);
    },
    CLI_TIMEOUT
  );
});
