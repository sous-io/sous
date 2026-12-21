/**
 * The project config's own `requires.sous`, through the real bin: a project that requires a newer
 * Sous stops every command except `sous upgrade` (shown in upgrade-command.test.ts), `sous doctor`,
 * `sous --help` and `sous --version`; `sous migrate` stops too, and `--skip-sous-version-checks`
 * gets past it with its warning.
 *
 * Everything here runs the real bin against a throwaway project with the official repository
 * switched off, so nothing reaches the network.
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeTmpDir, type TmpDir } from "../utils/tmp.js";

import { SOUS_VERSION } from "../utils/package-info.js";
import { binPath } from "../utils/sous-bin.js";

/** Per-test budget: each one boots the real CLI. */
const CLI_TIMEOUT = 90_000;

let tmp: TmpDir;
let projectRoot: string;

/** Strips ANSI color codes and joins wrapped lines, so a message reads as one sentence. */
const plain = (text: string): string => text.replace(/\x1b\[[0-9;]*m/g, "").replace(/\s+/g, " ");

/** Runs `sous <args...>` from the project, with the machine-wide store inside the temp tree. */
function sous(...args: string[]): { stdout: string; output: string; status: number | null } {
  return sousWith({}, ...args);
}

/** The same, with `extraEnv` added to the child's environment. */
function sousWith(extraEnv: Record<string, string>, ...args: string[]): { stdout: string; output: string; status: number | null } {
  const env: NodeJS.ProcessEnv = { ...process.env, SOUS_HOME: path.join(tmp.path, "sous-home") };
  for (const name of ["SOUS_CONFIG", "SOUS_DIR", "SOUS_CONFD", "SOUS_SKIP_SOUS_VERSION_CHECKS", "SOUS_SKIP_PLUGIN_CHECKS"]) {
    delete env[name];
  }
  Object.assign(env, extraEnv);
  const result = spawnSync(process.execPath, [binPath, ...args], { cwd: projectRoot, encoding: "utf8", env });

  return { stdout: result.stdout, output: plain(`${result.stdout}${result.stderr}`), status: result.status };
}

/** Writes the project's config, requiring `range` of Sous, with `extra` keys beside it. */
function writeConfig(range: string, extra = ""): void {
  fs.mkdirSync(path.join(projectRoot, ".sous"), { recursive: true });
  fs.writeFileSync(
    path.join(projectRoot, ".sous", "sous.config.js"),
    `export const config = { requires: { sous: "${range}" }, repos: { "the-pantry": { enabled: false } }, subscriptions: { core: { enabled: false } }${extra} };\n`,
    "utf8"
  );
}

/** The opening of the error, as the project above states it. */
const REQUIREMENT = `This project requires Sous >=999.0.0, via ${path.join(".sous", "sous.config.js")}. Your current version of Sous`;

beforeEach(() => {
  tmp = makeTmpDir("sous-project-requirement-");
  projectRoot = path.join(tmp.path, "project");
});

afterEach(() => {
  tmp.cleanup();
});

describe("a project that requires a newer Sous", () => {
  /**
   * `sous build` and `sous migrate` stop with the requirement's message and its choices.
   *
   * Error: This project requires Sous >=999.0.0, via .sous/sous.config.js. ...
   */
  it(
    "should stop sous build and sous migrate",
    () => {
      writeConfig(">=999.0.0");

      for (const command of [["build"], ["migrate"]]) {
        const result = sous(...command);

        expect(result.status).not.toBe(0);
        expect(result.output).toContain(`Error: ${REQUIREMENT}`);
        expect(result.output).toContain("1. Update Sous to >=999.0.0 using the `sous upgrade` command (recommended)");
        expect(result.output).toContain("2. Disable Sous version dependency checks by adding `--skip-sous-version-checks`");
        expect(result.output).toContain(`3. Change or remove \`requires.sous\` in ${path.join(".sous", "sous.config.js")}`);
      }
    },
    CLI_TIMEOUT
  );

  /**
   * The whole message, in decision 11's words, with the real file and the running version.
   *
   * Error: This project requires Sous >=999.0.0, via .sous/sous.config.js. Your current version of Sous (1.7.0) does not meet the requirement.
   * Before Sous can run commands for this project, you must do one of the following: ...
   */
  it(
    "should stop sous build with the whole message",
    () => {
      writeConfig(">=999.0.0");
      const file = path.join(".sous", "sous.config.js");

      const result = sous("build");

      expect(result.status).not.toBe(0);
      expect(result.output).toContain(
        plain(
          [
            `Error: This project requires Sous >=999.0.0, via ${file}. Your current version of Sous (${SOUS_VERSION}) does not meet the requirement.`,
            "Before Sous can run commands for this project, you must do one of the following:",
            "",
            "  1. Update Sous to >=999.0.0 using the `sous upgrade` command (recommended)",
            "  2. Disable Sous version dependency checks by adding `--skip-sous-version-checks`",
            `  3. Change or remove \`requires.sous\` in ${file}`,
          ].join("\n")
        )
      );
    },
    CLI_TIMEOUT
  );

  /** `sous doctor`, `sous --help` and `sous --version` still run. */
  it(
    "should still run sous doctor, sous --help and sous --version",
    () => {
      writeConfig(">=999.0.0");

      const doctor = sous("doctor");
      const help = sous("--help");
      const version = sous("--version");

      expect(doctor.output).toContain("The config loads");
      expect(doctor.output).not.toContain(`Error: ${REQUIREMENT}`);
      expect(help.status).toBe(0);
      expect(help.stdout).toContain("USAGE");
      expect(version.status).toBe(0);
      expect(version.stdout).toMatch(/^v\d+\.\d+\.\d+/);
    },
    CLI_TIMEOUT
  );

  /** The requirement is checked before validation: a value validation refuses does not hide it. */
  it(
    "should report the requirement before another problem in the config",
    () => {
      writeConfig(">=999.0.0", ", name: 5");

      const result = sous("build");

      expect(result.output).toContain(`Error: ${REQUIREMENT}`);
      expect(result.output).not.toContain("not valid");
    },
    CLI_TIMEOUT
  );

  /** `--skip-sous-version-checks` gets past it, with its one warning. */
  it(
    "should run with --skip-sous-version-checks and warn once",
    () => {
      writeConfig(">=999.0.0");

      const result = sous("build", "--dry-run", "--skip-sous-version-checks");
      const warning =
        "Warning: --skip-sous-version-checks is on. Sous is not checking whether this version of Sous meets the project's or its recipes' requirements, which can produce wrong output or damage the project's Sous files.";

      expect(result.status).toBe(0);
      expect(result.output.split(warning).length - 1).toBe(1);
      expect(result.output).not.toContain(REQUIREMENT);
    },
    CLI_TIMEOUT
  );

  /** `SOUS_SKIP_SOUS_VERSION_CHECKS=1` does what the flag does, with the same one warning. */
  it(
    "should run with SOUS_SKIP_SOUS_VERSION_CHECKS=1 and warn once",
    () => {
      writeConfig(">=999.0.0");

      const result = sousWith({ SOUS_SKIP_SOUS_VERSION_CHECKS: "1" }, "build", "--dry-run");
      const warning =
        "Warning: --skip-sous-version-checks is on. Sous is not checking whether this version of Sous meets the project's or its recipes' requirements, which can produce wrong output or damage the project's Sous files.";

      expect(result.status, result.output).toBe(0);
      expect(result.output.split(warning).length - 1).toBe(1);
      expect(result.output).not.toContain(REQUIREMENT);
    },
    CLI_TIMEOUT
  );
});
