/**
 * `sous repo release` meeting what this Sous does not know, and recording what a recipe requires,
 * end to end through the real CLI: an unknown manifest key is a warning a release publishes past
 * and an error `--check` fails on; a version's `requires` reaches its index entry; an exact
 * `requires.sous` is warned about; and a field an index entry holds that this Sous does not know
 * survives the release rewriting the index.
 *
 * Each test releases a repository `sous repo init` scaffolds in a temporary directory. Git is
 * real, nothing is pushed, and the machine-wide sous home is inside the temp tree.
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { makeTmpDir, type TmpDir } from "../utils/tmp.js";
import { commitAll, git, initRepo, pinIndexFile, writeFile } from "../utils/git-repo.js";
import { SOUS_VERSION } from "../utils/package-info.js";

import { binPath } from "../utils/sous-bin.js";

/** Per-test timeout: each test boots the real CLI several times. */
const CLI_TIMEOUT = 90_000;

type RunResult = { status: number | null; output: string };

let tmp: TmpDir;
let recipeRepo: string;

/** Strips ANSI color codes and joins wrapped lines, so a message reads as one sentence. */
const plain = (text: string): string => text.replace(/\x1b\[[0-9;]*m/g, "").replace(/\s+/g, " ").trim();

/** Runs `sous <args...>` from `cwd`, with the machine-wide sous home inside the temp tree. */
function sousIn(cwd: string, ...args: string[]): RunResult {
  const env: NodeJS.ProcessEnv = { ...process.env, SOUS_HOME: path.join(tmp.path, "sous-home") };
  for (const name of ["SOUS_CONFIG", "SOUS_DIR", "SOUS_CONFD", "SOUS_SKIP_SOUS_VERSION_CHECKS", "SOUS_SKIP_PLUGIN_CHECKS", "CI"]) {
    delete env[name];
  }
  const result = spawnSync(process.execPath, [binPath, ...args], { cwd, encoding: "utf8", env });
  return { status: result.status, output: plain(`${result.stdout}${result.stderr}`) };
}

/** Runs `sous <args...>` from the recipe repository. */
const sous = (...args: string[]): RunResult => sousIn(recipeRepo, ...args);

/** The index the repository publishes, as JSON, so fields this Sous does not know are visible. */
type RawIndex = { recipes: Record<string, { versions: Record<string, Record<string, unknown>> }> };
const readIndex = (): RawIndex => JSON.parse(fs.readFileSync(path.join(recipeRepo, "sous.index.json"), "utf8")) as RawIndex;

/**
 * Writes core/example's manifest at `version`, with `extra` YAML lines at its top level and
 * `groupExtra` lines inside its one content group, and commits it.
 */
function writeManifest(version: string, extra: string[] = [], groupExtra: string[] = []): void {
  writeFile(
    recipeRepo,
    "recipes/core/example/sous.recipe.yaml",
    [
      "formatVersion: 1",
      "namespace: core",
      "name: example",
      `version: ${version}`,
      "description: An example recipe.",
      ...extra,
      "contents:",
      "  - kind: skills",
      ...groupExtra.map((line) => `    ${line}`),
      "    include:",
      "      - skills/**/*.md",
      "",
    ].join("\n")
  );
  commitAll(recipeRepo, `write core/example ${version}`);
}

beforeEach(() => {
  tmp = makeTmpDir("sous-release-requirements-");
  recipeRepo = path.join(tmp.path, "recipes");

  const init = sousIn(tmp.path, "repo", "init", recipeRepo, "--name", "test-repo", "--namespace", "core");
  expect(init.status, init.output).toBe(0);
  pinIndexFile(recipeRepo);
  initRepo(recipeRepo);
  commitAll(recipeRepo, "scaffold the repository");
});

afterEach(() => {
  tmp.cleanup();
});

describe("sous repo release and what this Sous does not know", () => {
  /**
   * The line decision 14 words for the unknown key `exlude` in `contents[0]`. The release names the
   * recipe beside it (`In core/example`) rather than before it.
   */
  const UNKNOWN_KEY = `the key "exlude" in contents[0] is not known to this version of Sous (${SOUS_VERSION}). It is a typo, or a key a newer Sous reads.`;

  /**
   * An unknown key in a recipe manifest is a warning before the question, and `--yes` still
   * publishes.
   *
   * contents[0].exlude; sous repo release --yes -> the warning, exit 0, the tag core/example@0.1.0
   */
  it(
    "should warn about an unknown manifest key and still publish with --yes",
    () => {
      writeManifest("0.1.0", [], ["exlude: [drafts/**]"]);

      const result = sous("repo", "release", "--yes");

      expect(result.status, result.output).toBe(0);
      expect(result.output).toContain(`Warning: ${UNKNOWN_KEY} In core/example`);
      expect(git(recipeRepo, "tag", "--list")).toContain("core/example@0.1.0");
    },
    CLI_TIMEOUT
  );

  /**
   * `--check` lists the same key as an error and exits 1.
   *
   * contents[0].exlude; sous repo release --check -> exit 1, the same line
   */
  it(
    "should fail --check on an unknown manifest key",
    () => {
      writeManifest("0.1.0", [], ["exlude: [drafts/**]"]);

      const result = sous("repo", "release", "--check");

      expect(result.status, result.output).toBe(1);
      expect(result.output, result.output).toContain(`Error: ${UNKNOWN_KEY} In core/example`);
      expect(git(recipeRepo, "tag", "--list")).toBe("");
    },
    CLI_TIMEOUT
  );

  /**
   * A released version's index entry carries its manifest's `requires` unchanged, and no
   * `manifestFormatVersion` for a manifest in format 1 (absent means 1).
   *
   * requires: { sous: ">=1.5.0", plugins: { "@acme/sous-plugin-lint": "^2.0.0" } }
   * // -> versions["0.1.0"].requires is the same; no manifestFormatVersion
   */
  it(
    "should record the manifest's requires in the index entry",
    () => {
      writeManifest("0.1.0", ["requires:", '  sous: ">=1.5.0"', "  plugins:", '    "@acme/sous-plugin-lint": "^2.0.0"']);

      const result = sous("repo", "release", "--yes");

      expect(result.status, result.output).toBe(0);
      const entry = readIndex().recipes["core/example"]!.versions["0.1.0"]!;
      expect(entry["requires"]).toEqual({ sous: ">=1.5.0", plugins: { "@acme/sous-plugin-lint": "^2.0.0" } });
      expect(entry).not.toHaveProperty("manifestFormatVersion");
    },
    CLI_TIMEOUT
  );

  /**
   * An exact `requires.sous` locks out every later Sous, so the release warns and says what to
   * write instead.
   *
   * requires.sous: "1.9.0"; sous repo release --dry-run -> the exact-version warning
   */
  it(
    "should warn about an exact requires.sous version",
    () => {
      writeManifest("0.1.0", ["requires:", '  sous: "1.9.0"']);

      const result = sous("repo", "release", "--dry-run");

      expect(result.status, result.output).toBe(0);
      expect(result.output).toContain(
        'core/example sets requires.sous to "1.9.0", which means exactly Sous 1.9.0, so every later version of Sous refuses it. ' +
          'Write ">=1.9.0" instead to accept Sous 1.9.0 and every version after it.'
      );
    },
    CLI_TIMEOUT
  );

  /**
   * A field an existing index entry holds that this Sous does not know is still there after a
   * release of a newer version rewrites the index.
   *
   * versions["0.1.0"].laterField = { kept: true }; release 0.2.0 -> versions["0.1.0"].laterField kept
   */
  it(
    "should keep an unknown field of an existing index entry when the index is rewritten",
    () => {
      writeManifest("0.1.0");
      expect(sous("repo", "release", "--yes").status).toBe(0);
      const indexPath = path.join(recipeRepo, "sous.index.json");
      const index = readIndex();
      index.recipes["core/example"]!.versions["0.1.0"]!["laterField"] = { kept: true };
      fs.writeFileSync(indexPath, `${JSON.stringify(index, null, 2)}\n`, "utf8");
      commitAll(recipeRepo, "an index field a newer Sous wrote");
      writeManifest("0.2.0");

      const result = sous("repo", "release", "--yes");

      expect(result.status, result.output).toBe(0);
      const versions = readIndex().recipes["core/example"]!.versions;
      expect(Object.keys(versions).sort()).toEqual(["0.1.0", "0.2.0"]);
      expect(versions["0.1.0"]!["laterField"]).toEqual({ kept: true });
    },
    CLI_TIMEOUT
  );
});
