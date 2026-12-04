/**
 * Every command runs the pending migrations first (S11, "When they run"), through the real bin and
 * every built-in plugin. The project's lockfile says it last migrated to sous 1.0.0, so the 1.1.0
 * migrations are pending. With no terminal (spawnSync gives the bin none):
 *
 * - when nothing is left to ask, they run and the command runs after them;
 * - when the memories migration has a question nothing answers, the command fails with
 *   "Sous was upgraded without running migrations, please run 'sous migrate' or 'sous doctor', first";
 * - `--yes` takes the question's default, and the command runs.
 *
 * The official repository is switched off and `SOUS_HOME` is inside the test's temporary directory,
 * so nothing reaches the network or the user's home directory.
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { makeTmpDir, type TmpDir } from "../utils/tmp.js";
import { SOUS_VERSION } from "../utils/package-info.js";

import { binPath } from "../utils/sous-bin.js";

/** Per-test budget: each one boots the real CLI, some of them twice. */
const CLI_TIMEOUT = 90_000;

let tmp: TmpDir;
let projectRoot: string;

/** Strips ANSI color codes and joins wrapped lines, so a message reads as one sentence. */
const plain = (text: string): string => text.replace(/\x1b\[[0-9;]*m/g, "").replace(/\s+/g, " ");

/** Writes a file, creating its parent directories. */
function write(filePath: string, contents: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, contents, "utf8");
}

/** Runs `sous <args...>` from the project, with no terminal and the machine-wide store inside the temp tree. */
function sous(...args: string[]): { stdout: string; stderr: string; status: number | null } {
  const env: NodeJS.ProcessEnv = { ...process.env, SOUS_HOME: path.join(tmp.path, "sous-home") };
  delete env.SOUS_CONFIG;
  delete env.SOUS_DIR;
  delete env.SOUS_CONFD;
  const result = spawnSync(process.execPath, [binPath, ...args], { cwd: projectRoot, encoding: "utf8", env });

  return { stdout: result.stdout, stderr: plain(result.stderr), status: result.status };
}

/** The version the project's lockfile says it last migrated to. */
function migratedVersion(): string | undefined {
  return (JSON.parse(fs.readFileSync(path.join(projectRoot, ".sous", "sous.lock.json"), "utf8")) as { migratedVersion?: string }).migratedVersion;
}

/**
 * A project migrated to 1.0.0. With `ownClaudeMd`, its own target compiles the root CLAUDE.md
 * from a source that includes the recipes' memories, so the 1.1.0 memories migration asks where
 * they should go.
 */
function project(ownClaudeMd: boolean): void {
  const targets = ownClaudeMd ? [{ entryPoint: "${sousDir}/CLAUDE.tpl.md", outputs: [{ destinationFile: "${sousDir}/../CLAUDE.md" }] }] : [];

  write(path.join(projectRoot, ".sous", "sous.config.json"), JSON.stringify({ repos: { "the-pantry": { enabled: false } }, subscriptions: { core: { enabled: false } }, compilation: { targets } }, null, 2));
  write(path.join(projectRoot, ".sous", "CLAUDE.tpl.md"), "# Project\n\n@#memories/**/*.md\n");
  write(path.join(projectRoot, ".sous", "sous.lock.json"), JSON.stringify({ formatVersion: 1, repos: {}, recipes: {}, migratedVersion: "1.0.0" }, null, 2));
}

beforeEach(() => {
  tmp = makeTmpDir("sous-migrations-every-command-");
  projectRoot = path.join(tmp.path, "project");
});

afterEach(() => {
  tmp.cleanup();
});

describe("every command runs the pending migrations first", () => {
  /**
   * With nothing to ask, the migrations run without a terminal, the command prints its own result
   * on standard output, and what ran is reported on standard error.
   *
   * sous config get repos </dev/null   // -> the migrations run, then the value is printed
   */
  it(
    "should run them and then the command when nothing is left to ask",
    () => {
      project(false);

      const result = sous("config", "get", "repos", "--json");

      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toBeDefined();
      expect(result.stderr).toContain("from a newer version of sous ran; the project is now recorded as migrated to sous");
      expect(migratedVersion()).toBe(SOUS_VERSION);

      // The next command finds nothing pending, and says nothing about migrations.
      const again = sous("config", "get", "repos");

      expect(again.status).toBe(0);
      expect(again.stderr).not.toContain("migration");
    },
    CLI_TIMEOUT
  );

  /**
   * A question nothing answers, without a terminal, fails the command with the fixed message and
   * the --answer for the question; nothing changes.
   */
  it(
    "should fail without a terminal when a question is left, and run under --yes",
    () => {
      project(true);

      const refused = sous("config", "get", "repos");

      expect(refused.status).not.toBe(0);
      expect(refused.stdout).toBe("");
      expect(refused.stderr).toContain("Error: Sous was upgraded without running migrations, please run 'sous migrate' or 'sous doctor', first");
      expect(refused.stderr).toContain("sous migrate --answer claude-code.memories=<move|keep> (--yes takes move)");
      expect(migratedVersion()).toBe("1.0.0");

      const taken = sous("config", "get", "repos", "--yes");

      expect(taken.status, taken.stderr).toBe(0);
      expect(migratedVersion()).toBe(SOUS_VERSION);
    },
    CLI_TIMEOUT
  );

  /**
   * `sous migrate` is the visible name; `sous migrations run`, the earlier one, still runs it and
   * help never lists it.
   */
  it(
    "should run sous migrate, and sous migrations run as a hidden alias",
    () => {
      project(true);

      const help = plain(sous("migrate", "--help").stdout);

      expect(help).toContain("$ sous migrate");
      expect(help).toContain("--skip-failed-migrations");
      expect(help).not.toContain("migrations run");

      const dry = sous("migrations", "run", "--dry-run");

      expect(dry.status, dry.stderr).toBe(0);
      expect(plain(dry.stdout)).toContain("Waiting for an answer");
      expect(migratedVersion()).toBe("1.0.0");

      const answered = sous("migrate", "--answer", "claude-code.memories=keep");

      expect(answered.status, answered.stderr).toBe(0);
      expect(migratedVersion()).toBe(SOUS_VERSION);
    },
    CLI_TIMEOUT
  );
});
