/**
 * A project's own recipe whose memory and data come from a copy, end to end through the real CLI:
 * the copied memory is compiled into Claude Code's memories file and into a file that includes
 * `#memories`, the build does not call it unincluded, and a `$file` in the recipe's `edits` reads
 * a copied file. Everything runs in a temporary directory with `SOUS_HOME` inside it, and nothing
 * is fetched.
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTmpDir, type TmpDir } from "../utils/tmp.js";
import { gitIn, writeFixtureFile } from "../utils/fixture-repo.js";
import { binPath } from "../utils/sous-bin.js";

/** Per-test budget: each one boots the real CLI. */
const CLI_TIMEOUT = 120_000;

let tmp: TmpDir;
let sousHome: string;
let projectRoot: string;

/** Runs `sous <args...>` through the real bin in the project, with the store in the temporary directory. */
function sous(...args: string[]): { status: number | null; output: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, SOUS_HOME: sousHome };
  delete env.SOUS_CONFIG;
  delete env.SOUS_DIR;
  delete env.SOUS_CONFD;
  const result = spawnSync(process.execPath, [binPath, ...args], { cwd: projectRoot, encoding: "utf8", env });
  return { status: result.status, output: `${result.stdout}${result.stderr}`.replace(/\x1b\[[0-9;]*m/g, "") };
}

/** Writes the project's config; `ownMemoriesFile` builds CLAUDE.md from a source that includes `#memories`. */
function configure(ownMemoriesFile: boolean): void {
  writeFixtureFile(
    path.join(projectRoot, ".sous", "sous.config.js"),
    [
      "export const config = {",
      '  repos: { "the-pantry": { enabled: false } }, subscriptions: { core: { enabled: false } },',
      ...(ownMemoriesFile
        ? [
            '  plugins: { options: { "@sous-io/sous-plugin-claude-code": { memories: false } } },',
            '  _vars: { projectRoot: "${sousDir}/.." },',
            '  compilation: { targets: [{ entryPoint: "${sousDir}/prompts/AGENTS.md", outputs: [{ destinationFile: "${projectRoot}/CLAUDE.md" }] }] },',
          ]
        : []),
      "};",
      "",
    ].join("\n"),
  );
}

beforeAll(() => {
  tmp = makeTmpDir("sous-project-recipe-copies-");
  sousHome = path.join(tmp.path, "sous-home");
  projectRoot = path.join(tmp.path, "project");

  writeFixtureFile(path.join(projectRoot, "docs", "rules.md"), "COPIED RULE: always run the linter.\n");
  writeFixtureFile(path.join(projectRoot, "shared", "deny.json"), '["Bash(rm:*)"]\n');
  writeFixtureFile(path.join(projectRoot, ".sous", "prompts", "AGENTS.md"), "# Agents\n\n@#memories/**/*.md\n");
  writeFixtureFile(
    path.join(projectRoot, ".sous", "recipes", "tooling", "rules", "sous.recipe.json"),
    JSON.stringify(
      {
        formatVersion: 1,
        name: "rules",
        copies: [
          { include: ["docs/rules.md"], destination: "memories" },
          { include: ["shared/deny.json"], destination: "data" },
        ],
        contents: [{ kind: "memories", include: ["memories/*.md"] }],
        edits: [{ file: ".claude/settings.json", ensureIncludes: { path: "permissions.deny", items: { $file: "data/deny.json" } } }],
      },
      null,
      2,
    ),
  );
  gitIn(projectRoot, "init", "-q", "-b", "main");
  gitIn(projectRoot, "add", "-A");
  gitIn(projectRoot, "commit", "-q", "-m", "project");
});

afterAll(() => {
  tmp.cleanup();
});

describe("a project's own recipe with copied files", () => {
  /**
   * The copied memory is compiled into Claude Code's memories file, and a `$file` in the
   * recipe's edits reads the copied deny list.
   *
   * copies: docs/rules.md -> memories/rules.md, shared/deny.json -> data/deny.json
   * // .claude/rules/SOUS-MEMORIES.md holds "COPIED RULE"; .claude/settings.json denies Bash(rm:*)
   */
  it(
    "should compile a copied memory into the memories file and read a copied file through $file",
    () => {
      configure(false);

      const built = sous("build");

      expect(built.status, built.output).toBe(0);
      expect(fs.readFileSync(path.join(projectRoot, ".claude", "rules", "SOUS-MEMORIES.md"), "utf8")).toContain("COPIED RULE: always run the linter.");
      expect(JSON.parse(fs.readFileSync(path.join(projectRoot, ".claude", "settings.json"), "utf8")).permissions.deny).toContain("Bash(rm:*)");
    },
    CLI_TIMEOUT,
  );

  /**
   * A file that includes `#memories` gets the copied memory, and the build does not warn that
   * the memory reaches no output.
   *
   * .sous/prompts/AGENTS.md: "@#memories/**\/*.md" -> CLAUDE.md holds "COPIED RULE"
   */
  it(
    "should include a copied memory through #memories without calling it unincluded",
    () => {
      configure(true);

      const built = sous("build", "--rebuild");

      expect(built.status, built.output).toBe(0);
      expect(fs.readFileSync(path.join(projectRoot, "CLAUDE.md"), "utf8")).toContain("COPIED RULE: always run the linter.");
      expect(built.output).not.toContain("not included in any output");
    },
    CLI_TIMEOUT,
  );
});
