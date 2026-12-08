/**
 * Overrides, end to end, through the real CLI: `$SOUS_HOME/global.config.jsonc` lists a config
 * override and an env override; the config override wins over the project's files and
 * `config get --layers` names its file; the env override sits between `.sous/.env.local` and
 * `.sous/.env`; a reserved env key is ignored with a warning; `sous override list` says why each
 * entry applies.
 *
 * `SOUS_HOME` and `HOME` are inside the test's temporary directory, so nothing here reaches the
 * user's home directory.
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeTmpDir, type TmpDir } from "../utils/tmp.js";
import { writeFixtureFile } from "../utils/fixture-repo.js";
import { binPath } from "../utils/sous-bin.js";

/** Per-test budget: each one boots the real CLI. */
const CLI_TIMEOUT = 120_000;

let tmp: TmpDir;
let home: string;
let sousHome: string;
let projectRoot: string;
let configOverride: string;
let envOverride: string;

/** Runs `sous <args...>` through the real bin, from the project, with no terminal. */
function sous(...args: string[]): { status: number | null; stdout: string; stderr: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, SOUS_HOME: sousHome, FROM_SHELL: "shell" };
  delete env.SOUS_CONFIG;
  delete env.SOUS_DIR;
  delete env.SOUS_CONFD;
  const result = spawnSync(process.execPath, [binPath, ...args], { cwd: projectRoot, encoding: "utf8", env, input: "" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

beforeAll(() => {
  tmp = makeTmpDir("sous-overrides-");
  home = fs.realpathSync(tmp.path);
  sousHome = path.join(home, ".sous");
  projectRoot = path.join(home, "work", "app");
  configOverride = path.join(sousHome, "overrides", "projects", "App", "conf.d", "530-versions.jsonc");
  envOverride = path.join(sousHome, "overrides", "projects", "App", ".env");

  fs.mkdirSync(path.join(projectRoot, ".git"), { recursive: true });
  writeFixtureFile(
    path.join(projectRoot, ".sous", "sous.config.jsonc"),
    [
      "{",
      '  "name": "App",',
      '  "compilation": { "includeSourceComments": true },',
      '  "_vars": { "seen": { "$expr": "env.FROM_SHELL | append: \' \' | append: env.FROM_LOCAL | append: \' \' | append: env.FROM_OVERRIDE | append: \' \' | append: env.FROM_SHARED" } },',
      '  "repos": { "the-pantry": { "enabled": false } }, "subscriptions": { "core": { "enabled": false } }',
      "}",
      "",
    ].join("\n")
  );
  writeFixtureFile(path.join(projectRoot, ".sous", ".env.local"), "FROM_LOCAL=local\nFROM_SHELL=local\n");
  writeFixtureFile(path.join(projectRoot, ".sous", ".env"), "FROM_SHARED=shared\nFROM_OVERRIDE=shared\nFROM_LOCAL=shared\n");
  writeFixtureFile(configOverride, '{ "compilation": { "includeSourceComments": false } }\n');
  writeFixtureFile(envOverride, "FROM_OVERRIDE=override\nFROM_LOCAL=override\nSOUS_HOME=/elsewhere\n");
  writeFixtureFile(
    path.join(sousHome, "global.config.jsonc"),
    JSON.stringify(
      {
        configOverrides: [{ load: "~/.sous/overrides/projects/App/conf.d/*", applyTo: { type: "name", target: "App" } }],
        envOverrides: [{ load: "~/.sous/overrides/projects/App/.env", applyTo: { type: "path", target: "~/work/**" } }],
      },
      null,
      2
    )
  );
});

afterAll(() => {
  tmp.cleanup();
});

describe("overrides", () => {
  /**
   * The config override wins over the project's own file, and `config get --layers` names the
   * override file as the last to change the value.
   *
   * sous config get compilation.includeSourceComments --layers --json
   * // -> value false, last layer from ~/.sous/overrides/projects/App/conf.d/530-versions.jsonc
   */
  it(
    "should apply a config override and name its file in the layers",
    () => {
      const result = sous("config", "get", "compilation.includeSourceComments", "--layers", "--json");

      expect(result.status, result.stderr).toBe(0);

      const parsed = JSON.parse(result.stdout) as { value: unknown; layers: Array<Record<string, unknown>> };

      expect(parsed.value).toBe(false);
      expect(JSON.stringify(parsed.layers.at(-1))).toContain(configOverride);
    },
    CLI_TIMEOUT
  );

  /**
   * Env values come from the shell, then `.sous/.env.local`, then the env override files, then
   * `.sous/.env`; the override's reserved `SOUS_HOME` line is ignored, with a warning.
   */
  it(
    "should place the env override between .env.local and .env, and ignore a reserved key",
    () => {
      const result = sous("config", "get", "_vars.seen", "--json");

      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout).value).toBe("shell local override shared");
      expect(result.stderr.replace(/\s+/g, " ")).toContain(
        "The override file ~/.sous/overrides/projects/App/.env sets SOUS_HOME, which an override cannot set, because SOUS_HOME decides where the overrides are listed. The line was ignored."
      );
    },
    CLI_TIMEOUT
  );

  /** `sous override list` lists both entries, each with why it applies. */
  it(
    "should list the overrides that apply and why",
    () => {
      const result = sous("override", "list", "--json");

      expect(result.status, result.stderr).toBe(0);

      const listed = JSON.parse(result.stdout) as { overrides: Array<{ kind: string; applies: boolean; reasons: string[]; files: string[] }> };

      expect(listed.overrides.map((entry) => [entry.kind, entry.applies, entry.reasons, entry.files])).toEqual([
        ["config", true, ["Matched the project name App."], [configOverride]],
        ["env", true, [`Matched the project folder ${projectRoot}.`], [envOverride]],
      ]);
    },
    CLI_TIMEOUT
  );
});
