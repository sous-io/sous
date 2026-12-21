/**
 * Files holding what this Sous does not know, end to end through the real CLI: an unknown key in
 * the project config or in a recipe manifest is dropped, and reported by who can fix the file; a
 * lockfile in a newer format stops a build and is left as it was; a key a lockfile rewrite does
 * not know is kept; and a store entry whose marker is in a newer format is used read-only and never
 * collected.
 *
 * Every repository is a local fixture read through the `local` provider, and "a newer Sous wrote
 * this" is a file the test writes by hand, so nothing here touches the network.
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { makeTmpDir, type TmpDir } from "../utils/tmp.js";
import { buildFixtureRepo, gitIn, writeFixtureFile } from "../utils/fixture-repo.js";
import { SOUS_VERSION } from "../utils/package-info.js";
import { hashDirectory } from "@sous-io/sous-plugin-formats";

import { binPath } from "../utils/sous-bin.js";

/** Per-test budget: every one of these boots the real CLI several times. */
const CLI_TIMEOUT = 120_000;

type RunResult = { stdout: string; stderr: string; status: number | null; output: string };

let tmp: TmpDir;
let sousHome: string;
let repo: string;
let projectRoot: string;

/** Strips ANSI color codes and joins wrapped lines, so a message reads as one sentence. */
const plain = (text: string): string => text.replace(/\x1b\[[0-9;]*m/g, "").replace(/\s+/g, " ").trim();

/** Runs `sous <args...>` from the project, with the machine-wide store inside the temp tree. */
function sous(...args: string[]): RunResult {
  return sousIn(projectRoot, ...args);
}

/** Runs `sous <args...>` from `cwd`, with the machine-wide store inside the temp tree. */
function sousIn(cwd: string, ...args: string[]): RunResult {
  const env: NodeJS.ProcessEnv = { ...process.env, SOUS_HOME: sousHome };
  for (const name of ["SOUS_CONFIG", "SOUS_DIR", "SOUS_CONFD", "SOUS_SKIP_SOUS_VERSION_CHECKS", "SOUS_SKIP_PLUGIN_CHECKS"]) {
    delete env[name];
  }
  const result = spawnSync(process.execPath, [binPath, ...args], { cwd, encoding: "utf8", env });
  return { stdout: result.stdout, stderr: result.stderr, status: result.status, output: plain(`${result.stdout}${result.stderr}`) };
}

/** The same, failing the test with everything printed unless it succeeded. */
function sousOk(...args: string[]): RunResult {
  const result = sous(...args);
  expect(result.status, result.output).toBe(0);
  return result;
}

/** How many times `text` appears in `output`. */
const count = (output: string, text: string): number => output.split(text).length - 1;

/** The project's lockfile path. */
const lockPath = (): string => path.join(projectRoot, ".sous", "sous.lock.json");

/** The lockfile, parsed. */
const lockfile = (): Record<string, unknown> & { recipes: Record<string, { version: string }> } =>
  JSON.parse(fs.readFileSync(lockPath(), "utf8")) as never;

/** Every file under a folder, relative to it, with its bytes. */
function filesUnder(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const full = path.join(entry.parentPath, entry.name);
      files[path.relative(dir, full)] = fs.readFileSync(full, "utf8");
    }
  }
  return files;
}

/** Writes the project's config, with `extra` keys beside the ones that keep it offline. */
function writeConfig(extra = ""): void {
  writeFixtureFile(
    path.join(projectRoot, ".sous", "sous.config.js"),
    `export const config = { repos: { "the-pantry": { enabled: false } }, subscriptions: { core: { enabled: false } }${extra} };\n`
  );
}

/**
 * Builds a fixture repository publishing tooling/lint 1.0.0 and workflow/notes 1.0.0, and a project
 * that trusts it. `lintKeys` are added to tooling/lint's published manifest, its index hash and
 * tag following, the way a repository a newer Sous released would publish them.
 */
async function setUp(lintKeys: Record<string, unknown> = {}): Promise<void> {
  await buildFixtureRepo(repo, "fixtures", [
    { namespace: "tooling", name: "lint", version: "1.0.0", files: { "skills/lint/SKILL.md": "# lint\n" } },
    { namespace: "workflow", name: "notes", version: "1.0.0", files: { "skills/notes/SKILL.md": "# notes\n" } },
  ]);

  if (Object.keys(lintKeys).length > 0) {
    const recipeDir = path.join(repo, "recipes", "tooling", "lint");
    const manifestPath = path.join(recipeDir, "sous.recipe.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
    fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, ...lintKeys }, null, 2));
    const indexPath = path.join(repo, "sous.index.json");
    const index = JSON.parse(fs.readFileSync(indexPath, "utf8")) as { recipes: Record<string, { versions: Record<string, { hash: string }> }> };
    index.recipes["tooling/lint"]!.versions["1.0.0"]!.hash = await hashDirectory(recipeDir);
    fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));
    gitIn(repo, "add", "-A");
    gitIn(repo, "commit", "--quiet", "-m", "Add a key a newer Sous reads");
    gitIn(repo, "tag", "--force", "tooling/lint@1.0.0");
  }

  writeConfig();
  sousOk("repo", "add", repo, "--name", "fixtures", "--trust");
}

/** The store entry folder of tooling/lint 1.0.0, found under the machine-wide store. */
function lintStoreEntry(): string {
  const cache = path.join(sousHome, "cache");
  const found = (fs.readdirSync(cache, { recursive: true }) as string[]).find((relative) =>
    relative.split(path.sep).join("/").endsWith("tooling/lint/1.0.0/.sous.entry.json")
  );
  expect(found, `no store entry for tooling/lint 1.0.0 under ${cache}`).toBeDefined();
  return path.dirname(path.join(cache, found!));
}

beforeEach(() => {
  tmp = makeTmpDir("sous-newer-files-");
  sousHome = path.join(tmp.path, "sous-home");
  repo = path.join(tmp.path, "fixtures");
  projectRoot = path.join(tmp.path, "project");
});

afterEach(() => {
  tmp.cleanup();
});

describe("an unknown key in the project config", () => {
  /**
   * The build drops the key with one warning naming it and the file, and the built config does
   * not hold it; `sous config validate` fails and lists it.
   *
   * { laterKey: { a: 1 } } in .sous/sous.config.js
   * // sous build               -> exit 0, one warning naming "laterKey" and .sous/sous.config.js
   * // sous config get laterKey -> not in the built config
   * // sous config validate     -> exit 1, lists laterKey
   */
  it(
    "should build without the key, warn once, and fail sous config validate",
    () => {
      writeConfig(", laterKey: { a: 1 }");
      const warning = `Sous ignored the config key "laterKey", set by ${path.join(".sous", "sous.config.js")}, because Sous ${SOUS_VERSION} does not know it.`;

      const build = sousOk("build");
      const get = sous("config", "get", "laterKey");
      const validate = sous("config", "validate");

      expect(count(build.output, warning), build.output).toBe(1);
      expect(get.status).not.toBe(0);
      expect(get.output).toContain("It is not present in the built config.");
      expect(validate.status).toBe(1);
      expect(validate.output).toContain("laterKey: Not a known config key");
      expect(validate.output).toContain(`(set by ${path.join(".sous", "sous.config.js")})`);
    },
    CLI_TIMEOUT
  );
});

describe("an unknown key in a recipe manifest", () => {
  /**
   * The project's own recipe is a file the user wrote, so its unknown key is a warning on the
   * build, naming the file and the key, and the build still succeeds.
   *
   * .sous/recipes/tooling/own-lint/sous.recipe.json has "laterKey" -> exit 0, one warning naming both
   */
  it(
    "should warn about a key in the project's own recipe and build",
    () => {
      writeConfig();
      const recipeDir = path.join(projectRoot, ".sous", "recipes", "tooling", "own-lint");
      writeFixtureFile(
        path.join(recipeDir, "sous.recipe.json"),
        JSON.stringify({ formatVersion: 1, name: "own-lint", laterKey: true, contents: [{ kind: "skills", include: ["skills/**"] }] }, null, 2)
      );
      writeFixtureFile(path.join(recipeDir, "skills", "own-lint", "SKILL.md"), "# own lint\n");

      const result = sousOk("build");

      expect(count(result.output, 'has the key "laterKey", which this version of Sous'), result.output).toBe(1);
      expect(result.output).toMatch(/The recipe manifest at \S*own-lint\S*sous\.recipe\.json has the key "laterKey"/);
      expect(fs.readFileSync(path.join(projectRoot, ".claude", "skills", "own-lint", "SKILL.md"), "utf8")).toContain("# own lint");
    },
    CLI_TIMEOUT
  );

  /**
   * A subscribed recipe's manifest is a file someone else published: its unknown key says nothing
   * on a normal build, and one line with `--verbose`.
   *
   * tooling/lint's manifest has "laterKey"; sous build -> nothing; sous build --verbose -> one line
   */
  it(
    "should say nothing about a key in a subscribed recipe, and one line with --verbose",
    async () => {
      await setUp({ laterKey: "a value a newer Sous reads" });
      sousOk("subscription", "add", "tooling/lint", "--yes", "--no-build");

      const quiet = sousOk("build", "--rebuild");
      const verbose = sousOk("build", "--rebuild", "--verbose");

      expect(quiet.output).not.toContain("laterKey");
      expect(count(verbose.output, '"laterKey"'), verbose.output).toBe(1);
      expect(verbose.output).toMatch(/Debug: The recipe manifest at \S*tooling\S*lint\S*sous\.recipe\.json has the key "laterKey"/);
    },
    CLI_TIMEOUT
  );
});

describe("a lockfile a newer Sous wrote", () => {
  /**
   * A lockfile in a newer format stops `sous build` with a message naming the file, both format
   * versions and `sous upgrade`; the lockfile's bytes and every output of the project stay.
   *
   * .sous/sous.lock.json has formatVersion 2; sous build -> exit non-zero, nothing changed
   */
  it(
    "should stop the build on a newer format, leaving the lockfile and the outputs",
    async () => {
      await setUp();
      sousOk("subscription", "add", "tooling/lint", "--yes");
      const newer = JSON.stringify({ ...lockfile(), formatVersion: 2 }, null, 2);
      fs.writeFileSync(lockPath(), newer);
      const outputs = filesUnder(path.join(projectRoot, ".claude"));

      const result = sous("build");

      expect(result.status).not.toBe(0);
      expect(result.output).toContain(
        `Error: The file ${lockPath()} is written in Lockfile Format Version 2, and this Sous (version ${SOUS_VERSION}) reads Lockfile Format Version 1 at the newest. ` +
          `Sous did not change the file. Run "sous upgrade" to install a newer Sous.`
      );
      expect(fs.readFileSync(lockPath(), "utf8")).toBe(newer);
      expect(filesUnder(path.join(projectRoot, ".claude"))).toEqual(outputs);
    },
    CLI_TIMEOUT
  );

  /**
   * A key in a lockfile of the same format version that this Sous does not know survives a
   * command that rewrites the lockfile.
   *
   * lockfile has "laterKey"; sous subscription add workflow/notes -> lockfile still has "laterKey"
   */
  it(
    "should keep an unknown key when a command rewrites the lockfile",
    async () => {
      await setUp();
      sousOk("subscription", "add", "tooling/lint", "--yes", "--no-build");
      fs.writeFileSync(lockPath(), JSON.stringify({ ...lockfile(), laterKey: { kept: true } }, null, 2));

      sousOk("subscription", "add", "workflow/notes", "--yes", "--no-build");

      const lock = lockfile();
      expect(Object.keys(lock.recipes)).toContain("workflow/notes");
      expect(lock["laterKey"]).toEqual({ kept: true });
    },
    CLI_TIMEOUT
  );
});

describe("a store entry a newer Sous wrote", () => {
  /**
   * A store entry whose marker is in a newer format is used read-only when its hash matches the
   * pin: the build compiles its files with the repository gone (so nothing could be fetched
   * again), and the marker is not rewritten (a marker this Sous reads would get a new
   * `lastAccessAt`). `sous repo gc` run in another project, so no pin protects the entry, and told
   * to keep nothing, leaves it and counts it as kept.
   *
   * marker formatVersion 2; repository moved away; sous build --rebuild -> exit 0, marker unchanged
   * sous repo gc --max-bytes 0 (in a project that pins nothing) -> the entry is still there
   */
  it(
    "should use the entry without rewriting its marker, and never collect it",
    async () => {
      await setUp();
      sousOk("subscription", "add", "tooling/lint", "--yes");
      const entry = lintStoreEntry();
      const markerPath = path.join(entry, ".sous.entry.json");
      const marker = JSON.stringify({ ...(JSON.parse(fs.readFileSync(markerPath, "utf8")) as object), formatVersion: 2, laterKey: true, lastAccessAt: "2020-01-01T00:00:00.000Z" }, null, 2);
      fs.writeFileSync(markerPath, marker);
      fs.renameSync(repo, `${repo}-gone`);
      fs.rmSync(path.join(projectRoot, ".claude"), { recursive: true, force: true });

      const build = sous("build", "--rebuild");

      expect(build.status, build.output).toBe(0);
      expect(fs.readFileSync(path.join(projectRoot, ".claude", "skills", "lint", "SKILL.md"), "utf8")).toContain("# lint");
      expect(fs.readFileSync(markerPath, "utf8")).toBe(marker);

      const other = path.join(tmp.path, "other-project");
      writeFixtureFile(
        path.join(other, ".sous", "sous.config.js"),
        'export const config = { repos: { "the-pantry": { enabled: false } }, subscriptions: { core: { enabled: false } } };\n'
      );
      const gc = sousIn(other, "repo", "gc", "--max-bytes", "0");

      expect(gc.status, gc.output).toBe(0);
      expect(gc.output).toContain("Entries kept : 1");
      expect(gc.output).not.toMatch(/tooling\/lint/);
      expect(fs.existsSync(path.join(entry, "skills", "lint", "SKILL.md"))).toBe(true);
      expect(fs.readFileSync(markerPath, "utf8")).toBe(marker);
    },
    CLI_TIMEOUT
  );
});
