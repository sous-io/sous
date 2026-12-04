import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { makeTmpDir, type TmpDir } from "../utils/tmp.js";
import { binPath } from "../utils/sous-bin.js";

/** Per-test timeout: each test boots the real CLI in a subprocess. */
const CLI_TIMEOUT = 30_000;

type RunResult = { output: string; status: number | null };

/**
 * These tests run `sous repo init` through the real bin into a temp directory
 * that already holds files, with no terminal: SOUS_HOME points inside the temp
 * directory, and ambient SOUS_* variables are stripped, so nothing outside it
 * is read or written.
 */
describe("sous repo init over existing files", () => {
  let tmp: TmpDir;
  let directory: string;

  function runSous(...args: string[]): RunResult {
    const env: NodeJS.ProcessEnv = { ...process.env, SOUS_HOME: path.join(tmp.path, "sous-home") };
    delete env.SOUS_CONFIG;
    delete env.SOUS_DIR;
    delete env.SOUS_CONFD;
    delete env.CI;
    const result = spawnSync(process.execPath, [binPath, ...args], { cwd: tmp.path, encoding: "utf8", env });
    return { output: result.stdout + result.stderr, status: result.status };
  }

  function read(relative: string): string {
    return fs.readFileSync(path.join(directory, relative), "utf8");
  }

  beforeEach(() => {
    tmp = makeTmpDir("sous-repo-init-");
    directory = path.join(tmp.path, "team-recipes");
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, "README.md"), "# Our README\n", "utf8");
    fs.writeFileSync(path.join(directory, "CONTRIBUTING.md"), "# How we work\n", "utf8");
    fs.writeFileSync(path.join(directory, ".gitignore"), "dist/\n", "utf8");
  });

  afterEach(() => {
    tmp.cleanup();
  });

  /**
   * A full scaffold over existing files should write what is missing, leave
   * README.md and CONTRIBUTING.md exactly as they were, name them, and add its
   * block to .gitignore below the lines already there.
   *
   * sous repo init ./team-recipes --no-build
   * // -> README.md and CONTRIBUTING.md skipped; .gitignore keeps "dist/" and gains a marked block
   */
  it(
    "should overwrite nothing and add its block to .gitignore",
    () => {
      const result = runSous("repo", "init", directory, "--no-build", "--no-hooks");

      expect(result.status, result.output).toBe(0);
      expect(read("README.md")).toBe("# Our README\n");
      expect(read("CONTRIBUTING.md")).toBe("# How we work\n");
      expect(result.output).toContain("--overwrite");
      expect(fs.existsSync(path.join(directory, "sous.repo.yaml"))).toBe(true);
      expect(fs.existsSync(path.join(directory, "sous.index.json"))).toBe(false);

      const gitignore = read(".gitignore");
      expect(gitignore.startsWith("dist/\n\n# >>> sous managed: recipe-repository")).toBe(true);
      expect(gitignore).toContain("# <<< sous managed: recipe-repository\n");
    },
    CLI_TIMEOUT
  );

  /**
   * --overwrite should replace the files that exist with the scaffold's, and
   * --force should answer yes rather than overwrite.
   */
  it(
    "should overwrite with --overwrite, and not with --force",
    () => {
      const forced = runSous("repo", "init", directory, "--force", "--no-build", "--no-hooks");
      expect(forced.status, forced.output).toBe(0);
      expect(read("README.md")).toBe("# Our README\n");

      const replaced = runSous("repo", "init", directory, "--overwrite", "--no-build", "--no-hooks");
      expect(replaced.status, replaced.output).toBe(0);
      expect(read("README.md")).toContain("A sous recipe repository.");
      expect(read("CONTRIBUTING.md")).toContain("# Contributing to team-recipes");
      expect(read(".gitignore").startsWith("dist/\n")).toBe(true);
    },
    CLI_TIMEOUT
  );

  /**
   * With no terminal, --for-project should write sous.repo.yaml alone; each
   * switch adds its file, and --in-sous-directory puts the manifest in .sous/.
   *
   * sous repo init ./team-recipes --for-project --in-sous-directory --readme
   * // -> .sous/sous.repo.yaml, and a marked section at the end of README.md
   */
  it(
    "should write only the manifest with --for-project and no terminal",
    () => {
      const plain = runSous("repo", "init", directory, "--for-project");
      expect(plain.status, plain.output).toBe(0);
      expect(fs.readdirSync(directory).sort()).toEqual([".gitignore", "CONTRIBUTING.md", "README.md", "sous.repo.yaml"]);
      expect(read("sous.repo.yaml")).toContain("  - .sous/recipes/*\n");

      fs.rmSync(path.join(directory, "sous.repo.yaml"));

      const inSous = runSous("repo", "init", directory, "--for-project", "--in-sous-directory", "--readme");
      expect(inSous.status, inSous.output).toBe(0);
      expect(fs.existsSync(path.join(directory, ".sous", "sous.repo.yaml"))).toBe(true);
      expect(fs.existsSync(path.join(directory, "sous.repo.yaml"))).toBe(false);
      expect(read("README.md").startsWith("# Our README\n\n<!-- >>> sous managed: recipe-repository")).toBe(true);
    },
    CLI_TIMEOUT
  );
});
