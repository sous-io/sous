/**
 * Oh My Pi's files, end to end, through the real CLI and every built-in plugin: a project that turns
 * Oh My Pi on gets its memories in `.agents/rules/SOUS-MEMORIES.md` with `alwaysApply: true`
 * frontmatter, the folder line `/.agents/rules/` in its `.gitignore`, and skills in
 * `.agents/skills` only while no other tool writes skills where Oh My Pi reads them. Turning it off
 * removes what it wrote.
 *
 * The recipe comes from a local fixture repository, with `SOUS_HOME` inside the test's temporary
 * directory, so nothing here reaches the network or the user's home directory.
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeTmpDir, type TmpDir } from "../utils/tmp.js";
import { buildFixtureRepo, writeFixtureFile } from "../utils/fixture-repo.js";

import { binPath } from "../utils/sous-bin.js";

/** Per-test budget: each one boots the real CLI, some of them several times. */
const CLI_TIMEOUT = 120_000;

let tmp: TmpDir;
let projectRoot: string;
let sousHome: string;

/** Runs `sous <args...>` through the real bin, from the project, with no terminal. */
function sous(...args: string[]): { status: number | null; output: string; stdout: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, SOUS_HOME: sousHome };
  delete env.SOUS_CONFIG;
  delete env.SOUS_DIR;
  delete env.SOUS_CONFD;
  const result = spawnSync(process.execPath, [binPath, ...args], { cwd: projectRoot, encoding: "utf8", env, input: "" });
  return { status: result.status, output: `${result.stdout}\n${result.stderr}`, stdout: result.stdout };
}

/** Whether a file exists under the project. */
const exists = (relative: string): boolean => fs.existsSync(path.join(projectRoot, relative));

/** A file under the project. */
const read = (relative: string): string => fs.readFileSync(path.join(projectRoot, relative), "utf8");

/** Writes the project's config with these tools on or off. */
function writeConfig(tools: { claudeCode: boolean; ohMyPi: boolean }): void {
  writeFixtureFile(
    path.join(projectRoot, ".sous", "sous.config.jsonc"),
    [
      "{",
      '  "name": "Oh My Pi",',
      `  "tools": { "claude-code": { "enabled": ${tools.claudeCode} }, "ohmypi": { "enabled": ${tools.ohMyPi} } },`,
      '  "repos": { "the-pantry": { "enabled": false } }, "subscriptions": { "core": { "enabled": false } }',
      "}",
      "",
    ].join("\n")
  );
}

/** Runs `sous build` and expects it to succeed. */
function build(): void {
  const result = sous("build");
  expect(result.status, result.output).toBe(0);
}

beforeAll(async () => {
  tmp = makeTmpDir("sous-ohmypi-");
  sousHome = path.join(tmp.path, "sous-home");
  projectRoot = path.join(tmp.path, "project");
  const repo = path.join(tmp.path, "fixtures");

  await buildFixtureRepo(repo, "fixtures", [
    {
      namespace: "team",
      name: "habits",
      version: "1.0.0",
      files: { "memories/habits.md": "RECIPE MEMORY: write tests first.\n", "skills/review/SKILL.md": "# review\n" },
      contents: [
        { kind: "memories", include: ["memories/*.md"] },
        { kind: "skills", include: ["skills/**/*"] },
      ],
    },
  ]);

  writeConfig({ claudeCode: false, ohMyPi: true });
  writeFixtureFile(path.join(projectRoot, ".sous", "memories", "project.md"), "PROJECT MEMORY: say what you changed.\n");

  for (const args of [
    ["repo", "add", repo, "--name", "fixtures", "--trust"],
    ["subscription", "add", "team/habits", "--yes", "--no-build"],
  ]) {
    const result = sous(...args);
    expect(result.status, result.output).toBe(0);
  }

  build();
}, CLI_TIMEOUT);

afterAll(() => {
  tmp.cleanup();
});

describe("Oh My Pi's files", () => {
  /**
   * The memories file starts with frontmatter that makes Oh My Pi apply it to every session, then
   * holds the project's and the recipe's memories.
   *
   * .agents/rules/SOUS-MEMORIES.md
   * // -> "---\nalwaysApply: true\ndescription: ...\n---\n... PROJECT MEMORY ... RECIPE MEMORY"
   */
  it(
    "should write the memories to .agents/rules/SOUS-MEMORIES.md with alwaysApply frontmatter",
    () => {
      const text = read(".agents/rules/SOUS-MEMORIES.md");

      expect(text.startsWith("---\nalwaysApply: true\ndescription: ")).toBe(true);
      expect(text).toContain("PROJECT MEMORY");
      expect(text).toContain("RECIPE MEMORY");
    },
    CLI_TIMEOUT
  );

  /**
   * The rules folder is kept out of git with a folder line, which Oh My Pi still reads through.
   *
   * .gitignore // -> "/.agents/rules/"
   */
  it(
    "should keep the rules folder out of git with a folder line",
    () => {
      expect(read(".gitignore").split("\n")).toContain("/.agents/rules/");
    },
    CLI_TIMEOUT
  );

  /**
   * With Claude Code off, no other tool writes skills where Oh My Pi reads them, so it gets its own.
   *
   * .agents/skills/review/SKILL.md // -> exists
   */
  it(
    "should write skills to .agents/skills while Claude Code is off",
    () => {
      expect(exists(".agents/skills/review/SKILL.md")).toBe(true);
      expect(exists(".claude/skills/review/SKILL.md")).toBe(false);
    },
    CLI_TIMEOUT
  );

  /**
   * The launch defaults resolve to the `omp` command.
   *
   * sous config get tools.ohmypi.command --json   // -> "omp"
   * sous config get launch.ohmypi --json          // -> { tool: "ohmypi" }
   */
  it(
    "should launch Oh My Pi with the omp command by default",
    () => {
      const command = sous("config", "get", "tools.ohmypi.command", "--json");
      expect(command.status, command.output).toBe(0);
      expect((JSON.parse(command.stdout) as { value: unknown }).value).toBe("omp");

      const launch = sous("config", "get", "launch.ohmypi", "--json");
      expect(launch.status, launch.output).toBe(0);
      expect((JSON.parse(launch.stdout) as { value: unknown }).value).toEqual({ tool: "ohmypi" });
    },
    CLI_TIMEOUT
  );

  /**
   * With Claude Code on, Oh My Pi reads Claude Code's `.claude/skills`, so its own folder is removed.
   *
   * tools.claude-code.enabled: true; sous build
   * // -> .claude/skills/review/SKILL.md; no .agents/skills/review
   */
  it(
    "should stop writing .agents/skills once Claude Code writes skills",
    () => {
      writeConfig({ claudeCode: true, ohMyPi: true });
      build();

      expect(exists(".claude/skills/review/SKILL.md")).toBe(true);
      expect(exists(".agents/skills/review/SKILL.md")).toBe(false);
      expect(exists(".agents/rules/SOUS-MEMORIES.md")).toBe(true);
    },
    CLI_TIMEOUT
  );

  /**
   * Turning Oh My Pi off removes its memories file on the next build.
   *
   * tools.ohmypi.enabled: false; sous build   // -> no .agents/rules/SOUS-MEMORIES.md
   */
  it(
    "should remove its memories file once it is turned off",
    () => {
      writeConfig({ claudeCode: true, ohMyPi: false });
      build();

      expect(exists(".agents/rules/SOUS-MEMORIES.md")).toBe(false);
      expect(exists(".claude/rules/SOUS-MEMORIES.md")).toBe(true);
    },
    CLI_TIMEOUT
  );
});
