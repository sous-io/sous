/**
 * The rule every schema change follows (see `formatObject` in sous-plugin-formats), proven for one
 * real case through the whole flow: a Sous that predates `requires.sous` in a recipe manifest
 * drops it, so a manifest with the key removed must release and install exactly as a manifest that
 * never had it, while the key itself changes what is installed.
 *
 * The outcome is what the real CLI does with a manifest: `sous repo release` publishes it as
 * tooling/example 1.1.0 beside an earlier 1.0.0, and `sous subscription add tooling/example` in a
 * fresh project chooses a version. Everything runs in a temporary directory, offline.
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeTmpDir, type TmpDir } from "../utils/tmp.js";
import { commitAll, initRepo, pinIndexFile, writeFile } from "../utils/git-repo.js";
import { parseRecipeManifest } from "../../../sous-plugin-formats/src/formats/recipe-manifest.js";
import { expectOlderOutcome } from "../../../sous-plugin-formats/test/support/forward-compat.js";
import type { IgnoredItem } from "../../../sous-plugin-formats/src/types.js";

import { binPath } from "../utils/sous-bin.js";

/** Per-test budget: the outcome is computed three times, each booting the real CLI four times. */
const CLI_TIMEOUT = 240_000;

let tmp: TmpDir;
/** A scaffolded repository that has released tooling/example 1.0.0, copied for every outcome. */
let template: string;
let runs = 0;

/** Runs `sous <args...>` from `cwd`, with the machine-wide sous home inside the temp tree, failing on error. */
function sousOk(cwd: string, ...args: string[]): string {
  const env: NodeJS.ProcessEnv = { ...process.env, SOUS_HOME: path.join(tmp.path, "sous-home") };
  for (const name of ["SOUS_CONFIG", "SOUS_DIR", "SOUS_CONFD", "SOUS_SKIP_SOUS_VERSION_CHECKS", "SOUS_SKIP_PLUGIN_CHECKS", "CI"]) {
    delete env[name];
  }
  const result = spawnSync(process.execPath, [binPath, ...args], { cwd, encoding: "utf8", env });
  expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
  return `${result.stdout}${result.stderr}`;
}

/** tooling/example's manifest at `version`, with `extra` top-level keys. */
function manifest(version: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    formatVersion: 1,
    namespace: "tooling",
    name: "example",
    version,
    description: "An example recipe.",
    ...extra,
    contents: [{ kind: "skills", include: ["skills/**/*.md"] }],
  };
}

/** Writes a manifest (JSON, which YAML reads) as tooling/example's and commits it. */
function writeManifest(repo: string, value: unknown): void {
  writeFile(repo, "recipes/tooling/example/sous.recipe.yaml", `${JSON.stringify(value, null, 2)}\n`);
  commitAll(repo, "write tooling/example");
}

/**
 * What releasing and installing a manifest gives a subscriber: the version installed, and the
 * index entry written, without its hash and release date (which differ with any change to the
 * manifest's bytes) and with an empty `requires` left out. The release copies the manifest's
 * `requires` unchanged, so `requires: {}` reaches the index as `{}`; no reader of the index treats
 * it differently from no `requires` at all.
 */
type Outcome = { installed: string; entry: Record<string, unknown> };

/**
 * Releases `value` as tooling/example 1.1.0 in a copy of the template repository, then subscribes a
 * fresh project to tooling/example.
 */
function releaseAndInstall(value: unknown): Outcome {
  runs += 1;
  const repo = path.join(tmp.path, `repo-${runs}`);
  const project = path.join(tmp.path, `project-${runs}`);
  fs.cpSync(template, repo, { recursive: true });
  writeManifest(repo, value);
  sousOk(repo, "repo", "release", "--yes");

  writeFile(
    project,
    ".sous/sous.config.js",
    'export const config = { repos: { "the-pantry": { enabled: false } }, subscriptions: { core: { enabled: false } } };\n'
  );
  sousOk(project, "repo", "add", repo, "--name", "fixtures", "--trust");
  sousOk(project, "subscription", "add", "tooling/example", "--yes", "--no-build");

  const lock = JSON.parse(fs.readFileSync(path.join(project, ".sous", "sous.lock.json"), "utf8")) as { recipes: Record<string, { version: string }> };
  const index = JSON.parse(fs.readFileSync(path.join(repo, "sous.index.json"), "utf8")) as {
    recipes: Record<string, { versions: Record<string, Record<string, unknown>> }>;
  };
  const { hash: _hash, releasedAt: _releasedAt, requires, ...rest } = index.recipes["tooling/example"]!.versions["1.1.0"]!;
  const entry = requires === undefined || Object.keys(requires as object).length === 0 ? rest : { ...rest, requires };

  return { installed: lock.recipes["tooling/example"]!.version, entry };
}

/** Reads a manifest as the real parser does, with what it left out. */
function read(value: unknown): { value: unknown; ignored: IgnoredItem[] } {
  const ignored: IgnoredItem[] = [];
  const parsed = parseRecipeManifest(value, "recipes/tooling/example/sous.recipe.yaml", undefined, (item) => ignored.push(item));
  return { value: parsed, ignored };
}

beforeAll(() => {
  tmp = makeTmpDir("sous-schema-rule-");
  template = path.join(tmp.path, "template");
  sousOk(tmp.path, "repo", "init", template, "--name", "test-repo", "--namespace", "tooling");
  pinIndexFile(template);
  fs.rmSync(path.join(template, "recipes", "tooling", "example"), { recursive: true, force: true });
  writeFile(template, "recipes/tooling/example/skills/example/SKILL.md", "# example\n");
  initRepo(template);
  commitAll(template, "scaffold the repository");
  writeManifest(template, manifest("1.0.0"));
  sousOk(template, "repo", "release", "--yes");
}, CLI_TIMEOUT);

afterAll(() => {
  tmp.cleanup();
});

describe("the schema rule for requires.sous in a recipe manifest", () => {
  /**
   * With `requires.sous` removed, the manifest reads with nothing left out and releases and
   * installs exactly as one that never had the key; with it, the newer version is held back.
   *
   * requires.sous ">=999.0.0" removed -> installs 1.1.0, the same index entry as no requires at all
   * requires.sous ">=999.0.0" kept    -> installs 1.0.0
   */
  it(
    "should release and install a manifest without requires.sous as one that never had it",
    () => {
      const neverHad = releaseAndInstall(manifest("1.1.0"));
      expect(neverHad.installed).toBe("1.1.0");

      expectOlderOutcome({
        content: manifest("1.1.0", { requires: { sous: ">=999.0.0" } }),
        newContent: [["requires", "sous"]],
        read,
        outcome: releaseAndInstall,
        olderOutcome: neverHad,
      });
    },
    CLI_TIMEOUT
  );
});
